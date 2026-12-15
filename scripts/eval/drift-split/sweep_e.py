import sys; sys.path.insert(0, "/tmp/claude-0/s/130447061082/scratchpad/split/py")
from split import *
film = sys.argv[1]
tr, t, pl, F, G = load(film, "col")
E = np.load(f"{D}/mnv2-{film}.npy").astype(np.float32); E /= np.linalg.norm(E, axis=2, keepdims=True) + 1e-9
by = tracks(tr, t); truth = truth_crops(by, t, pl)
for name, parts in (("mnv2g", [("cos", E[:, 0])]), ("mnv2ul", [("cos", np.concatenate([E[:, 1], E[:, 2]], 1))]), ("col+mnv2ul", [("hist", F[:, :144]), ("cos", np.concatenate([E[:, 1], E[:, 2]], 1))])):
  for W in (2.5, 4.0):
    cp = changepoints(by, t, parts, W=W, norm=False)
    pts, hit, s, tru = score(cp, truth, by, t)
    rs = curve(pts, hit, s, tru, (50, 100, 166, 400))
    print(name, W, f"cand {len(pts)} base {hit.mean():.3f} |", " ".join(f"top{r[0]} p{r[2]:.2f} r{r[3]:.2f}" for r in rs), flush=True)
