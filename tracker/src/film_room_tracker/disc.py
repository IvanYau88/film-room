"""Experimental disc tracking: the disc in flight, found from motion and linked into flights.

Off by default (`--set disc.enabled=true`). Why motion and not a detector: in night drone footage a
flying disc is a short white blur of about 10 to 60 pixels, which looks nothing like the close-up
frisbees a COCO detector learned, but it is the only small, bright thing on the field that moves fast
in a straight line. The tracker README ("Disc tracking") has what was measured and the known weaknesses.

Per processed frame (`DiscFinder.update`):
1. Estimate the camera's motion since the previous processed frame (sparse optical flow and a partial
   affine fit, the same idea as BoT-SORT's camera-motion compensation) and warp the previous frame onto
   this one.
2. Newly bright pixels rose by `min_rise` grey levels over the brightest pixel within `align_slack_px`
   in the previous frame, and are at least `min_luma` bright. A disc that moved since the previous
   frame shows up as one compact blob where it is now, while things that stay put (lines, lights, a
   standing white shirt) cancel out, even when the motion estimate is a pixel or two off.
3. A blob is a candidate when it is disc-sized and bright, sits outside every player box (white shoes
   and shirts move too), is not in a cluster of other change, and is inside the field polygon when the
   job has one.

After the run (`link_flights`): candidates are chained frame to frame with a constant-velocity gate,
chains broken by a short occlusion are joined, and chains that are too short, slow, fast, sparse or
crooked are dropped. Gaps inside a flight are filled in and marked.

Then `release.py` follows each flight back through the pixels to where the disc left the hand (the finder
only sees the disc after it clears the players), and `assign_owners` names the player tracks at each end of a
flight as its thrower and receiver, as estimates, with a ranked list of thrower candidates.
"""

from __future__ import annotations

import bisect
import itertools
import math
import os
from collections import defaultdict, deque
from collections.abc import Iterable, Iterator
from concurrent.futures import Future, ThreadPoolExecutor
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any

import cv2
import numpy as np

from film_room_tracker import video
from film_room_tracker.postprocess import RawTrack
from film_room_tracker.profiles import DiscSection

