import json, numpy as np

FR = "/mnt/user-data/uploads/Film Room"
FILMS = ["1021", "1026", "1028", "1102", "1104", "1109", "1111", "1114"]


def load(film):
    n = json.load(open(f"{FR}/naming-{film}/naming-{film}.json"))
    cuts = sorted(n["sceneCuts"])
    tracks = {t["trackId"]: t for t in n["tracks"]}
    return n, cuts, tracks


def shot_at(cuts, t):
    return sum(1 for c in cuts if c <= t)


def samples(film, min_cover=0.5):
    """Named tracks with a look, as lookSamples in look-metric.ts."""
    n, cuts, tracks = load(film)
    out = []
    for l in n["labels"]:
        t = tracks.get(l["trackId"])
        if not t or not t.get("look"):
            continue
        span = t["lastT"] - t["firstT"]
        cover = min(l["endT"], t["lastT"]) - max(l["startT"], t["firstT"])
        if span > 0 and cover < min_cover * span:
            continue
        out.append(dict(player=l["playerId"], shot=shot_at(cuts, (t["firstT"] + t["lastT"]) / 2), track=t["trackId"]))
    return out


def all_tracks(film):
    """Every track with a look: id, time span, shot, look, first, last."""
    n, cuts, tracks = load(film)
    rows = []
    for t in n["tracks"]:
        if not t.get("look"):
            continue
        rows.append(dict(id=t["trackId"], a=t["firstT"], b=t["lastT"], shot=shot_at(cuts, (t["firstT"] + t["lastT"]) / 2),
                         look=np.array(t["look"], float),
                         first=np.array(t["firstLook"], float) if t.get("firstLook") else None,
                         last=np.array(t["lastLook"], float) if t.get("lastLook") else None))
    return rows


def copresent_pairs(rows, min_overlap=0.5):
    """Index pairs of tracks on screen together for at least min_overlap s: different people."""
    order = sorted(range(len(rows)), key=lambda i: rows[i]["a"])
    pairs = []
    active = []
    for i in order:
        a = rows[i]["a"]
        active = [j for j in active if rows[j]["b"] > a]
        for j in active:
            if min(rows[i]["b"], rows[j]["b"]) - a >= min_overlap:
                pairs.append((i, j))
        active.append(i)
    return pairs


def whiten(X_by_player, shrink=0.5):
    groups = [np.array(g) for g in X_by_player.values() if len(g) >= 2]
    if len(groups) < 4:
        return None
    d = groups[0].shape[1]
    cov = np.zeros((d, d)); n = 0
    for g in groups:
        c = g - g.mean(0); cov += c.T @ c; n += len(g) - 1
    cov /= n
    tr = np.trace(cov) / d
    s = (1 - shrink) * cov + shrink * tr * np.eye(d)
    w, v = np.linalg.eigh(s)
    return v @ np.diag(1 / np.sqrt(np.maximum(w, tr * 1e-6))) @ v.T


def evaluate(samps, feat, fit_for=None, player_dist="median"):
    """Held-out shot: each shot's named tracks ranked against the players' looks from the other shots.
    feat: track id -> vector. fit_for(shot, train_samps) -> matrix or None. Returns hits, queries, margins list."""
    hits = q = 0
    margins = []
    shots = sorted(set(s["shot"] for s in samps))
    for shot in shots:
        train = [s for s in samps if s["shot"] != shot]
        M = fit_for(shot, train) if fit_for else None
        tf = (lambda x: M @ x) if M is not None else (lambda x: x)
        others = {}
        for s in train:
            others.setdefault(s["player"], []).append(tf(feat[s["track"]]))
        if len(others) < 2:
            continue
        ids = list(others)
        if player_dist == "median":
            P = np.array([np.median(np.array(others[p]), 0) for p in ids])
        for s in samps:
            if s["shot"] != shot or s["player"] not in others:
                continue
            x = tf(feat[s["track"]])
            if player_dist == "median":
                d = np.linalg.norm(P - x, axis=1)
            else:
                d = np.array([np.sort(np.linalg.norm(np.array(others[p]) - x, axis=1))[:player_dist].mean() for p in ids])
            own = d[ids.index(s["player"])]
            other = np.min(np.delete(d, ids.index(s["player"])))
            q += 1
            hits += int(own < other)
            margins.append(np.log(other / max(own, 1e-9)))
    return hits, q, np.array(margins)


def whiten_fit(feat):
    def f(shot, train):
        by = {}
        for s in train:
            by.setdefault(s["player"], []).append(feat[s["track"]])
        return whiten(by)
    return f


def fmt(name, r):
    h, q, m = r
    return f"{name:28s} {100*h/max(q,1):5.1f}% ({h}/{q})  median margin {np.median(m):+.3f}"
