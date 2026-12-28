"""Tag the people who are not on the playing field: the bench, the bags, a road far off, another field.

The detector finds every person, so the bench and a false detection near the parking lot are tracked like
players and show up when the coach names players. This module suspects them and tags their tracks
(`RawTrack.off_field`, the `off_field` of a track in the result). It never removes one: the app hides a
tagged track exactly as if the coach had pressed "Not a player", lists it under "Show hidden" with the
reason, and the coach can restore it, so a wrong call costs one click instead of a new run.

Four rules, in this order (a track gets the reason of the first that fits):

Ground (night practices). A polygon (`--roi`) is drawn on the screen and the drone moves, so it only fits
footage from a hovering drone. The ground rule needs no polygon and no model of the camera's motion: it asks
every processed frame, on its own pixels, how brightly lit the ground under each person is. Night practices
are lit for the field only, so a person on the lit grass has ground about as bright as everyone else's, and
one standing on the dark ground by the light pole, the bags or the car park has ground far darker.
Brightness is compared with the other people in the same frame (their median), so the drone's exposure,
altitude and position do not matter. A person is on the field in a frame when the ground at their feet is at
least `min_ground_ratio` as bright as the median person's. A track is tagged when it is off the field in at
least `max_outside_share` of the frames it was judged in, so a player who steps into the dark for a moment
(or a track that is off the field only while a shot is starting) keeps their track. Frames with fewer than
`min_reference_tracks` people, and tracks judged in fewer than `min_judged_obs` frames, are never judged.
Daylight lights all the grass, and a shadow of a tree or a stand would tag real players, so a day profile
turns this rule off (`ground = false`) and uses the line rule instead.

Line (daylight, on a field with painted lines). The sidelines are found in the picture and followed as the
drone moves (`sidelines.py`). A track is tagged when it is beyond a sideline in at least `max_outside_share`
of the moments it was judged, so a player who steps out for a moment keeps their track. A field without
painted sidelines has nothing to judge by, and nobody is tagged.

Strays. A false detection far down a lit field (a speck of a person well away from the play) is on lit
ground, so the ground rule passes it. A track is a stray when its boxes are much smaller than the players'
in the same frames (the median of its height over the median height of everyone else,
at most `stray_max_height_ratio`) and it stays far from every other player (the median distance to the
nearest other box, in player heights, at least `stray_min_gap_heights`). `stray_max_sec` can also limit it to
short-lived tracks; 0 (the default) puts no limit on how long, since the specks that last a minute are
as far off the field as the ones that last a second.

Crowd. Everyone on the field is small and near the other people: someone off it is small (far away), or
sitting (a short box), or stands well away from the crowd. Per frame, the "crowd" is the people tracked
in it: its height is their median box height, and its core is the median foot position refined to the median
of the 60% of people nearest it. A track is tagged when its median box height over the crowd's is at most
`crowd.max_height_ratio` (0.6: small, or sitting down, wherever it is), or when its median distance from the
core is at least `crowd.far_heights` (6) player heights and its height ratio is at most
`crowd.far_max_height_ratio` (1.2: a person far from the play and not tall). The first part spares a track
whose median distance from the core is under `crowd.core_heights` (1): a player in the middle of a stack is
often half hidden behind the others, so their box is short, but nobody off the field stands there. Further
out it has no distance condition, so a player who looks small (on the far side of an oblique drone shot) or
bends down for much of the track can be tagged. Fitted on the 10-26 practice only (tracker README
"Off-field people"), so it is a suggestion the coach undoes with one Restore click: a standing spectator at
the players' depth passes, and a few players can be tagged.

Others are always the tracks that passed the ground and line rules, so a bench person does not count as
company. Frames with too few people to compare, and tracks with no such frame, are never judged. Every error
these rules can make is a tag the coach can undo.
"""

from __future__ import annotations

from collections.abc import Iterable
from dataclasses import dataclass

import cv2
import numpy as np

from film_room_tracker.postprocess import OffField, RawTrack
from film_room_tracker.profiles import FieldSection
from film_room_tracker.sidelines import LineRecorder, outside_shares

