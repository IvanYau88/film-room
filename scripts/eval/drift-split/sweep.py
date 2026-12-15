import sys; sys.path.insert(0, "/tmp/claude-0/s/130447061082/scratchpad/split/py")
from split import *
film = sys.argv[1]; feat = sys.argv[2]; modes = sys.argv[3].split(",")
tr, t, pl, F, G = load(film, feat)
by = tracks(tr, t); truth = truth_crops(by, t, pl)
for mode in modes:
  for W in (1.5, 2.5, 4.0):
    for norm in (True, False):
      for near in (None, 0.5, 1.0):
        cp = changepoints(by, t, feats_of(F, G, mode), W=W, norm=norm, G=G, near=near)
        pts, hit, s, tru = score(cp, truth, by, t)
        rs = curve(pts, hit, s, tru, (50, 100, 166))
        print(mode, W, norm, near, f"cand {len(pts)} base {hit.mean():.3f} |", " ".join(f"top{r[0]} p{r[2]:.2f} r{r[3]:.2f}" for r in rs), flush=True)
