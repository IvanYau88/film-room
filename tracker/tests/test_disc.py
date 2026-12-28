import json
import time
from fractions import Fraction
from pathlib import Path

import av
import cv2
import numpy as np
import pytest

from film_room_tracker import disc, release, video
from film_room_tracker.disc import (
    DiscCandidate,
    DiscFinder,
    DiscPoint,
    Flight,
    LinkParams,
    assign_owners,
    link_flights,
)
from film_room_tracker.evaluate import disc_quality
from film_room_tracker.output import read_document, validate
from film_room_tracker.pipeline import PipelineSpec, run_pipeline
from film_room_tracker.postprocess import Obs, RawTrack
from film_room_tracker.profiles import DiscSection, FootageProfile, load_profile
from film_room_tracker.render import render_still

from .conftest import SCHEMA_FIXTURES

W, H = 640, 360
FPS = 30
STEP = 2  # processed every other frame, 15 Hz
DISC = (240, 240, 240)


def _texture(seed: int = 3, size: tuple[int, int] = (W + 400, H + 200)) -> np.ndarray:
    """A dark, smooth grass-like field (never bright enough for the fake detector), wider than the view."""
    rng = np.random.default_rng(seed)
    noise = rng.uniform(0, 110, (size[1], size[0])).astype(np.float32)
    grey = cv2.GaussianBlur(noise, (0, 0), 1.5).clip(0, 255).astype(np.uint8)
    return np.dstack([grey * 0.6, grey, grey * 0.5]).astype(np.uint8)


def _frame(world: np.ndarray, cam: tuple[int, int]) -> np.ndarray:
    x, y = cam
    return world[y : y + H, x : x + W].copy()


def _disc_at(img: np.ndarray, x: float, y: float) -> None:
    cv2.ellipse(img, (round(x), round(y)), (3, 2), 0, 0, 360, DISC, -1)


def _section(**kw: object) -> DiscSection:
    return DiscSection(enabled=True, **kw)  # type: ignore[arg-type]


def _finder(**kw: object) -> DiscFinder:
    # The profile's pixel sizes are at the reference height; 360 here keeps them 1:1 with this video.
    return DiscFinder(_section(**kw), W, H, reference_height_px=H, typical_player_px=36)


NO_BOXES = np.zeros((0, 4), dtype=np.float32)


# ------------------------------------------------------------------------------------------------ finder


def test_finds_a_moving_disc_and_ignores_bright_things_that_stay_put() -> None:
    world = _texture()
    cv2.line(world, (100, 300), (500, 300), (210, 210, 210), 2)  # a field line
    cv2.circle(world, (50, 40), 6, (250, 250, 250), -1)  # a light
    finder = _finder()
    found = []
    for k in range(8):
        img = _frame(world, (0, 0))
        _disc_at(img, 200 + 20 * k, 150 - 5 * k)
        found.append(finder.update(img, k * STEP, k * STEP / FPS, NO_BOXES))
    assert found[0] == []  # nothing to compare the first frame with
    for k, cands in enumerate(found[1:], start=1):
        assert len(cands) == 1
        assert cands[0].x == pytest.approx(200 + 20 * k, abs=1.5)
        assert cands[0].y == pytest.approx(150 - 5 * k, abs=1.5)


def test_camera_motion_is_compensated() -> None:
    world = _texture()
    for x in range(80, 900, 90):
        cv2.circle(world, (x, 60 + (x * 7) % 400), 3, (220, 220, 220), -1)  # cones move with the view

    def run(cmc: bool) -> list[list[DiscCandidate]]:
        finder = _finder(cmc=cmc)
        out = []
        for k in range(8):
            img = _frame(world, (12 * k, 3 * k))  # the drone drifts 12 px right, 3 down per frame
            _disc_at(img, 150 + 25 * k, 120)
            out.append(finder.update(img, k * STEP, k * STEP / FPS, NO_BOXES))
        return out

    with_cmc = run(True)
    assert all(len(c) == 1 for c in with_cmc[1:])
    assert all(abs(c[0].x - (150 + 25 * k)) < 2 for k, c in enumerate(with_cmc) if c)
    without = run(False)
    assert sum(len(c) for c in without) > sum(len(c) for c in with_cmc)