METHOD = "ground-luma"
VERSION = 5  # 5: the line rule
REASON_GROUND = "ground"  # off the lit field for most of its life
REASON_LINE = "line"  # beyond a painted sideline for most of its life
REASON_STRAY = "stray"  # tiny and far from the players
REASON_CROWD = "crowd"  # small, sitting or far from the crowd
REASONS = (REASON_GROUND, REASON_LINE, REASON_STRAY, REASON_CROWD)
# These rules read the film, so a result alone cannot be judged by them again (`retag.py`).
PIXEL_REASONS = (REASON_GROUND, REASON_LINE)
# Ground is read at these offsets from a person's feet, in box heights: left and right of the feet, and
# below them. Their median is taken, so a shadow or a shoe on a few of the points does not matter.
GROUND_DX = (-1.0, -0.5, 0.0, 0.5, 1.0)
GROUND_DY = (0.15, 0.4)
# The frame is shrunk to at most this wide before it is read; averaging down also smooths grass texture.
WORK_MAX_WIDTH = 480
# The crowd's core is the median of this share of the people nearest the overall median foot position.
CORE_SHARE = 0.6


@dataclass(frozen=True)
class StrayParams:
    max_sec: float  # 0: no limit on how long the track lasted
    max_height_ratio: float
    min_gap_heights: float


@dataclass(frozen=True)
class CrowdParams:
    max_height_ratio: float
    far_heights: float
    far_max_height_ratio: float
    # The small part of the rule does not tag a track whose median distance from the core is under this many
    # crowd heights (0: tag small tracks anywhere, as before version 4).
    core_heights: float = 0.0


@dataclass(frozen=True)
class FieldParams:
    min_ground_ratio: float
    max_outside_share: float
    min_reference_tracks: int
    min_judged_obs: int
    ground: bool = True  # False: no ground rule (daylight); the geometric rules still apply
    line: bool = False  # True: the line rule, which needs the lines recorded while tracking
    stray: StrayParams | None = None  # None: no stray rule
    crowd: CrowdParams | None = None  # None: no crowd rule


class GroundSampler:
    """Reads the ground brightness (0 to 255) around people's feet from RGB frames of one fixed size."""

    def __init__(self, width: int, height: int) -> None:
        self.scale = min(1.0, WORK_MAX_WIDTH / width)
        self.size = (max(1, round(width * self.scale)), max(1, round(height * self.scale)))
        self._dx = np.array(GROUND_DX, dtype=np.float32)
        self._dy = np.array(GROUND_DY, dtype=np.float32)

    def prepare(self, rgb: np.ndarray) -> np.ndarray:
        grey = cv2.cvtColor(rgb, cv2.COLOR_RGB2GRAY)
        return cv2.resize(grey, self.size, interpolation=cv2.INTER_AREA) if self.scale < 1.0 else grey

    def sample(self, prepared: np.ndarray, xyxy: np.ndarray) -> np.ndarray:
        """Ground brightness for each box (xyxy, source pixels) of a frame made by `prepare`."""
        boxes = np.asarray(xyxy, dtype=np.float32).reshape(-1, 4)
        if len(boxes) == 0:
            return np.zeros((0,), dtype=np.float32)
        h = np.maximum(boxes[:, 3] - boxes[:, 1], 1.0)[:, None, None]
        foot_x = ((boxes[:, 0] + boxes[:, 2]) / 2)[:, None, None]
        foot_y = boxes[:, 3][:, None, None]
        xs = foot_x + self._dx[None, :, None] * h
        ys = foot_y + self._dy[None, None, :] * h
        cols = np.clip(np.rint(xs * self.scale), 0, self.size[0] - 1).astype(np.intp)
        rows = np.clip(np.rint(ys * self.scale), 0, self.size[1] - 1).astype(np.intp)
        cols, rows = np.broadcast_arrays(cols, rows)
        values = prepared[rows, cols].reshape(len(boxes), -1)
        return np.median(values, axis=1).astype(np.float32)


def params_of(section: FieldSection) -> FieldParams:
    """The rules a profile's `[field]` section asks for."""
    return FieldParams(
        section.min_ground_ratio,
        section.max_outside_share,
        section.min_reference_tracks,
        section.min_judged_obs,
        ground=section.ground,
        line=section.line,
        stray=StrayParams(
            section.stray_max_sec, section.stray_max_height_ratio, section.stray_min_gap_heights
        )
        if section.stray_enabled
        else None,
        crowd=CrowdParams(
            section.crowd.max_height_ratio,
            section.crowd.far_heights,
            section.crowd.far_max_height_ratio,
            section.crowd.core_heights,
        )
        if section.crowd.enabled
        else None,
    )


