"""Find the painted sidelines, and the people who stay on the far side of one.

Daylight lights the sideline crowd as well as the players, and the two are the same size, so neither the
ground's brightness nor the boxes tell them apart (`field_filter.py`). The painted line between them does.

Twice a second the long, thin, bright lines of a frame are found and matched to the ones already known,
carried there by the recorded camera motion (`camera.py`), so a line keeps its identity while the drone
flies. A field also has goal lines and often another sport's lines, so a line only counts as a boundary when
the people say so over the whole time it was in view:

- the middle of the picture, where the drone is pointed, stays on one side of it: that side is the field;
- enough people stay on the field's side, so a line with the whole game behind it never counts;
- almost nobody crosses it, compared with how many stay outside. Players run over a goal line all the time;
- where it meets another such line, which a sideline and a goal line do and two sidelines do not, it is the
  one of the two with the better evidence. When that is not clear neither counts.

Everything is measured on a copy of the frame WORK_WIDTH wide.
"""

from __future__ import annotations

from collections.abc import Iterable
from dataclasses import dataclass

import cv2
import numpy as np

WORK_WIDTH = 960
SAMPLE_SEC = 0.5
# Paint is thinner than this many pixels, so an opening this wide removes it and leaves the grass.
MAX_PAINT_PX = 9
# Pieces shorter than this are grass texture; the pieces of one line lie within LINE_TOL_PX of it, reach at
# least MIN_LENGTH of the picture's width together and are painted for at least half of that.
MIN_PIECE_PX = 22
LINE_TOL_PX = 3.0
MIN_LENGTH = 0.2
MIN_PAINTED = 0.5
# A known line and one found in this frame are the same when they are this close and this parallel.
MATCH_TOL_PX = 6.0
MATCH_COS = 0.985
# A line hidden behind people or blurred is carried by the camera motion for up to this many samples.
MAX_MISSED = 8
# A person is judged by a line when they stand beside it, or past its end by this share of its length.
EXTEND = 0.15
# A line needs this many sightings (8 s) before it can be a boundary: over less, players waiting for the pull
# or bent over after a score have not yet run across the goal line they stand behind.
MIN_SIGHTINGS = 16
# The picture's middle is on the field's side in at least this share of the samples.
MIN_CENTER_SHARE = 0.8
# Crossing is standing this far beyond the line, in body heights, on both sides, at least twice each.
CROSS_HEIGHTS = 0.3
MAX_CROSS_SHARE = 0.25
# Of two lines that meet, one that leaves outside at most this share of the people the other does is no rival.
WEAKER_SHARE = 0.25
# Samples needed to say where a track stays. The shortest track the tracker keeps (1 s) has two.
MIN_SAMPLES = 2

Segment = tuple[np.ndarray, np.ndarray]


@dataclass
class _Line:
    ends: Segment
    missed: int = 0


def find_lines(rgb: np.ndarray) -> list[Segment]:
    """The long painted lines of a frame, longest first, each as its two ends. Paint has two edges, so one
    line may be found twice, side by side."""
    # White is bright in every channel; grass is not.
    grey = rgb.min(axis=2)
    paint = cv2.subtract(
        grey, cv2.morphologyEx(grey, cv2.MORPH_OPEN, np.ones((MAX_PAINT_PX, MAX_PAINT_PX), np.uint8))
    )
    paint = cv2.convertScaleAbs(cv2.GaussianBlur(paint, (3, 3), 0), alpha=3)
    found = cv2.createLineSegmentDetector().detect(paint)[0]
    if found is None:
        return []
    pieces = found.reshape(-1, 4).astype(np.float64)
    length = np.hypot(pieces[:, 2] - pieces[:, 0], pieces[:, 3] - pieces[:, 1])
    order = np.argsort(-length, kind="stable")
    pieces = pieces[order][length[order] >= MIN_PIECE_PX]
    a, b = pieces[:, :2], pieces[:, 2:]
    free = np.ones(len(pieces), dtype=bool)
    lines: list[Segment] = []
    for k in range(len(pieces)):
        if not free[k]:
            continue
        start, end = a[k], b[k]
        members = free
        # Refitted as pieces join, so the line reaches further than its first piece's angle would allow.
        for _ in range(3):
            members = free & (_offsets(a, start, end) < LINE_TOL_PX) & (_offsets(b, start, end) < LINE_TOL_PX)
            if not members.any():
                break
            points = np.vstack([a[members], b[members]])
            vx, vy, x0, y0 = cv2.fitLine(points.astype(np.float32), cv2.DIST_L2, 0, 0.01, 0.01).ravel()
            along, base = np.array([vx, vy], dtype=np.float64), np.array([x0, y0], dtype=np.float64)
            t = (points - base) @ along
            start, end = base + along * t.min(), base + along * t.max()
        free[k] = False
        free &= ~members
        reach = float(np.hypot(*(end - start)))
        if reach < MIN_LENGTH * rgb.shape[1]:
            continue
        along = (end - start) / reach
        painted = np.zeros(int(reach) + 2, dtype=bool)
        for p, q in zip((a[members] - start) @ along, (b[members] - start) @ along, strict=True):
            painted[max(0, int(min(p, q))) : int(max(p, q)) + 1] = True
        if painted.mean() >= MIN_PAINTED:
            lines.append((start, end))
    return sorted(lines, key=lambda s: -float(np.hypot(*(s[1] - s[0]))))


