"""Selective mask propagation: a video segmentation model (SAM 2) re-checks the hard moments of a finished
result, and renames track tails only where it confidently disagrees with the tracker (`tracker masks`).

After Holmberg, "Selective Mask Propagation for Multi-Object Tracking" (arXiv 2606.13033): most frames are
easy for the box tracker, so the segmentation model runs only on windows where the tracker's identity is in
doubt, and the tracker's answer stands unless the masks contradict it with confidence.

Here it runs after tracking, on the result and the video, like `relook.py`: no detector and no re-tracking.

Windows. BoT-SORT's matching costs are not kept, so doubt is read from the boxes:
- near: two tracks' boxes come within `near_heights` player heights of each other (where the tracker's
  matching margin is small, and where it swaps players);
- gap: a track ends away from the frame edge and another starts close by within `gap_sec` (a tracker break,
  or a cut that `crossings.py` or `shirts.py` made).
Events that share a track and lie close in time are one window. A scene cut is never inside one.

Masks. Each window is cropped from the full-resolution frames around its players and scaled so a player is
about `crop_player_px` tall, since a 4K drone frame shrunk to the model's input leaves players a few pixels.
The model is seeded with the tracks' boxes at the last frame before the window where each box stands clear of
every other box, and followed to `post_sec` after the window. At the end each mask is read by the box that
holds most of it.

Decision. A seed is confident when, in each of the last `exit_frames` frames, one box holds at least
`min_contained` of its mask, no other box holds more than `max_other`, and the mask's size is sane. A
confident seed that ends on another track claims that track's boxes from the moment the mask settled there.
The claims of a window are applied only when they leave every frame with each track id at most once (a swap
of two continuing tracks, or a cut tail joined back to its head); anything else leaves the window as the
tracker had it. Weak, empty or conflicting masks change nothing.

Everything the pass decided is in `masks.json` next to the result, window by window. Appearance and
thumbnails are read again for the changed result (`relook.add_looks`) when the result had them.
"""

from __future__ import annotations

import bisect
import json
import logging
import time
from collections.abc import Callable
from dataclasses import asdict, dataclass, field
from pathlib import Path
from typing import Any, Protocol

import cv2
import numpy as np

from film_room_tracker import output, video
from film_room_tracker.crossings import _overlap_share
from film_room_tracker.reid import CHECK_MARGIN_SEC

log = logging.getLogger(__name__)

METHOD = "selective-mask-propagation"
VERSION = 1
REPORT = "masks.json"


@dataclass(frozen=True)
class MaskParams:
    near_heights: float = 0.5  # box centres closer than this many player heights: a near event
    apart_sec: float = 0.5  # near frames of one pair closer than this are one event
    gap_sec: float = 3.0  # a track starting this long after another ended nearby: a gap event
    gap_heights: float = 5.0  # how near (player heights) the new track's first box is to the old one's last
    edge_frac: float = 0.02  # a track ending this close to the frame edge left it: no gap event
    join_sec: float = 1.0  # events sharing a track and this close in time are one window
    pre_sec: float = 2.0  # how far before a window to look for a clear frame to seed from
    clear_overlap: float = 0.05  # a seed box overlaps no other box by more than this share
    post_sec: float = 1.0  # followed this long after the window's last event
    max_window_sec: float = 10.0  # longer windows are left alone
    crop_player_px: float = 96.0  # a player's height in the crop the model sees
    crop_max_px: int = 1024  # longest crop side
    crop_min_player_px: float = 24.0  # a crop too wide to keep players this tall is left alone
    crop_margin_heights: float = 2.0
    exit_frames: int = 3
    min_contained: float = 0.5  # share of the mask inside its box
    max_other: float = 0.2  # share of the mask inside any other box
    min_mask_ratio: float = 0.1  # mask area over seed box area, at least
    max_mask_ratio: float = 3.0
    # A join is applied only when the two tracks' appearance vectors (`appearance.py`, region-lab-lda) are at
    # most this far apart: tracker README "Appearance" has the same player at 1.5 to 4 and different people at
    # 4 to 11. None turns the check off. Tracks without a vector, or a result with another look method, are
    # never joined while it is on.
    max_look_dist: float | None = 4.0
    max_windows: int | None = None  # the first this many windows only (a quick look)
    # Only gap windows. On 10-21 the coach's names show no swap inside a track and 17 breaks within a shot;
    # near windows cost three times the film in model frames and cover none of the breaks the gaps miss.
    gaps_only: bool = True


