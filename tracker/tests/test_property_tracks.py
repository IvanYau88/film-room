"""Rules past fixes set for tracks: scene cuts, joining, cutting, tagging, teams and looks.

Each test names the commit whose fix it guards. What the rules mean for the rest of the app is in
docs/tracker-invariants.md.
"""

from __future__ import annotations

import copy
import functools
import itertools
from collections import Counter

import numpy as np
import pytest

from film_room_tracker import appearance, field_filter, teams
from film_room_tracker.appearance import Looks
from film_room_tracker.crossings import split_swaps, undo_swaps
from film_room_tracker.postprocess import (
    OffField,
    RawTrack,
    StitchParams,
    drop_short,
    interpolate,
    renumber,
    stitch,
)
from film_room_tracker.profiles import load_profile
from film_room_tracker.scenes import SceneCutDetector
from film_room_tracker.shirts import split_shirt_switches
from film_room_tracker.tiling import iou_matrix
from film_room_tracker.tracking import TrackerParams, build_tracker, grow_boxes

from .properties import FPS, STEP, holds_for, make_track, moving

NIGHT = load_profile("drone-night")
PP = NIGHT.postprocess


def boxes_of(tracks: list[RawTrack]) -> Counter[tuple[int, bytes]]:
    return Counter((o.i, o.box.tobytes()) for tr in tracks for o in tr.obs)


def check_tracks(tracks: list[RawTrack]) -> None:
    """What every step after the tracker needs: each id once, each track in one place at a time, in order."""
    assert len({tr.track_id for tr in tracks}) == len(tracks)
    for tr in tracks:
        assert tr.obs
        assert all(a.i < b.i and a.t < b.t for a, b in itertools.pairwise(tr.obs))


# ------------------------------------------------------------------------------------------- scene cuts


def cuts_in(levels: np.ndarray) -> list[int]:
    """The frames reported as cuts in footage that is one flat grey per frame."""
    s = NIGHT.scenes
    found = SceneCutDetector(s.cut_min_diff, s.cut_min_ratio, s.cut_settle_ratio)
    verdicts = [found.push(np.full((54, 96, 3), level, np.uint8)) for level in levels]
    assert verdicts[0] is None and all(v is not None for v in verdicts[1:])  # a frame late, never missing
    return [k for k, v in enumerate([*verdicts[1:], found.flush()]) if v]


@holds_for(150)
def test_a_pan_is_never_a_cut(rng: np.random.Generator) -> None:
    """dd90d38: the difference stays up for several frames, so none of them starts a new shot."""
    still = [100 + int(v) for v in rng.integers(-1, 2, int(rng.integers(2, 20)))]
    step = int(rng.integers(6, 14))
    pan = [100 + step * (k + 1) for k in range(int(rng.integers(3, 10)))]
    after = [pan[-1]] * int(rng.integers(0, 10))
    levels = np.array(still + pan + after)
    assert cuts_in(levels) == []
    assert cuts_in(255 - levels) == []


@holds_for(150)
def test_a_jump_in_steady_footage_is_one_cut_where_it_happens(rng: np.random.Generator) -> None:
    """dd90d38: the verdict comes a frame late, and must land on the frame that starts the shot."""
    before, after = (int(n) for n in rng.integers(2, 25, 2))
    a = int(rng.integers(20, 110))
    b = a + int(rng.integers(12, 120))
    jitter = rng.integers(0, 2, before + after)
    levels = np.array([a] * before + [b] * after) + jitter
    if rng.random() < 0.5:
        levels = 255 - levels
    assert cuts_in(levels) == [before]


# ---------------------------------------------------------------------------------------------- joining


def random_shots(rng: np.random.Generator) -> tuple[list[RawTrack], tuple[float, ...]]:
    """Tracks as the tracker leaves them: broken into pieces, each inside one shot, crowded together."""
    ends = np.cumsum(rng.integers(20, 60, int(rng.integers(1, 4))))
    tracks: list[RawTrack] = []
    first = 0
    for end in ends:
        for _ in range(int(rng.integers(1, 7))):
            x, y = rng.uniform(0, 80, 2)
            vx, vy = rng.uniform(-3, 3, 2)
            k = first + int(rng.integers(0, 10))
            while k < end:
                stop = min(int(end), k + int(rng.integers(3, 25)))
                tracks.append(make_track(len(tracks) + 1, range(k, stop), moving(x, y, vx, vy)))
                k = stop + int(rng.integers(-5, 25))
        first = int(end)
    return tracks, tuple(float(e) * STEP / FPS for e in ends[:-1])


