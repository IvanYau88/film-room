"""Train switch models on the first half of 11-11's points, pick the cut-off there (out-of-fold, grouped by
point), then score once on the second half with switch-eval's definitions.
Usage: python model.py FEAT.npz RESULT_DIR NAMING [--half-points 13]"""

import argparse
import json
from pathlib import Path

import numpy as np
from sklearn.ensemble import GradientBoostingClassifier
from sklearn.linear_model import LogisticRegression
from sklearn.model_selection import GroupKFold
from sklearn.pipeline import make_pipeline
from sklearn.preprocessing import StandardScaler

from film_room_tracker import switch_eval

ap = argparse.ArgumentParser()
ap.add_argument("feat")
ap.add_argument("result")
ap.add_argument("naming")
ap.add_argument("--half-points", type=int, default=13)
ap.add_argument("--json")
a = ap.parse_args()

z = np.load(a.feat)
X, meta, names = z["X"], z["meta"], [str(n) for n in z["names"]]
cuts = list(z["cuts"])
boundary = cuts[a.half_points - 1]  # points 0..half-1 are the first half
tid, oid, s, e, y, known, point = (meta[:, k] for k in range(7))
first, second = s < boundary, s >= boundary
header = json.loads((Path(a.result) / "header.json").read_text(encoding="utf-8"))
naming = json.loads(Path(a.naming).read_text(encoding="utf-8"))
W = switch_eval.WINDOW_SEC
orig_truth = switch_eval.truth_switches


def evaluate(kind, checks, half, cut_list):
    inside = (lambda t: t < boundary) if half == "first" else (lambda t: t >= boundary)
    switch_eval.truth_switches = lambda n: [x for x in orig_truth(n) if inside(x[1])]
    try:
        if kind == "swap":
            h = {"swap_checks": [c for c in header.get("swap_checks") or [] if inside(c["start_t"])]}
        else:
            h = {"switch_checks": [c for c in checks if inside(c["start_t"])]}
        return switch_eval.score(h, naming, kind, cut_list)
    finally:
        switch_eval.truth_switches = orig_truth


def as_checks(scores, mask):
    """Scored candidates to checks, one per track and stretch: the surest kept, others within the window of
    a kept one on the same track dropped (as switch_checks checks each stretch of a track once)."""
    order = [i for i in np.argsort(-scores) if mask[i]]
    kept: dict[int, list[tuple[float, float]]] = {}
    out = []
    for i in order:
        t = int(tid[i])
        if any(ks - W <= e[i] and s[i] <= ke + W for ks, ke in kept.get(t, [])):
            continue
        kept.setdefault(t, []).append((s[i], e[i]))
        out.append({"track": t, "start_t": float(s[i]), "end_t": float(e[i]), "score": float(scores[i])})
    return out


def fmt(name, r):
    p = "-" if r["precision"] is None else f"{100 * r['precision']:.0f}%"
    cut = "all" if r["cut"] is None else f"{r['cut']:.3g}"
    return (f"  {name:28s} {cut:>7}  checks {r['checks']:5d}  right {r['right']:4d}  wrong {r['wrong']:4d}  "
            f"unknown {r['unknown']:4d}  precision {p:>4}  found {r['found']:3d}/{r['switches']} ({100 * r['recall']:.0f}%)")


def models():
    return {
        "logistic": make_pipeline(StandardScaler(), LogisticRegression(C=1.0, max_iter=2000)),
        "boosted trees": GradientBoostingClassifier(
            max_depth=3, n_estimators=200, learning_rate=0.05, subsample=0.8, random_state=0
        ),
    }


swap_first = evaluate("swap", None, "first", [None, -0.5, -0.4, -0.3])
swap_second = evaluate("swap", None, "second", [None, -0.5, -0.4, -0.3])
bar_first, bar_second = swap_first[0], swap_second[0]
print(f"half boundary {boundary:.1f} s (points 1-{a.half_points} | {a.half_points + 1}-{len(cuts) + 1})")
print(f"train rows (first half, known): {int((first & (known == 1)).sum())}, switches among them {int(y[first & (known == 1)].sum())}")
report = {"boundary": boundary, "swap_first": swap_first, "swap_second": swap_second, "models": {}}

