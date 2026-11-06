import json
from fractions import Fraction
from pathlib import Path

import av
import cv2
import numpy as np
import pytest

from film_room_tracker import disc
from film_room_tracker.disc import DiscCandidate, DiscFinder, LinkParams, assign_owners, link_flights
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


def test_shrinks_large_frames_but_reports_source_pixels() -> None:
    finder = DiscFinder(_section(), 3840, 2160, reference_height_px=2160, typical_player_px=96)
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
    assign_owners(flights, [bystander, thrower, receiver], max_dist_box_h=0.75, window_sec=0.3)
    assert (f.thrower_track_id, f.receiver_track_id) == (1, 2)
    assign_owners(flights, [bystander], max_dist_box_h=0.75, window_sec=0.3)
    assert (f.thrower_track_id, f.receiver_track_id) == (None, None)


def test_the_thrower_is_found_by_tracing_the_flight_back_to_the_release() -> None:
    times = _times(30)
    # First seen 0.4 s (160 px) after leaving the hand: too far for "closest to the first point".
    flights = link_flights(_line(times[10:25], 500, 400, 400, 0), times, _params())
    thrower = RawTrack(track_id=7)
    for k, t in enumerate(times):
        thrower.obs.append(Obs(i=k, t=t, box=np.array([326, 370, 338, 406.0]), conf=0.8))
    assign_owners(flights, [thrower], max_dist_box_h=0.75, window_sec=0.5)
    assert flights[0].thrower_track_id == 7
    assign_owners(flights, [thrower], max_dist_box_h=0.75, window_sec=0.1)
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