class Propagator(Protocol):
    info: dict[str, Any]

    def propagate(
        self, frames: list[np.ndarray], seeds: dict[int, np.ndarray]
    ) -> list[dict[int, np.ndarray]]:
        """Masks for every frame of a clip: frames are RGB uint8 of one size, seeds are object id -> xyxy box
        on frame 0. Returns, per frame, object id -> boolean mask (H, W)."""
        ...

    def close(self) -> None: ...


# ---------------------------------------------------------------------------------------------------------
# Reading the result


@dataclass
class _Det:
    track_id: int
    box: np.ndarray  # xyxy, source pixels
    interp: bool


@dataclass
class _Frame:
    i: int
    t: float
    dets: list[_Det]


def _frames_of(frames: list[dict[str, Any]], width: int, height: int) -> list[_Frame]:
    out = []
    for f in frames:
        dets = []
        for d in f["dets"]:
            x, y, w, h = d["box"]
            box = np.array([x * width, y * height, (x + w) * width, (y + h) * height], dtype=np.float64)
            dets.append(_Det(d["track_id"], box, bool(d.get("interp"))))
        out.append(_Frame(f["i"], f["t"], dets))
    return out


def _span(frames: list[_Frame], first_i: int, last_i: int) -> list[_Frame]:
    """The frames (sorted by index) from first_i to last_i, both included."""
    lo = bisect.bisect_left(frames, first_i, key=lambda f: f.i)
    hi = bisect.bisect_right(frames, last_i, key=lambda f: f.i)
    return frames[lo:hi]


def _height(box: np.ndarray) -> float:
    return float(box[3] - box[1])


def _center(box: np.ndarray) -> np.ndarray:
    return np.array([(box[0] + box[2]) / 2, (box[1] + box[3]) / 2])


# ---------------------------------------------------------------------------------------------------------
# Windows


@dataclass
class Event:
    kind: str  # "near" or "gap"
    tracks: frozenset[int]
    start_t: float
    end_t: float


@dataclass
class Window:
    start_t: float
    end_t: float
    tracks: set[int]
    kinds: set[str]
    # Filled in when it is run:
    seed_i: int | None = None
    seed_t: float | None = None
    end_i: int | None = None
    crop: tuple[int, int, int, int] | None = None  # x1, y1, x2, y2 in source pixels
    scale: float = 1.0
    outcome: str = "pending"
    seeds: dict[int, dict[str, Any]] = field(default_factory=dict)
    claims: dict[int, int] = field(default_factory=dict)  # claimed track -> claiming (seed) track
    switch_t: float | None = None


def find_events(
    frames: list[_Frame], width: int, height: int, p: MaskParams, scene_cuts: list[float] | None = None
) -> list[Event]:
    """Near and gap events. A gap across a scene cut is no event: every track ends at a cut, and masks cannot
    follow a player from one drone flight into the next."""
    cuts = scene_cuts or []
    events: list[Event] = []
    if not p.gaps_only:
        open_: dict[tuple[int, int], list[float]] = {}
        for f in frames:
            dets = f.dets
            for x in range(len(dets)):
                for y in range(x + 1, len(dets)):
                    a, b = dets[x], dets[y]
                    h = (_height(a.box) + _height(b.box)) / 2
                    if h <= 0 or np.linalg.norm(_center(a.box) - _center(b.box)) > p.near_heights * h:
                        continue
                    key = (min(a.track_id, b.track_id), max(a.track_id, b.track_id))
                    span = open_.get(key)
                    if span is not None and f.t - span[1] <= p.apart_sec:
                        span[1] = f.t
                    else:
                        if span is not None:
                            events.append(Event("near", frozenset(key), span[0], span[1]))
                        open_[key] = [f.t, f.t]
        for key, span in open_.items():
            events.append(Event("near", frozenset(key), span[0], span[1]))

    first: dict[int, tuple[float, np.ndarray]] = {}
    last: dict[int, tuple[float, np.ndarray]] = {}
    for f in frames:
        for d in f.dets:
            first.setdefault(d.track_id, (f.t, d.box))
            last[d.track_id] = (f.t, d.box)
    starts = sorted((t, tid, box) for tid, (t, box) in first.items())
    edge_x, edge_y = p.edge_frac * width, p.edge_frac * height
    for tid, (te, box) in last.items():
        if box[0] <= edge_x or box[1] <= edge_y or box[2] >= width - edge_x or box[3] >= height - edge_y:
            continue
        h = _height(box)
        near = [
            other
            for ts, other, obox in starts
            if other != tid
            and te - 0.2 < ts <= te + p.gap_sec
            and not any(min(te, ts) < c <= max(te, ts) for c in cuts)
            and np.linalg.norm(_center(obox) - _center(box)) <= p.gap_heights * h
        ]
        if near:
            end = max(first[o][0] for o in near)
            events.append(Event("gap", frozenset([tid, *near]), te, end))
    return sorted(events, key=lambda e: e.start_t)


