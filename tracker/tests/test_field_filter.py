from __future__ import annotations

import gzip
import json
from dataclasses import replace
from pathlib import Path

import numpy as np
import pytest

from film_room_tracker import output
from film_room_tracker.field_filter import (
    ExcludedTrack,
    FieldParams,
    GroundSampler,
    StrayParams,
    exclude_off_field,
    to_document,
)
from film_room_tracker.postprocess import Obs, RawTrack
from film_room_tracker.profiles import load_profile

from .conftest import SCHEMA_FIXTURES

PARAMS = FieldParams(min_ground_ratio=0.6, max_outside_share=0.8, min_reference_tracks=5, min_judged_obs=8)
LIT, DARK = 120.0, 30.0


def track(tid: int, grounds: list[float | None], first_frame: int = 0) -> RawTrack:
    """A track with one box per frame; `grounds` is the ground brightness under each (None: filled in)."""
    tr = RawTrack(track_id=tid)
    for k, g in enumerate(grounds):
        i = first_frame + k
        tr.obs.append(
            Obs(
                i=i,
                t=i / 15,
                box=np.array([10 * tid, 100, 10 * tid + 10, 130], dtype=np.float32),
                conf=0.9,
                interp=g is None,
                ground=g,
            )
        )
    return tr


def players(n: int = 6, frames: int = 60) -> list[RawTrack]:
    return [track(tid, [LIT + tid] * frames) for tid in range(1, n + 1)]


def kept_ids(tracks: list[RawTrack], params: FieldParams = PARAMS) -> tuple[set[int], set[int]]:
    kept, excluded = exclude_off_field(tracks, params)
    return {t.track_id for t in kept}, {e.track_id for e in excluded}


def test_a_track_on_much_darker_ground_all_its_life_is_left_out() -> None:
    bench = track(50, [DARK] * 60)
    kept, left_out = kept_ids([*players(), bench])
    assert left_out == {50}
    assert kept == {1, 2, 3, 4, 5, 6}


def test_a_player_who_steps_out_of_the_light_briefly_keeps_their_track() -> None:
    # 20 of 100 frames on dark ground, so off the field in 20% of the frames they were judged in.
    stepping = track(7, [DARK] * 20 + [LIT] * 80)
    kept, left_out = kept_ids([*players(frames=100), stepping])
    assert left_out == set()
    assert 7 in kept


def test_a_track_off_the_field_most_but_not_nearly_all_of_the_time_is_kept() -> None:
    mostly = track(7, [DARK] * 70 + [LIT] * 30)  # 70% outside, below max_outside_share
    assert kept_ids([*players(frames=100), mostly])[1] == set()
    nearly = track(8, [DARK] * 85 + [LIT] * 15)
    assert kept_ids([*players(frames=100), nearly])[1] == {8}


def test_ground_a_bit_darker_than_the_others_is_still_the_field() -> None:
    # A player at the dim edge of the lights, 0.65 of the median.
    dim = track(7, [0.65 * (LIT + 3.5)] * 60)
    assert kept_ids([*players(), dim])[1] == set()


def test_frames_without_enough_people_are_not_judged() -> None:
    # Four people: too few to say what a typical person's ground looks like.
    few = [*players(3), track(50, [DARK] * 60)]
    assert kept_ids(few) == ({1, 2, 3, 50}, set())


def test_a_track_judged_in_too_few_frames_is_kept() -> None:
    brief = track(50, [DARK] * 7)  # below min_judged_obs
    assert kept_ids([*players(), brief])[1] == set()
    enough = track(51, [DARK] * 8)
    assert kept_ids([*players(), enough])[1] == {51}


def test_filled_in_boxes_are_not_judged() -> None:
    # Dark while detected, but half of the boxes were filled in across gaps: only 6 are judged.
    gappy = track(50, [DARK, None] * 6)
    assert len(gappy.obs) == 12 and sum(o.ground is not None for o in gappy.obs) == 6
    assert kept_ids([*players(), gappy])[1] == set()


def test_when_everyone_is_in_the_dark_nobody_is_left_out() -> None:
    # A whole practice on an unlit field: the ground is compared with the other people's, not a fixed level.
    night = [track(tid, [DARK + tid] * 60) for tid in range(1, 7)]
    assert kept_ids(night)[1] == set()


def test_the_comparison_is_made_in_each_frame() -> None:
    # The drone moves from a bright part of the field to a dim one halfway: everyone's ground halves, and
    # nobody is off the field for it.
    moving = [track(tid, [LIT] * 30 + [LIT / 2] * 30) for tid in range(1, 7)]
    assert kept_ids(moving)[1] == set()


def test_tracks_that_do_not_overlap_in_time_are_judged_against_their_own_frames() -> None:
    first = [track(tid, [LIT] * 40) for tid in range(1, 7)]
    later = [track(tid, [DARK] * 40, first_frame=100) for tid in range(11, 17)]
    bench = track(50, [DARK / 3] * 40, first_frame=100)
    kept, left_out = kept_ids([*first, *later, bench])
    assert left_out == {50}
    assert {11, 12, 13, 14, 15, 16} <= kept


