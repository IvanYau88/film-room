"""Change-point splitter on per-crop features, scored against real swaps (crops' players and the coach's fixes)."""
import numpy as np, json, sys, collections
sys.path.insert(0, "/tmp/claude-0/s/130447061082/scratchpad/split/py")
from gt import swaps
D = "/tmp/claude-0/s/130447061082/scratchpad/split"
TOL = 2.0

def load(film, feat="col"):
    z = np.load(f"/mnt/user-data/uploads/Film Room/reid-all/crops-{film}j.npz")
    F = np.load(f"{D}/{feat}-{film}.npy") if feat else None
    G = np.load(f"{D}/geom-{film}.npy")
    return z["track"], z["t"], z["player"], F, G

def tracks(tr, t):
    by = collections.defaultdict(list)
    for i in np.lexsort((t, tr)): by[int(tr[i])].append(i)
    return {k: np.array(v) for k, v in by.items()}

def truth_crops(by, t, pl):
    out = []
    for k, ix in by.items():
        p = pl[ix]
        for j in np.nonzero(p[1:] != p[:-1])[0]:
            out.append((k, (t[ix[j]] + t[ix[j + 1]]) / 2, t[ix[j]], t[ix[j + 1]]))
    return out

def truth_export(film):
    _, lab, s = swaps(film, gap=1e9)
    out = []
    for k, ls in lab.items():
        ls = sorted(ls, key=lambda l: l["startT"])
        for x, y in zip(ls, ls[1:]):
            if x["playerId"] != y["playerId"]: out.append((k, (x["endT"] + y["startT"]) / 2, x["endT"], y["startT"]))
    return out

def in_scope(by, t, k, tc, need=2, w=2.5):
    if k not in by: return False
    tt = t[by[k]]
    return ((tt >= tc - w) & (tt < tc)).sum() >= need and ((tt > tc) & (tt <= tc + w)).sum() >= need

def score(points, truth, by, t):
    """points: list of (track, time, score). Returns precision/recall curve rows over thresholds."""
    truth = [g for g in truth if in_scope(by, t, g[0], g[1])]
    pts = [p for p in points if in_scope(by, t, p[0], p[1])]
    gt_by = collections.defaultdict(list)
    for g in truth: gt_by[g[0]].append(g)
    hit = np.array([any(g[2] - TOL <= p[1] <= g[3] + TOL for g in gt_by.get(p[0], [])) for p in pts], bool)
    s = np.array([p[2] for p in pts])
    return pts, hit, s, truth

def recall_of(pts, truth):
    by = collections.defaultdict(list)
    for p in pts: by[p[0]].append(p[1])
    return sum(1 for g in truth if any(g[2] - TOL <= x <= g[3] + TOL for x in by.get(g[0], []))) / max(1, len(truth))

def curve(pts, hit, s, truth, qs=(None,)):
    rows = []
    order = np.argsort(-s)
    for n in qs:
        sel = order if n is None else order[:n]
        P = [pts[i] for i in sel]
        rows.append((len(sel), hit[sel].sum(), hit[sel].mean() if len(sel) else 0, recall_of(P, truth)))
    return rows

# ---- the splitter ----
def chi2(a, b):
    return 0.5 * np.sum((a - b) ** 2 / (a + b + 1e-9), axis=-1)

def feats_of(F, G, mode):
    parts = []
    if "c" in mode: parts.append(("hist", F[:, :144]))
    if "s" in mode: parts.append(("vec", F[:, 144:147] * 4))
    if "g" in mode: parts.append(("vec", np.stack([np.log(G[:, 0]), np.log(G[:, 1])], 1)))
    if "e" in mode: parts.append(("cos", F))
    return parts

def changepoints(by, t, parts, W=2.0, gap=0.3, minside=3, nms=2.0, norm=True, G=None, near=None):
    out = []
    for k, ix in by.items():
        tt = t[ix]
        if len(ix) < 2 * minside: continue
        cand = []
        for j in range(minside, len(ix) - minside + 1):
            tc = (tt[j - 1] + tt[j]) / 2
            L = ix[(tt >= tc - W) & (tt < tc - gap / 2)]
            R = ix[(tt > tc + gap / 2) & (tt <= tc + W)]
            if len(L) < minside or len(R) < minside: continue
            d = 0.0
            for kind, X in parts:
                a, b = X[L].mean(0), X[R].mean(0)
                if kind == "hist": d += chi2(a, b)
                elif kind == "vec": d += float(np.linalg.norm(a - b)) * 0.1
                else:
                    a = np.median(X[L], 0); b = np.median(X[R], 0)
                    d += 1 - float(a @ b / (np.linalg.norm(a) * np.linalg.norm(b) + 1e-9))
            if near is not None:
                w = ix[(tt >= tc - 1) & (tt <= tc + 1)]
                if len(w) == 0 or np.nanmin(G[w, 3]) > near: continue
            cand.append((tc, d))
        if not cand: continue
        ds = np.array([c[1] for c in cand])
        base = np.median(ds) if norm else 1.0
        # peaks with suppression
        order = np.argsort(-ds); taken = []
        for i in order:
            if all(abs(cand[i][0] - x) > nms for x in taken):
                taken.append(cand[i][0]); out.append((k, cand[i][0], ds[i] / (base + 1e-6)))
    return out

def swapcheck_points(film, which="clip"):
    h = json.load(open(f"{D}/data/run{film}-{which}/header.json"))
    pts = []
    for c in h.get("swap_checks") or []:
        tc = (c["start_t"] + c["end_t"]) / 2
        for k in (c["a"], c["b"]): pts.append((k, tc, -c["ratio"]))
    return pts

if __name__ == "__main__":
    film = sys.argv[1]; mode = sys.argv[2] if len(sys.argv) > 2 else "c"
    feat = "col" if "e" not in mode else sys.argv[3]
    tr, t, pl, F, G = load(film, feat)
    by = tracks(tr, t)
    for name, truth in (("crops", truth_crops(by, t, pl)), ("export", truth_export(film))):
        print(f"== {film} truth={name} n={len(truth)}")
        for which in ("clip", "reid"):
            pts, hit, s, tru = score(swapcheck_points(film, which), truth, by, t)
            r = curve(pts, hit, s, tru)[0]
            print(f"swap_checks-{which}: in-scope truth {len(tru)}; flags {r[0]} right {r[1]} prec {r[2]:.2f} recall {r[3]:.2f}")
        cp = changepoints(by, t, feats_of(F, G, mode))
        pts, hit, s, tru = score(cp, truth, by, t)
        print(f"splitter[{mode}] candidates {len(pts)} base precision {hit.mean():.3f}")
        for r in curve(pts, hit, s, tru, (25, 50, 100, 166, 250, 400, 800)):
            print(f"  top {r[0]}: right {r[1]} prec {r[2]:.2f} recall {r[3]:.2f}")