def _joinable(
    a0: float,
    a1: float,
    a_tracks: set[int] | frozenset[int],
    b0: float,
    b1: float,
    b_tracks: set[int] | frozenset[int],
    scene_cuts: list[float],
    p: MaskParams,
) -> bool:
    """Two spans share a track, lie within join_sec, have no cut between them and stay short together.

    The length cap keeps a long run of players standing close (a line before the pull) from chaining
    everything into one window that is too long to run: it is cut into windows of at most max_window_sec."""
    lo, hi = min(a0, b0), max(a1, b1)
    return (
        bool(a_tracks & b_tracks)
        and b0 - a1 <= p.join_sec
        and a0 - b1 <= p.join_sec
        and hi - lo <= p.max_window_sec
        and not any(lo < c <= hi for c in scene_cuts)
    )


def group_windows(events: list[Event], scene_cuts: list[float], p: MaskParams) -> list[Window]:
    """Events sharing a track and close in time (never across a scene cut) as windows, in time order."""
    windows: list[Window] = []
    for e in events:
        merged = None
        for w in windows:
            if _joinable(w.start_t, w.end_t, w.tracks, e.start_t, e.end_t, e.tracks, scene_cuts, p):
                merged = w
                break
        if merged is None:
            windows.append(Window(e.start_t, e.end_t, set(e.tracks), {e.kind}))
        else:
            merged.start_t = min(merged.start_t, e.start_t)
            merged.end_t = max(merged.end_t, e.end_t)
            merged.tracks |= e.tracks
            merged.kinds.add(e.kind)
    # Merging can make two windows share tracks; repeat until stable.
    changed = True
    while changed:
        changed = False
        for x in range(len(windows)):
            for y in range(x + 1, len(windows)):
                a, b = windows[x], windows[y]
                if _joinable(a.start_t, a.end_t, a.tracks, b.start_t, b.end_t, b.tracks, scene_cuts, p):
                    a.start_t, a.end_t = min(a.start_t, b.start_t), max(a.end_t, b.end_t)
                    a.tracks |= b.tracks
                    a.kinds |= b.kinds
                    del windows[y]
                    changed = True
                    break
            if changed:
                break
    return sorted(windows, key=lambda w: w.start_t)


def plan_window(
    w: Window, frames: list[_Frame], width: int, height: int, scene_cuts: list[float], p: MaskParams
) -> None:
    """Pick the seed frame and seeds, the last frame and the crop; or set an outcome saying why not."""
    if w.end_t - w.start_t > p.max_window_sec:
        w.outcome = "too-long"
        return
    cut_before = max((c for c in scene_cuts if c <= w.start_t), default=-1.0)
    lo = bisect.bisect_left(frames, max(w.start_t - p.pre_sec, cut_before), key=lambda f: f.t)
    hi = bisect.bisect_right(frames, w.start_t, key=lambda f: f.t)
    candidates = frames[lo:hi]
    best: tuple[int, _Frame, list[_Det]] | None = None
    for f in reversed(candidates):
        clear = [
            d
            for d in f.dets
            if d.track_id in w.tracks
            and not d.interp
            and all(_overlap_share(d.box, o.box) <= p.clear_overlap for o in f.dets if o is not d)
        ]
        if best is None or len(clear) > best[0]:
            best = (len(clear), f, clear)
    if best is None or best[0] == 0:
        w.outcome = "no-clear-seed"
        return
    _, seed_frame, seeds = best
    if any(seed_frame.t < c <= w.end_t for c in scene_cuts):
        w.outcome = "spans-cut"
        return
    cut_after = min((c for c in scene_cuts if c > seed_frame.t), default=float("inf"))
    stop_t = min(w.end_t + p.post_sec, cut_after - 1e-6)
    span = frames[
        bisect.bisect_left(frames, seed_frame.t, key=lambda f: f.t) : bisect.bisect_right(
            frames, stop_t, key=lambda f: f.t
        )
    ]
    if len(span) < p.exit_frames + 1:
        w.outcome = "too-short"
        return
    boxes = [d.box for f in span for d in f.dets if d.track_id in w.tracks]
    h = float(np.median([_height(b) for b in boxes]))
    stack = np.stack(boxes)
    margin = p.crop_margin_heights * h
    x1 = max(0.0, stack[:, 0].min() - margin)
    y1 = max(0.0, stack[:, 1].min() - margin)
    x2 = min(float(width), stack[:, 2].max() + margin)
    y2 = min(float(height), stack[:, 3].max() + margin)
    scale = min(p.crop_player_px / max(h, 1.0), p.crop_max_px / max(x2 - x1, y2 - y1))
    if h * scale < p.crop_min_player_px:
        w.outcome = "too-wide"
        return
    w.seed_i, w.end_i = seed_frame.i, span[-1].i
    w.seed_t = seed_frame.t
    w.crop = (round(x1), round(y1), round(x2), round(y2))
    w.scale = scale
    w.seeds = {d.track_id: {"box": [round(float(v), 1) for v in d.box]} for d in seeds}