def stitch_params(cuts: tuple[float, ...]) -> StitchParams:
    return StitchParams(
        PP.stitch_max_gap_sec,
        PP.stitch_max_dist_box_h,
        max_overlap_sec=PP.stitch_max_overlap_sec,
        scene_cuts=cuts,
    )


@holds_for(100)
def test_joined_tracks_stay_in_one_place_and_in_one_shot(rng: np.random.Generator) -> None:
    """4b3f83e, 21d0ccb: a join never doubles a player, crosses a cut, or loses a frame somebody was in."""
    tracks, cuts = random_shots(rng)
    seen = {o.i for tr in tracks for o in tr.obs}
    ids = {tr.track_id for tr in tracks}
    joined, joins = stitch(copy.deepcopy(tracks), stitch_params(cuts))
    check_tracks(joined)
    assert len(joined) == len(tracks) - joins
    assert {tr.track_id for tr in joined} <= ids
    assert {o.i for tr in joined for o in tr.obs} == seen
    assert not any(tr.first_t < c <= tr.last_t for tr in joined for c in cuts)


@holds_for(200)
def test_a_player_boxed_twice_becomes_one_track(rng: np.random.Generator) -> None:
    """21d0ccb: a new box on top of one that dies within 0.4 s is the same player, and the new box wins."""
    x, y = rng.uniform(0, 500, 2)
    vx = rng.uniform(-3, 3)
    start = int(rng.integers(5, 30))
    shared = int(rng.integers(1, 7))  # up to 0.4 s of frames with both boxes
    old = make_track(1, range(start + shared), lambda f: (x + vx * f, y), size=(8, 30))
    wide = make_track(2, range(start, start + shared + 20), lambda f: (x - 3 + vx * f, y - 1), size=(15, 32))
    joined, joins = stitch([old, wide], stitch_params(()))
    assert joins == 1
    assert [o.i for o in joined[0].obs] == [k * STEP for k in range(start + shared + 20)]
    assert all(o.box[2] - o.box[0] == pytest.approx(15, abs=1e-3) for o in joined[0].obs[start:])


@holds_for(200)
def test_two_people_side_by_side_are_never_joined(rng: np.random.Generator) -> None:
    """21d0ccb: boxes that only partly cover each other are two people, however short the overlap."""
    start, shared = int(rng.integers(5, 30)), int(rng.integers(1, 7))
    apart = rng.uniform(0.45, 1.5) * 12 * rng.choice([-1, 1])
    a = make_track(1, range(start + shared), lambda f: (100 + f, 50))
    b = make_track(2, range(start, start + shared + 20), lambda f: (100 + f + apart, 50))
    assert stitch([a, b], stitch_params(()))[1] == 0


@holds_for(200)
def test_filled_boxes_lie_between_the_real_ones(rng: np.random.Generator) -> None:
    """4b3f83e: every gap up to the limit is filled at the processed frames, every longer one left alone."""
    frames = np.sort(rng.choice(120, int(rng.integers(2, 60)), replace=False))
    # A gap of exactly the limit goes either way: the difference of two frame times is a rounded number.
    limit = round(PP.interpolate_max_gap_sec * FPS / STEP)
    if limit in np.diff(frames):
        return
    spots = {int(k): tuple(rng.uniform(0, 300, 2)) for k in frames}
    track = make_track(1, [int(k) for k in frames], lambda f: spots[f])
    real = {o.i: o.box.copy() for o in track.obs}
    added = interpolate([track], [(k * STEP, k * STEP / FPS) for k in range(120)], PP.interpolate_max_gap_sec)
    check_tracks([track])
    expected = set(real)
    for a, b in itertools.pairwise(frames):
        if b - a < limit:
            expected |= {int(k) * STEP for k in range(a, b)}
    assert {o.i for o in track.obs} == expected
    assert added == sum(o.interp for o in track.obs) == len(expected) - len(real)
    for o in track.obs:
        if not o.interp:
            assert np.array_equal(o.box, real[o.i])
            continue
        lo = real[max(i for i in real if i < o.i)]
        hi = real[min(i for i in real if i > o.i)]
        assert o.conf is None
        assert (o.box >= np.minimum(lo, hi) - 1e-3).all() and (o.box <= np.maximum(lo, hi) + 1e-3).all()


@holds_for(100)
def test_ids_are_one_to_n_in_order_of_appearance(rng: np.random.Generator) -> None:
    tracks, _ = random_shots(rng)
    kept, dropped = drop_short(tracks, PP.min_track_sec)
    assert len(kept) + dropped == len(tracks)
    assert all(tr.last_t - tr.first_t >= PP.min_track_sec for tr in kept)
    numbered = renumber(kept)
    assert [tr.track_id for tr in numbered] == list(range(1, len(kept) + 1))
    assert [tr.first_t for tr in numbered] == sorted(tr.first_t for tr in numbered)


