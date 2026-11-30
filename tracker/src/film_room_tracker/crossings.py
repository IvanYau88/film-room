"""Splitting tracks where two players crossed and their identities probably swapped.

When one player passes in front of another the tracker can hand each ID to the other player. A name the
coach gives before the crossing then carries on to the wrong person. Here every pair of tracks whose boxes
overlapped (one in front of the other) and came apart again is checked by how each looked before and
after: if each track looks more like the *other* track's earlier self, both are cut at the end of the
crossing. A cut track gets a fresh name suggestion in the app, which is far easier to put right than a
name silently carried onto the wrong player.

Only appearance samples the tracker already took (`appearance.Looks`) are used, so no video is read again.
Swapping the two tails back would be the full fix, but appearance at night is too weak to do that unasked;
cutting is safe either way.
"""

from __future__ import annotations

import copy
import logging
from dataclasses import dataclass

import numpy as np

from film_room_tracker.appearance import Looks
from film_room_tracker.postprocess import RawTrack

log = logging.getLogger(__name__)


@dataclass(frozen=True)
class CrossingParams:
    overlap: float = 0.3  # share of the smaller box covered: one player in front of the other
    min_overlap_sec: float = 0.2  # shorter is two boxes brushing
    apart_sec: float = 0.5  # a gap shorter than this is the same crossing
    look_sec: float = 3.0  # appearance samples this far before the crossing and after it
    look_margin_sec: float = 0.3  # left out next to the crossing, where the boxes still overlap
    min_samples: int = 2  # per track per side
    swap_ratio: float = 0.75  # swapped pairing must fit this much better than the kept one


@dataclass(frozen=True)
class Crossing:
    a: int
    b: int
    start_t: float
    end_t: float


def _overlap_share(p: np.ndarray, q: np.ndarray) -> float:
    w = min(p[2], q[2]) - max(p[0], q[0])
    h = min(p[3], q[3]) - max(p[1], q[1])
    if w <= 0 or h <= 0:
        return 0.0
    smaller = min((p[2] - p[0]) * (p[3] - p[1]), (q[2] - q[0]) * (q[3] - q[1]))
    return float(w * h / smaller) if smaller > 0 else 0.0


def find_crossings(tracks: list[RawTrack], p: CrossingParams) -> list[Crossing]:
    """Pairs of tracks whose boxes overlapped for a while and came apart (or one ended), in time order."""
    by_frame: dict[int, list[tuple[int, np.ndarray, float]]] = {}
    for tr in tracks:
        for o in tr.obs:
            by_frame.setdefault(o.i, []).append((tr.track_id, o.box, o.t))
    open_: dict[tuple[int, int], list[float]] = {}
    done: list[Crossing] = []

    def close(key: tuple[int, int], span: list[float]) -> None:
        if span[1] - span[0] >= p.min_overlap_sec:
            done.append(Crossing(key[0], key[1], span[0], span[1]))

    for i in sorted(by_frame):
        dets = by_frame[i]
        t = dets[0][2]
        for x in range(len(dets)):
            for y in range(x + 1, len(dets)):
                (ia, ba, _), (ib, bb, _) = sorted((dets[x], dets[y]), key=lambda d: d[0])
                if _overlap_share(ba, bb) < p.overlap:
                    continue
                span = open_.get((ia, ib))
                if span is None:
                    open_[(ia, ib)] = [t, t]
                else:
                    span[1] = t
        for key, span in list(open_.items()):
            if t - span[1] >= p.apart_sec:
                close(key, span)
                del open_[key]
    for key, span in open_.items():
        close(key, span)
    return sorted(done, key=lambda c: c.start_t)


def _look(looks: Looks, t0: float, t1: float, min_samples: int) -> np.ndarray | None:
    picked = [v for t, v in zip(looks.times, looks.vectors, strict=True) if t0 <= t <= t1]
    return np.median(np.stack(picked), axis=0) if len(picked) >= min_samples else None


def looks_swapped(a: RawTrack, b: RawTrack, c: Crossing, p: CrossingParams) -> bool:
    """Each track looks more like the other's self from before the crossing than like its own."""
    before = (c.start_t - p.look_sec, c.start_t - p.look_margin_sec)
    after = (c.end_t + p.look_margin_sec, c.end_t + p.look_sec)
    a0, b0 = (_look(tr.looks, *before, p.min_samples) for tr in (a, b))
    a1, b1 = (_look(tr.looks, *after, p.min_samples) for tr in (a, b))
    if a0 is None or b0 is None or a1 is None or b1 is None:
        return False
    kept = float(np.linalg.norm(a0 - a1) + np.linalg.norm(b0 - b1))
    swapped = float(np.linalg.norm(a0 - b1) + np.linalg.norm(b0 - a1))
    return swapped < p.swap_ratio * kept


def _split(tr: RawTrack, t: float, new_id: int) -> RawTrack | None:
    """Cut `tr` after time t; returns the tail as a new track, or None when nothing is left on one side."""
    head = [o for o in tr.obs if o.t <= t]
    tail = [o for o in tr.obs if o.t > t]
    if not head or not tail:
        return None
    if len(tr.color_t) == len(tr.colors) and tr.color_t:
        # Torso samples go with their side of the cut.
        rest_colors = [c for c, s in zip(tr.colors, tr.color_t, strict=True) if s > t]
        rest_color_t = [s for s in tr.color_t if s > t]
        tr.colors = [c for c, s in zip(tr.colors, tr.color_t, strict=True) if s <= t]
        tr.color_t = [s for s in tr.color_t if s <= t]
    else:
        rest_colors, rest_color_t = list(tr.colors), []
    rest = RawTrack(
        track_id=new_id, obs=tail, colors=rest_colors, color_t=rest_color_t, off_field=tr.off_field
    )
    keep = [k for k, s in enumerate(tr.looks.times) if s <= t]
    move = [k for k, s in enumerate(tr.looks.times) if s > t]
    rest.looks = Looks(
        [tr.looks.times[k] for k in move],
        [tr.looks.vectors[k] for k in move],
        [c for c in tr.looks.crops if c[0] > t],
    )
    tr.looks = Looks(
        [tr.looks.times[k] for k in keep],
        [tr.looks.vectors[k] for k in keep],
        [c for c in tr.looks.crops if c[0] <= t],
    )
    tr.obs = head
    return rest


def split_swaps(tracks: list[RawTrack], p: CrossingParams | None = None) -> tuple[list[RawTrack], int]:
    """Cut both tracks of every crossing where they look swapped; returns the tracks and the count."""
    p = p or CrossingParams()
    out = [copy.copy(tr) for tr in tracks]
    by_id = {tr.track_id: tr for tr in out}
    next_id = max(by_id, default=0) + 1
    cut = 0
    for c in find_crossings(out, p):
        a, b = by_id.get(c.a), by_id.get(c.b)
        # A track already cut at an earlier crossing ends there; its tail has a new id and is checked anew.
        if a is None or b is None or a.last_t <= c.end_t or b.last_t <= c.end_t:
            continue
        if not looks_swapped(a, b, c, p):
            continue
        for tr in (a, b):
            tail = _split(tr, c.end_t, next_id)
            if tail is not None:
                out.append(tail)
                by_id[next_id] = tail
                next_id += 1
        cut += 1
    return out, cut