def _to_crop(box: np.ndarray, w: Window) -> np.ndarray:
    assert w.crop is not None
    x1, y1 = w.crop[0], w.crop[1]
    return (box - np.array([x1, y1, x1, y1])) * w.scale


def crop_frame(rgb: np.ndarray, w: Window) -> np.ndarray:
    assert w.crop is not None
    x1, y1, x2, y2 = w.crop
    piece = rgb[y1:y2, x1:x2]
    size = (max(1, round((x2 - x1) * w.scale)), max(1, round((y2 - y1) * w.scale)))
    interp = cv2.INTER_CUBIC if w.scale > 1 else cv2.INTER_AREA
    return np.ascontiguousarray(cv2.resize(piece, size, interpolation=interp))


# ---------------------------------------------------------------------------------------------------------
# Reading the masks


def read_masks(w: Window, span: list[_Frame], masks: list[dict[int, np.ndarray]], p: MaskParams) -> None:
    """Each seed's verdict from the masks, then the window's claims (or none)."""
    seed_area = {
        tid: max(1.0, float(np.prod(np.diff(_to_crop(np.array(s["box"]), w).reshape(2, 2), axis=0))))
        for tid, s in w.seeds.items()
    }
    owners: dict[int, list[int | None]] = {tid: [] for tid in w.seeds}
    for f, by_obj in zip(span, masks, strict=True):
        boxes = [(d.track_id, _to_crop(d.box, w)) for d in f.dets]
        for tid in w.seeds:
            m = by_obj.get(tid)
            area = 0 if m is None else int(m.sum())
            if m is None or not (p.min_mask_ratio <= area / seed_area[tid] <= p.max_mask_ratio):
                owners[tid].append(None)
                continue
            shares = []
            for other, b in boxes:
                bx1, by1 = max(0, int(np.floor(b[0]))), max(0, int(np.floor(b[1])))
                bx2, by2 = min(m.shape[1], int(np.ceil(b[2]))), min(m.shape[0], int(np.ceil(b[3])))
                inside = int(m[by1:by2, bx1:bx2].sum()) if bx2 > bx1 and by2 > by1 else 0
                shares.append((inside / area, other))
            shares.sort(reverse=True)
            ok = (
                bool(shares)
                and shares[0][0] >= p.min_contained
                and (len(shares) == 1 or shares[1][0] <= p.max_other)
            )
            owners[tid].append(shares[0][1] if ok else None)

    settled_from: dict[int, int] = {}
    for tid, seq in owners.items():
        tail = seq[-p.exit_frames :]
        dest = tail[0]
        if dest is None or any(o != dest for o in tail):
            w.seeds[tid]["verdict"] = "unsure"
            continue
        k = len(seq) - 1
        while k > 0 and seq[k - 1] == dest:
            k -= 1
        settled_from[tid] = k
        w.seeds[tid]["verdict"] = "same" if dest == tid else "other"
        w.seeds[tid]["lands_on"] = int(dest)
        w.seeds[tid]["settled_t"] = round(span[k].t, 3)

    if not settled_from:
        w.outcome = "unsure"
        return
    dests = [w.seeds[t]["lands_on"] for t in settled_from]
    if len(set(dests)) != len(dests):
        w.outcome = "conflict"  # two masks on one box
        return
    if all(w.seeds[t]["verdict"] == "same" for t in settled_from):
        w.outcome = "clean"
        return
    w.switch_t = max(span[k].t for k in settled_from.values())
    w.claims = {int(w.seeds[t]["lands_on"]): t for t in settled_from}
    w.outcome = "swap"


# ---------------------------------------------------------------------------------------------------------
# Applying claims


History = list[tuple[dict[int, float], dict[int, int]]]  # per applied window: since when, and to whom