# ---------------------------------------------------------------------------------------------- cutting


def crossing_people(rng: np.random.Generator, meets: list[tuple[int, int, int, bool]]) -> list[RawTrack]:
    """People side by side, two of whom meet for half a second at each (frame, one, other, ids change over)
    in `meets`. Each track's looks and shirt are those of the person it is on."""
    end = meets[-1][0] + 80
    count = max(b for _, _, b, _ in meets) + 1
    beside = {(b, k): a for m, a, b, _ in meets for k in range(m - 4, m + 4)}

    def at(n: int, f: int) -> tuple[float, float]:
        return 200 + f + (40 * beside[n, f] + 3 if (n, f) in beside else 40 * n), 100

    people = [make_track(n + 1, range(end), functools.partial(at, n)) for n in range(count)]
    looks = [rng.normal(0, 1, 16) + 6 * n for n in range(count)]
    for n, tr in enumerate(people):
        for o in tr.obs:
            k = o.i // STEP
            person = n
            for m, a, b, swapped in reversed(meets):
                if swapped and k >= m and person in (a, b):
                    person = a + b - person
            tr.colors.append(np.array([40.0 + 40 * person, 0, 0]))
            tr.color_t.append(o.t)
            if k % 7 == 0:
                tr.looks.times.append(o.t)
                tr.looks.vectors.append(looks[person] + rng.normal(0, 0.05, 16))
    return people


@holds_for(50)
def test_both_tracks_are_cut_where_two_players_swapped(rng: np.random.Generator) -> None:
    """4e56f68, 6c8db0b: a swap cuts both tracks, and boxes, looks and shirts stay with their own side."""
    meet = int(rng.integers(50, 90))
    swapped = bool(rng.random() < 0.7)
    before = crossing_people(rng, [(meet, 0, 1, swapped)])
    after, cut = split_swaps(copy.deepcopy(before))
    check_tracks(after)
    assert boxes_of(after) == boxes_of(before)
    assert (cut, len(after)) == ((1, 4) if swapped else (0, 2))
    for tr in after:
        for t in [*tr.color_t, *tr.looks.times]:
            assert tr.first_t <= t <= tr.last_t
        assert len(tr.colors) == len(tr.color_t) == len(tr.obs)
        if swapped:
            shirts = [
                c[0] for t, c in zip(tr.color_t, tr.colors, strict=True) if abs(t * FPS / STEP - meet) > 4
            ]
            assert len(set(shirts)) == 1


@pytest.mark.parametrize("later", [(0, 1), (0, 2), (1, 2)], ids=["same-two", "first-third", "second-third"])
@holds_for(20)
def test_different_shirts_that_swap_twice_are_swapped_back_twice(
    rng: np.random.Generator, later: tuple[int, int]
) -> None:
    first = int(rng.integers(50, 70))
    second = first + int(rng.integers(100, 130))
    before = crossing_people(rng, [(first, 0, 1, True), (second, *later, True)])
    after, undone = undo_swaps(copy.deepcopy(before))
    check_tracks(after)
    assert boxes_of(after) == boxes_of(before)
    assert undone == 2
    for tr in after:
        assert len({c[0] for c in tr.colors}) == 1


@pytest.mark.xfail(
    strict=True,
    raises=AssertionError,
    reason="split_swaps lists the crossings once, with the ids from before any cut, so after a cut no later "
    "swap involving either player is looked at, whoever it is with, and it goes on carrying the wrong name",
)
@pytest.mark.parametrize("later", [(0, 1), (0, 2), (1, 2)], ids=["same-two", "first-third", "second-third"])
@holds_for(20)
def test_a_player_who_swaps_twice_is_cut_twice(rng: np.random.Generator, later: tuple[int, int]) -> None:
    first = int(rng.integers(50, 70))
    second = first + int(rng.integers(100, 130))
    tracks = crossing_people(rng, [(first, 0, 1, True), (second, *later, True)])
    assert split_swaps(tracks)[1] == 2


