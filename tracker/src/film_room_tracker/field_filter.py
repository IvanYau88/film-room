"""Leave out the people who are not on the playing field: the bench, the bags, a road far off.

The detector finds every person, so the bench and a false detection near the parking lot are tracked like
players and show up when the coach names players. Dropping their tracks is the job of this module.

How the field is known on moving drone footage. A polygon (`--roi`) is drawn on the screen and the drone
moves, so it only fits footage from a hovering drone. This module needs no polygon and no model of the
camera's motion: it asks every processed frame, on its own pixels, how brightly lit the ground under each
person is. Night practices are lit for the field only, so a person on the lit grass has ground about as
bright as everyone else's, and one standing on the dark ground by the light pole, the bags or the car
park has ground far darker. Brightness is compared with the other people in the same frame (their
median), so the drone's exposure, altitude and position do not matter.

A person is on the field in a frame when the ground at their feet is at least `min_ground_ratio` as bright
as the median person's. A track is dropped when it is off the field in at least `max_outside_share` of
the frames it was judged in, so a player who steps into the dark for a moment (or a track that is
off the field only while a shot is starting) keeps their track. Frames with fewer than
`min_reference_tracks` people, and tracks judged in fewer than `min_judged_obs` frames, are never judged,
which keeps the filter from guessing when it has little to go on. Every error it can make is on the side of
keeping a track.

Strays. The ground rule cannot judge a track that lasts a second, and a false detection far down the lit
field (a speck of a person well away from the play) is on lit ground, so it passes. A second, geometric
rule catches those. After the ground rule, a track is a stray when all three hold: it is short-lived
(`stray_max_sec`), its boxes are much smaller than the players' in the same frames (the median of its
height over the median height of everyone else, at most `stray_max_height_ratio`), and it stays far from
every other player (the median distance to the nearest other kept box, in player heights, at least
`stray_min_gap_heights`). A real player is not short-lived, or is as tall as the others, or is near them
at some point: a player who is far off or briefly hidden is still as tall as the others, and the walk-on
players start at the sideline right beside the bags.
"""

from __future__ import annotations

from dataclasses import dataclass

import cv2
import numpy as np

from film_room_tracker.postprocess import RawTrack

METHOD = "ground-luma"
VERSION = 2
REASON_GROUND = "ground"  # off the lit field for most of its life
REASON_STRAY = "stray"  # short-lived, tiny and far from the players
# Ground is read at these offsets from a person's feet, in box heights: left and right of the feet, and
# below them. Their median is taken, so a shadow or a shoe on a few of the points does not matter.
GROUND_DX = (-1.0, -0.5, 0.0, 0.5, 1.0)
GROUND_DY = (0.15, 0.4)
# The frame is shrunk to at most this wide before it is read; averaging down also smooths grass texture.
WORK_MAX_WIDTH = 480


@dataclass(frozen=True)
class StrayParams:
    max_sec: float
    max_height_ratio: float
    min_gap_heights: float


@dataclass(frozen=True)
class FieldParams:
    min_ground_ratio: float
    max_outside_share: float
    min_reference_tracks: int
    min_judged_obs: int
    stray: StrayParams | None = None  # None: only the ground rule


@dataclass(frozen=True)
class ExcludedTrack:
    track_id: int
    first_t: float
    last_t: float
    obs: int  # boxes the track had when it was left out, filled-in ones included
    outside_share: float
    reason: str = REASON_GROUND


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


def exclude_off_field(
    tracks: list[RawTrack], params: FieldParams
) -> tuple[list[RawTrack], list[ExcludedTrack]]:
    """Split off the tracks that are mostly off the field; returns the kept tracks and what was dropped.

    Needs `Obs.ground` on the boxes the detector found (filled-in boxes have none and are not judged).
    """
    by_frame: dict[int, list[float]] = {}
    for tr in tracks:
        for o in tr.obs:
            if o.ground is not None:
                by_frame.setdefault(o.i, []).append(o.ground)
    reference = {i: float(np.median(v)) for i, v in by_frame.items() if len(v) >= params.min_reference_tracks}
    kept: list[RawTrack] = []
    excluded: list[ExcludedTrack] = []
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
            excluded.append(ExcludedTrack(tr.track_id, tr.first_t, tr.last_t, len(tr.obs), round(share, 3)))
        else:
            kept.append(tr)
    if params.stray is not None:
        kept, strays = _split_strays(kept, params.stray, params.min_reference_tracks)
        excluded.extend(strays)
    return kept, excluded


def _split_strays(
    tracks: list[RawTrack], params: StrayParams, min_reference_tracks: int
) -> tuple[list[RawTrack], list[ExcludedTrack]]:
    """Split off the short, tiny tracks that stay far from every other track (see the module docstring).

    Others are the tracks that passed the ground rule, so a bench person does not count as company.
    """
    by_frame: dict[int, list[tuple[int, np.ndarray, float]]] = {}
    for tr in tracks:
        for o in tr.obs:
            by_frame.setdefault(o.i, []).append((tr.track_id, o.center, o.height))
    kept: list[RawTrack] = []
    excluded: list[ExcludedTrack] = []
    for tr in tracks:
        if tr.last_t - tr.first_t > params.max_sec or not _is_stray(
            tr, by_frame, params, min_reference_tracks
        ):
            kept.append(tr)
        else:
            excluded.append(
                ExcludedTrack(tr.track_id, tr.first_t, tr.last_t, len(tr.obs), 0.0, reason=REASON_STRAY)
            )
    return kept, excluded


def _is_stray(
    tr: RawTrack,
    by_frame: dict[int, list[tuple[int, np.ndarray, float]]],
    params: StrayParams,
    min_reference_tracks: int,
) -> bool:
    ratios: list[float] = []
    gaps: list[float] = []
    for o in tr.obs:
        others = [(c, h) for tid, c, h in by_frame[o.i] if tid != tr.track_id]
        if len(others) < min_reference_tracks:
            continue
        ref_h = float(np.median([h for _, h in others]))
        if ref_h <= 0:
            continue
        ratios.append(o.height / ref_h)
        gaps.append(min(float(np.linalg.norm(c - o.center)) for c, _ in others) / ref_h)
    if not ratios:
        return False  # nobody to compare with: keep
    return (
        float(np.median(ratios)) <= params.max_height_ratio
        and float(np.median(gaps)) >= params.min_gap_heights
    )


def to_document(params: FieldParams, excluded: list[ExcludedTrack]) -> dict[str, object]:
    """The `pipeline.field_filter` record of the result header: settings, and what was left out."""
    doc: dict[str, object] = {
        "method": METHOD,
        "version": VERSION,
        "min_ground_ratio": params.min_ground_ratio,
        "max_outside_share": params.max_outside_share,
        "min_reference_tracks": params.min_reference_tracks,
        "min_judged_obs": params.min_judged_obs,
    }
    if params.stray is not None:
        doc["stray"] = {
            "max_sec": params.stray.max_sec,
            "max_height_ratio": params.stray.max_height_ratio,
            "min_gap_heights": params.stray.min_gap_heights,
        }
    doc["excluded"] = [
        {
            "first_t": round(e.first_t, 3),
            "last_t": round(e.last_t, 3),
            "obs": e.obs,
            "outside_share": e.outside_share,
            "reason": e.reason,
        }
        for e in excluded
    ]
    return doc
