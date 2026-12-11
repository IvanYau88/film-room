"""Which appearance model names players across scene cuts best, judged on a film no model trained on.

Train on every named crop of the training films (11-9, 11-11). Test on 10-21, held out of all re-ID training:
each player's first named track in a shot is ranked against every player's look from earlier shots (players
named on a track on screen at the same time left out). Prints first / top-3 per model, next to the colour look
and the production reid-cnn look already in the 10-21 export.

    python gpu_train2.py --train crops-1111j.npz crops-1109j.npz --test crops-1021.npz names-1021.json \
        --color run1021/header.json --models small resnet50 clip
"""
import argparse, json, time
from collections import defaultdict

import numpy as np
import torch
import torch.nn.functional as F

import gpu_train as g  # the models, training loop and embedding of the first comparison

g.rng = np.random.default_rng(0)
torch.manual_seed(0)


def evaluate(A, feats, export):
    """First and top-3 rank of the right player, every shot after the first (the naming situation)."""
    ex = json.load(open(export)); tr = {t["trackId"]: t for t in ex["tracks"]}
    tp, ts = {}, {}
    for p, t, s in zip(A["player"], A["track"], A["shot"]):
        tp[int(t)] = int(p); ts[int(t)] = int(s)
    tracks = sorted((t for t in tp if t in tr), key=lambda t: tr[t]["firstT"]); first = {}
    for t in tracks:
        first.setdefault((tp[t], ts[t]), t)
    n = top1 = top3 = 0; ranks = []
    for (p, s), q in first.items():
        if s < 1 or q not in feats:
            continue
        gal = defaultdict(list)
        for t in tracks:
            if ts[t] < s and t in feats:
                gal[tp[t]].append(feats[t])
        if p not in gal:
            continue
        qa, qb = tr[q]["firstT"], tr[q]["lastT"]
        busy = {tp[t] for t in tracks if t != q and ts[t] == s and tr[t]["firstT"] <= qb and qa <= tr[t]["lastT"]}
        c = [k for k in gal if k == p or k not in busy]
        protos = {k: np.mean(gal[k], 0) for k in c}
        d = {k: float(np.linalg.norm(feats[q] / (np.linalg.norm(feats[q]) + 1e-9) - protos[k] / (np.linalg.norm(protos[k]) + 1e-9))) for k in c}
        order = sorted(c, key=d.get); r = order.index(p)
        margin = d[order[1]] - d[order[0]] if len(order) > 1 else 9.0
        n += 1; top1 += r == 0; top3 += r < 3; ranks.append((r == 0, margin))
    ranks.sort(key=lambda x: -x[1]); keep = ranks[: int(0.75 * len(ranks))]
    sure = 100 * sum(k for k, _ in keep) / max(len(keep), 1)
    return f"{top1}/{n} first ({100 * top1 / max(n, 1):.0f}%), top 3 {100 * top3 / max(n, 1):.0f}%, surest 75%: {sure:.0f}% right"


def score_all(A, feats, export):
    """Every named track in a later shot, nearest player from earlier shots; right at shares answered."""
    ex = json.load(open(export)); tr = {t["trackId"]: t for t in ex["tracks"]}
    tp = {int(t): int(p) for p, t in zip(A["player"], A["track"])}
    ts = {int(t): int(s) for s, t in zip(A["shot"], A["track"])}
    u = lambda v: v / (np.linalg.norm(v) + 1e-9)  # noqa: E731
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
        d = {k: float(np.linalg.norm(u(feats[q]) - u(np.mean(gal[k], 0)))) for k in c}
        o = sorted(c, key=d.get)
        rows.append((o[0] == tp[q], d[o[1]] - d[o[0]] if len(o) > 1 else 9))
    rows.sort(key=lambda r: -r[1]); n = len(rows)
    return f"all {n} tracks right at share answered " + "  ".join(
        f"{int(f * 100)}%:{100 * np.mean([r[0] for r in rows[:max(1, int(f * n))]]):.0f}" for f in (0.5, 0.75, 0.9, 1.0))


if __name__ == "__main__":
    ap = argparse.ArgumentParser()
    ap.add_argument("--train", nargs="+", required=True)
    ap.add_argument("--test", nargs=2, required=True, metavar=("CROPS", "EXPORT"))
    ap.add_argument("--color", help="the test film's tracker header.json, for the colour look")
    ap.add_argument("--models", nargs="+", default=["small", "resnet50", "clip"])
    ap.add_argument("--epochs-scale", type=float, default=1.0)
    a = ap.parse_args()
    names, imgs, labs = [], [], []
    for path in a.train:
        B = g.load(path)
        for p in B["player_ids"][B["player"]]:
            if p not in names:
                names.append(p)
            labs.append(names.index(p))
        imgs.append(B["images"])
    imgs = np.concatenate(imgs); labs = np.array(labs)
    T = g.load(a.test[0])
    print("device", g.dev, "train crops", len(imgs), "players", len(names), "test crops", len(T["images"]), flush=True)
    ex = json.load(open(a.test[1]))
    look = {t["trackId"]: np.array(t["look"]) for t in ex["tracks"] if t.get("look")}
    print(f"production look ({ex.get('appearanceMethod')}):", evaluate(T, look, a.test[1]), "|", score_all(T, look, a.test[1]), flush=True)
    if a.color:
        h = json.load(open(a.color))
        col = {t["track_id"]: np.array(t["appearance"]["vector"]) for t in h["tracks"] if (t.get("appearance") or {}).get("vector")}
        print("colour look:", evaluate(T, col, a.test[1]), "|", score_all(T, col, a.test[1]), flush=True)
    for kind in a.models:
        ep, lr = {"small": (10, 2e-3), "resnet50": (12, 3.5e-4), "clip": (12, 1e-5)}[kind]
        model = g.Small(len(names)) if kind == "small" else g.Backbone(kind, len(names))
        print(f"{kind}: training", flush=True); t0 = time.time()
        model = g.train(model, imgs, labs, max(1, round(ep * a.epochs_scale)), lr)
        E = g.embed_all(model, T["images"])
        feats = {int(t): E[T["track"] == t].mean(0) for t in np.unique(T["track"])}
        print(f"{kind}:", evaluate(T, feats, a.test[1]), "|", score_all(T, feats, a.test[1]), f"({time.time() - t0:.0f}s)", flush=True)
        torch.save(model.state_dict(), f"reid-{kind}.pt")
