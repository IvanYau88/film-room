"""Undoing and splitting identity swaps where two players crossed.

When one player passes in front of another the tracker can hand each ID to the other player. A name the
coach gives before the crossing then carries on to the wrong person. Here every pair of tracks whose boxes
overlapped (one in front of the other) and came apart again is checked by how each looked before and
after: if each track looks more like the *other* track's earlier self, both are cut at the end of the
crossing. A cut track gets a fresh name suggestion in the app, which is far easier to put right than a
name silently carried onto the wrong player.

Only appearance samples the tracker already took (`appearance.Looks`) are used, so no video is read again.
These looks are too weak to swap the two tails back on, so there the tracks are only cut.

Two players in clearly different shirts are another matter: a cutter and their defender are the pair that
crosses most, and light against dark cannot be mistaken. Before anything is stitched, `undo_swaps` compares
the torso colours before and after each crossing, and where they changed places it gives each track the
other's boxes from then on. A takeover counts too: one track ends in the crossing and the other goes on
with its shirt.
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
    # `undo_swaps`, on torso colours (`RawTrack.colors`):
    shirt_sec: float = 2.0  # torso samples this far before the crossing and after it
    shirt_min_samples: int = 5  # per track per side
    shirt_min_dist: float = (
        25.0  # CIELAB distance that makes two shirts different (as `shirts.MIN_SEPARATION`)
    )
    shirt_ratio: float = 3.0  # after a swap a torso is this many times nearer the other's shirt than its own
    ended_sec: float = 0.5  # a track that stops this soon after the crossing was lost in it
    # When one track is lost, one box covers both players for a while and shows whichever shirt is in front.
    apart_after_loss_sec: float = 1.0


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


def _shirt(tr: RawTrack, t0: float, t1: float, min_samples: int) -> np.ndarray | None:
    picked = [c for t, c in zip(tr.color_t, tr.colors, strict=True) if t0 <= t <= t1]
    return np.median(np.stack(picked), axis=0) if len(picked) >= min_samples else None


def _swap_time(a: RawTrack, b: RawTrack, c: Crossing, p: CrossingParams) -> float | None:
    """The last time each track still wore its own shirt, when the two changed places at `c`; else None."""
    before, after = c.start_t - p.shirt_sec, c.end_t + p.shirt_sec
    a0, b0 = (_shirt(tr, before, c.start_t, p.shirt_min_samples) for tr in (a, b))
    if a0 is None or b0 is None or float(np.linalg.norm(a0 - b0)) < p.shirt_min_dist:
        return None

    def lean(shirt: np.ndarray) -> float:
        """1 is a's shirt, -1 is b's."""
        to_a, to_b = float(np.linalg.norm(shirt - a0)), float(np.linalg.norm(shirt - b0))
        return (to_b - to_a) / (to_a + to_b)

    a_lost, b_lost = (tr.last_t <= c.end_t + p.ended_sec for tr in (a, b))
    if a_lost and b_lost:
        return None
    clear = c.end_t + (p.apart_after_loss_sec if a_lost or b_lost else 0.0)
    a1, b1 = (_shirt(tr, clear, clear + p.shirt_sec, p.shirt_min_samples) for tr in (a, b))
    sure = (p.shirt_ratio - 1) / (p.shirt_ratio + 1)
    # A lost track has nothing to say; the other one took over its player.
    a_switched = a_lost or (a1 is not None and lean(a1) <= -sure)
    b_switched = b_lost or (b1 is not None and lean(b1) >= sure)
    if not (a_switched and b_switched):
        return None
    votes: dict[float, float] = {}
    for tr, sign in ((a, 1), (b, -1)):
        for t, shirt in zip(tr.color_t, tr.colors, strict=True):
            if before <= t <= after:
                votes[t] = votes.get(t, 0.0) + sign * lean(shirt)
    times = sorted(t for t in votes if t >= max(a.first_t, b.first_t))
    return times[int(np.argmax(np.cumsum([votes[t] for t in times])))]


def _swap_tails(a: RawTrack, b: RawTrack, t: float) -> None:
    """Give each track the other's boxes and samples after time t."""
    tails = _split(a, t, a.track_id), _split(b, t, b.track_id)
    for head, tail in ((a, tails[1]), (b, tails[0])):
        if tail is None:
            continue
        head.obs = head.obs + tail.obs
        head.colors = head.colors + tail.colors
        head.color_t = head.color_t + tail.color_t
        looks = Looks(list(head.looks.times), list(head.looks.vectors), list(head.looks.crops))
        looks.extend(tail.looks)
        head.looks = looks


def undo_swaps(tracks: list[RawTrack], p: CrossingParams | None = None) -> tuple[list[RawTrack], int]:
    """Swap the tails back at every crossing where two different shirts changed places; also the count."""
    p = p or CrossingParams()
    out = [copy.copy(tr) for tr in tracks]
    # Crossings name tracks as the tracker did; after a swap those boxes sit in the other track.
    holder = {tr.track_id: tr for tr in out}
    undone = 0
    for c in sorted(find_crossings(out, p), key=lambda c: c.end_t):
        a, b = holder[c.a], holder[c.b]
        t = _swap_time(a, b, c, p)
        if t is None:
            continue
        _swap_tails(a, b, t)
        holder[c.a], holder[c.b] = b, a
        undone += 1
    return out, undone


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