groups = point
train = first & (known == 1)
for name, _ in models().items():
    # Out-of-fold scores on the first half (5 folds of whole points) to pick the cut-off.
    oof = np.full(len(y), np.nan)
    pts = np.unique(point[first])
    for k, (tr_p, te_p) in enumerate(GroupKFold(5).split(pts, groups=pts)):
        tr_pts, te_pts = set(pts[tr_p]), set(pts[te_p])
        m = models()[name]
        tr = train & np.isin(point, list(tr_pts))
        m.fit(X[tr], y[tr])
        te = first & np.isin(point, list(te_pts))
        oof[te] = m.predict_proba(X[te])[:, 1]
    oof_checks = as_checks(np.nan_to_num(oof, nan=-1), first)
    grid = sorted({round(q, 4) for q in np.quantile([c["score"] for c in oof_checks], np.linspace(0.5, 0.995, 60))})
    rows = evaluate("switch", oof_checks, "first", grid)
    ok = [r for r in rows if r["precision"] is not None and r["precision"] >= bar_first["precision"]]
    pick = max(ok, key=lambda r: (r["found"], r["precision"])) if ok else max(rows, key=lambda r: r["precision"] or 0)
    cut = pick["cut"]
    # Final model on every known first-half candidate, scored once on the second half.
    m = models()[name]
    m.fit(X[train], y[train])
    scores = m.predict_proba(X)[:, 1]
    sec_checks = as_checks(scores, second)
    sec_rows = evaluate("switch", sec_checks, "second", [cut])
    print(f"\n== {name}: cut-off {cut:.4g} picked on the first half (out-of-fold)")
    print(fmt("first half (out-of-fold)", pick))
    print(fmt("second half (held out)", sec_rows[0]))
    passed = sec_rows[0]["found"] >= 2 * bar_second["found"] and (sec_rows[0]["precision"] or 0) >= bar_second["precision"]
    print(f"  ship rule on the second half vs swap all ({bar_second['found']} at {100 * bar_second['precision']:.0f}%):",
          "PASS" if passed else "fail")
    if name == "logistic":
        lr = m.named_steps["logisticregression"]
        weights = dict(zip(names, lr.coef_[0].round(3).tolist(), strict=True))
        print("  weights (per standard deviation):", weights, "intercept", round(float(lr.intercept_[0]), 3))
        extra = {"weights": weights, "intercept": float(lr.intercept_[0]),
                 "mean": m.named_steps["standardscaler"].mean_.tolist(), "scale": m.named_steps["standardscaler"].scale_.tolist()}
    else:
        imp = dict(zip(names, m.feature_importances_.round(3).tolist(), strict=True))
        print("  importances:", dict(sorted(imp.items(), key=lambda kv: -kv[1])))
        extra = {"importances": imp}
    # The whole curve on the second half too, for the record (not used to pick anything).
    curve = evaluate("switch", sec_checks, "second", grid)
    report["models"][name] = {"cut": cut, "first": pick, "second": sec_rows[0], "passed": passed,
                              "first_curve": rows, "second_curve": curve, **extra}

print("\n== swap checks")
for r in swap_first:
    print(fmt("first half", r))
for r in swap_second:
    print(fmt("second half", r))
print("\n== switch_checks alone (PR settings, from the reid header)")
sc = header.get("switch_checks") or []
for half in ("first", "second"):
    for r in evaluate("switch", sc, half, [None, 2.0, 2.5, 3.0, 4.0, 5.0]):
        print(fmt(f"{half} half", r))
if a.json:
    Path(a.json).write_text(json.dumps(report, indent=1, default=float))