# One box's geometry, as the columns of the arrays the geometric rules read.
FRAME, TIME, CX, CY, FX, FY, HEIGHT = range(7)
Shapes = dict[int, np.ndarray]  # track id -> (boxes, 7) float array, boxes in source pixels


def shapes_of(tracks: Iterable[RawTrack]) -> Shapes:
    """The geometry of each track's detected boxes (filled-in ones are not judged)."""
    out: Shapes = {}
    for tr in tracks:
        rows = [
            (
                o.i,
                o.t,
                (o.box[0] + o.box[2]) / 2,
                (o.box[1] + o.box[3]) / 2,
                (o.box[0] + o.box[2]) / 2,
                o.box[3],
                o.height,
            )
            for o in tr.obs
            if not o.interp
        ]
        if rows:
            out[tr.track_id] = np.array(rows, dtype=np.float64)
    return out


def tag_off_field(tracks: list[RawTrack], params: FieldParams, lines: LineRecorder | None = None) -> None:
    """Set `off_field` on every track the rules suspect; nothing is removed. Any earlier tag is cleared.

    The ground rule needs `Obs.ground` on the boxes the detector found (filled-in boxes have none and are not
    judged), the line rule the `lines` recorded while tracking. The geometric rules only read boxes.
    """
    for tr in tracks:
        tr.off_field = None
    if params.ground:
        _tag_ground(tracks, params)
    if params.line and lines is not None:
        _tag_beyond_line([tr for tr in tracks if tr.off_field is None], params, lines)
    candidates = [tr for tr in tracks if tr.off_field is None]
    tags = geometry_tags(shapes_of(candidates), params)
    for tr in candidates:
        tr.off_field = tags.get(tr.track_id)


def _tag_ground(tracks: list[RawTrack], params: FieldParams) -> None:
    by_frame: dict[int, list[float]] = {}
    for tr in tracks:
        for o in tr.obs:
            if o.ground is not None:
                by_frame.setdefault(o.i, []).append(o.ground)
    reference = {i: float(np.median(v)) for i, v in by_frame.items() if len(v) >= params.min_reference_tracks}
    for tr in tracks:
        judged = outside = 0
        for o in tr.obs:
            ref = reference.get(o.i)
            if o.ground is None or ref is None or ref <= 0:
                continue
            judged += 1
            outside += o.ground < params.min_ground_ratio * ref
        share = outside / judged if judged else 0.0
        if judged >= params.min_judged_obs and share >= params.max_outside_share:
            tr.off_field = OffField(REASON_GROUND, round(share, 3))


def _tag_beyond_line(tracks: list[RawTrack], params: FieldParams, lines: LineRecorder) -> None:
    boxes = ((tr.track_id, o.i, o.box) for tr in tracks for o in tr.obs if not o.interp)
    shares = outside_shares(lines, boxes, params.min_reference_tracks, params.max_outside_share)
    for tr in tracks:
        share = shares.get(tr.track_id, 0.0)
        if share >= params.max_outside_share:
            tr.off_field = OffField(REASON_LINE, round(share, 3))