def _relabel(
    frames: list[dict[str, Any]], claims: dict[int, int], since: dict[int, float]
) -> list[dict[str, Any]] | None:
    """Frames with each claimed track's boxes from its `since` time on under its claimer's id, or None when
    that would put one id on two boxes in a frame (or leave an unclaimed seed tail clashing with its new
    owner)."""
    out = []
    for f in frames:
        moved = [d for d in f["dets"] if d["track_id"] in claims and f["t"] >= since[d["track_id"]]]
        if not moved:
            out.append(f)
            continue
        dets = [
            {**d, "track_id": claims[d["track_id"]]}
            if d["track_id"] in claims and f["t"] >= since[d["track_id"]]
            else d
            for d in f["dets"]
        ]
        ids = [d["track_id"] for d in dets]
        if len(ids) != len(set(ids)):
            return None
        dets.sort(key=lambda d: d["track_id"])
        out.append({**f, "dets": dets})
    return out


def _id_at(history: History, track_id: int, t: float) -> int:
    """The id a box of `track_id` at time t ends up with after every applied window."""
    for since, claims in history:
        if track_id in claims and t >= since[track_id]:
            track_id = claims[track_id]
    return track_id


def _first_t(frames: list[dict[str, Any]]) -> dict[int, float]:
    first: dict[int, float] = {}
    for f in frames:
        for d in f["dets"]:
            first.setdefault(d["track_id"], f["t"])
    return first


def _look_vectors(header: dict[str, Any]) -> dict[int, np.ndarray] | None:
    """Each track's appearance vector, when the result has the colour-and-height looks the gate is set for."""
    from film_room_tracker import appearance

    meta = header["pipeline"].get("appearance") or {}
    if meta.get("method") != appearance.METHOD:
        return None
    out = {}
    for t in header["tracks"]:
        vec = (t.get("appearance") or {}).get("vector")
        if vec is not None:
            out[t["track_id"]] = np.asarray(vec, dtype=np.float64)
    return out


def _rebuild_header(header: dict[str, Any], frames: list[dict[str, Any]], history: History) -> dict[str, Any]:
    """Track summaries counted again from the frames; a fully claimed track goes; disc flight
    and swap check ids follow."""
    stats: dict[int, list[Any]] = {}
    for f in frames:
        for d in f["dets"]:
            s = stats.setdefault(d["track_id"], [f["t"], f["t"], 0, []])
            s[1] = f["t"]
            s[2] += 1
            if not d.get("interp") and d.get("conf") is not None:
                s[3].append(d["conf"])
    tracks = []
    for t in header["tracks"]:
        s = stats.get(t["track_id"])
        if s is None:
            continue
        tracks.append(
            {
                **t,
                "first_t": s[0],
                "last_t": s[1],
                "frames": s[2],
                "mean_conf": round(float(np.mean(s[3])), 3) if s[3] else t["mean_conf"],
            }
        )
    new = {**header, "tracks": tracks}
    known = {t["track_id"] for t in tracks}
    disc = header.get("disc")
    if disc:
        flights = []
        for fl in disc["flights"]:
            fl = dict(fl)
            start_t = fl.get("release", {}).get("t", fl["first_t"])
            if fl.get("thrower_candidates"):
                seen: set[int] = set()
                cands = []
                for c in fl["thrower_candidates"]:
                    tid = _id_at(history, c["track_id"], start_t)
                    if tid in known and tid not in seen:
                        seen.add(tid)
                        cands.append({**c, "track_id": tid})
                fl["thrower_candidates"] = cands
                fl["thrower_track_id"] = cands[0]["track_id"] if cands else None
                if not cands:
                    del fl["thrower_candidates"]
            elif fl["thrower_track_id"] is not None:
                tid = _id_at(history, fl["thrower_track_id"], start_t)
                fl["thrower_track_id"] = tid if tid in known else None
            if fl["receiver_track_id"] is not None:
                tid = _id_at(history, fl["receiver_track_id"], fl["last_t"])
                fl["receiver_track_id"] = tid if tid in known else None
            flights.append(fl)
        new["disc"] = {**disc, "flights": flights}
    if "swap_checks" in header:
        checks = []
        for c in header["swap_checks"]:
            before = [_id_at(history, c[side], c["start_t"]) for side in ("a", "b")]
            after = [_id_at(history, c[side], c["end_t"] + CHECK_MARGIN_SEC) for side in ("a", "b")]
            # An id that changes over the crossing was settled by the masks: asking again would undo it.
            if before == after and known.issuperset(before):
                checks.append({**c, "a": before[0], "b": before[1]})
        new["swap_checks"] = checks
    return new