def _offsets(points: np.ndarray, start: np.ndarray, end: np.ndarray) -> np.ndarray:
    """How far each point is from the (endless) line through start and end."""
    d = end - start
    return np.abs((points - start) @ np.array([-d[1], d[0]])) / max(float(np.hypot(*d)), 1e-9)


def _apart(one: Segment, other: Segment) -> float:
    """How far two lines are from being the same one, in pixels; infinite when they are not parallel."""
    d, e = one[1] - one[0], other[1] - other[0]
    if abs(d @ e) < MATCH_COS * np.hypot(*d) * np.hypot(*e):
        return float("inf")
    return min(
        float(_offsets(np.array(one), *other).max()),
        float(_offsets(np.array(other), *one).max()),
    )


class LineRecorder:
    """Feeds frames in processing order, with each one's `cam` (`camera.py`), and keeps the lines in view."""

    def __init__(self, width: int, height: int) -> None:
        self.scale = WORK_WIDTH / width
        self.size = (WORK_WIDTH, max(1, round(height * self.scale)))
        # Frame index -> the lines in view then, by line number.
        self.samples: dict[int, dict[int, Segment]] = {}
        self.sightings: dict[int, int] = {}
        self._live: dict[int, _Line] = {}
        self._moved = np.eye(3)
        self._last_t: float | None = None

    def update(self, index: int, t: float, rgb: np.ndarray, cam: list[float] | None, detected: bool) -> None:
        """`detected`: people were looked for in this frame. Only such a frame can say who stands where."""
        if cam is None:
            self._live = {}
            self._moved = np.eye(3)
        else:
            self._moved = np.array([*cam, 1.0]).reshape(3, 3) @ self._moved
        if not detected or (self._last_t is not None and t - self._last_t < SAMPLE_SEC):
            return
        self._last_t = t
        self._carry()
        for found in find_lines(cv2.resize(rgb, self.size, interpolation=cv2.INTER_AREA)):
            self._place(found)
        self._live = {k: line for k, line in self._live.items() if line.missed <= MAX_MISSED}
        self.samples[index] = {k: line.ends for k, line in self._live.items()}

    def _carry(self) -> None:
        to_unit = np.diag([1 / self.size[0], 1 / self.size[1], 1.0])
        m = np.linalg.inv(to_unit) @ self._moved @ to_unit
        self._moved = np.eye(3)
        for line in self._live.values():
            ends = np.column_stack([np.array(line.ends), np.ones(2)]) @ m.T
            line.ends = (ends[0, :2] / ends[0, 2], ends[1, :2] / ends[1, 2])
            line.missed += 1

    def _place(self, found: Segment) -> None:
        number, line = min(self._live.items(), key=lambda kv: _apart(found, kv[1].ends), default=(None, None))
        if number is None or line is None or _apart(found, line.ends) >= MATCH_TOL_PX:
            number = len(self.sightings)
            self._live[number] = _Line(found)
            self.sightings[number] = 1
            return
        if line.missed == 0:
            return  # the other edge of a line already placed in this frame
        # Keep the direction, so the same side stays the same sign for as long as the line lives.
        same_way = (found[1] - found[0]) @ (line.ends[1] - line.ends[0]) > 0
        line.ends = found if same_way else (found[1], found[0])
        line.missed = 0
        self.sightings[number] += 1


