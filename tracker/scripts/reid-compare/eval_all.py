"""Every named track of the test film (not just the first per shot): the nearest player from earlier shots, and
how right the surest answers are at several shares answered. Loads the models gpu_train2.py saved.

    python eval_all.py small resnet50 clip      # in the folder gpu_train2.py ran in
"""
import json, sys
from collections import defaultdict
import numpy as np, torch
import gpu_train as g

T = g.load("crops-1021.npz"); ex = json.load(open("names-1021.json")); tr = {t["trackId"]: t for t in ex["tracks"]}
names = []
for p in ("crops-1111j.npz", "crops-1109j.npz"):
    B = np.load(p)
    for q in B["player_ids"][B["player"]]:
        if q not in names:
            names.append(q)
tp = {int(t): int(p) for p, t in zip(T["player"], T["track"])}
ts = {int(t): int(s) for s, t in zip(T["shot"], T["track"])}


def score(feats, label):
    rows = []
    for q in tp:
        s = ts[q]
        if s < 1 or q not in feats or q not in tr:
            continue
        gal = defaultdict(list)
        for t in tp:
            if ts[t] < s and t in feats:
                gal[tp[t]].append(feats[t])
        if tp[q] not in gal:
            continue
        qa, qb = tr[q]["firstT"], tr[q]["lastT"]
        busy = {tp[t] for t in tp if t != q and ts[t] == s and t in tr and tr[t]["firstT"] <= qb and qa <= tr[t]["lastT"]}
        c = [k for k in gal if k == tp[q] or k not in busy]
        u = lambda v: v / (np.linalg.norm(v) + 1e-9)  # noqa: E731
        d = {k: float(np.linalg.norm(u(feats[q]) - u(np.mean(gal[k], 0)))) for k in c}
        o = sorted(c, key=d.get)
        rows.append((o[0] == tp[q], d[o[1]] - d[o[0]] if len(o) > 1 else 9))
    rows.sort(key=lambda r: -r[1]); n = len(rows)
    cov = "  ".join(f"{int(f * 100)}%:{100 * np.mean([r[0] for r in rows[:max(1, int(f * n))]]):.0f}" for f in (0.5, 0.75, 0.9, 1.0))
    print(f"{label:12s} {n} tracks   right at share answered  {cov}", flush=True)


score({t["trackId"]: np.array(t["look"]) for t in ex["tracks"] if t.get("look")}, "production")
hh = json.load(open("run1021/header.json"))
score({t["track_id"]: np.array(t["appearance"]["vector"]) for t in hh["tracks"] if (t.get("appearance") or {}).get("vector")}, "colour")
for kind in sys.argv[1:]:
    m = g.Small(len(names)) if kind == "small" else g.Backbone(kind, len(names))
    m.load_state_dict(torch.load(f"reid-{kind}.pt", map_location=g.dev)); m.to(g.dev).eval()
    E = g.embed_all(m, T["images"])
    score({int(t): E[T["track"] == t].mean(0) for t in np.unique(T["track"])}, kind)