def test_what_was_left_out_is_reported_and_matches_the_schema() -> None:
    bench = track(50, [DARK] * 60, first_frame=15)
    _, excluded = exclude_off_field([*players(), bench], PARAMS)
    assert excluded == [ExcludedTrack(50, 1.0, 74 / 15, 60, 1.0)]
    doc = to_document(PARAMS, excluded)
    assert doc["excluded"] == [
        {"first_t": 1.0, "last_t": 4.933, "obs": 60, "outside_share": 1.0, "reason": "ground"}
    ]

    result = json.loads((SCHEMA_FIXTURES / "valid" / "with-field-filter.json").read_text())
    result["pipeline"]["field_filter"] = doc
    output.validate("document", result)


STRAY = StrayParams(max_sec=3.0, max_height_ratio=0.5, min_gap_heights=2.0)
WITH_STRAYS = replace(PARAMS, stray=STRAY)


def at(
    tid: int, x: float, y: float, h: float, frames: int, first_frame: int = 0, dx: float = 0.0
) -> RawTrack:
    """A lit track with boxes `h` tall whose feet start at (x, y) and drift `dx` px per frame."""
    tr = RawTrack(track_id=tid)
    for k in range(frames):
        i = first_frame + k
        fx = x + dx * k
        box = np.array([fx - h / 4, y - h, fx + h / 4, y], dtype=np.float32)
        tr.obs.append(Obs(i=i, t=i / 15, box=box, conf=0.9, ground=LIT))
    return tr


def pack(frames: int = 60) -> list[RawTrack]:
    """Six players, 60 px tall, standing within a few player heights of each other."""
    return [at(tid, 200 + 70 * tid, 500, 60, frames) for tid in range(1, 7)]


def test_a_short_tiny_track_far_from_the_players_is_a_stray() -> None:
    speck = at(50, 1500, 80, 14, 20, first_frame=10)
    kept, left_out = kept_ids([*pack(), speck], WITH_STRAYS)
    assert left_out == {50}
    assert kept == {1, 2, 3, 4, 5, 6}
    _, excluded = exclude_off_field([*pack(), speck], WITH_STRAYS)
    assert excluded[0].reason == "stray"


def test_the_stray_rule_is_off_without_stray_params() -> None:
    assert kept_ids([*pack(), at(50, 1500, 80, 14, 20)], PARAMS) == ({1, 2, 3, 4, 5, 6, 50}, set())


def test_a_far_player_as_tall_as_the_others_stays() -> None:
    far_player = at(50, 1500, 80, 60, 20)
    assert kept_ids([*pack(), far_player], WITH_STRAYS)[1] == set()


def test_a_tiny_track_close_to_the_players_stays() -> None:
    kid_beside_the_pack = at(50, 300, 500, 20, 20)
    assert kept_ids([*pack(), kid_beside_the_pack], WITH_STRAYS)[1] == set()


def test_a_tiny_track_that_lives_longer_than_a_few_seconds_stays() -> None:
    assert kept_ids([*pack(), at(50, 1500, 80, 14, 40)], WITH_STRAYS)[1] == {50}  # 2.6 s
    assert kept_ids([*pack(), at(50, 1500, 80, 14, 60)], WITH_STRAYS)[1] == set()  # 3.9 s


def test_a_small_track_that_walks_onto_the_pack_stays() -> None:
    # Starts far off but is among the players for most of its two seconds: its median gap is small.
    walker = at(50, 900, 500, 25, 30, dx=-30)
    assert kept_ids([*pack(), walker], WITH_STRAYS)[1] == set()


def test_frames_with_too_few_other_people_are_not_judged() -> None:
    assert kept_ids([*pack()[:3], at(50, 1500, 80, 14, 20)], WITH_STRAYS)[1] == set()


def test_a_bench_person_next_to_a_tiny_track_does_not_count_as_company() -> None:
    bench = [track(60 + k, [DARK] * 60) for k in range(3)]
    speck = at(50, 1500, 80, 14, 20)
    assert kept_ids([*pack(), *bench, speck], WITH_STRAYS)[1] >= {50}


def test_the_stray_settings_are_written_in_the_document() -> None:
    _, excluded = exclude_off_field([*pack(), at(50, 1500, 80, 14, 20)], WITH_STRAYS)
    doc = to_document(WITH_STRAYS, excluded)
    assert doc["stray"] == {"max_sec": 3.0, "max_height_ratio": 0.5, "min_gap_heights": 2.0}
    assert doc["excluded"][0]["reason"] == "stray"  # type: ignore[index]
    result = json.loads((SCHEMA_FIXTURES / "valid" / "with-field-filter.json").read_text())
    result["pipeline"]["field_filter"] = doc
    output.validate("document", result)