def outside_shares(
    recorder: LineRecorder,
    boxes: Iterable[tuple[int, int, np.ndarray]],
    min_people_inside: int,
    min_share: float,
) -> dict[int, float]:
    """Track id -> the share of its judged samples it spent beyond a boundary line.

    `boxes` are (track id, frame index, xyxy in source pixels). A track no boundary line passes is left out.
    A track stays on a side when it is there in at least `min_share` of its samples.
    """
    by_frame: dict[int, list[tuple[int, np.ndarray, float]]] = {}
    for tid, index, box in boxes:
        if index in recorder.samples:
            feet = np.array([(box[0] + box[2]) / 2, box[3]]) * recorder.scale
            by_frame.setdefault(index, []).append(
                (tid, feet, max(float(box[3] - box[1]) * recorder.scale, 1.0))
            )
    middle = np.array(recorder.size) / 2
    center: dict[int, list[bool]] = {}
    # line -> track -> frame -> how far beyond the line, in body heights; the sign is the side.
    sides: dict[int, dict[int, dict[int, float]]] = {}
    for index, lines in recorder.samples.items():
        for number, (start, end) in lines.items():
            if recorder.sightings[number] < MIN_SIGHTINGS:
                continue
            reach = float(np.hypot(*(end - start)))
            along = (end - start) / reach
            across = np.array([-along[1], along[0]])
            center.setdefault(number, []).append(bool((middle - start) @ across > 0))
            for tid, feet, height in by_frame.get(index, []):
                if -EXTEND * reach <= (feet - start) @ along <= (1 + EXTEND) * reach:
                    seen = sides.setdefault(number, {}).setdefault(tid, {})
                    seen[index] = float((feet - start) @ across) / height

    boundaries = _boundaries(recorder, center, sides, min_people_inside, min_share)
    outside: dict[int, dict[int, bool]] = {}
    for number, field in boundaries.items():
        for tid, seen in sides[number].items():
            for index, depth in seen.items():
                judged = outside.setdefault(tid, {})
                judged[index] = judged.get(index, False) or field * depth < 0
    return {
        tid: float(np.mean(list(judged.values())))
        for tid, judged in outside.items()
        if len(judged) >= MIN_SAMPLES
    }


def _boundaries(
    recorder: LineRecorder,
    center: dict[int, list[bool]],
    sides: dict[int, dict[int, dict[int, float]]],
    min_people_inside: int,
    min_share: float,
) -> dict[int, int]:
    """The lines that bound the field -> the sign of the field's side."""
    field_side: dict[int, int] = {}
    stays_out: dict[int, set[int]] = {}
    crossed: dict[int, int] = {}
    for number, tracks in sides.items():
        positive = float(np.mean(center[number]))
        if max(positive, 1 - positive) < MIN_CENTER_SHARE:
            continue
        field = 1 if positive > 0.5 else -1
        depths = {t: field * np.array(list(s.values())) for t, s in tracks.items() if len(s) >= MIN_SAMPLES}
        out = {t for t, d in depths.items() if np.mean(d < 0) >= min_share}
        crosses = sum(
            bool(min(np.sum(d > CROSS_HEIGHTS), np.sum(d < -CROSS_HEIGHTS)) >= 2) for d in depths.values()
        )
        inside = sum(bool(np.mean(d > 0) >= min_share) for d in depths.values())
        if out and inside >= min_people_inside and crosses <= MAX_CROSS_SHARE * len(out):
            field_side[number], stays_out[number], crossed[number] = field, out, crosses

    def loses(one: int, other: int) -> bool:
        """`one` leaves far fewer people of its own outside than `other`, or is crossed too often for them."""
        own, others = len(stays_out[one] - stays_out[other]), len(stays_out[other] - stays_out[one])
        return own <= WEAKER_SHARE * others or crossed[one] > MAX_CROSS_SHARE * own

    # A sideline and a goal line meet at a corner of the field, two sidelines never do, so of two lines that
    # meet the one that loses is not the boundary. When neither does, both are let go: a goal line taken for a
    # sideline hides the players in the end zone.
    beaten = {
        one
        for one in field_side
        for other in field_side
        if _meet(recorder, one, other) and (loses(one, other) or not loses(other, one))
    }
    return {number: field for number, field in field_side.items() if number not in beaten}


def _meet(recorder: LineRecorder, one: int, other: int) -> bool:
    """Whether two lines reach each other, in most of the frames that show both."""
    both = [
        _reach(lines[one], lines[other]) for lines in recorder.samples.values() if {one, other} <= set(lines)
    ]
    return one != other and bool(both) and float(np.mean(both)) > 0.5


def _reach(one: Segment, other: Segment) -> bool:
    u, v = one[1] - one[0], other[1] - other[0]
    if abs(u @ v) >= MATCH_COS * np.hypot(*u) * np.hypot(*v):
        return False  # the two edges of one line
    s, t = np.linalg.solve(np.column_stack([u, -v]), other[0] - one[0])
    return bool(-EXTEND <= s <= 1 + EXTEND and -EXTEND <= t <= 1 + EXTEND)