def geometry_tags(shapes: Shapes, params: FieldParams) -> dict[int, OffField]:
    """The stray and crowd rules over `shapes` (the tracks the other rules passed); track id -> tag."""
    if (params.stray is None and params.crowd is None) or not shapes:
        return {}
    ids = list(shapes)
    owner = np.concatenate([np.full(len(shapes[t]), k) for k, t in enumerate(ids)])
    boxes = np.concatenate([shapes[t] for t in ids])
    n = len(boxes)
    nan = np.full(n, np.nan)
    stray_ratio, stray_gap, crowd_ratio, crowd_dist = nan.copy(), nan.copy(), nan.copy(), nan.copy()
    order = np.argsort(boxes[:, FRAME], kind="stable")
    frame_starts = np.flatnonzero(np.r_[True, np.diff(boxes[order, FRAME]) != 0])
    for lo, hi in zip(frame_starts, np.r_[frame_starts[1:], n], strict=True):
        rows = order[lo:hi]
        group = boxes[rows]
        count = len(group)
        h = group[:, HEIGHT]
        if params.stray is not None and count - 1 >= params.min_reference_tracks:
            others_h = np.broadcast_to(h, (count, count))[~np.eye(count, dtype=bool)].reshape(
                count, count - 1
            )
            ref_h = np.median(others_h, axis=1)
            dist = np.hypot(group[:, None, CX] - group[None, :, CX], group[:, None, CY] - group[None, :, CY])
            np.fill_diagonal(dist, np.inf)
            valid = ref_h > 0
            stray_ratio[rows[valid]] = h[valid] / ref_h[valid]
            stray_gap[rows[valid]] = dist.min(axis=1)[valid] / ref_h[valid]
        if params.crowd is not None and count >= params.min_reference_tracks:
            ref_h_all = float(np.median(h))
            if ref_h_all > 0:
                feet = group[:, FX : FY + 1]
                core = np.median(feet, axis=0)
                nearest = np.argsort(np.hypot(*(feet - core).T))[: max(3, int(CORE_SHARE * count))]
                core = np.median(feet[nearest], axis=0)
                crowd_ratio[rows] = h / ref_h_all
                crowd_dist[rows] = np.hypot(*(feet - core).T) / ref_h_all

    tags: dict[int, OffField] = {}
    for k, tid in enumerate(ids):
        mine = owner == k
        box = shapes[tid]
        if params.stray is not None and _is_stray(params.stray, box, stray_ratio[mine], stray_gap[mine]):
            tags[tid] = OffField(REASON_STRAY)
        elif params.crowd is not None and _is_off_crowd(
            params.crowd, params.min_judged_obs, crowd_ratio[mine], crowd_dist[mine]
        ):
            tags[tid] = OffField(REASON_CROWD)
    return tags


def _is_stray(params: StrayParams, box: np.ndarray, ratio: np.ndarray, gap: np.ndarray) -> bool:
    if params.max_sec > 0 and box[-1, TIME] - box[0, TIME] > params.max_sec:
        return False
    judged = ~np.isnan(ratio)
    if not judged.any():
        return False  # nobody to compare with: keep
    return (
        float(np.median(ratio[judged])) <= params.max_height_ratio
        and float(np.median(gap[judged])) >= params.min_gap_heights
    )


def _is_off_crowd(params: CrowdParams, min_judged_obs: int, ratio: np.ndarray, dist: np.ndarray) -> bool:
    judged = ~np.isnan(ratio)
    if judged.sum() < min_judged_obs:
        return False
    hr, d = float(np.median(ratio[judged])), float(np.median(dist[judged]))
    small = hr <= params.max_height_ratio and d >= params.core_heights
    return small or (d >= params.far_heights and hr <= params.far_max_height_ratio)


def to_document(params: FieldParams, tags: Iterable[OffField | None]) -> dict[str, object]:
    """The `pipeline.field_filter` record of the result header: settings, and how many tracks got each tag.

    `excluded` stays (always empty now) so a reader from before tags still parses the header.
    """
    doc: dict[str, object] = {
        "method": METHOD,
        "version": VERSION,
        "min_ground_ratio": params.min_ground_ratio,
        "max_outside_share": params.max_outside_share,
        "min_reference_tracks": params.min_reference_tracks,
        "min_judged_obs": params.min_judged_obs,
        "ground": params.ground,
        "line": params.line,
    }
    if params.stray is not None:
        doc["stray"] = {
            "max_sec": params.stray.max_sec,
            "max_height_ratio": params.stray.max_height_ratio,
            "min_gap_heights": params.stray.min_gap_heights,
        }
    if params.crowd is not None:
        doc["crowd"] = {
            "max_height_ratio": params.crowd.max_height_ratio,
            "far_heights": params.crowd.far_heights,
            "far_max_height_ratio": params.crowd.far_max_height_ratio,
            "core_heights": params.crowd.core_heights,
        }
    counts = {reason: 0 for reason in REASONS}
    for tag in tags:
        if tag is not None:
            counts[tag.reason] += 1
    doc["tagged"] = counts
    doc["excluded"] = []
    return doc