# ---------------------------------------------------------------------------------------------------------
# The pass


def _scene_cuts(header: dict[str, Any]) -> list[float]:
    return sorted(float(c) for c in header.get("scene_cuts") or [])


def run_masks(
    result_dir: Path,
    video_path: Path,
    out_dir: Path,
    make_propagator: Callable[[], Propagator],
    params: MaskParams | None = None,
    on_progress: Callable[[float], None] = lambda t: None,
    relook: bool = True,
) -> dict[str, Any]:
    """Write `result_dir` again to `out_dir` (may be the same folder) with confident mask verdicts applied,
    and `masks.json` beside it. Returns the report. The model is loaded (`make_propagator`) only when a window
    needs it."""
    p = params or MaskParams()
    started = time.monotonic()
    header = json.loads((result_dir / "header.json").read_text(encoding="utf-8"))
    output.validate("header", header)
    if video.sha256_file(video_path) != header["video"]["sha256"]:
        raise ValueError(f"{video_path.name} is not the file this result was tracked from (SHA-256 differs)")
    raw_frames, thumbs = output.read_chunks(result_dir, header)
    width, height = header["video"]["width"], header["video"]["height"]
    frames = _frames_of(raw_frames, width, height)
    cuts = _scene_cuts(header)
    events = find_events(frames, width, height, p, cuts)
    windows = group_windows(events, cuts, p)
    if p.max_windows is not None:
        windows = windows[: p.max_windows]
    for w in windows:
        plan_window(w, frames, width, height, cuts, p)
    runnable = [w for w in windows if w.outcome == "pending"]
    log.info("masks: %d events, %d windows, %d to run", len(events), len(windows), len(runnable))

    by_index = {f.i: f for f in frames}
    prop: Propagator | None = None
    mask_sec = 0.0
    if runnable:
        prop = make_propagator()
        window = header["pipeline"]["window"]
        stride = header["pipeline"]["frame_stride"]
        first_i = min(w.seed_i for w in runnable if w.seed_i is not None)
        start_sec = max(window["start_sec"], by_index[first_i].t - 0.05)
        clips: dict[int, list[np.ndarray]] = {}
        pending = sorted(range(len(runnable)), key=lambda k: runnable[k].seed_i or 0)
        try:
            for frame in video.iter_frames(
                video_path, stride=stride, start_sec=start_sec, end_sec=window["end_sec"]
            ):
                if frame.index not in by_index:
                    continue
                on_progress(frame.t)
                for k in pending:
                    w = runnable[k]
                    assert w.seed_i is not None and w.end_i is not None
                    if w.seed_i <= frame.index <= w.end_i:
                        clips.setdefault(k, []).append(crop_frame(frame.rgb, w))
                for k in [k for k in pending if (runnable[k].end_i or 0) <= frame.index]:
                    pending.remove(k)
                    w = runnable[k]
                    clip = clips.pop(k, [])
                    span = _span(frames, w.seed_i, w.end_i)  # type: ignore[arg-type]
                    if len(clip) != len(span):
                        w.outcome = "frames-missing"
                        continue
                    seeds = {tid: _to_crop(np.array(s["box"]), w) for tid, s in w.seeds.items()}
                    t0 = time.perf_counter()
                    masks = prop.propagate(clip, seeds)
                    mask_sec += time.perf_counter() - t0
                    read_masks(w, span, masks, p)
                if not pending:
                    break
        finally:
            prop.close()
        for k in pending:
            runnable[k].outcome = "frames-missing"

    # Apply swaps in time order; each must leave the frames consistent on its own.
    looks = _look_vectors(header) if p.max_look_dist is not None else None
    if p.max_look_dist is not None and looks is None:
        log.warning("masks: the result has no colour-and-height looks, so no join passes the looks check")
    history: History = []
    claimed: set[int] = set()  # tracks (as tracked) whose boxes a window already handed to another track
    for w in sorted((w for w in windows if w.outcome == "swap"), key=lambda w: w.switch_t or 0):
        assert w.switch_t is not None
        if p.max_look_dist is not None:
            for a, b in list(w.claims.items()):
                va, vb = (looks or {}).get(a), (looks or {}).get(b)
                dist = None if va is None or vb is None else float(np.linalg.norm(va - vb))
                if a != b and (dist is None or dist > p.max_look_dist):
                    del w.claims[a]
                    w.seeds[b]["looks_differ"] = None if dist is None else round(dist, 2)
            if all(a == b for a, b in w.claims.items()):
                w.outcome = "looks-differ"
                continue
        moved = {a for a, b in w.claims.items() if a != b}
        if moved & claimed:
            w.outcome = "conflict"  # two windows each gave one track's boxes to a different player
            continue
        # Ids may have moved at an earlier window; claims are on the current ids at switch time.
        claims = {_id_at(history, a, w.switch_t): _id_at(history, b, w.switch_t) for a, b in w.claims.items()}
        # A claimed track that began inside the window is the claimer's from its first box: switching it at
        # the settle time would leave its first frames on its own id, a flicker between two tracks.
        first = _first_t(raw_frames)
        seed_t = w.seed_t if w.seed_t is not None else w.start_t
        since = {a: (first[a] if first.get(a, -1.0) > seed_t else w.switch_t) for a in claims}
        relabeled = _relabel(raw_frames, claims, since)
        if relabeled is None:
            w.outcome = "conflict"
            continue
        raw_frames = relabeled
        history.append((since, claims))
        claimed |= moved

    new_header = _rebuild_header(header, raw_frames, history)
    known = {t["track_id"] for t in new_header["tracks"]}
    thumbs = {k: v for k, v in thumbs.items() if k in known}
    window = new_header["pipeline"]["window"]
    base_header = {k: v for k, v in new_header.items() if k != "chunks"}
    out_dir.mkdir(parents=True, exist_ok=True)
    output.write_result(
        out_dir,
        base_header,
        raw_frames,
        window_start_sec=window["start_sec"],
        chunk_sec=header["chunks"]["window_sec"],
        thumbs=thumbs,
    )
    if relook and history and header["pipeline"].get("appearance") is not None:
        from film_room_tracker.relook import add_looks

        add_looks(out_dir, video_path, out_dir)

    counts: dict[str, int] = {}
    for w in windows:
        counts[w.outcome] = counts.get(w.outcome, 0) + 1
    report = {
        "method": METHOD,
        "version": VERSION,
        "propagator": prop.info if prop is not None else None,
        "params": asdict(p),
        "events": len(events),
        "windows": len(windows),
        "outcomes": counts,
        "applied": len(history),
        "tracks_before": len(header["tracks"]),
        "tracks_after": len(new_header["tracks"]),
        "mask_sec": round(mask_sec, 2),
        "wall_sec": round(time.monotonic() - started, 2),
        "detail": [
            {
                "start_t": round(w.start_t, 3),
                "end_t": round(w.end_t, 3),
                "kinds": sorted(w.kinds),
                "tracks": sorted(w.tracks),
                "outcome": w.outcome,
                "seeds": {str(k): v for k, v in w.seeds.items()},
                "claims": {str(k): v for k, v in w.claims.items()},
                "switch_t": None if w.switch_t is None else round(w.switch_t, 3),
            }
            for w in windows
        ],
    }
    (out_dir / REPORT).write_text(json.dumps(report, indent=1) + "\n", encoding="utf-8")
    log.info(
        "masks: %s; %d applied, tracks %d -> %d, %.1fs in the model, %.1fs in all",
        counts,
        len(history),
        report["tracks_before"],
        report["tracks_after"],
        mask_sec,
        report["wall_sec"],
    )
    return report


