"""The line rule: people staying beyond a painted sideline, in drawn pictures of a field a drone pans over."""

from __future__ import annotations

import cv2
import numpy as np
import pytest

from film_room_tracker.field_filter import FieldParams, tag_off_field
from film_room_tracker.postprocess import Obs, RawTrack
from film_room_tracker.sidelines import LineRecorder, find_lines

PARAMS = FieldParams(
    min_ground_ratio=0.6,
    max_outside_share=0.8,
    min_reference_tracks=5,
    min_judged_obs=8,
    ground=False,
    line=True,
)
WIDTH, HEIGHT, FPS, SECONDS = 960, 540, 5, 12
FRAMES = FPS * SECONDS
PAN = 2.0  # pixels a frame
# Lines in field pixels: a sideline on the left, a goal line across.
SIDELINE = ((160, 540), (320, 0))
GOAL_LINE = ((-200, 200), (1300, 215))

Walk = list[tuple[float, float]]  # where a person's feet are in each frame, in field pixels


def grass(lines: tuple[object, ...] = (SIDELINE, GOAL_LINE)) -> np.ndarray:
    """The field from above the first frame's left edge to beyond the last one's right edge."""
    rng = np.random.default_rng(7)
    field = np.full((HEIGHT, WIDTH + 400, 3), (90, 115, 60), dtype=np.int16)
    field += rng.integers(-12, 13, size=(HEIGHT, WIDTH + 400, 1), dtype=np.int16)
    img = field.astype(np.uint8).copy()
    for start, end in lines:  # type: ignore[misc]
        cv2.line(img, start, end, (235, 235, 235), 3, cv2.LINE_AA)
    return img


def record(field: np.ndarray) -> LineRecorder:
    recorder = LineRecorder(WIDTH, HEIGHT)
    for k in range(FRAMES):
        x = round(k * PAN)
        cam = None if k == 0 else [1.0, 0.0, -PAN / WIDTH, 0.0, 1.0, 0.0, 0.0, 0.0]
        recorder.update(k, k / FPS, field[:, x : x + WIDTH], cam, True)
    return recorder


def person(tid: int, walk: Walk) -> RawTrack:
    tr = RawTrack(track_id=tid)
    for k, (x, y) in enumerate(walk):
        box = np.array([x - k * PAN - 10, y - 50, x - k * PAN + 10, y], dtype=np.float32)
        tr.obs.append(Obs(i=k, t=k / FPS, box=box, conf=0.9))
    return tr


def still(x: float, y: float) -> Walk:
    return [(x, y)] * FRAMES


def across_the_goal_line(x: float) -> Walk:
    return [(x, 120 + 300 * k / FRAMES) for k in range(FRAMES)]


def game() -> list[RawTrack]:
    """Tracks 1 to 6 play, running over the goal line; 7 stays in the end zone."""
    return [person(t, across_the_goal_line(350 + 70 * t)) for t in range(1, 7)] + [person(7, still(700, 150))]


def tags(tracks: list[RawTrack], recorder: LineRecorder) -> dict[int, str]:
    tag_off_field(tracks, PARAMS, recorder)
    return {t.track_id: t.off_field.reason for t in tracks if t.off_field is not None}


@pytest.fixture(scope="module")
def recorder() -> LineRecorder:
    return record(grass())


def test_both_painted_lines_are_found_and_plain_grass_has_none() -> None:
    found = find_lines(grass()[:, :WIDTH])
    angles = {round(float(np.degrees(np.arctan2(*(b - a)[::-1])) % 180) / 10) * 10 for a, b in found}
    assert angles == {0, 110}
    assert find_lines(grass(lines=())[:, :WIDTH]) == []


def test_people_beyond_the_sideline_are_tagged_and_the_end_zone_is_not(recorder: LineRecorder) -> None:
    bench = [person(8, still(180, 300)), person(9, still(210, 200))]
    tracks = [*game(), *bench]
    assert tags(tracks, recorder) == {8: "line", 9: "line"}
    assert bench[0].off_field is not None and bench[0].off_field.outside_share == 1.0
    assert len(bench[0].obs) == FRAMES


def test_before_anyone_crosses_the_goal_line_nobody_is_tagged_for_standing_behind_it(
    recorder: LineRecorder,
) -> None:
    waiting = [person(t, still(400 + 60 * t, 150)) for t in range(1, 5)]
    playing = [person(t, still(100 + 80 * t, 400)) for t in range(5, 11)]
    bench = [person(t, still(40 + 9 * t, 330)) for t in range(11, 15)]
    # The goal line leaves as many people outside as the sideline does, so it is not clear which one it is.
    assert tags([*waiting, *playing, *bench], recorder) == {}
    assert tags([*waiting[:1], *playing, *bench], recorder) == dict.fromkeys(range(11, 15), "line")


def test_a_player_who_steps_over_the_sideline_for_a_moment_stays(recorder: LineRecorder) -> None:
    out_and_back = [(200.0, 300.0) if 20 <= k < 35 else (420.0, 300.0) for k in range(FRAMES)]
    assert tags([*game(), person(8, out_and_back)], recorder) == {}


def test_without_enough_people_on_the_field_nobody_is_tagged(recorder: LineRecorder) -> None:
    everyone_outside = [person(t, still(170 + 5 * t, 150 + 20 * t)) for t in range(1, 9)]
    assert tags([*everyone_outside, *game()[:4]], recorder) == {}


def test_a_field_without_painted_sidelines_tags_nobody() -> None:
    assert tags([*game(), person(8, still(180, 300))], record(grass(lines=()))) == {}


def test_a_line_is_forgotten_when_the_camera_motion_is_lost() -> None:
    recorder = LineRecorder(WIDTH, HEIGHT)
    view = grass()[:, :WIDTH]
    for k in range(3):
        recorder.update(k, k * 1.0, view, None if k == 2 else [1, 0, 0, 0, 1, 0, 0, 0], True)
    assert set(recorder.samples[0]) == set(recorder.samples[1])
    assert not set(recorder.samples[1]) & set(recorder.samples[2])
