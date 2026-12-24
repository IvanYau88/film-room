"""Offline clean-up of raw tracks. The worker sees the whole video, so it can look ahead.

- Stitch: join a track that ended to one that starts shortly after, near where the first was heading.
  Only unambiguous pairs are joined; anything doubtful is left for the coach's continuation prompt,
  because a wrong join is an identity swap, which is worse than a break.
- Minimum lifetime: drop tracks too short to be a player (flicker, shadows, passers-by).
- Interpolate: fill short gaps inside a track so boxes do not blink; filled boxes are marked.
"""

from __future__ import annotations

import bisect
from collections.abc import Callable
from dataclasses import dataclass, field

import numpy as np

from film_room_tracker.appearance import Looks


@dataclass
class Obs:
    i: int  # source frame index
    t: float  # seconds from the first frame
    box: np.ndarray  # xyxy, source pixels
    conf: float | None
    interp: bool = False
    # Brightness of the ground around the feet (`field.py`); None when not measured or filled in.
    ground: float | None = None
    # The player's outline (`outlines.py`, relative to `box`); None when not outlined or filled in.
    outline: str | None = None

    @property
    def center(self) -> np.ndarray:
        return np.array([(self.box[0] + self.box[2]) / 2, (self.box[1] + self.box[3]) / 2])

    @property
    def height(self) -> float:
        return float(self.box[3] - self.box[1])


@dataclass(frozen=True)
class OffField:
    """Why a track is suspected of being someone off the field (`field_filter.py`)."""

    reason: str  # "ground", "line", "stray" or "crowd"
    outside_share: float = 0.0  # ground and line rules only: share of judged frames spent off the field


@dataclass
class RawTrack:
    track_id: int
    obs: list[Obs] = field(default_factory=list)
    colors: list[np.ndarray] = field(default_factory=list)  # torso Lab samples
    color_t: list[float] = field(default_factory=list)  # when each torso sample was taken
    looks: Looks = field(default_factory=Looks.empty)  # appearance samples and thumbnail crops
    off_field: OffField | None = None  # set by the field filter: the track stays in the result, tagged

    @property
    def first_t(self) -> float:
        return self.obs[0].t

    @property
    def last_t(self) -> float:
        return self.obs[-1].t


@dataclass(frozen=True)
class StitchParams:
    max_gap_sec: float
    max_dist_box_h: float
    max_size_ratio: float = 1.6
    # Lab distance between median torso colours above which two tracks are not the same player.
    max_color_dist: float = 30.0
    min_color_samples: int = 5
    # The runner-up must cost at least this much more than the best match, or the join is ambiguous.
    ambiguity_margin: float = 0.5
    velocity_window_sec: float = 0.5
    # Times where a new shot starts; nothing is joined across one.
    scene_cuts: tuple[float, ...] = ()
    # A new track may start up to this long before the old one ends when, over the frames they share, the
    # smaller box lies on average at least `min_overlap_inside` inside the other (and never under
    # `min_overlap_inside_any`): the detector boxed one player twice (a narrow and a wide box mid-stride)
    # and the old box then died. 0 joins only tracks with a gap.
    max_overlap_sec: float = 0.0
    min_overlap_inside: float = 0.8
    min_overlap_inside_any: float = 0.6


def _velocity(track: RawTrack, window: float) -> np.ndarray:
    last = track.obs[-1]
    earlier = [o for o in track.obs if last.t - o.t <= window]
    first = earlier[0]
    dt = last.t - first.t
    if dt <= 0:
        return np.zeros(2)
    return (last.center - first.center) / dt


def _median_color(track: RawTrack, min_samples: int) -> np.ndarray | None:
    if len(track.colors) < min_samples:
        return None
    return np.median(np.stack(track.colors), axis=0)


def _inside(box: np.ndarray, other: np.ndarray) -> float:
    """Share of the smaller of two xyxy boxes that lies inside the other."""
    w = min(box[2], other[2]) - max(box[0], other[0])
    h = min(box[3], other[3]) - max(box[1], other[1])
    if w <= 0 or h <= 0:
        return 0.0
    area = min(
        (box[2] - box[0]) * (box[3] - box[1]),
        (other[2] - other[0]) * (other[3] - other[1]),
    )
    return float(w * h / area) if area > 0 else 0.0


def _overlap_cost(a: RawTrack, b: RawTrack, p: StitchParams) -> float | None:
    """Cost of joining `b`, which starts while `a` is still tracked, onto `a`; None if someone else."""
    if a.last_t - b.first_t > p.max_overlap_sec or b.last_t <= a.last_t or b.first_t <= a.first_t:
        return None
    a_at = {o.i: o for o in a.obs if o.t >= b.first_t and not o.interp}
    shared = [(a_at[o.i], o) for o in b.obs if o.i in a_at and not o.interp]
    if not shared:
        return None
    inside = []
    for oa, ob in shared:
        ha, hb = oa.height, ob.height
        if ha <= 0 or hb <= 0 or max(ha, hb) / min(ha, hb) > p.max_size_ratio:
            return None
        inside.append(_inside(oa.box, ob.box))
    mean = float(np.mean(inside))
    if mean < p.min_overlap_inside or min(inside) < p.min_overlap_inside_any:
        return None
    ca, cb = _median_color(a, p.min_color_samples), _median_color(b, p.min_color_samples)
    if ca is not None and cb is not None and float(np.linalg.norm(ca - cb)) > p.max_color_dist:
        return None
    return 1.0 - mean