# ---------------------------------------------------------------------------------------------------------
# Propagators


class ColorPropagator:
    """Content-driven stand-in for tests and dry runs: follows the seed's shirt colour from frame to frame.

    Each seed's colour is the median of the top half of its box on the first frame; in every frame its mask is
    the connected blob of pixels near that colour closest to where the mask was last. Synthetic test videos
    paint each player a solid colour, so this follows players through a crossing as SAM would.
    """

    def __init__(self, tolerance: float = 30.0) -> None:
        self.tolerance = tolerance
        self.info = {"name": "color", "package": "film-room-tracker"}

    def propagate(
        self, frames: list[np.ndarray], seeds: dict[int, np.ndarray]
    ) -> list[dict[int, np.ndarray]]:
        first = frames[0].astype(np.int32)
        state: dict[int, tuple[np.ndarray, np.ndarray]] = {}
        for obj, box in seeds.items():
            x1, y1, x2, y2 = (round(float(v)) for v in box)
            torso = first[y1 : y1 + max(1, (y2 - y1) // 2), x1:x2].reshape(-1, 3)
            state[obj] = (np.median(torso, axis=0), _center(box))
        out: list[dict[int, np.ndarray]] = []
        for rgb in frames:
            img = rgb.astype(np.int32)
            by_obj: dict[int, np.ndarray] = {}
            for obj, (color, last) in state.items():
                near = np.abs(img - color).max(axis=2) <= self.tolerance
                n, _labels, stats, centroids = cv2.connectedComponentsWithStats(near.astype(np.uint8), 4)
                if n <= 1:
                    by_obj[obj] = np.zeros(near.shape, dtype=bool)
                    continue
                k = 1 + int(np.argmin(np.linalg.norm(centroids[1:] - last, axis=1)))
                x, y, w, h, _ = stats[k]
                # The shirt is the top half of a player: the mask is the box below it too.
                mask = np.zeros(near.shape, dtype=bool)
                mask[y : min(near.shape[0], y + 2 * h), x : x + w] = True
                by_obj[obj] = mask
                state[obj] = (color, centroids[k])
            out.append(by_obj)
        return out

    def close(self) -> None:
        pass


#: SAM 2.1 checkpoints (Apache-2.0): file and config per size.
SAM2_SIZES = {
    "tiny": ("sam2.1_hiera_tiny.pt", "configs/sam2.1/sam2.1_hiera_t.yaml"),
    "small": ("sam2.1_hiera_small.pt", "configs/sam2.1/sam2.1_hiera_s.yaml"),
    "base_plus": ("sam2.1_hiera_base_plus.pt", "configs/sam2.1/sam2.1_hiera_b+.yaml"),
    "large": ("sam2.1_hiera_large.pt", "configs/sam2.1/sam2.1_hiera_l.yaml"),
}
SAM2_URL = "https://dl.fbaipublicfiles.com/segment_anything_2/092824/"


class Sam2Propagator:
    """SAM 2.1's video predictor (`pip install sam2`, Apache-2.0) on PyTorch.

    The predictor reads a clip from a folder of JPEGs named by frame number, so each clip is written to a
    temporary folder first. Checkpoints are downloaded into `models_dir/sam2` on first use.
    """

    def __init__(self, size: str, models_dir: Path, device: str = "cuda", bf16: bool = True) -> None:
        import importlib.metadata
        import urllib.request

        import torch
        from sam2.build_sam import build_sam2_video_predictor

        if size not in SAM2_SIZES:
            raise ValueError(f"SAM 2 size {size!r}: use one of {', '.join(SAM2_SIZES)}")
        name, config = SAM2_SIZES[size]
        ckpt = models_dir / "sam2" / name
        if not ckpt.is_file():
            ckpt.parent.mkdir(parents=True, exist_ok=True)
            log.info("downloading SAM 2.1 %s into %s", size, ckpt.parent)
            tmp = ckpt.with_name(name + ".part")
            urllib.request.urlretrieve(SAM2_URL + name, tmp)
            tmp.replace(ckpt)
        self._torch = torch
        self._device = device
        self._bf16 = bf16 and device.startswith("cuda")
        self._predictor = build_sam2_video_predictor(config, str(ckpt), device=device)
        self.info = {
            "name": "sam2.1",
            "size": size,
            "package": "sam2",
            "package_version": importlib.metadata.version("sam2"),
            "license": "Apache-2.0",
            "device": device,
            "precision": "bf16" if self._bf16 else "fp32",
        }

    def propagate(
        self, frames: list[np.ndarray], seeds: dict[int, np.ndarray]
    ) -> list[dict[int, np.ndarray]]:
        import contextlib
        import tempfile

        torch = self._torch
        out: list[dict[int, np.ndarray]] = [{} for _ in frames]
        with tempfile.TemporaryDirectory(prefix="sam2-clip-") as tmp:
            for k, rgb in enumerate(frames):
                cv2.imwrite(
                    str(Path(tmp) / f"{k:05d}.jpg"),
                    cv2.cvtColor(rgb, cv2.COLOR_RGB2BGR),
                    [cv2.IMWRITE_JPEG_QUALITY, 95],
                )
            autocast = (
                torch.autocast("cuda", dtype=torch.bfloat16) if self._bf16 else contextlib.nullcontext()
            )
            with torch.inference_mode(), autocast:
                state = self._predictor.init_state(video_path=tmp, offload_video_to_cpu=True)
                for obj, box in seeds.items():
                    self._predictor.add_new_points_or_box(
                        inference_state=state, frame_idx=0, obj_id=int(obj), box=np.asarray(box, np.float32)
                    )
                for k, obj_ids, logits in self._predictor.propagate_in_video(state):
                    masks = (logits[:, 0] > 0).cpu().numpy()
                    out[k] = {int(o): masks[n] for n, o in enumerate(obj_ids)}
                self._predictor.reset_state(state)
        return out

    def close(self) -> None:
        del self._predictor
        if self._device.startswith("cuda"):
            self._torch.cuda.empty_cache()