@holds_for(50)
def test_a_track_is_cut_where_its_shirt_changes_team_for_good(rng: np.random.Generator) -> None:
    """6c8db0b: a second or more on each team is two people; a flicker shorter than that is not."""
    n = int(rng.integers(40, 80))
    change = int(rng.integers(18, n - 18))
    flicker = int(rng.integers(1, 14))
    kind = str(rng.choice(["switch", "flicker"]))
    tracks = [make_track(k + 1, range(n), moving(100 + 50 * k, 60, 1)) for k in range(5)]
    for k, tr in enumerate(tracks):
        for o in tr.obs:
            f = o.i // STEP
            other = k == 4 and (f >= change if kind == "switch" else change <= f < change + flicker)
            light = (k % 2 == 0) != other
            tr.colors.append(np.array([85.0 if light else 20.0, 0, 0]) + rng.normal(0, 1, 3))
            tr.color_t.append(o.t)
    before = copy.deepcopy(tracks)
    after, cuts = split_shirt_switches(tracks, 5)
    check_tracks(after)
    assert boxes_of(after) == boxes_of(before)
    assert cuts == (1 if kind == "switch" else 0)
    if cuts:
        assert change * STEP / FPS in [tr.first_t for tr in after]


# ---------------------------------------------------------------------------------------- off the field


def crowd(rng: np.random.Generator, small_at: tuple[float, float]) -> list[RawTrack]:
    """A dozen players in a stack around (500, 500), and a last track with a box half as tall as theirs."""
    tracks = []
    for k in range(12):
        x, y = rng.uniform(460, 540, 2)
        tracks.append(make_track(k + 1, range(20), moving(x, y, 1)))
    middle = np.median([[tr.obs[0].box[0], tr.obs[0].box[1]] for tr in tracks], axis=0)
    x, y = middle + np.array(small_at) * 30
    return [*tracks, make_track(13, range(20), lambda f: (x + f, y + 15), size=(7, 15))]


@holds_for(40)
def test_a_half_hidden_player_in_the_middle_is_not_tagged(rng: np.random.Generator) -> None:
    """b453a2f: small and in the crowd's core is a player behind others; the old rule hid them."""
    params = field_filter.params_of(NIGHT.with_overrides({"field.ground": False}).field)
    tracks = crowd(rng, tuple(rng.uniform(-0.2, 0.2, 2)))
    shapes = field_filter.shapes_of(tracks)
    assert 13 not in field_filter.geometry_tags(shapes, params)
    old = NIGHT.with_overrides({"field.ground": False, "field.crowd.core_heights": 0.0}).field
    assert 13 in field_filter.geometry_tags(shapes, field_filter.params_of(old))


@holds_for(20)
def test_tagging_only_ever_adds_a_tag(rng: np.random.Generator) -> None:
    """83fefe8, bc1bf0a: nobody is removed, tagging again changes nothing, and by day nobody is `crowd`."""
    tracks = crowd(rng, tuple(rng.uniform(-9, 9, 2)))
    for tr in tracks:
        for o in tr.obs:
            o.ground = float(rng.uniform(0, 255))
    before = boxes_of(tracks)
    for name in ("drone-night", "drone-day"):
        params = field_filter.params_of(load_profile(name).field)
        field_filter.tag_off_field(tracks, params)
        tags = [tr.off_field for tr in tracks]
        field_filter.tag_off_field(tracks, params)
        assert tags == [tr.off_field for tr in tracks]
        assert len(tracks) == 13 and boxes_of(tracks) == before
        if name == "drone-day":
            assert all(tag is None or tag.reason != field_filter.REASON_CROWD for tag in tags)


# ------------------------------------------------------------------------------------- teams and looks


@holds_for(50)
def test_bench_clothes_do_not_move_the_players_teams(rng: np.random.Generator) -> None:
    """83fefe8: the two shirt groups come from the people on the field, whoever else is tracked."""

    def person(tid: int, lab: np.ndarray) -> RawTrack:
        tr = make_track(tid, range(8), lambda f: (0, 0))
        tr.colors = [lab + rng.normal(0, 2, 3) for _ in range(8)]
        return tr

    shirts = np.array([[85.0, 0, 5], [25.0, 5, -20]])
    players = [person(k + 1, shirts[k % 2] + rng.normal(0, 4, 3)) for k in range(10)]
    bench = [
        person(20 + k, rng.uniform([0, -80, -80], [100, 80, 80])) for k in range(int(rng.integers(1, 30)))
    ]
    alone = teams.estimate_teams(players, 5)
    together = teams.estimate_teams([*players, *bench], 5, centers_from=players)
    assert {k: v for k, v in together.items() if k <= 10} == alone
    assert [alone[k + 1].label for k in range(10)] == ["A", "B"] * 5  # A is the lighter shirt