def _join_cost(a: RawTrack, b: RawTrack, p: StitchParams) -> float | None:
    gap = b.first_t - a.last_t
    if gap <= 0:
        return _overlap_cost(a, b, p) if p.max_overlap_sec > 0 else None
    if gap > p.max_gap_sec:
        return None
    if any(a.last_t < cut <= b.first_t for cut in p.scene_cuts):
        return None
    end, start = a.obs[-1], b.obs[0]
    ha, hb = end.height, start.height
    if ha <= 0 or hb <= 0 or max(ha, hb) / min(ha, hb) > p.max_size_ratio:
        return None
    predicted = end.center + _velocity(a, p.velocity_window_sec) * gap
    scale = (ha + hb) / 2
    dist = min(np.linalg.norm(predicted - start.center), np.linalg.norm(end.center - start.center)) / scale
    if dist > p.max_dist_box_h:
        return None
    ca, cb = _median_color(a, p.min_color_samples), _median_color(b, p.min_color_samples)
    if ca is not None and cb is not None and float(np.linalg.norm(ca - cb)) > p.max_color_dist:
        return None
    return float(dist + gap / max(p.max_gap_sec, 1e-6))


def stitch(
    tracks: list[RawTrack],
    p: StitchParams,
    join_cost: Callable[[RawTrack, RawTrack, StitchParams], float | None] = _join_cost,
) -> tuple[list[RawTrack], int]:
    """Join unambiguous track pairs; returns the new list and how many joins were made."""
    if p.max_gap_sec <= 0:
        return tracks, 0
    tracks = sorted(tracks, key=lambda tr: tr.first_t)
    joins = 0
    changed = True
    while changed:
        changed = False
        costs: dict[tuple[int, int], float] = {}
        firsts = [tr.first_t for tr in tracks]  # sorted, because tracks is sorted by first_t
        for ai, a in enumerate(tracks):
            # Only tracks starting within the gap window after `a` ends (or just before it) can continue it.
            lo = bisect.bisect_right(firsts, a.last_t - p.max_overlap_sec - 1e-9)
            hi = bisect.bisect_right(firsts, a.last_t + p.max_gap_sec)
            for bi in range(lo, hi):
                if bi == ai:
                    continue
                c = join_cost(a, tracks[bi], p)
                if c is not None:
                    costs[(ai, bi)] = c
        if not costs:
            break
        best_for_a: dict[int, list[float]] = {}
        best_for_b: dict[int, list[float]] = {}
        for (ai, bi), c in costs.items():
            best_for_a.setdefault(ai, []).append(c)
            best_for_b.setdefault(bi, []).append(c)

        def unambiguous(options: list[float], c: float) -> bool:
            others = sorted(options)
            return others[0] == c and (len(others) == 1 or others[1] - c >= p.ambiguity_margin)

        merged_into: dict[int, int] = {}
        for (ai, bi), c in sorted(costs.items(), key=lambda kv: kv[1]):
            if (
                ai in merged_into
                or bi in merged_into
                or ai in merged_into.values()
                or bi in merged_into.values()
            ):
                continue
            if unambiguous(best_for_a[ai], c) and unambiguous(best_for_b[bi], c):
                merged_into[bi] = ai
        if merged_into:
            for bi, ai in merged_into.items():
                # Where the two overlapped (one player boxed twice), the newer track's boxes win.
                start = tracks[bi].first_t
                tracks[ai].obs = [o for o in tracks[ai].obs if o.t < start]
                tracks[ai].obs.extend(tracks[bi].obs)
                tracks[ai].colors.extend(tracks[bi].colors)
                tracks[ai].color_t.extend(tracks[bi].color_t)
                tracks[ai].looks.extend(tracks[bi].looks)
            # Merged tracks keep their first_t, so the list stays sorted.
            tracks = [tr for idx, tr in enumerate(tracks) if idx not in merged_into]
            joins += len(merged_into)
            changed = True
    return tracks, joins


def drop_short(tracks: list[RawTrack], min_track_sec: float) -> tuple[list[RawTrack], int]:
    kept = [tr for tr in tracks if tr.last_t - tr.first_t >= min_track_sec]
    return kept, len(tracks) - len(kept)


def interpolate(tracks: list[RawTrack], processed: list[tuple[int, float]], max_gap_sec: float) -> int:
    """Fill gaps up to max_gap_sec at the processed frames inside them; returns boxes added."""
    if max_gap_sec <= 0 or not processed:
        return 0
    frame_idx = np.array([i for i, _ in processed])
    frame_t = np.array([t for _, t in processed])
    added = 0
    for tr in tracks:
        filled: list[Obs] = []
        for a, b in zip(tr.obs, tr.obs[1:], strict=False):
            filled.append(a)
            if b.t - a.t > max_gap_sec:
                continue
            lo, hi = (
                np.searchsorted(frame_idx, a.i, side="right"),
                np.searchsorted(frame_idx, b.i, side="left"),
            )
            for k in range(lo, hi):
                w = (frame_t[k] - a.t) / (b.t - a.t) if b.t > a.t else 0.0
                box = a.box + (b.box - a.box) * w
                filled.append(Obs(i=int(frame_idx[k]), t=float(frame_t[k]), box=box, conf=None, interp=True))
                added += 1
        filled.append(tr.obs[-1])
        tr.obs = filled
    return added


def renumber(tracks: list[RawTrack]) -> list[RawTrack]:
    """Compact IDs 1..N in order of first appearance (tracker IDs are arbitrary)."""
    ordered = sorted(tracks, key=lambda tr: (tr.first_t, tr.track_id))
    for new_id, tr in enumerate(ordered, start=1):
        tr.track_id = new_id
    return ordered


def mean_conf(track: RawTrack) -> float:
    confs = [o.conf for o in track.obs if o.conf is not None]
    return float(sum(confs) / len(confs)) if confs else 0.0