METHOD = "motion"
VERSION = 1
# Frames are shrunk (never enlarged) so a typical player is at most this tall while looking for the disc;
# at 1080p with 25 to 75 px players nothing is shrunk.
WORK_PLAYER_PX = 48.0
# Camera motion is estimated on a copy at most this wide.
CMC_MAX_SIDE = 960
# A thrower candidate with less than this share of the likelihood is not worth showing the coach.
MIN_CANDIDATE_P = 0.02
# Frames looked at side by side (`find_all`). OpenCV spreads each one over the cores as well, so more
# workers than half the logical cores gain almost nothing. At most 8, as each holds some 150 MB at 4K.
WORKERS = min(8, max(1, (os.cpu_count() or 2) // 2))
# Points a chain needs before its prediction is trusted enough to claim candidates for itself.
CONFIRMED = 3


@dataclass(frozen=True)
class DiscCandidate:
    i: int  # source frame index
    t: float
    x: float  # centre, source pixels
    y: float
    area: float  # source pixels
    luma: float
    camera_shift: float = 0.0  # how far the view moved since the previous processed frame, source pixels
    source: str = "motion"  # "motion" (this file) or "net" (`disc_net.py`)


@dataclass
class DiscPoint:
    t: float
    x: float  # source pixels
    y: float
    interp: bool = False


@dataclass
class Flight:
    points: list[DiscPoint]
    flight_id: int = 0
    thrower_track_id: int | None = None
    receiver_track_id: int | None = None
    # Where the disc left the hand as far as the pixels before the flight show (`release.py`), if they do.
    # The flight's own points stay what the finder saw.
    release: DiscPoint | None = None
    # Tracks that may have thrown it, best first, with their share of the likelihood.
    thrower_candidates: list[tuple[int, float]] = field(default_factory=list)

    @property
    def first_t(self) -> float:
        return self.points[0].t

    @property
    def last_t(self) -> float:
        return self.points[-1].t

    @property
    def observed(self) -> list[DiscPoint]:
        return [p for p in self.points if not p.interp]


@dataclass(frozen=True)
class LinkParams:
    """Linking settings in source pixels (already scaled from the profile)."""

    process_fps: float
    min_speed: float
    max_speed: float
    gate: float
    max_gap_sec: float
    stitch_max_gap_sec: float
    min_points: int
    min_flight_sec: float
    min_straightness: float
    min_coverage: float
    max_concurrent: int = 3
    min_flight_area: float = 0.0  # median blob area of a flight, source pixels
    moving_shift: float = float("inf")  # camera shift (px per processed frame) that counts as moving
    moving_min_luma: float = 0.0
    moving_min_area: float = 0.0
    scene_cuts: tuple[float, ...] = ()


def _grid_features(grey: np.ndarray, cells: int = 4, per_cell: int = 60) -> np.ndarray | None:
    """Corners spread over a cells x cells grid, as goodFeaturesToTrack points (N x 1 x 2 float32)."""
    h, w = grey.shape
    found = []
    for gy in range(cells):
        for gx in range(cells):
            x0, x1 = w * gx // cells, w * (gx + 1) // cells
            y0, y1 = h * gy // cells, h * (gy + 1) // cells
            pts = cv2.goodFeaturesToTrack(
                grey[y0:y1, x0:x1], maxCorners=per_cell, qualityLevel=0.01, minDistance=7, blockSize=3
            )
            if pts is not None:
                found.append(pts + np.array([x0, y0], dtype=np.float32))
    return np.concatenate(found) if found else None


def estimate_motion(prev: np.ndarray, cur: np.ndarray) -> np.ndarray | None:
    """2x3 affine that maps `prev` onto `cur` (greyscale, same size), or None when it cannot be found."""
    f = min(1.0, CMC_MAX_SIDE / max(prev.shape))
    if f < 1.0:
        p = cv2.resize(prev, None, fx=f, fy=f, interpolation=cv2.INTER_AREA)
        c = cv2.resize(cur, None, fx=f, fy=f, interpolation=cv2.INTER_AREA)
    else:
        p, c = prev, cur
    # Local contrast equalization, and corners picked per grid cell: corner quality is relative to the
    # strongest corner, and at night that is always a light, which would leave the field without points.
    clahe = cv2.createCLAHE(clipLimit=3.0, tileGridSize=(8, 8))
    p, c = clahe.apply(p), clahe.apply(c)
    pts = _grid_features(p)
    if pts is None or len(pts) < 8:
        return None
    nxt, status, _err = cv2.calcOpticalFlowPyrLK(p, c, pts, None, winSize=(21, 21), maxLevel=3)
    good = status.ravel() == 1
    if good.sum() < 8:
        return None
    m, _inliers = cv2.estimateAffinePartial2D(
        pts[good], nxt[good], method=cv2.RANSAC, ransacReprojThreshold=1.0, maxIters=2000, confidence=0.99
    )
    if m is None:
        return None
    m = m.astype(np.float32)
    m[:, 2] /= f
    return m


# A frame repeats the one before (a stuttering screen capture repeats most frames) when hardly any pixel
# changed: a re-encoded duplicate differs by a few grey levels everywhere, while a moving disc, a player
# or the drone's motion changes some pixels a lot even when the rest of the picture is still.
# On the 10-26 capture repeats had 0 such pixels and new frames thousands (11-9: never under 2,000).
REPEAT_STRONG_DIFF = 25
REPEAT_MAX_STRONG_PIXELS = 2


def _repeats(prev: np.ndarray, cur: np.ndarray) -> bool:
    if prev.shape != cur.shape:
        return False
    strong = int(np.count_nonzero(cv2.absdiff(prev, cur) > REPEAT_STRONG_DIFF))
    return strong <= REPEAT_MAX_STRONG_PIXELS


def _grow(xyxy: np.ndarray, margin: float) -> np.ndarray:
    """Boxes grown on every side by `margin` times their height (detector boxes often clip feet and hands)."""
    if len(xyxy) == 0 or margin <= 0:
        return xyxy
    pad = (xyxy[:, 3] - xyxy[:, 1])[:, None] * margin
    return xyxy + np.hstack([-pad, -pad, pad, pad])


def _in_boxes(x: float, y: float, xyxy: np.ndarray) -> bool:
    if len(xyxy) == 0:
        return False
    b = np.asarray(xyxy)
    return bool(np.any((b[:, 0] <= x) & (x <= b[:, 2]) & (b[:, 1] <= y) & (y <= b[:, 3])))


# What `DiscFinder._compare` takes: i, t, grey, player boxes, grown boxes, earlier grey, its grown boxes.
_Pair = tuple[int, float, np.ndarray, np.ndarray, np.ndarray, np.ndarray, np.ndarray]


class DiscFinder:
    """Finds disc candidates frame by frame. Feed it every processed frame in order; reset it at a cut."""

    def __init__(
        self,
        section: DiscSection,
        width: int,
        height: int,
        reference_height_px: int,
        typical_player_px: float,
        roi_px: np.ndarray | None = None,
    ) -> None:
        self.section = section
        self.width, self.height = width, height
        self.reference_height_px, self.typical_player_px = reference_height_px, typical_player_px
        self.k = height / reference_height_px  # profile pixels -> source pixels
        # Source -> work pixels: the full frame unless the profile asks for the old shrink to 48 px players.
        self.scale = (
            1.0 if section.full_resolution else min(1.0, WORK_PLAYER_PX / max(typical_player_px, 1e-6))
        )
        self.work_size = (max(1, round(width * self.scale)), max(1, round(height * self.scale)))
        px = self.k * self.scale  # profile pixels -> work pixels
        self._min_area = section.min_area_px * px * px
        self._max_area = section.max_area_px * px * px
        self._max_side = section.max_side_px * px
        self._iso_r = max(1, round(section.isolation_radius_px * px))
        self._iso_max = section.isolation_max_px * px * px
        near = 2 * max(0, round(section.align_slack_px * px)) + 1
        self._near = cv2.getStructuringElement(cv2.MORPH_RECT, (near, near)) if near > 1 else None
        self._roi_mask: np.ndarray | None = None
        if section.use_roi and roi_px is not None and len(roi_px) >= 3:
            mask = np.zeros((self.work_size[1], self.work_size[0]), dtype=np.uint8)
            cv2.fillPoly(mask, [np.round(np.asarray(roi_px) * self.scale).astype(np.int32)], 1)
            self._roi_mask = mask
        # Recent frames (t, grey, grown boxes), newest last: each frame is compared with the one about
        # `compare_sec` before it, and checked for being a repeat of the one just before.
        self._history: list[tuple[float, np.ndarray, np.ndarray]] = []
        self._contrast_k = max(3, round(31 * px) | 1)
        self.candidates: list[DiscCandidate] = []
        self.noisy_frames = 0
        self.repeated_frames = 0

    def release_finder(self) -> DiscFinder:
        """A finder for the look back from a flight's start toward the release (`release.py`).

        Same sizes, lower thresholds, no player-box mask or isolation test (the disc is at its hand or just
        past a body there), and no field polygon.
        """
        s = self.section
        relaxed = s.model_copy(
            update={
                "min_rise": s.release_min_rise,
                "min_luma": s.release_min_luma,
                "min_blob_luma": s.release_min_luma,
                "min_area_px": s.release_min_area_px,
                "max_area_px": s.release_max_area_px,
                "isolation_max_px": 1e9,
                "max_candidates_per_frame": 200,
                "use_roi": False,
            }
        )
        return DiscFinder(relaxed, self.width, self.height, self.reference_height_px, self.typical_player_px)

    def reset(self) -> None:
        """Forget the previous frames (a scene cut: comparing across it is meaningless)."""
        self._history = []

    def _reference(self, t: float) -> tuple[float, np.ndarray, np.ndarray] | None:
        """The frame to compare the frame at t with: the newest one at least `compare_sec` earlier (less a
        quarter of a typical frame step, so rounding in frame times never skips the right one)."""
        lag = self.section.compare_sec
        for entry in reversed(self._history):
            if t - entry[0] >= lag * 0.75:
                return entry
        return None

    def _grey(self, rgb: np.ndarray) -> np.ndarray:
        grey = cv2.cvtColor(rgb, cv2.COLOR_RGB2GRAY)
        if self.scale < 1.0:
            grey = cv2.resize(grey, self.work_size, interpolation=cv2.INTER_AREA)
        return grey

    def update(self, rgb: np.ndarray, i: int, t: float, player_xyxy: np.ndarray) -> list[DiscCandidate]:
        """Candidates in this frame (also kept in `self.candidates`). Player boxes are xyxy source pixels."""
        pair = self._take(rgb, i, t, player_xyxy)
        return self._keep(self._compare(*pair)) if pair else []

    def _take(self, rgb: np.ndarray, i: int, t: float, player_xyxy: np.ndarray) -> _Pair | None:
        """The part of `update` that needs the frames in order: what to compare this one with, if anything."""
        s = self.section
        grey = self._grey(rgb)
        boxes = _grow(np.asarray(player_xyxy, dtype=np.float32).reshape(-1, 4), s.box_margin)
        if self._history and _repeats(self._history[-1][1], grey):
            # A repeated frame (a stuttering screen capture repeats most frames): nothing in it is newly
            # bright, so the disc would vanish. Keep comparing with the last frame that changed.
            self.repeated_frames += 1
            return None
        ref = self._reference(t)
        self._history.append((t, grey, boxes))
        # Keep what the next frames may still compare with.
        keep_from = t - 2 * self.section.compare_sec
        while len(self._history) > 2 and self._history[1][0] <= keep_from:
            self._history.pop(0)
        if ref is None:
            return None
        return i, t, grey, np.asarray(player_xyxy, dtype=np.float32).reshape(-1, 4), boxes, ref[1], ref[2]

    def _keep(self, found: list[DiscCandidate] | None) -> list[DiscCandidate]:
        """Count a frame `_compare` gave up on, or keep its candidates."""
        if found is None:
            self.noisy_frames += 1
            return []
        self.candidates.extend(found)
        return found

    def _compare(
        self,
        i: int,
        t: float,
        grey: np.ndarray,
        raw: np.ndarray,
        boxes: np.ndarray,
        prev: np.ndarray,
        prev_boxes: np.ndarray,
    ) -> list[DiscCandidate] | None:
        """Candidates in a frame against an earlier one, or None when it is too noisy to use. Changes nothing
        on the finder or in the arrays, because `find_all` runs it for several frames at once."""
        s = self.section
        w, h = self.work_size
        valid: np.ndarray | None = None
        shift = 0.0
        if s.cmc:
            m = estimate_motion(prev, grey)
            if m is not None:
                shift = float(math.hypot(m[0, 2], m[1, 2])) / self.scale
                prev = cv2.warpAffine(prev, m, (w, h), flags=cv2.INTER_LINEAR, borderValue=0)
                ones = np.ones((h, w), dtype=np.uint8)
                valid = cv2.warpAffine(ones, m, (w, h), flags=cv2.INTER_NEAREST, borderValue=0)
        # Compare with the brightest pixel nearby in the previous frame, not the same pixel: the motion
        # estimate is never exact, and a pixel or two of misalignment would make every bright edge
        # (lines, shirts, lights, grass near the drone) look newly bright. A flying disc moves much more
        # than that between processed frames.
        prev_near = cv2.dilate(prev, self._near) if self._near is not None else prev
        rise = cv2.subtract(grey, prev_near)
        # Whole-number limits and views, not copies, below: the same answer for grey levels, without turning
        # two million pixels into floats and back for every test.
        fresh = (rise >= math.ceil(s.min_rise)) & (grey >= math.ceil(s.min_luma))
        if s.min_contrast > 0:
            # Brighter than the ground around it, not just bright: sunlit grass is bright everywhere.
            ground = cv2.blur(grey, (self._contrast_k, self._contrast_k))
            fresh &= cv2.subtract(grey, ground) >= math.ceil(s.min_contrast)
        changed = cv2.absdiff(grey, prev) >= math.ceil(s.min_rise)
        if valid is not None:
            fresh &= valid.view(bool)
            changed &= valid.view(bool)
        if self._roi_mask is not None:
            fresh &= self._roi_mask.view(bool)

        n, labels, stats, centroids = cv2.connectedComponentsWithStats(fresh.view(np.uint8), connectivity=8)
        if n <= 1:
            return []
        area = stats[1:, cv2.CC_STAT_AREA]
        side = np.maximum(stats[1:, cv2.CC_STAT_WIDTH], stats[1:, cv2.CC_STAT_HEIGHT])
        # Near the drone the disc (and its motion blur) is bigger than the profile's sizes allow: they
        # are set for its typical player. Grow the upper limits with the height of the players at the
        # blob's row, so a near disc counts without letting bigger blobs through on far players.
        rows = (raw[:, 1] + raw[:, 3]) / 2 * self.scale
        grow = np.clip((raw[:, 3] - raw[:, 1]) / max(self.typical_player_px, 1e-6), 1.0, s.max_size_growth)

        def growth(y: float) -> float:
            return float(grow[np.argmin(np.abs(rows - y))]) if s.max_size_growth > 1 and len(grow) else 1.0

        most = float(grow.max()) if s.max_size_growth > 1 and len(grow) else 1.0
        big, long = self._max_area * most * most, self._max_side * most
        sized = (area >= self._min_area) & (area <= big) & (side <= long)
        keep = np.nonzero(sized)[0] + 1
        if len(keep) == 0:
            return []
        if len(keep) > 10 * s.max_candidates_per_frame:  # hopeless; skip the per-blob checks
            return None
        # Change inside player boxes (where players are now and where they were) is explained by the
        # players; only unexplained change counts against a blob, so a disc just leaving a thrower's hand
        # or arriving at a receiver is not called crowded.
        changed_u8 = changed.view(np.uint8)
        for bx1, by1, bx2, by2 in np.concatenate([boxes, prev_boxes]) * self.scale:
            changed_u8[max(0, int(by1)) : max(0, int(by2) + 1), max(0, int(bx1)) : max(0, int(bx2) + 1)] = 0
        integral = cv2.integral(changed_u8)
        r = self._iso_r
        found: list[DiscCandidate] = []
        for label in keep:
            x, y, bw, bh, a = (int(v) for v in stats[label])
            g = growth(y + bh / 2)
            if a > self._max_area * g * g or max(bw, bh) > self._max_side * g:
                continue
            sub = labels[y : y + bh, x : x + bw] == label
            luma = float(grey[y : y + bh, x : x + bw][sub].mean())
            if luma < s.min_blob_luma:
                continue
            x0, y0, x1, y1 = max(0, x - r), max(0, y - r), min(w, x + bw + r), min(h, y + bh + r)
            around = int(integral[y1, x1] - integral[y0, x1] - integral[y1, x0] + integral[y0, x0])
            if around - 2 * a > self._iso_max * g * g:
                continue
            cx, cy = (float(v) / self.scale for v in centroids[label])
            if _in_boxes(cx, cy, boxes):
                continue
            found.append(DiscCandidate(i, t, cx, cy, a / (self.scale * self.scale), luma, shift))
            if len(found) > s.max_candidates_per_frame:  # noise; the blobs left cannot change that
                return None
        return found

    def link_params(self, process_fps: float, scene_cuts: tuple[float, ...] = ()) -> LinkParams:
        s = self.section
        return LinkParams(
            process_fps=process_fps,
            min_speed=s.min_speed_px_s * self.k,
            max_speed=s.max_speed_px_s * self.k,
            gate=s.gate_px * self.k,
            max_gap_sec=s.max_gap_sec,
            stitch_max_gap_sec=s.stitch_max_gap_sec,
            min_points=s.min_points,
            min_flight_sec=s.min_flight_sec,
            min_straightness=s.min_straightness,
            min_coverage=s.min_coverage,
            max_concurrent=s.max_concurrent_flights,
            min_flight_area=s.min_flight_area_px * self.k * self.k,
            moving_shift=s.moving_shift_px * self.k,
            moving_min_luma=s.moving_min_luma,
            moving_min_area=s.moving_min_area_px * self.k * self.k,
            scene_cuts=scene_cuts,
        )

    def header_params(self, process_fps: float) -> dict[str, Any]:
        return {**self.section.model_dump(), "work_scale": round(self.scale, 4), "process_fps": process_fps}


def find_all(
    frames: Iterable[tuple[DiscFinder, np.ndarray, int, float, np.ndarray]],
) -> Iterator[list[DiscCandidate]]:
    """`finder.update(rgb, i, t, boxes)` for every (finder, rgb, i, t, boxes): the same results in the same
    order, but several frames at a time, as only choosing what to compare with needs the frame before."""
    waiting: deque[tuple[DiscFinder, Future[list[DiscCandidate] | None] | None]] = deque()

    def oldest() -> list[DiscCandidate]:
        finder, job = waiting.popleft()
        return finder._keep(job.result()) if job else []

    with ThreadPoolExecutor(WORKERS) as pool:
        for finder, rgb, i, t, boxes in frames:
            pair = finder._take(rgb, i, t, boxes)
            waiting.append((finder, pool.submit(finder._compare, *pair) if pair else None))
            if len(waiting) > 2 * WORKERS:  # decoding is faster than looking: do not let frames pile up
                yield oldest()
        while waiting:
            yield oldest()


def disc_stride(video_fps: float, section: DiscSection) -> int:
    """Every how many source frames the disc is looked for: `section.fps` a second, at most every frame."""
    return max(1, round(video_fps / min(section.fps, video_fps)))


def boxes_between(boxes: dict[int, np.ndarray], indices: list[int], i: int) -> np.ndarray:
    """Player boxes for source frame i from the tracked frames around it (`indices` sorted): both
    neighbours' boxes together, so a player moving between them stays masked at frame i."""
    k = bisect.bisect_left(indices, i)
    near = [indices[j] for j in (k - 1, k) if 0 <= j < len(indices)]
    if k < len(indices) and indices[k] == i:
        near = [i]
    parts = [boxes[j] for j in near if len(boxes[j])]
    return np.concatenate(parts).astype(np.float32) if parts else np.zeros((0, 4), dtype=np.float32)


def scan_video(
    path: Path,
    finder: DiscFinder,
    stride: int,
    start_sec: float,
    end_sec: float | None,
    boxes: dict[int, np.ndarray],
    scene_cuts: list[float] | tuple[float, ...] = (),
    net: Any = None,
) -> list[float]:
    """Look for the disc in every `stride`-th frame of the video, with the player boxes of the tracked
    frames around each (`boxes`: source frame index -> xyxy source pixels). Returns the frame times seen,
    for `link_flights`. Used when the disc is looked for more often than players are tracked. `net` is the
    disc network's finder (`disc_net.NetFinder`) when the profile uses it; the motion finder is skipped when
    the network alone is used."""
    indices = sorted(boxes)
    cuts = sorted(scene_cuts)
    seen: list[float] = []
    motion = finder.section.method != "net"

    def frames() -> Iterator[tuple[DiscFinder, np.ndarray, int, float, np.ndarray]]:
        last_t: float | None = None
        for frame in video.iter_frames(path, stride=stride, start_sec=start_sec, end_sec=end_sec):
            if last_t is not None and any(last_t < c <= frame.t for c in cuts):
                finder.reset()
                if net is not None:
                    net.reset()
            last_t = frame.t
            players = boxes_between(boxes, indices, frame.index)
            if net is not None:
                net.update(frame.rgb, frame.index, frame.t, players)
            seen.append(frame.t)
            if motion:
                yield finder, frame.rgb, frame.index, frame.t, players

    for _ in find_all(frames()):
        pass  # the finder keeps its candidates
    if net is not None:
        net.finish()
    return seen


# ---------------------------------------------------------------------------------------------- linking


@dataclass
class _Chain:
    points: list[DiscPoint] = field(default_factory=list)
    misses: int = 0


def _velocity(points: list[DiscPoint], back: int = 3) -> tuple[float, float] | None:
    """Velocity over the last few points (pixels per second), or None with fewer than two."""
    if len(points) < 2:
        return None
    a, b = points[-min(back, len(points))], points[-1]
    dt = b.t - a.t
    if dt <= 0:
        return None
    return (b.x - a.x) / dt, (b.y - a.y) / dt


def _start_velocity(points: list[DiscPoint], ahead: int = 3) -> tuple[float, float] | None:
    if len(points) < 2:
        return None
    a, b = points[0], points[min(ahead, len(points)) - 1]
    dt = b.t - a.t
    if dt <= 0:
        return None
    return (b.x - a.x) / dt, (b.y - a.y) / dt


def _fit_velocity(points: list[DiscPoint]) -> tuple[float, float] | None:
    """Least-squares velocity over the points (pixels per second); steadier than two points' difference."""
    if len(points) < 2:
        return None
    t = np.array([p.t for p in points])
    if np.ptp(t) <= 0:
        return None
    vx = float(np.polyfit(t, [p.x for p in points], 1)[0])
    vy = float(np.polyfit(t, [p.y for p in points], 1)[0])
    return vx, vy


def _cut_between(t0: float, t1: float, cuts: tuple[float, ...]) -> bool:
    return any(t0 < c <= t1 for c in cuts)


def _chain(
    by_time: dict[float, list[DiscCandidate]], frame_times: list[float], p: LinkParams
) -> list[_Chain]:
    """Greedy frame-to-frame linking with a constant-velocity prediction."""
    done: list[_Chain] = []
    active: list[_Chain] = []
    prev_t: float | None = None
    for t in frame_times:
        if prev_t is not None and _cut_between(prev_t, t, p.scene_cuts):
            done += active
            active = []
        prev_t = t
        still: list[_Chain] = []
        for ch in active:
            if t - ch.points[-1].t > p.max_gap_sec:
                done.append(ch)
            else:
                still.append(ch)
        active = still
        cands = by_time.get(t, [])
        pairs: list[tuple[float, int, int]] = []
        for ci, ch in enumerate(active):
            last = ch.points[-1]
            dt = t - last.t
            v = _velocity(ch.points)
            if v is None:
                px, py, gate = last.x, last.y, p.max_speed * dt
            else:
                px, py = last.x + v[0] * dt, last.y + v[1] * dt
                gate = p.gate * (1 + 0.5 * ch.misses)
            for k, c in enumerate(cands):
                d = math.hypot(c.x - px, c.y - py)
                speed = math.hypot(c.x - last.x, c.y - last.y) / dt
                if d <= gate and 0.5 * p.min_speed <= speed <= p.max_speed:
                    pairs.append((d, ci, k))
        # Confirmed chains choose first and keep what they take. A tentative chain (fewer than
        # CONFIRMED points) may have picked a candidate up by chance, so its pick still starts a chain
        # of its own; otherwise noise just before a throw could swallow the throw's first point.
        pairs.sort(key=lambda q: (len(active[q[1]].points) < CONFIRMED, q[0]))
        used_chains: set[int] = set()
        consumed: set[int] = set()
        for _d, ci, k in pairs:
            if ci in used_chains or k in consumed:
                continue
            used_chains.add(ci)
            if len(active[ci].points) >= CONFIRMED:
                consumed.add(k)
            c = cands[k]
            active[ci].points.append(DiscPoint(c.t, c.x, c.y))
            active[ci].misses = 0
        for ci, ch in enumerate(active):
            if ci not in used_chains:
                ch.misses += 1
        for k, c in enumerate(cands):
            if k not in consumed:
                active.append(_Chain([DiscPoint(c.t, c.x, c.y)]))
    done += active
    return [ch for ch in done if len(ch.points) >= 2]


def _stitch(chains: list[_Chain], p: LinkParams) -> list[_Chain]:
    """Join a chain to one that starts shortly after it ends where its motion predicts (an occlusion)."""
    chains = sorted(chains, key=lambda ch: ch.points[0].t)
    starts = [ch.points[0].t for ch in chains]
    gone = [False] * len(chains)
    for ai, a in enumerate(chains):
        if gone[ai]:
            continue
        # A chain only ever absorbs chains that start after it ends, so they come later in `chains`.
        while len(a.points) >= 3 and (va := _velocity(a.points, back=4)) is not None:
            end = a.points[-1]
            lo = bisect.bisect_right(starts, end.t)
            hi = bisect.bisect_right(starts, end.t + p.stitch_max_gap_sec)
            best: tuple[float, int] | None = None
            for bi in range(lo, hi):
                if gone[bi]:
                    continue
                start = chains[bi].points[0]
                gap = start.t - end.t
                if gap <= 0 or _cut_between(end.t, start.t, p.scene_cuts):
                    continue
                err = math.hypot(end.x + va[0] * gap - start.x, end.y + va[1] * gap - start.y)
                if err > p.gate * (1 + gap * p.process_fps / 2):
                    continue
                vb = _start_velocity(chains[bi].points)
                if vb is not None:
                    na, nb = math.hypot(*va), math.hypot(*vb)
                    if na == 0 or nb == 0:
                        continue
                    if (va[0] * vb[0] + va[1] * vb[1]) / (na * nb) < 0.8 or not 0.5 <= nb / na <= 2.0:
                        continue
                if best is None or err < best[0]:
                    best = (err, bi)
            if best is None:
                break
            a.points += chains[best[1]].points
            gone[best[1]] = True
    return [ch for k, ch in enumerate(chains) if not gone[k]]


def _accept(points: list[DiscPoint], p: LinkParams) -> bool:
    if len(points) < p.min_points:
        return False
    dur = points[-1].t - points[0].t
    if dur < p.min_flight_sec or dur <= 0:
        return False
    chord = math.hypot(points[-1].x - points[0].x, points[-1].y - points[0].y)
    path = sum(math.hypot(b.x - a.x, b.y - a.y) for a, b in itertools.pairwise(points))
    if path <= 0 or chord / path < p.min_straightness:
        return False
    if not p.min_speed <= chord / dur <= p.max_speed:
        return False
    return len(points) / (dur * p.process_fps + 1) >= p.min_coverage


def _fill_gaps(points: list[DiscPoint], frame_times: list[float]) -> list[DiscPoint]:
    """Linear positions at processed frames between observed points, marked as interpolated."""
    out = [points[0]]
    for a, b in itertools.pairwise(points):
        lo = bisect.bisect_right(frame_times, a.t + 1e-6)
        hi = bisect.bisect_left(frame_times, b.t - 1e-6)
        for t in frame_times[lo:hi]:
            f = (t - a.t) / (b.t - a.t)
            out.append(DiscPoint(t, a.x + (b.x - a.x) * f, a.y + (b.y - a.y) * f, interp=True))
        out.append(b)
    return out


def link_flights(candidates: list[DiscCandidate], frame_times: list[float], p: LinkParams) -> list[Flight]:
    """Flights from per-frame candidates. `frame_times` are every processed frame's t, in order."""
    by_time: dict[float, list[DiscCandidate]] = defaultdict(list)
    for c in candidates:
        by_time[c.t].append(c)
    chains = _stitch(_chain(by_time, frame_times, p), p)
    by_point = {(c.t, c.x, c.y): c for c in candidates}

    def looks_like_a_disc(points: list[DiscPoint]) -> bool:
        # These checks are against the motion finder's own noise (specks, blurred grass); a flight the disc
        # network (`disc_net.py`) saw for the most part is not held to them.
        cs = [c for c in (by_point[(pt.t, pt.x, pt.y)] for pt in points) if c.source == "motion"]
        if len(cs) * 2 < len(points):
            return True
        area = float(np.median([c.area for c in cs]))
        if area < p.min_flight_area:  # specks: lights and reflections at the edge of a pan
            return False
        # While the drone moves, blurred grass makes faint, small streaks; a real disc stays bright or big.
        moving = float(np.median([c.camera_shift for c in cs])) >= p.moving_shift
        luma = float(np.median([c.luma for c in cs]))
        return not (moving and luma < p.moving_min_luma and area < p.moving_min_area)

    accepted = sorted((ch.points for ch in chains if _accept(ch.points, p)), key=len, reverse=True)
    # Tentative chains can share their first points with a flight; keep the longest of overlapping ones.
    seen: set[tuple[float, float, float]] = set()
    kept = []
    for points in accepted:
        keys = {(pt.t, pt.x, pt.y) for pt in points}
        if len(keys & seen) >= 2:
            continue
        seen |= keys
        kept.append(points)
    # A game has one disc. When many "flights" overlap in time, a camera move the motion estimate could
    # not follow made the background look like it flew; none of them is trusted.
    spans = [(ps[0].t, ps[-1].t) for ps in kept]
    kept = [
        ps for ps in kept if sum(1 for a, b in spans if a <= ps[-1].t and b >= ps[0].t) - 1 < p.max_concurrent
    ]
    # Checked after the burst count, so a burst of background flights still counts in full.
    kept = [ps for ps in kept if looks_like_a_disc(ps)]
    flights = [Flight(_fill_gaps(points, frame_times)) for points in sorted(kept, key=lambda ps: ps[0].t)]
    for n, f in enumerate(flights, start=1):
        f.flight_id = n
    return flights


# ------------------------------------------------------------------------------------- owners and output


def _dist_to_box_h(x: float, y: float, box: np.ndarray) -> float:
    """Distance from a point to a box (0 inside), in that box's heights."""
    x1, y1, x2, y2 = (float(v) for v in box)
    dx = max(x1 - x, 0.0, x - x2)
    dy = max(y1 - y, 0.0, y - y2)
    return math.hypot(dx, dy) / max(y2 - y1, 1e-6)


def drop_riders(flights: list[Flight], tracks: list[RawTrack], section: DiscSection) -> list[Flight]:
    """The flights that do not ride along with one player (`DiscSection.rider_*`), renumbered.

    When the drone follows running players, a leg or a white shoe can make a straight, fast streak in the
    image that moves with them. A real disc leaves the thrower and reaches the receiver, so its position
    relative to any one player's box changes along the flight.
    """
    if section.rider_max_drift_box_h <= 0:
        return flights
    boxes: dict[float, list[tuple[int, np.ndarray]]] = defaultdict(list)
    for tr in tracks:
        for o in tr.obs:
            boxes[round(o.t, 3)].append((tr.track_id, o.box))

    def rider(f: Flight) -> int | None:
        obs = f.observed
        rel: dict[int, list[tuple[float, float]]] = defaultdict(list)
        for p in obs:
            for tid, box in boxes.get(round(p.t, 3), ()):
                x1, y1, x2, y2 = (float(v) for v in box)
                h = max(y2 - y1, 1e-6)
                if _dist_to_box_h(p.x, p.y, box) <= section.rider_max_dist_box_h:
                    rel[tid].append(((p.x - (x1 + x2) / 2) / h, (p.y - (y1 + y2) / 2) / h))
                else:
                    rel[tid].append((math.nan, math.nan))
        for tid, offs in rel.items():
            if len(offs) < section.rider_min_share * len(obs) or any(math.isnan(o[0]) for o in offs):
                continue
            if math.hypot(offs[-1][0] - offs[0][0], offs[-1][1] - offs[0][1]) < section.rider_max_drift_box_h:
                return tid
        return None

    kept = [f for f in flights if rider(f) is None]
    for n, f in enumerate(kept, start=1):
        f.flight_id = n
    return kept


def assign_owners(flights: list[Flight], tracks: list[RawTrack], section: DiscSection) -> None:
    """Name the tracks at both ends of every flight, as estimates.

    Receiver: the track closest to the disc's path traced forward from where the flight ends, over
    `owner_window_sec` after it, within `owner_max_dist_box_h` box heights.

    Thrower: every track near the release gets a likelihood and the flight keeps the best few, best first
    (`thrower_candidates`), the first being `thrower_track_id`. Where the flight has a `release` (found by
    following the disc back through the pixels, `release.py`), the distance is that of the track's box from
    the release at that moment; otherwise (or when nobody is near it) it is the distance from the path
    traced back from the flight's start over `owner_window_sec`, as for receivers. A Gaussian of that
    distance competes with a phantom "nobody" track, and the previous flight's receiver counts extra when
    that flight ended shortly before: whoever just caught the disc is the likely next thrower.
    """
    by_time: dict[float, list[tuple[int, np.ndarray]]] = defaultdict(list)
    for tr in tracks:
        for o in tr.obs:
            by_time[o.t].append((tr.track_id, o.box))
    times = sorted(by_time)
    max_dist, window = section.owner_max_dist_box_h, section.owner_window_sec

    def near(p: DiscPoint, v: tuple[float, float] | None, t0: float, t1: float) -> dict[int, float]:
        """Distance in box heights to each track within reach of the path through p at some time in t0..t1."""
        out: dict[int, float] = {}
        for t in times[bisect.bisect_left(times, t0 - 1e-6) : bisect.bisect_right(times, t1 + 1e-6)]:
            dt = t - p.t
            x, y = (p.x + v[0] * dt, p.y + v[1] * dt) if v is not None else (p.x, p.y)
            for tid, box in by_time[t]:
                d = min(_dist_to_box_h(x, y, box), _dist_to_box_h(p.x, p.y, box))
                if d <= max_dist and d < out.get(tid, math.inf):
                    out[tid] = d
        return out

    def at_release(r: DiscPoint) -> dict[int, float]:
        """Distance in box heights from the release to each track's box in the frame of the release."""
        k = bisect.bisect_left(times, r.t - 1e-6)
        if k >= len(times) or abs(times[k] - r.t) > 1e-3:
            return {}
        dists = {tid: _dist_to_box_h(r.x, r.y, box) for tid, box in by_time[times[k]]}
        return {tid: d for tid, d in dists.items() if d <= max_dist}

    ordered = sorted(flights, key=lambda f: f.first_t)
    for f in ordered:
        obs = f.observed
        b = obs[-1]
        best = min(
            near(b, _fit_velocity(obs[-6:]), b.t, b.t + window).items(), key=lambda kv: kv[1], default=None
        )
        f.receiver_track_id = None if best is None else best[0]

    sigma, none_ll = (
        section.owner_reach_sigma_box_h,
        -0.5 * (section.owner_none_box_h / section.owner_reach_sigma_box_h) ** 2,
    )
    chain_bonus = math.log(section.owner_chain_gain)
    for n, f in enumerate(ordered):
        obs = f.observed
        a = obs[0]
        dists = at_release(f.release) if f.release else {}
        if not dists:
            dists = near(a, _fit_velocity(obs[:6]), a.t - window, a.t)
        t0 = f.release.t if f.release else a.t
        prev = ordered[n - 1] if n else None
        caught = (
            prev.receiver_track_id
            if prev is not None and 0 <= t0 - prev.last_t <= section.owner_chain_max_sec
            else None
        )
        lls = {
            tid: -0.5 * (d / sigma) ** 2 + (chain_bonus if tid == caught else 0.0) for tid, d in dists.items()
        }
        total = sum(math.exp(ll) for ll in lls.values()) + math.exp(none_ll)
        ranked = sorted(((tid, math.exp(ll) / total) for tid, ll in lls.items()), key=lambda kv: -kv[1])
        f.thrower_candidates = [kv for kv in ranked if kv[1] >= MIN_CANDIDATE_P][
            : section.owner_max_candidates
        ]
        f.thrower_track_id = f.thrower_candidates[0][0] if f.thrower_candidates else None


def _unit(v: float) -> float:
    return round(min(max(v, 0.0), 1.0), 4)


def to_document(
    flights: list[Flight], candidates: int, params: dict[str, Any], width: int, height: int
) -> dict[str, Any]:
    """The schema v1 `disc` object."""
    out = []
    for f in flights:
        points = []
        for pt in f.points:
            entry: dict[str, Any] = {
                "t": round(pt.t, 3),
                "xy": [_unit(pt.x / width), _unit(pt.y / height)],
            }
            if pt.interp:
                entry["interp"] = True
            points.append(entry)
        obs = f.observed
        dur = obs[-1].t - obs[0].t
        chord = math.hypot(obs[-1].x - obs[0].x, obs[-1].y - obs[0].y)
        entry = {
            "flight_id": f.flight_id,
            "first_t": points[0]["t"],
            "last_t": points[-1]["t"],
            "points": points,
            "speed": round(chord / dur / height, 3) if dur > 0 else 0.0,
            "thrower_track_id": f.thrower_track_id,
            "receiver_track_id": f.receiver_track_id,
            "estimate": True,
        }
        if f.thrower_candidates:
            entry["thrower_candidates"] = [
                {"track_id": tid, "p": round(p, 3)} for tid, p in f.thrower_candidates
            ]
        if f.release:
            entry["release"] = {
                "t": round(f.release.t, 3),
                "xy": [_unit(f.release.x / width), _unit(f.release.y / height)],
            }
        out.append(entry)
    return {"method": METHOD, "version": VERSION, "params": params, "candidates": candidates, "flights": out}
