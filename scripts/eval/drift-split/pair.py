"""Swap test at crossings (kept vs swapped pairing, as swap_checks) on name-free features; scored like the splitter."""
import sys, pickle, numpy as np, collections
sys.path.insert(0, "/tmp/claude-0/s/130447061082/scratchpad/split/py")
from split import load, tracks, truth_crops, truth_export, score, curve, swapcheck_points, chi2
D = "/tmp/claude-0/s/130447061082/scratchpad/split"

def featsets(film):
    tr, t, pl, F, G = load(film, "col")
    E = np.load(f"{D}/mnv2-{film}.npy").astype(np.float32)
    E /= np.linalg.norm(E, axis=2, keepdims=True) + 1e-9
    return tr, t, pl, {"col": ("hist", F[:, :144]), "mnv2g": ("cos", E[:, 0]), "mnv2ul": ("cos", np.concatenate([E[:, 1], E[:, 2]], 1) / np.sqrt(2)),
                       "col+mnv2ul": ("mix", (F[:, :144], np.concatenate([E[:, 1], E[:, 2]], 1) / np.sqrt(2)))}

def dist(kind, a, b):
    if kind == "hist": return float(chi2(a, b))
    if kind == "cos": return 1 - float(a @ b / (np.linalg.norm(a) * np.linalg.norm(b) + 1e-9))
    return dist("hist", a[0], b[0]) + 2 * dist("cos", a[1], b[1])

def pair_points(film, by, t, fs, W=2.0, M=0.3, need=2, agg="mean"):
    cr = pickle.load(open(f"{D}/cross-{film}.pkl", "rb"))
    kind, X = fs
    def look(k, t0, t1):
        if k not in by: return None
        ix = by[k]; s = ix[(t[ix] >= t0) & (t[ix] <= t1)]
        if len(s) < need: return None
        f = (lambda Y: np.median(Y[s], 0)) if agg == "median" else (lambda Y: Y[s].mean(0))
        return tuple(f(Y) for Y in X) if kind == "mix" else f(X)
    pts = []
    for a, b, s0, s1 in cr["cross"]:
        sp = cr["spans"]
        if sp[a][0] > s0 - M or sp[b][0] > s0 - M or sp[a][1] < s1 + M or sp[b][1] < s1 + M: continue
        ab, bb, aa, ba = look(a, s0 - W, s0 - M), look(b, s0 - W, s0 - M), look(a, s1 + M, s1 + W), look(b, s1 + M, s1 + W)
        if any(v is None for v in (ab, bb, aa, ba)): continue
        kept = dist(kind, ab, aa) + dist(kind, bb, ba); sw = dist(kind, ab, ba) + dist(kind, bb, aa)
        r = sw / (kept + 1e-9)
        for k in (a, b): pts.append((k, (s0 + s1) / 2, -r))
    return pts

if __name__ == "__main__":
    film = sys.argv[1]
    tr, t, pl, FS = featsets(film)
    by = tracks(tr, t)
    cr = pickle.load(open(f"{D}/cross-{film}.pkl", "rb"))
    for tname, truth in (("crops", truth_crops(by, t, pl)), ("export", truth_export(film))):
        # ceiling: truth points with a crossing on that track within 2 s whose partner has crops near it
        cb = collections.defaultdict(list)
        for a, b, s0, s1 in cr["cross"]: cb[a].append((b, s0, s1)); cb[b].append((a, s0, s1))
        near = sum(1 for g in truth if any(s0 - 2 <= g[1] <= s1 + 2 for _, s0, s1 in cb.get(g[0], [])))
        nearp = sum(1 for g in truth if any(s0 - 2 <= g[1] <= s1 + 2 and o in by for o, s0, s1 in cb.get(g[0], [])))
        print(f"== {film} truth={tname} n={len(truth)}; with a crossing within 2 s: {near}; partner named: {nearp}")
        for which in ("clip", "reid"):
            pts, hit, s, tru = score(swapcheck_points(film, which), truth, by, t)
            r = curve(pts, hit, s, tru)[0]
            print(f"  swap_checks-{which}: in-scope truth {len(tru)}; flag-points {r[0]} right {r[1]} prec {r[2]:.2f} recall {r[3]:.2f}")
        for name, fs in FS.items():
            for agg in ("mean", "median"):
                pts, hit, s, tru = score(pair_points(film, by, t, fs, agg=agg), truth, by, t)
                rs = curve(pts, hit, s, tru, (50, 92, 166, 250, 400))
                thr = [(th, (s >= -th).sum(), hit[s >= -th].sum()) for th in (0.5, 0.6, 0.75, 0.9)]
                print(f"  pair[{name},{agg}] cand {len(pts)} base {hit.mean():.3f} |", " ".join(f"top{r[0]} p{r[2]:.2f} r{r[3]:.2f}" for r in rs), "| ratio<=:", " ".join(f"{a}:{b}/{c}" for a, b, c in [(x, z, y) for x, y, z in thr]), flush=True)