def test_the_ground_sampler_reads_the_ground_around_the_feet_not_the_person() -> None:
    img = np.full((200, 400, 3), 200, dtype=np.uint8)
    img[:, 200:] = 20  # lit on the left, dark on the right
    img[40:100, 90:110] = (255, 0, 0)  # a bright red person in the lit half
    img[40:100, 290:310] = 255  # a white person in the dark half
    sampler = GroundSampler(400, 200)
    luma = sampler.sample(
        sampler.prepare(img), np.array([[90, 40, 110, 100], [290, 40, 310, 100]], dtype=np.float32)
    )
    assert luma[0] == pytest.approx(200, abs=3)
    assert luma[1] == pytest.approx(20, abs=3)
    assert sampler.sample(sampler.prepare(img), np.zeros((0, 4), dtype=np.float32)).shape == (0,)


def test_the_ground_sampler_copes_with_boxes_at_the_frame_edge_and_big_frames() -> None:
    img = np.full((1080, 1920, 3), 90, dtype=np.uint8)
    sampler = GroundSampler(1920, 1080)
    assert sampler.size == (480, 270)
    luma = sampler.sample(
        sampler.prepare(img),
        np.array([[0, 900, 40, 1080], [1890, 1000, 1920, 1090], [100, 100, 100, 100]], dtype=np.float32),
    )
    assert luma.tolist() == pytest.approx([90, 90, 90], abs=1)


def test_drone_night_turns_the_filter_on_and_the_4k_profile_does_not() -> None:
    assert load_profile("drone-night").field.enabled
    assert not load_profile("drone-night-4k").field.enabled
    off = load_profile("drone-night").with_overrides({"field.enabled": False})
    assert not off.field.enabled


# The first 10 s of the 45 s test clip from the 10-26 night practice (the real-run schema fixture): the stack
# of players, with the bench by the light pole and a few false people far down the field and by the car park.
REAL_RUN_PLAYERS = set(range(1, 15))  # checked by eye on the overlay video
REAL_RUN_BENCH = {15, 16, 17, 19, 20}  # on dark ground at the light pole and the bags
REAL_RUN_FAR_OFF = {18, 23}  # on the dark road or car park
# Specks of people at the far end of the lit field, a second or so each, a quarter of a player's height and
# nearly four player heights from the nearest player: too short for the ground rule, left out as strays.
REAL_RUN_STRAYS = {21, 22}


def drone_night_params() -> FieldParams:
    f = load_profile("drone-night").field
    return FieldParams(
        f.min_ground_ratio,
        f.max_outside_share,
        f.min_reference_tracks,
        f.min_judged_obs,
        StrayParams(f.stray_max_sec, f.stray_max_height_ratio, f.stray_min_gap_heights),
    )


def real_run_tracks() -> list[RawTrack]:
    header = json.loads((SCHEMA_FIXTURES / "real-run" / "header.json").read_text())
    width, height = header["video"]["width"], header["video"]["height"]
    with gzip.open(SCHEMA_FIXTURES / "real-run" / "0000.json.gz", "rt") as f:
        chunk = json.load(f)
    ground = json.loads(
        gzip.decompress(
            (Path(__file__).parent / "fixtures" / "field" / "real-run-ground.json.gz").read_bytes()
        )
    )["ground"]
    tracks: dict[int, RawTrack] = {}
    for frame in chunk["frames"]:
        for det in frame["dets"]:
            x, y, w, h = det["box"]
            box = np.array([x * width, y * height, (x + w) * width, (y + h) * height], dtype=np.float32)
            tr = tracks.setdefault(det["track_id"], RawTrack(track_id=det["track_id"]))
            tr.obs.append(
                Obs(
                    i=frame["i"],
                    t=frame["t"],
                    box=box,
                    conf=det["conf"],
                    interp=bool(det.get("interp")),
                    ground=None if det.get("interp") else ground[str(frame["i"])][str(det["track_id"])],
                )
            )
    return list(tracks.values())


def test_on_the_real_run_the_bench_and_far_off_people_are_left_out_and_every_player_stays() -> None:
    tracks = real_run_tracks()
    assert {
        t.track_id for t in tracks
    } == REAL_RUN_PLAYERS | REAL_RUN_BENCH | REAL_RUN_FAR_OFF | REAL_RUN_STRAYS

    kept, excluded = exclude_off_field(tracks, drone_night_params())
    left_out = {e.track_id for e in excluded}
    assert REAL_RUN_PLAYERS.isdisjoint(left_out), "a player was left out"
    assert left_out == REAL_RUN_BENCH | REAL_RUN_FAR_OFF | REAL_RUN_STRAYS
    assert {t.track_id for t in kept} == REAL_RUN_PLAYERS
    assert {e.track_id for e in excluded if e.reason == "stray"} == REAL_RUN_STRAYS


def test_on_the_real_run_the_ground_rule_alone_keeps_the_strays() -> None:
    kept, _ = exclude_off_field(real_run_tracks(), replace(drone_night_params(), stray=None))
    assert {t.track_id for t in kept} == REAL_RUN_PLAYERS | REAL_RUN_STRAYS
