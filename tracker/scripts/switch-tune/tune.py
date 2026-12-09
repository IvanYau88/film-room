"""Try switch_checks settings on a dump from run_reid.py, scored like `tracker switch-eval`, on one half of
the film by time. Reuses reid.switch_checks itself, with its module settings patched.
Usage: python tune.py DUMP NAMING HALF(first|second|all) [--grid] [--set near=0.35 sec=3 margin=0.3 drift=track]"""
import argparse
import functools
import itertools
import json
import pickle
from pathlib import Path

import numpy as np

from film_room_tracker import reid, switch_eval

ap = argparse.ArgumentParser()
ap.add_argument("dump")
ap.add_argument("naming")
ap.add_argument("half", choices=["first", "second", "all"])
ap.add_argument("--grid", action="store_true")
ap.add_argument("--set", nargs="*", default=[])
ap.add_argument("--cuts", default="2,2.5,3,4,5")
ap.add_argument("--json")
a = ap.parse_args()

d = pickle.load(open(a.dump, "rb"))
frames, samples, spans = d["frames"], d["samples"], d["spans"]
naming = json.loads(Path(a.naming).read_text(encoding="utf-8"))
mid = (max(f["t"] for f in frames) + min(f["t"] for f in frames)) / 2
inside = {"first": lambda t: t < mid, "second": lambda t: t >= mid, "all": lambda t: True}[a.half]
orig_truth = switch_eval.truth_switches
switch_eval.truth_switches = lambda n: [x for x in orig_truth(n) if inside(x[1])]
orig_drift, orig_approaches = reid._drift, reid.approaches
_appr_cache = {}


def drift_film(got):  # every track measured against the film's usual drift
    return None


def drift_all_steps(got):  # median of every step, the largest kept
    if not got:
        return None
    t0 = got[0][0]
    bins = {}
    for t, v in got:
        bins.setdefault(int((t - t0) // reid.SWITCH_SEC), []).append(v)
    looks = [reid._unit(np.mean(bins[k], axis=0)) for k in sorted(bins) if len(bins[k]) >= reid.SWITCH_MIN_SAMPLES]
    steps = [float(np.linalg.norm(x - y)) for x, y in itertools.pairwise(looks)]
    return float(np.median(steps)) if steps else None


DRIFT = {"track": orig_drift, "film": drift_film, "allsteps": drift_all_steps}


def run(near=0.35, sec=3.0, margin=0.3, drift="track", minsamp=2):
    reid.SWITCH_SEC, reid.CHECK_MARGIN_SEC, reid.SWITCH_MIN_SAMPLES, reid.SWITCH_KEEP = sec, margin, minsamp, 0.0
    if near not in _appr_cache:
        _appr_cache[near] = orig_approaches(frames, near)
    reid.approaches = lambda fr, near_=near: _appr_cache[near_]
    if drift == "film":
        # usual = median of per-track drifts, every track scored against it
        reid._drift = orig_drift
        per = {tid: orig_drift(got) for tid, got in samples.items()}
        usual = float(np.median([v for v in per.values() if v]))
        reid._drift = lambda got, u=usual: u
    else:
        reid._drift = DRIFT[drift]
    checks = reid.switch_checks(frames, samples, spans)
    checks = [c for c in checks if inside(c["start_t"])]
    cuts = [None] + [float(x) for x in a.cuts.split(",")]
    return switch_eval.score({"switch_checks": checks}, naming, "switch", cuts)


def swap_rows(header_path):
    h = json.loads(Path(header_path).read_text(encoding="utf-8"))
    h["swap_checks"] = [c for c in h.get("swap_checks") or [] if inside(c["start_t"])]
    return switch_eval.score(h, naming, "swap", [None, -0.5, -0.4, -0.3])


def show(name, rows):
    for r in rows:
        cut = "all" if r["cut"] is None else f"{r['cut']:g}"
        p = "-" if r["precision"] is None else f"{100*r['precision']:.0f}%"
        print(f"{name:34s} {cut:>5} checks {r['checks']:5d} right {r['right']:4d} wrong {r['wrong']:4d} unk {r['unknown']:4d} prec {p:>4} found {r['found']:3d}/{r['switches']} ({100*r['recall']:.0f}%)")


if a.grid:
    out = []
    for near, sec, margin, drift in itertools.product([0.25, 0.35, 0.5, 0.7], [1.5, 2.0, 3.0, 4.0], [0.0, 0.3, 0.6], ["track", "film", "allsteps"]):
        rows = run(near, sec, margin, drift)
        out.append({"near": near, "sec": sec, "margin": margin, "drift": drift, "rows": rows})
        show(f"near={near} sec={sec} m={margin} {drift}", rows)
    if a.json:
        Path(a.json).write_text(json.dumps(out))
else:
    kw = {}
    for s in a.set:
        k, v = s.split("=")
        kw[k] = v if k == "drift" else float(v)
    show(str(kw), run(**kw))
