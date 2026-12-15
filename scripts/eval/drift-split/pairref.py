"""Swap test at crossings with each player's look from crops named earlier in the film (other tracks), name-free features."""
import sys, pickle, numpy as np
sys.path.insert(0, "/tmp/claude-0/s/130447061082/scratchpad/split/py")
from split import tracks, truth_crops, truth_export, score, curve, swapcheck_points
from pair import featsets, dist, D
film = sys.argv[1]
tr, t, pl, FS = featsets(film)
by = tracks(tr, t)
cr = pickle.load(open(f"{D}/cross-{film}.pkl", "rb"))
truths = {"crops": truth_crops(by, t, pl)}
if film != "1109": truths["export"] = truth_export(film)
def run(fs, alpha):
    kind, X = fs
    mean = (lambda s: tuple(Y[s].mean(0) for Y in X)) if kind == "mix" else (lambda s: X[s].mean(0))
    def win(k, t0, t1):
        if k not in by: return None
        ix = by[k]; s = ix[(t[ix] >= t0) & (t[ix] <= t1)]
        return s if len(s) >= 2 else None
    pts = []
    for a, b, s0, s1 in cr["cross"]:
        sp = cr["spans"]
        if sp[a][0] > s0 - .3 or sp[b][0] > s0 - .3 or sp[a][1] < s1 + .3 or sp[b][1] < s1 + .3: continue
        w = [win(a, s0 - 2, s0 - .3), win(b, s0 - 2, s0 - .3), win(a, s1 + .3, s1 + 2), win(b, s1 + .3, s1 + 2)]
        if any(x is None for x in w): continue
        ab, bb, aa, ba = (mean(x) for x in w)
        kept = dist(kind, ab, aa) + dist(kind, bb, ba); sw = dist(kind, ab, ba) + dist(kind, bb, aa)
        # who each was just before (the name the coach gave), and that player's look from other tracks earlier on
        pa, pb = np.bincount(pl[w[0]]).argmax(), np.bincount(pl[w[1]]).argmax()
        if alpha > 0 and pa != pb:
            ra = (pl == pa) & (t < s0 - 5) & (tr != a) & (tr != b); rb = (pl == pb) & (t < s0 - 5) & (tr != a) & (tr != b)
            if ra.sum() >= 4 and rb.sum() >= 4:
                RA, RB = mean(np.nonzero(ra)[0]), mean(np.nonzero(rb)[0])
                kept += alpha * (dist(kind, RA, aa) + dist(kind, RB, ba)); sw += alpha * (dist(kind, RA, ba) + dist(kind, RB, aa))
        r = sw / (kept + 1e-9)
        for k in (a, b): pts.append((k, (s0 + s1) / 2, -r))
    return pts
for tname, truth in truths.items():
    print(f"== {film} truth={tname}")
    for which in ("clip", "reid"):
        pts, hit, s, tru = score(swapcheck_points(film, which), truth, by, t)
        r = curve(pts, hit, s, tru)[0]
        print(f"  swap_checks-{which}: in-scope truth {len(tru)}; flag-points {r[0]} right {r[1]} prec {r[2]:.2f} recall {r[3]:.2f}")
    for name in ("col", "mnv2ul", "col+mnv2ul"):
        for alpha in (0, 1, 3):
            pts, hit, s, tru = score(run(FS[name], alpha), truth, by, t)
            rs = curve(pts, hit, s, tru, (50, 92, 166, 250))
            print(f"  ref[{name},a={alpha}] cand {len(pts)} base {hit.mean():.3f} in-scope truth {len(tru)} |", " ".join(f"top{r[0]} p{r[2]:.2f} r{r[3]:.2f}" for r in rs), flush=True)