def test_looking_at_several_frames_at_once_finds_the_same_in_the_same_order(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    world = _texture()
    rng = np.random.default_rng(5)
    frames = []
    for k in range(40):
        img = _frame(world, (2 * k, k))
        _disc_at(img, 60 + 12 * k, 150)
        if k == 20:  # confetti: more blobs than a frame may have
            for x, y in rng.integers((10, 10), (W - 10, H - 10), (150, 2)):
                _disc_at(img, x, y)
        frames.append(frames[-1] if k % 9 == 8 else img)  # and some repeats

    def feed(finders: list[DiscFinder]):  # type: ignore[no-untyped-def]
        for k, img in enumerate(frames):
            finder = finders[k // 25]  # a second finder takes over, as in the look back at releases
            if k == 12:
                finder.reset()
            yield finder, img, k * STEP, k * STEP / FPS, NO_BOXES

    one_by_one, together = [_finder(), _finder()], [_finder(), _finder()]
    expected = [finder.update(*frame) for finder, *frame in feed(one_by_one)]
    compare = DiscFinder._compare

    def uneven(self: DiscFinder, i: int, *rest: object):  # type: ignore[no-untyped-def]
        time.sleep(0.02 if i % (4 * STEP) == 0 else 0)  # later frames finish first
        return compare(self, i, *rest)  # type: ignore[arg-type]

    monkeypatch.setattr(disc, "WORKERS", 4)
    monkeypatch.setattr(DiscFinder, "_compare", uneven)
    assert list(disc.find_all(feed(together))) == expected
    for a, b in zip(one_by_one, together, strict=True):
        assert a.candidates == b.candidates != []
        assert (a.noisy_frames, a.repeated_frames) == (b.noisy_frames, b.repeated_frames)
    assert one_by_one[0].noisy_frames and one_by_one[0].repeated_frames


def test_player_boxes_hide_white_shoes() -> None:
    world = _texture()
    # Isolation off, so only the player boxes stand between the shoes and the candidates.
    finder_open, finder_boxed = _finder(isolation_max_px=1e9), _finder(isolation_max_px=1e9)
    open_found = boxed_found = 0
    for k in range(8):
        img = _frame(world, (0, 0))
        x = 300 + 6 * k  # a running player: dark shirt, grey legs, white shoes
        img[200:236, x : x + 14] = (40, 60, 160)
        img[236:250, x : x + 14] = (90, 90, 90)
        img[248:252, x - 2 : x + 2] = DISC
        img[248:252, x + 12 : x + 16] = DISC
        box = np.array([[x - 3, 198, x + 17, 253]], dtype=np.float32)
        open_found += len(finder_open.update(img, k * STEP, k * STEP / FPS, NO_BOXES))
        boxed_found += len(finder_boxed.update(img, k * STEP, k * STEP / FPS, box))
    assert open_found > 0  # the shoes do look like a disc on their own
    assert boxed_found == 0


def test_a_pixel_of_misalignment_does_not_make_edges_look_new() -> None:
    world = _texture()
    for x in range(60, 600, 70):
        cv2.rectangle(world, (x, 80), (x + 6, 86), (230, 230, 230), -1)  # small bright marks: cones, shoes

    def run(slack: float) -> int:
        finder = _finder(cmc=False, align_slack_px=slack)
        found = 0
        for k in range(6):
            img = _frame(world, (k % 2, 0))  # the view wobbles by a pixel, as a motion estimate can be off
            _disc_at(img, 150 + 25 * k, 250)
            found += sum(1 for c in finder.update(img, k * STEP, k * STEP / FPS, NO_BOXES) if c.y < 150)
        return found

    assert run(0) > 0
    assert run(2) == 0


def test_change_inside_player_boxes_does_not_crowd_a_disc_next_to_them() -> None:
    world = _texture()

    def run(with_box: bool) -> int:
        finder = _finder()
        found = 0
        for k in range(6):
            img = _frame(world, (0, 0))
            x = 300 + 8 * k  # a white-shirted player running; the disc flies just past their feet
            img[200:236, x : x + 14] = (235, 225, 200)
            box = np.array([[x - 2, 198, x + 16, 238]], dtype=np.float32) if with_box else NO_BOXES
            _disc_at(img, 260 + 25 * k, 246)
            found += len(finder.update(img, k * STEP, k * STEP / FPS, box))
        return found

    assert run(True) == 5
    assert run(False) < 5  # without the box, the moving shirt makes the disc look crowded


def test_a_reset_forgets_the_previous_frame() -> None:
    world = _texture()
    finder = _finder()
    img = _frame(world, (0, 0))
    finder.update(img, 0, 0.0, NO_BOXES)
    finder.reset()
    moved = _frame(world, (0, 0))
    _disc_at(moved, 300, 100)
    assert finder.update(moved, 2, 0.067, NO_BOXES) == []


def test_a_noisy_frame_gives_no_candidates() -> None:
    finder = _finder(max_candidates_per_frame=3, cmc=False)
    world = _texture()
    finder.update(_frame(world, (0, 0)), 0, 0.0, NO_BOXES)
    img = _frame(world, (0, 0))
    for x in range(40, 600, 60):
        _disc_at(img, x, 100)
    assert finder.update(img, 2, 0.067, NO_BOXES) == []
    assert finder.noisy_frames == 1


def test_the_field_polygon_limits_where_the_disc_is_looked_for() -> None:
    world = _texture()
    roi = np.array([[0, 180], [W, 180], [W, H], [0, H]], dtype=np.float32)  # bottom half only
    finder = DiscFinder(_section(), W, H, reference_height_px=H, typical_player_px=36, roi_px=roi)
    found = []
    for k in range(4):
        img = _frame(world, (0, 0))
        _disc_at(img, 100 + 25 * k, 90)  # top half
        _disc_at(img, 100 + 25 * k, 270)  # bottom half
        found += finder.update(img, k * STEP, k * STEP / FPS, NO_BOXES)
    assert found and all(c.y > 180 for c in found)


def test_looks_at_the_full_frame_unless_asked_to_shrink_it() -> None:
    assert DiscFinder(_section(), 3840, 2160, reference_height_px=2160, typical_player_px=96).scale == 1.0


def test_shrinks_large_frames_but_reports_source_pixels() -> None:
    finder = DiscFinder(
        _section(full_resolution=False), 3840, 2160, reference_height_px=2160, typical_player_px=96
    )
    assert finder.scale == pytest.approx(0.5)
    world = np.full((2160, 3840, 3), 40, dtype=np.uint8)
    found = []
    for k in range(3):
        img = world.copy()
        cv2.ellipse(img, (1000 + 60 * k, 800), (6, 4), 0, 0, 360, DISC, -1)
        found += finder.update(img, k * STEP, k * STEP / FPS, NO_BOXES)
    assert [round(c.x) for c in found] == pytest.approx([1060, 1120], abs=2)


# ----------------------------------------------------------------------------------------------- linking

PROCESS_FPS = 15.0


def _params(**kw: object) -> LinkParams:
    base: dict[str, object] = {
        "process_fps": PROCESS_FPS,
        "min_speed": 150.0,
        "max_speed": 2500.0,
        "gate": 24.0,
        "max_gap_sec": 0.25,
        "stitch_max_gap_sec": 0.6,
        "min_points": 5,
        "min_flight_sec": 0.3,
        "min_straightness": 0.9,
        "min_coverage": 0.5,
    }
    return LinkParams(**{**base, **kw})  # type: ignore[arg-type]


def _times(n: int) -> list[float]:
    return [round(k / PROCESS_FPS, 4) for k in range(n)]


def _line(
    times: list[float], x0: float, y0: float, vx: float, vy: float, skip: frozenset[int] = frozenset()
) -> list[DiscCandidate]:
    t0 = times[0]
    return [
        DiscCandidate(k, t, x0 + vx * (t - t0), y0 + vy * (t - t0), 20, 200)
        for k, t in enumerate(times)
        if k not in skip
    ]


def test_links_a_straight_flight_through_noise_and_fills_a_missed_frame() -> None:
    times = _times(40)
    rng = np.random.default_rng(7)
    noise = [
        DiscCandidate(k, t, *rng.uniform(0, 1920, 2), 10, 160) for k, t in enumerate(times) for _ in range(2)
    ]
    flight = _line(times[5:20], 300, 600, 600, -150, skip=frozenset({6}))
    flights = link_flights(noise + flight, times, _params())
    assert len(flights) == 1
    f = flights[0]
    assert f.first_t == pytest.approx(times[5]) and f.last_t == pytest.approx(times[19])
    assert len(f.points) == 15 and [p.interp for p in f.points].count(True) == 1
    gap = f.points[6]
    assert gap.interp and gap.x == pytest.approx(300 + 600 * (times[11] - times[5]))


def test_slow_movers_like_cars_on_a_far_road_are_not_flights() -> None:
    times = _times(60)
    assert link_flights(_line(times, 100, 200, 80, 0), times, _params()) == []


def test_crooked_paths_are_not_flights() -> None:
    times = _times(20)
    zigzag = [
        DiscCandidate(k, t, 400 + 20 * k, 300 + (15 if k % 2 else -15), 20, 200) for k, t in enumerate(times)
    ]
    assert link_flights(zigzag, times, _params(gate=60.0)) == []


def test_a_flight_hidden_behind_a_player_for_a_moment_is_one_flight() -> None:
    times = _times(40)
    hidden = frozenset(
        range(10, 15)
    )  # 0.33 s without a sighting: longer than max_gap_sec, within the stitch gap
    flights = link_flights(_line(times[2:30], 200, 500, 500, 0, skip=hidden), times, _params())
    assert len(flights) == 1
    assert sum(p.interp for p in flights[0].points) == len(hidden)


def test_nothing_is_linked_across_a_scene_cut() -> None:
    times = _times(30)
    cut = times[12]
    flights = link_flights(_line(times[2:22], 200, 500, 500, 0), times, _params(scene_cuts=(cut,)))
    assert all(f.last_t < cut or f.first_t >= cut for f in flights)


def test_a_burst_of_simultaneous_flights_is_dropped_as_camera_motion() -> None:
    times = _times(30)
    lines = [_line(times[5:20], 100 + 150 * n, 200 + 100 * n, 400, 30 * n) for n in range(5)]
    assert link_flights([c for line in lines for c in line], times, _params()) == []
    two = [c for line in lines[:2] for c in line]
    assert len(link_flights(two, times, _params())) == 2
    assert len(link_flights([c for line in lines for c in line], times, _params(max_concurrent=5))) == 5


def test_thrower_and_receiver_are_the_closest_tracks_at_each_end() -> None:
    times = _times(30)
    flights = link_flights(_line(times[5:20], 300, 500, 400, 0), times, _params())
    (f,) = flights
    start, end = f.points[0], f.points[-1]

    def standing(track_id: int, x: float, y: float) -> RawTrack:
        tr = RawTrack(track_id=track_id)
        for k, t in enumerate(times):
            tr.obs.append(Obs(i=k, t=t, box=np.array([x - 6, y - 30, x + 6, y + 6.0]), conf=0.8))
        return tr

    thrower, receiver, bystander = (
        standing(1, start.x - 8, start.y),
        standing(2, end.x + 5, end.y),
        standing(3, 900, 900),
    )
    assign_owners(flights, [bystander, thrower, receiver], _section(owner_window_sec=0.3))
    assert (f.thrower_track_id, f.receiver_track_id) == (1, 2)
    assign_owners(flights, [bystander], _section(owner_window_sec=0.3))
    assert (f.thrower_track_id, f.receiver_track_id) == (None, None)


def test_the_thrower_is_found_by_tracing_the_flight_back_to_the_release() -> None:
    times = _times(30)
    # First seen 0.4 s (160 px) after leaving the hand: too far for "closest to the first point".
    flights = link_flights(_line(times[10:25], 500, 400, 400, 0), times, _params())
    thrower = RawTrack(track_id=7)
    for k, t in enumerate(times):
        thrower.obs.append(Obs(i=k, t=t, box=np.array([326, 370, 338, 406.0]), conf=0.8))
    assign_owners(flights, [thrower], _section(owner_window_sec=0.5))
    assert flights[0].thrower_track_id == 7
    assign_owners(flights, [thrower], _section(owner_window_sec=0.1))
    assert flights[0].thrower_track_id is None


def test_document_is_normalized_and_rounded() -> None:
    times = _times(20)
    flights = link_flights(_line(times[2:12], 960, 540, 480, 0, skip=frozenset({5})), times, _params())
    doc = disc.to_document(flights, 42, {"min_rise": 20}, 1920, 1080)
    (f,) = doc["flights"]
    assert doc["candidates"] == 42 and doc["method"] == "motion"
    assert f["points"][0]["xy"] == [0.5, 0.5] and f["first_t"] == f["points"][0]["t"]
    assert f["speed"] == pytest.approx(480 / 1080, abs=0.01)
    assert f["estimate"] is True and sum(1 for p in f["points"] if p.get("interp")) == 1


# ---------------------------------------------------------------------------------------- whole pipeline


def _write_throw_video(path: Path, seconds: float = 3.0) -> tuple[Path, list[float]]:
    """Two players on a drifting drone shot; the left one throws to the right one from 0.8 s to 2.0 s."""
    world = _texture(seed=11)
    n = round(seconds * FPS)
    thrower, receiver = (150, 170), (470, 150)  # feet, world pixels
    release, catch = 0.8, 2.0
    with av.open(str(path), "w") as out:
        stream = out.add_stream("libx264", rate=Fraction(FPS))
        stream.width, stream.height, stream.pix_fmt = W, H, "yuv420p"
        stream.options = {"crf": "12", "preset": "ultrafast", "g": str(FPS)}
        for k in range(n):
            t = k / FPS
            cam = (round(30 * t), round(8 * t))  # the drone drifts 30 px/s right, 8 down
            img = world.copy()
            for fx, fy in (thrower, receiver):
                img[fy - 34 : fy - 17, fx - 6 : fx + 6] = (235, 225, 200)
                img[fy - 17 : fy, fx - 6 : fx + 6] = (150, 150, 150)
            if release <= t <= catch:
                f = (t - release) / (catch - release)
                hand = (thrower[0] + 12, thrower[1] - 24)
                goal = (receiver[0] - 12, receiver[1] - 24)
                _disc_at(img, hand[0] + (goal[0] - hand[0]) * f, hand[1] + (goal[1] - hand[1]) * f)
            frame = av.VideoFrame.from_ndarray(_frame(img, cam), format="rgb24")
            for packet in stream.encode(frame):
                out.mux(packet)
        for packet in stream.encode():
            out.mux(packet)
    return path, [release, catch]


def _write_marked_throw_video(path: Path, seconds: float = 3.0) -> Path:
    """The thrower releases the disc just above their head with a taller marker right in front of them, in
    the disc's way, and throws to a receiver far away. The disc is only seen after it clears the marker,
    and the marker's box is nearer to the path than the thrower's."""
    world = _texture(seed=11)
    n = round(seconds * FPS)
    thrower, marker, receiver = (150, 170), (168, 170), (470, 150)  # feet, world pixels
    release, catch = 0.8, 2.0
    with av.open(str(path), "w") as out:
        stream = out.add_stream("libx264", rate=Fraction(FPS))
        stream.width, stream.height, stream.pix_fmt = W, H, "yuv420p"
        stream.options = {"crf": "12", "preset": "ultrafast", "g": str(FPS)}
        for k in range(n):
            t = k / FPS
            cam = (round(30 * t), round(8 * t))
            img = world.copy()
            for fx, fy, top in ((*thrower, 34), (*marker, 38), (*receiver, 34)):
                img[fy - top : fy - 17, fx - 6 : fx + 6] = (235, 225, 200)
                img[fy - 17 : fy, fx - 6 : fx + 6] = (150, 150, 150)
            if release <= t <= catch:
                f = (t - release) / (catch - release)
                hand = (thrower[0], thrower[1] - 38)
                goal = (receiver[0] - 12, receiver[1] - 24)
                _disc_at(img, hand[0] + (goal[0] - hand[0]) * f, hand[1] + (goal[1] - hand[1]) * f)
            frame = av.VideoFrame.from_ndarray(_frame(img, cam), format="rgb24")
            for packet in stream.encode(frame):
                out.mux(packet)
        for packet in stream.encode():
            out.mux(packet)
    return path


@pytest.fixture
def disc_profile() -> FootageProfile:
    return load_profile("drone-night").with_overrides(
        {
            "footage.expected_player_px": [28, 40],
            "footage.reference_height_px": H,
            "tiling.target_player_px": 30,
            "tiling.overlap": 0.6,
            "tracker.process_fps": 15,
            "tracker.cmc": False,
            "postprocess.min_track_sec": 0.5,
            "teams.min_samples": 3,
            "disc.enabled": True,
        }
    )


def _spec(video: Path, profile: FootageProfile, tmp_path: Path) -> PipelineSpec:
    return PipelineSpec(
        job_id="trk_disc",
        source_path=str(video),
        profile=profile,
        detector="fake",
        models_dir=str(tmp_path / "models"),
    )


def test_pipeline_finds_the_throw_and_who_threw_and_caught_it(
    disc_profile: FootageProfile, tmp_path: Path
) -> None:
    path, (release, catch) = _write_throw_video(tmp_path / "throw.mp4")
    result = run_pipeline(_spec(path, disc_profile, tmp_path), tmp_path / "out")
    doc = read_document(result.written.result_path)
    validate("document", doc)
    assert len(doc["tracks"]) == 2
    left = min(doc["tracks"], key=lambda tr: _first_box(doc, tr["track_id"])[0])["track_id"]
    right = next(tr["track_id"] for tr in doc["tracks"] if tr["track_id"] != left)

    (flight,) = doc["disc"]["flights"]
    assert flight["first_t"] == pytest.approx(release, abs=0.25)
    assert flight["last_t"] == pytest.approx(catch, abs=0.25)
    assert (flight["thrower_track_id"], flight["receiver_track_id"]) == (left, right)
    assert doc["disc"]["params"]["enabled"] is True and doc["disc"]["params"]["work_scale"] == 1.0
    xs = [p["xy"][0] for p in flight["points"]]
    assert xs == sorted(xs)  # left to right

    still = tmp_path / "still.jpg"
    render_still(doc, path, (release + catch) / 2, still)
    assert still.stat().st_size > 0


def test_the_disc_is_not_looked_for_unless_enabled(disc_profile: FootageProfile, tmp_path: Path) -> None:
    path, _ = _write_throw_video(tmp_path / "throw.mp4", seconds=1.5)
    off = disc_profile.with_overrides({"disc.enabled": False})
    result = run_pipeline(_spec(path, off, tmp_path), tmp_path / "out")
    assert "disc" not in read_document(result.written.result_path)


def _first_box(doc: dict, track_id: int) -> list[float]:  # type: ignore[type-arg]
    return next(d["box"] for f in doc["frames"] for d in f["dets"] if d["track_id"] == track_id)


def test_profile_rejects_impossible_disc_ranges() -> None:
    with pytest.raises(ValueError, match="min_speed_px_s"):
        DiscSection(min_speed_px_s=3000, max_speed_px_s=2500)
    with pytest.raises(ValueError, match="min_area_px"):
        DiscSection(min_area_px=200, max_area_px=120)


def test_quality_report_counts_flights_and_owners() -> None:
    doc = json.loads((SCHEMA_FIXTURES / "valid" / "with-disc.json").read_text())
    report = disc_quality(doc)
    assert report == {
        "candidates": 7,
        "flights": 1,
        "flight_sec_total": 0.13,
        "median_flight_sec": 0.13,
        "interpolated_share": 0.333,
        "with_thrower": 1,
        "with_receiver": 0,
    }
    doc.pop("disc")
    assert disc_quality(doc) is None


def _marked_run(tmp_path: Path, profile: FootageProfile) -> dict:  # type: ignore[type-arg]
    path = _write_marked_throw_video(tmp_path / "marked.mp4")
    result = run_pipeline(_spec(path, profile, tmp_path), tmp_path / "out")
    doc = read_document(result.written.result_path)
    validate("document", doc)
    return doc


def test_the_release_search_names_the_thrower_not_the_marker_in_the_disc_s_way(
    disc_profile: FootageProfile, tmp_path: Path
) -> None:
    doc = _marked_run(tmp_path, disc_profile)
    by_x = sorted(doc["tracks"], key=lambda tr: _first_box(doc, tr["track_id"])[0])
    assert len(by_x) == 3
    thrower, marker, receiver = (tr["track_id"] for tr in by_x)
    (flight,) = doc["disc"]["flights"]
    assert flight["receiver_track_id"] == receiver
    assert flight["first_t"] > 0.8 + 0.05  # the disc is only seen once it is past the marker
    # Followed back through the pixels to the thrower's hand.
    assert flight["release"]["t"] == pytest.approx(0.8, abs=0.1)
    assert flight["release"]["t"] < flight["first_t"]
    assert flight["thrower_track_id"] == thrower
    ranked = [c["track_id"] for c in flight["thrower_candidates"]]
    assert ranked[0] == thrower and marker in ranked
    ps = [c["p"] for c in flight["thrower_candidates"]]
    assert ps == sorted(ps, reverse=True) and all(0 < p <= 1 for p in ps) and sum(ps) <= 1


def test_without_the_release_search_the_flight_starts_past_the_marker(
    disc_profile: FootageProfile, tmp_path: Path
) -> None:
    doc = _marked_run(tmp_path, disc_profile.with_overrides({"disc.release_search": False}))
    (flight,) = doc["disc"]["flights"]
    assert "release" not in flight
    assert flight["first_t"] > 0.8 + 0.05


# ----------------------------------------------------------------------------- following a flight back


def _walk(
    frames: list[tuple[float, list[tuple[float, float]]]], start: list[DiscPoint], **kw: float
) -> list[DiscPoint]:
    cands = [(t, [DiscCandidate(0, t, x, y, 20, 200) for x, y in xy]) for t, xy in frames]
    args: dict[str, float] = {
        "gate": 10.0,
        "max_sec": 0.8,
        "max_misses": 2,
        "min_cos": 0.8,
        "min_speed_ratio": 0.5,
    }
    return release.follow_back(start, cands, **{**args, **kw})  # type: ignore[arg-type]


def _flight_start(
    t0: float = 1.0, x0: float = 600.0, y0: float = 400.0, vx: float = 450.0, vy: float = -60.0
) -> list[DiscPoint]:
    return [
        DiscPoint(round(t0 + k / PROCESS_FPS, 4), x0 + vx * k / PROCESS_FPS, y0 + vy * k / PROCESS_FPS)
        for k in range(6)
    ]


def _before(start: list[DiscPoint], k: int) -> tuple[float, float, float]:
    """Time and position k frames before the start of a straight flight."""
    a, b = start[0], start[1]
    return round(a.t - k / PROCESS_FPS, 4), a.x - k * (b.x - a.x), a.y - k * (b.y - a.y)


def test_following_back_takes_the_blob_nearest_the_prediction_at_each_frame() -> None:
    start = _flight_start()
    frames = []
    for k in range(6, 0, -1):
        t, x, y = _before(start, k)
        frames.append((t, [(x + 4, y - 3), (x + 30, y + 20), (900.0, 100.0)]))  # one in the gate, two decoys
    back = _walk(sorted(frames), start)
    assert [p.t for p in back] == [_before(start, k)[0] for k in range(1, 7)]  # newest first
    assert back[0].x == pytest.approx(_before(start, 1)[1] + 4)
    assert all(not p.interp for p in back)
    # Only as far back as max_sec.
    assert len(_walk(sorted(frames), start, max_sec=0.15)) == 2


def test_following_back_ignores_blobs_outside_the_gate_or_going_the_wrong_way() -> None:
    start = _flight_start()
    t1, x1, y1 = _before(start, 1)
    assert _walk([(t1, [(x1 + 25, y1)])], start) == []  # too far from where the flight predicts
    # Within the gate but the step from it to the flight points backward (the disc would have to turn round).
    a = start[0]
    assert _walk([(t1, [(a.x + 3, a.y)])], start, gate=20.0) == []
    # And too slow: a blob that barely moved is a shoe, not the disc.
    assert _walk([(t1, [(a.x - 3, a.y)])], start, gate=20.0, min_cos=0.1) == []


def test_following_back_stops_after_two_missed_frames_in_a_row() -> None:
    start = _flight_start()

    def frame(k: int, hit: bool) -> tuple[float, list[tuple[float, float]]]:
        t, x, y = _before(start, k)
        return t, [(x, y)] if hit else []

    one_gap = _walk([frame(4, True), frame(3, True), frame(2, False), frame(1, True)], start)
    assert len(one_gap) == 3  # a single missed frame is stepped over, extrapolating from the last hit
    two_gaps = _walk([frame(4, True), frame(3, True), frame(2, False), frame(1, False)], start)
    assert two_gaps == []
    # Two misses end the walk even when blobs follow: only what was found before them counts.
    later = _walk([frame(5, True), frame(4, True), frame(3, False), frame(2, False), frame(1, True)], start)
    assert [p.t for p in later] == [_before(start, 1)[0]]
    assert (
        len(_walk([frame(4, True), frame(3, True), frame(2, False), frame(1, True)], start, max_misses=1))
        == 1
    )


def test_following_back_ignores_frames_at_or_after_the_start_and_needs_a_velocity() -> None:
    start = _flight_start()
    inside = (start[1].t, [(start[1].x, start[1].y)])
    assert _walk([inside], start) == []
    assert _walk([], [start[0]]) == []
    still = [DiscPoint(1.0 + k / PROCESS_FPS, 300.0, 300.0) for k in range(5)]
    assert _walk([(0.9, [(300.0, 300.0)])], still) == []


def _stand(track_id: int, box: tuple[float, float, float, float], times: list[float]) -> RawTrack:
    tr = RawTrack(track_id=track_id)
    for k, t in enumerate(times):
        tr.obs.append(Obs(i=k, t=t, box=np.array(box, dtype=np.float64), conf=0.9))
    return tr


def _flight(points: list[DiscPoint], flight_id: int = 1, **kw: object) -> Flight:
    return Flight(points, flight_id=flight_id, **kw)  # type: ignore[arg-type]


def test_thrower_candidates_rank_tracks_by_their_reach_from_the_release() -> None:
    times = _times(40)
    pts = [DiscPoint(times[10 + k], 600 + 30 * k, 400.0) for k in range(8)]
    # The marker stands under the first point; the thrower, in the open, 150 px back where the disc left.
    f = _flight(pts, release=DiscPoint(times[5], 450.0, 400.0))
    marker, thrower, far = (
        _stand(12, (590, 370, 606, 410), times),
        _stand(14, (442, 370, 458, 410), times),
        _stand(3, (1500, 100, 1516, 140), times),
    )
    assign_owners([f], [far, marker, thrower], _section())
    assert f.thrower_track_id == 14
    assert [tid for tid, _p in f.thrower_candidates] == [14]  # the marker is 3.5 box heights from the release
    # With the marker nearer the release too, both are offered, best first, as shares of one likelihood.
    marker_close = _stand(12, (470, 370, 486, 410), times)
    assign_owners([f], [marker_close, thrower], _section())
    ranked = f.thrower_candidates
    assert [tid for tid, _ in ranked] == [14, 12]
    assert ranked[0][1] > ranked[1][1] > 0 and sum(p for _, p in ranked) < 1  # the rest is "nobody"


def test_without_a_release_the_trace_back_rule_decides_and_nobody_near_means_no_thrower() -> None:
    times = _times(40)
    pts = [DiscPoint(times[10 + k], 600 + 30 * k, 400.0) for k in range(8)]
    marker = _stand(12, (590, 370, 606, 410), times)
    f = _flight(pts)
    assign_owners([f], [marker], _section())
    assert f.thrower_track_id == 12 and f.thrower_candidates[0][0] == 12
    # A release nobody stands near falls back to the trace as well, instead of leaving the flight unnamed.
    f2 = _flight(pts, release=DiscPoint(times[5], 100.0, 100.0))
    assign_owners([f2], [marker], _section())
    assert f2.thrower_track_id == 12
    assign_owners([f2], [_stand(9, (1500, 100, 1516, 140), times)], _section())
    assert f2.thrower_track_id is None and f2.thrower_candidates == []


def test_who_just_caught_the_disc_is_the_likely_next_thrower_if_it_was_a_moment_ago() -> None:
    times = _times(150)
    first = _flight([DiscPoint(times[10 + k], 200 + 30 * k, 400.0) for k in range(8)], flight_id=1)
    # Two players equally close to the second release, one of them the previous flight's receiver.
    rel = DiscPoint(times[70], 700.0, 400.0)
    second = _flight(
        [DiscPoint(times[75 + k], 760 + 30 * k, 400.0) for k in range(8)], flight_id=2, release=rel
    )
    walker = RawTrack(track_id=9)  # catches at the end of the first flight, then walks to the next release
    for k, t in enumerate(times):
        x = min(440 + 6 * k, 700)
        walker.obs.append(Obs(i=k, t=t, box=np.array([x, 360, x + 16, 400.0]), conf=0.9))
    other = _stand(5, (704, 360, 720, 400), times)
    assign_owners([first, second], [walker, other], _section())
    assert first.receiver_track_id == 9
    assert second.thrower_track_id == 9
    p9, p5 = dict(second.thrower_candidates)[9], dict(second.thrower_candidates)[5]
    assert p9 > p5 > 0
    # Too long ago, and it is a coin toss again.
    assign_owners([first, second], [walker, other], _section(owner_chain_max_sec=1.0))
    p9, p5 = dict(second.thrower_candidates)[9], dict(second.thrower_candidates)[5]
    assert p9 == pytest.approx(p5, rel=0.2)


def test_at_most_a_few_candidates_are_kept_and_unlikely_ones_dropped() -> None:
    times = _times(40)
    pts = [DiscPoint(times[10 + k], 600 + 30 * k, 400.0) for k in range(8)]
    f = _flight(pts, release=DiscPoint(times[5], 450.0, 400.0))
    crowd = [_stand(n, (440 + 5 * n, 370, 456 + 5 * n, 410), times) for n in range(1, 6)]
    assign_owners([f], crowd, _section(owner_max_candidates=3))
    assert len(f.thrower_candidates) == 3
    assign_owners([f], crowd, _section(owner_max_candidates=2))
    assert len(f.thrower_candidates) <= 2
    assert all(p >= disc.MIN_CANDIDATE_P for _, p in f.thrower_candidates)


def test_document_carries_candidates_and_the_release_only_when_there_are_any() -> None:
    times = _times(20)
    flights = link_flights(_line(times[2:12], 960, 540, 480, 0), times, _params())
    (f,) = flights
    plain = disc.to_document(flights, 1, {}, 1920, 1080)["flights"][0]
    assert "thrower_candidates" not in plain and "release" not in plain
    f.thrower_candidates = [(4, 0.61234), (7, 0.2)]
    f.thrower_track_id = 4
    f.release = DiscPoint(times[1], 480.0, 270.0)
    out = disc.to_document(flights, 1, {}, 1920, 1080)["flights"][0]
    assert out["thrower_candidates"] == [{"track_id": 4, "p": 0.612}, {"track_id": 7, "p": 0.2}]
    assert out["release"] == {"t": round(times[1], 3), "xy": [0.25, 0.25]}
    assert out["thrower_track_id"] == 4


# -------------------------------------------------------------------- the 15:05 throw on the real clip

REAL_1505 = Path(__file__).parent / "fixtures" / "disc" / "real-1505"


def _real_1505(release_search: bool, scene_cuts: tuple[float, ...] = ()) -> tuple[list[Flight], DiscFinder]:
    """The 10-26 practice's 15:05 throw, from the real 45 s test clip: its pixels (a crop of the throw
    pasted on a black 1080p frame, frames 144 to 222 of the clip) and the GPU run's player boxes, which
    include the red-shirt thrower (track 14), the marker next to them (track 12) and the catcher (track 9).
    Run through the same steps as the worker, the flight starts past the marker."""
    meta = json.loads((REAL_1505 / "boxes.json").read_text())
    w, h = meta["width"], meta["height"]
    boxes = {int(k): v for k, v in meta["boxes"].items()}
    profile = load_profile("drone-night").with_overrides(
        {"disc.enabled": True, "disc.release_search": release_search}
    )
    lo, hi = profile.player_px_at(h)
    finder = DiscFinder(profile.disc, w, h, profile.footage.reference_height_px, (lo * hi) ** 0.5)
    times: list[float] = []
    tracks: dict[int, RawTrack] = {}
    for fr in video.iter_frames(REAL_1505 / "clip.mp4", stride=2):
        here = boxes.get(fr.index, [])
        finder.update(
            fr.rgb, fr.index, fr.t, np.array([b[1:] for b in here], dtype=np.float32).reshape(-1, 4)
        )
        times.append(fr.t)
        for track_id, *box in here:
            tracks.setdefault(track_id, RawTrack(track_id=track_id)).obs.append(
                Obs(i=fr.index, t=fr.t, box=np.array(box), conf=0.9)
            )
    fps = 29.97 / 2
    flights = link_flights(finder.candidates, times, finder.link_params(fps))
    release.find_releases(flights, REAL_1505 / "clip.mp4", finder, times, fps, scene_cuts)
    assign_owners(flights, list(tracks.values()), finder.section)
    return flights, finder


def test_real_1505_throw_is_followed_back_to_the_thrower_not_the_marker() -> None:
    flights, _ = _real_1505(release_search=True)
    (f,) = flights
    assert f.first_t == pytest.approx(1.2, abs=0.1)  # 15:05.9 on the clip: past the marker
    assert f.release is not None and f.release.t == pytest.approx(0.667, abs=0.1)  # 15:05.4: in the hand
    assert f.release.x == pytest.approx(517, abs=15) and f.release.y == pytest.approx(408, abs=15)
    assert f.thrower_track_id == 14
    ranked = [tid for tid, _p in f.thrower_candidates]
    assert ranked[:2] == [14, 12]  # the marker is the runner-up the coach can pick instead
    assert f.thrower_candidates[0][1] < 0.8  # not sure enough to be shown as one name
    assert f.receiver_track_id == 9


def test_real_1505_throw_without_the_search_names_someone_else() -> None:
    (f,), _ = _real_1505(release_search=False)
    assert f.release is None
    assert f.thrower_track_id != 14 and 14 not in [tid for tid, _ in f.thrower_candidates]


def test_real_1505_throw_is_not_followed_back_across_a_scene_cut() -> None:
    # A cut between the release (0.67 s) and the first disc point (1.2 s) ends the look back at the cut.
    (f,), _ = _real_1505(release_search=True, scene_cuts=(0.9,))
    assert f.release is None or f.release.t >= 0.9


def test_release_smoothing_steadies_the_earliest_blob() -> None:
    from film_room_tracker.release import rts_smooth, smoothed_release

    rng = np.random.default_rng(4)
    errors_raw, errors_smooth = [], []
    for _ in range(200):
        # A disc leaving the hand at (500, 400), 600 px/s right and 150 px/s up, seen at 15 Hz with
        # blob centres a few pixels off.
        truth = [(500 + 600 * k / 15, 400 - 150 * k / 15) for k in range(12)]
        pts = [
            DiscPoint(t=k / 15, x=x + rng.normal(0, 3), y=y + rng.normal(0, 3))
            for k, (x, y) in enumerate(truth)
        ]
        back = list(reversed(pts[:5]))  # the walk back, newest first; its last point is the release
        rel = smoothed_release(back, pts[5:])
        errors_raw.append(np.hypot(pts[0].x - 500, pts[0].y - 400))
        errors_smooth.append(np.hypot(rel.x - 500, rel.y - 400))
        assert rel.t == pts[0].t
    assert np.mean(errors_smooth) < 0.85 * np.mean(errors_raw)
    # Too few points to smooth: unchanged.
    two = [DiscPoint(t=0, x=1, y=2), DiscPoint(t=0.1, x=3, y=4)]
    assert rts_smooth(two) == [(1, 2), (3, 4)]


def test_repeated_frames_do_not_hide_the_disc() -> None:
    # A stuttering screen capture: every picture appears three times. The finder skips the repeats and
    # compares each new picture with the last one that changed, so the disc is seen in every new picture.
    world = _texture()
    finder = _finder()
    found = []
    k = 0
    for step in range(6):
        img = _frame(world, (0, 0))
        _disc_at(img, 200 + 30 * step, 150)
        for _ in range(3):
            found.append((step, finder.update(img.copy(), k * STEP, k * STEP / FPS, NO_BOXES)))
            k += 1
    new_pictures = [c for (step, c) in found[3::3]]
    assert all(len(c) == 1 for c in new_pictures)
    assert finder.repeated_frames == 12


def test_throws_are_found_again_in_a_result_tracked_without_them(
    disc_profile: FootageProfile, tmp_path: Path
) -> None:
    from film_room_tracker.rethrow import add_throws

    path, (release, catch) = _write_throw_video(tmp_path / "throw.mp4")
    plain = disc_profile.with_overrides({"disc.enabled": False})
    run_pipeline(_spec(path, plain, tmp_path), tmp_path / "out")
    header = add_throws(tmp_path / "out", path, tmp_path / "again", profile_name=None, overrides={})
    assert header["tracks"] == json.loads((tmp_path / "out" / "header.json").read_text())["tracks"]
    (flight,) = header["disc"]["flights"]
    assert flight["first_t"] == pytest.approx(release, abs=0.25)
    assert flight["last_t"] == pytest.approx(catch, abs=0.25)
    assert flight["thrower_track_id"] != flight["receiver_track_id"]


def test_a_flight_that_moves_with_a_player_is_dropped():
    """The drone follows two runners; a white shoe streaks along with them. A real throw passes a player."""
    times = [k / 15 for k in range(10)]
    runner = RawTrack(track_id=9)
    standing = RawTrack(track_id=4)
    for k, t in enumerate(times):
        x = 800 - 240 * t  # the runner and the shoe move together in the image
        runner.obs.append(Obs(i=k, t=t, box=np.array([x - 15, 500, x + 15, 560.0]), conf=0.9))
        standing.obs.append(Obs(i=k, t=t, box=np.array([395, 500, 425, 560.0]), conf=0.9))
    shoe = disc.Flight([disc.DiscPoint(t, 800 - 240 * t + 25, 555) for t in times])
    throw = disc.Flight([disc.DiscPoint(t, 300 + 400 * t, 520) for t in times])  # past the standing player
    kept = disc.drop_riders([shoe, throw], [runner, standing], DiscSection(enabled=True))
    assert kept == [throw]
    assert throw.flight_id == 1
    off = DiscSection(enabled=True, rider_max_drift_box_h=0)
    assert len(disc.drop_riders([shoe, throw], [runner, standing], off)) == 2


def test_a_near_disc_streak_counts_beside_tall_players_only() -> None:
    """Near the drone the blurred disc is longer than the profile's limits; tall players nearby allow it."""
    world = _texture()

    def found_with(box_h: float, growth: float = 4.0) -> int:
        finder = _finder(max_size_growth=growth)
        box = np.array([[520, 200 - box_h / 2, 520 + box_h / 3, 200 + box_h / 2]], dtype=np.float32)
        finder.update(_frame(world, (0, 0)), 0, 0.0, box)
        img = _frame(world, (0, 0))
        cv2.ellipse(img, (300, 200), (20, 4), 0, 0, 360, DISC, -1)  # a 41 x 9 px streak
        return len(finder.update(img, 2, 2 / FPS, box))

    assert found_with(box_h=100) == 1  # players 2.8 times the typical height
    assert found_with(box_h=30) == 0  # far players: the profile's 32 px limit holds
    assert found_with(box_h=100, growth=1.0) == 0  # growth off


# ------------------------------------------------------------------- every frame, forward and inside


def test_every_frame_is_compared_with_the_one_a_fifteenth_of_a_second_before() -> None:
    # 30 frames a second of a disc moving 4 px a frame: next to the frame just before, it overlaps itself and
    # cancels out; against the one two frames before it stands clear, in every frame after the first two.
    world = _texture()
    finder = _finder()
    found = []
    for k in range(10):
        img = _frame(world, (100, 100))
        _disc_at(img, 100 + 4 * k, 180)
        found += finder.update(img, k, k / FPS, NO_BOXES)
    assert [c.i for c in found] == list(range(2, 10))
    assert [round(c.x) for c in found] == pytest.approx([100 + 4 * k for k in range(2, 10)], abs=2)


def test_frames_between_tracked_ones_get_both_neighbours_boxes() -> None:
    a = np.array([[0, 0, 10, 10]], dtype=np.float32)
    b = np.array([[5, 0, 15, 10]], dtype=np.float32)
    boxes = {10: a, 12: b, 14: np.zeros((0, 4), dtype=np.float32)}
    idx = sorted(boxes)
    assert disc.boxes_between(boxes, idx, 11).tolist() == [[0, 0, 10, 10], [5, 0, 15, 10]]
    assert disc.boxes_between(boxes, idx, 12).tolist() == [[5, 0, 15, 10]]
    assert disc.boxes_between(boxes, idx, 13).tolist() == [[5, 0, 15, 10]]
    assert disc.boxes_between(boxes, idx, 99).shape == (0, 4)


def _cands(points: list[tuple[float, float, float]]) -> list[tuple[float, list[DiscCandidate]]]:
    return [(t, [DiscCandidate(round(t * 30), t, x, y, 10, 200)]) for t, x, y in points]


def test_following_forward_walks_on_toward_the_catch() -> None:
    flight = [DiscPoint(k / 15, 100 + 20 * k, 200) for k in range(6)]  # 300 px a second, to the right
    after = _cands([(6 / 15, 220, 200), (7 / 15, 240, 201), (8 / 15, 400, 200)])  # the last is far off
    found = release.follow_forward(
        flight, after, gate=10, max_sec=1.0, max_misses=2, min_cos=0.8, min_speed_ratio=0.5
    )
    assert [(round(p.t, 3), round(p.x)) for p in found] == [(0.4, 220), (0.467, 240)]


def test_gaps_inside_a_flight_are_filled_near_its_path_only() -> None:
    flight = [DiscPoint(0.0, 100, 200), DiscPoint(0.2, 140, 200), DiscPoint(0.4, 180, 200)]
    frames = _cands([(0.1, 121, 201), (0.3, 175, 230)])  # one on the path, one 30 px off it
    found = release.fill_inside(flight, frames, gate=10, tol=0.01)
    assert [(p.t, p.x) for p in found] == [(0.1, 121)]


def _real_1505_every_frame() -> tuple[list[Flight], list[float]]:
    """The 15:05 throw looked for in every frame (30 a second), the GPU run's boxes from the frames around."""
    meta = json.loads((REAL_1505 / "boxes.json").read_text())
    w, h = meta["width"], meta["height"]
    boxes = {
        int(k): np.array([b[1:] for b in v], dtype=np.float32).reshape(-1, 4)
        for k, v in meta["boxes"].items()
    }
    profile = load_profile("drone-night").with_overrides({"disc.enabled": True})
    lo, hi = profile.player_px_at(h)
    finder = DiscFinder(profile.disc, w, h, profile.footage.reference_height_px, (lo * hi) ** 0.5)
    times = disc.scan_video(REAL_1505 / "clip.mp4", finder, 1, 0.0, None, boxes)
    tracks: dict[int, RawTrack] = {}
    for i, here in meta["boxes"].items():
        for track_id, *box in here:
            tracks.setdefault(track_id, RawTrack(track_id=track_id)).obs.append(
                Obs(i=int(i), t=int(i) / 29.97, box=np.array(box), conf=0.9)
            )
    flights = link_flights(finder.candidates, times, finder.link_params(29.97))
    release.find_releases(flights, REAL_1505 / "clip.mp4", finder, times, 29.97)
    assign_owners(
        flights, [tr for tr in tracks.values() if tr.obs.sort(key=lambda o: o.t) is None], finder.section
    )
    return flights, times


def test_real_1505_throw_at_every_frame_has_more_sightings_and_the_same_thrower() -> None:
    at_15, _ = _real_1505(release_search=True)
    every, _ = _real_1505_every_frame()
    (f,) = every
    assert len(f.observed) > len(at_15[0].observed)
    assert f.thrower_track_id == 14