@holds_for(100)
def test_looks_only_fill_in_teams_the_shirts_left_out(rng: np.random.Generator) -> None:
    """50c4337: a named team never changes, and a filled one is as weak as a team can be."""
    tracks, estimates = [], {}
    for k in range(int(rng.integers(4, 16))):
        tr = make_track(k + 1, range(5), lambda f: (0, 0))
        side = rng.integers(0, 2)
        tr.looks = Looks([float(n) for n in range(5)], [np.full(16, side * rng.uniform(0, 2))] * 5, [])
        if rng.random() < 0.2:
            tr.off_field = OffField("stray")
        label = str(rng.choice(["A", "B", "unknown", "none"]))
        if label != "none":
            estimates[k + 1] = teams.TeamEstimate(label, [1, 2, 3], 0.05 if label == "unknown" else 0.6)
        tracks.append(tr)
    before = dict(estimates)
    filled = teams.fill_from_looks(tracks, estimates)
    changed = [k for k, v in estimates.items() if before.get(k) != v]
    assert len(changed) == filled
    for k in changed:
        assert before.get(k) is None or before[k].label == "unknown"
        assert estimates[k].label in ("A", "B") and estimates[k].confidence == teams.MIN_CONFIDENCE


@holds_for(150)
def test_looks_in_the_header_stay_small(rng: np.random.Generator) -> None:
    """6c8db0b, 86efb73: two decimals, and no start and end looks on a track too short to have both."""
    n = int(rng.integers(1, 40))
    times = [float(t) for t in np.cumsum(rng.uniform(0.5, 1.5, n))]
    looks = Looks(times, [rng.normal(0, 5, 16) for _ in range(n)], [])
    doc = looks.as_dict()
    if doc is None:
        assert n < appearance.MIN_SAMPLES
        return
    for vector in (doc["vector"], doc.get("first", []), doc.get("last", [])):
        assert np.array_equal(vector, np.round(vector, 2))
    if times[-1] - times[0] <= 2 * appearance.EDGE_SEC + 1:
        assert "first" not in doc and "last" not in doc


# ------------------------------------------------------------------------------------------ the tracker


@holds_for(200)
def test_grown_boxes_keep_their_centre_and_overlap_more(rng: np.random.Generator) -> None:
    """2d5c7cb: matching sees boxes grown about their centres, so a small player still meets their track."""
    corner = rng.uniform(0, 500, (6, 2))
    boxes = np.concatenate([corner, corner + rng.uniform(4, 60, (6, 2))], axis=1).astype(np.float32)
    moved = boxes + np.tile(rng.uniform(-10, 10, (6, 2)), 2).astype(np.float32)
    scale = float(rng.uniform(1, 2))
    grown = grow_boxes(boxes, scale)
    assert np.allclose(grown[:, :2] + grown[:, 2:], boxes[:, :2] + boxes[:, 2:], atol=1e-2)
    assert np.allclose(grown[:, 2:] - grown[:, :2], (boxes[:, 2:] - boxes[:, :2]) * scale, atol=1e-2)
    same = np.arange(6)
    assert (
        iou_matrix(grown, grow_boxes(moved, scale))[same, same] >= iou_matrix(boxes, moved)[same, same] - 1e-4
    ).all()


@holds_for(6)
def test_the_tracker_gives_each_box_its_own_id(rng: np.random.Generator) -> None:
    """4b3f83e: ids come back in the order of the boxes, never twice in a frame, -1 for a box with none."""
    section = NIGHT.tracker
    tracker = build_tracker(
        TrackerParams(
            section.algo,
            15.0,
            section.track_buffer_sec,
            section.track_activation_threshold,
            section.high_conf_det_threshold,
            section.minimum_consecutive_frames,
            cmc=False,
            min_match_iou=section.min_match_iou,
            match_box_scale=float(rng.uniform(1, 2)),
        )
    )
    # Far enough apart that nobody can be taken for anybody else.
    spots = np.array([(100.0 * a, 100.0 * b) for a in range(4) for b in range(2)])
    speed = rng.uniform(-1, 1, (8, 2))
    owner: dict[int, set[int]] = {}
    for k in range(20):
        here = rng.permutation(8)[: int(rng.integers(0, 9))]
        at = spots[here] + speed[here] * k
        boxes = np.concatenate([at, at + np.array([12, 30])], axis=1).astype(np.float32)
        ids = tracker.update(boxes, rng.uniform(0.3, 0.95, len(here)).astype(np.float32), None, k / 15)
        assert len(ids) == len(here)
        given = [int(i) for i in ids if i >= 0]
        assert len(set(given)) == len(given)
        for person, tid in zip(here, ids, strict=True):
            if tid >= 0:
                owner.setdefault(int(tid), set()).add(int(person))
    assert len(owner) > 1 and all(len(people) == 1 for people in owner.values())
