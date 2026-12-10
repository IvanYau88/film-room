"""Candidates (close approaches on non-hidden tracks) and their features, from the saved 11-11 reid run.
Usage: python features.py DUMP RESULT_DIR NAMING OUT.npz
DUMP from reid_dump.py (look samples), RESULT_DIR the reid output (frames with cam, swap_checks)."""

import json
import math
import pickle
import sys
from collections import defaultdict
from pathlib import Path

import numpy as np

from film_room_tracker import output, reid, switch_eval

dump_path, result_dir, naming_path, out_path = sys.argv[1:5]
d = pickle.load(open(dump_path, "rb"))
samples, spans = d["samples"], d["spans"]
header = json.loads((Path(result_dir) / "header.json").read_text(encoding="utf-8"))
frames, _ = output.read_chunks(Path(result_dir), header)
naming = json.loads(Path(naming_path).read_text(encoding="utf-8"))
hidden = set(naming.get("hidden") or [])
truth = switch_eval.truth_switches(naming)
named = switch_eval.named_at(naming)
W = switch_eval.WINDOW_SEC
cuts = sorted(naming["sceneCuts"])


def point_of(t: float) -> int:
    return sum(1 for c in cuts if c <= t)


# ---- candidates: which approach distance covers more of the switches ----
def covered(apps):
    return sum(1 for tid, t in truth if any(a[0] == tid and a[2] - W <= t <= a[3] + W for a in apps))


apps_by_near = {near: reid.approaches(frames, near) for near in (0.35, 0.7)}
for near, apps in apps_by_near.items():
    print(f"near {near}: {len(apps)} approaches, cover {covered(apps)}/{len(truth)} switches", flush=True)
near = 0.7 if covered(apps_by_near[0.7]) > covered(apps_by_near[0.35]) else 0.35
apps = [a for a in apps_by_near[near] if a[0] not in hidden and a[0] in spans]
print("using near", near, "candidates", len(apps), flush=True)

# ---- per-track boxes over time, frame positions, camera motion ----
pos = {f["i"]: k for k, f in enumerate(frames)}
boxes: dict[int, list[tuple[int, float, list[float]]]] = defaultdict(list)  # track -> (frame pos, t, box)
for k, f in enumerate(frames):
    for det in f["dets"]:
        boxes[det["track_id"]].append((k, f["t"], det["box"]))
times = {tid: np.array([t for _, t, _ in v]) for tid, v in boxes.items()}


def centre(b):
    x, y, w, h = b
    return x + w / 2, y + h / 2


def warp(cam, x, y):
    h11, h12, h13, h21, h22, h23, h31, h32 = cam
    z = h31 * x + h32 * y + 1.0
    return (h11 * x + h12 * y + h13) / z, (h21 * x + h22 * y + h23) / z


def window(tid, t0, t1):
    v, ts = boxes[tid], times[tid]
    lo, hi = np.searchsorted(ts, t0, "left"), np.searchsorted(ts, t1, "right")
    return v[lo:hi]


def max_jump(tid, t0, t1):
    """Largest step of the track's box centre between consecutive processed frames, the drone's motion taken
    out, in box heights (widths scaled to a 16:9 frame as `approaches` does)."""
    best = 0.0
    seq = window(tid, t0, t1)
    for (k0, _, b0), (k1, _, b1) in zip(seq, seq[1:]):
        if k1 != k0 + 1 or b0[3] <= 0:
            continue
        cam = frames[k1].get("cam")
        x0, y0 = centre(b0)
        if cam:
            x0, y0 = warp(cam, x0, y0)
        x1, y1 = centre(b1)
        best = max(best, math.hypot((x1 - x0) * 16 / 9, y1 - y0) / b0[3])
    return best


def height_change(tid, s, e):
    before = [b[3] for _, _, b in window(tid, s - 1.0, s)]
    after = [b[3] for _, _, b in window(tid, e, e + 1.0)]
    if not before or not after:
        return np.nan
    return abs(math.log(np.median(after) / np.median(before)))


def min_dist(tid, oid, s, e):
    best = np.inf
    other = {k: b for k, _, b in window(oid, s, e)}
    for k, _, b in window(tid, s, e):
        o = other.get(k)
        if o is None or b[3] <= 0:
            continue
        (x, y), (ox, oy) = centre(b), centre(o)
        best = min(best, math.hypot((ox - x) * 16 / 9, oy - y) / b[3])
    return best if np.isfinite(best) else np.nan


# ---- look: switch_checks' score and change, computed for every candidate ----
drift = {tid: reid._drift(got) for tid, got in samples.items()}
usual = float(np.median([v for v in drift.values() if v]))


def look_change(tid, s, e):
    got = samples.get(tid, [])
    m, sec = reid.CHECK_MARGIN_SEC, reid.SWITCH_SEC
    before = [v for t, v in got if s - m - sec <= t <= s - m]
    after = [v for t, v in got if e + m <= t <= e + m + sec]
    if len(before) < reid.SWITCH_MIN_SAMPLES or len(after) < reid.SWITCH_MIN_SAMPLES:
        return np.nan, np.nan
    change = float(np.linalg.norm(reid._unit(np.mean(before, axis=0)) - reid._unit(np.mean(after, axis=0))))
    return change, change / (drift.get(tid) or usual)


swaps = defaultdict(list)
for c in header.get("swap_checks") or []:
    swaps[frozenset((c["a"], c["b"]))].append(c)


def swap_ratio(tid, oid, s, e):
    for c in swaps.get(frozenset((tid, oid)), []):
        if c["start_t"] <= e + 1.0 and c["end_t"] >= s - 1.0:
            return c["ratio"]
    return np.nan


n_apps = defaultdict(int)
for a in apps:
    n_apps[a[0]] += 1

NAMES = [
    "look_score", "look_change", "look_missing", "swap_ratio", "crossed",
    "min_dist", "max_jump", "height_change", "close_sec",
    "other_end_sec", "own_end_sec", "n_approaches", "track_sec",
]
X, meta = [], []
for i, (tid, oid, s, e) in enumerate(apps):
    change, score = look_change(tid, s, e)
    ratio = swap_ratio(tid, oid, s, e)
    of, ol = spans.get(oid, (np.nan, np.nan))
    tf, tl = spans[tid]
    other_end = min(abs(of - e), abs(ol - s)) if np.isfinite(of) else 30.0
    own_end = min(s - tf, tl - e)
    hc = height_change(tid, s, e)
    X.append([
        0.0 if np.isnan(score) else score,
        0.0 if np.isnan(change) else change,
        float(np.isnan(score)),
        1.0 if np.isnan(ratio) else ratio,
        float(not np.isnan(ratio)),
        min_dist(tid, oid, s, e),
        max_jump(tid, s - 1.0, e + 1.0),
        0.0 if np.isnan(hc) else hc,
        e - s,
        min(other_end, 30.0),
        min(own_end, 60.0),
        float(n_apps[tid]),
        tl - tf,
    ])
    label = any(t_ == tid and s - W <= t <= e + W for t_, t in truth)
    known = label or any(a - W <= s <= b + W for a, b in named.get(tid, []))
    meta.append((tid, oid, s, e, int(label), int(known), point_of(s)))
    if i % 2000 == 0:
        print(f"{i}/{len(apps)}", flush=True)
X = np.nan_to_num(np.array(X, dtype=np.float64), nan=0.0)
meta = np.array(meta, dtype=np.float64)
np.savez(out_path, X=X, meta=meta, names=np.array(NAMES), near=near, cuts=np.array(cuts))
print("saved", X.shape, "positives", int(meta[:, 4].sum()), "known", int(meta[:, 5].sum()))
