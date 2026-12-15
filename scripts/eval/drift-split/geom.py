"""Box geometry per crop and crossing context (another box near) from the tracker's own frames."""
import numpy as np, json, gzip, sys, bisect
film = sys.argv[1]
D = "/tmp/claude-0/s/130447061082/scratchpad/split"
run = f"{D}/data/run{film}-clip"
h = json.load(open(f"{run}/header.json"))
z = np.load(f"/mnt/user-data/uploads/Film Room/reid-all/crops-{film}j.npz")
tr, tt = z["track"], z["t"]
want = {}
for i, (k, t) in enumerate(zip(tr.tolist(), tt.tolist())): want.setdefault(round(t, 2), []).append((i, k))
times, frames = [], []
for it in h["chunks"]["items"]:
    c = json.load(gzip.open(f"{run}/chunks/{it['index']:04d}.json.gz"))
    for f in c["frames"]:
        times.append(f["t"]); frames.append([(d["track_id"], *d["box"]) for d in f["dets"]])
times = np.array(times)
n = len(tr)
out = np.full((n, 6), np.nan, np.float32)  # h_rel, aspect, mindist(h units) at t, min over +-1s, n within 1.5h, h_abs
def near(fi, k):
    fr = frames[fi]; me = [d for d in fr if d[0] == k]
    if not me: return None
    _, cx, cy, w, hh = me[0]
    ds = [np.hypot((d[1] - cx) * 16 / 9, d[2] - cy) / max(hh, 1e-4) for d in fr if d[0] != k]
    hs = [d[4] for d in fr]
    return cx, cy, w, hh, (min(ds) if ds else 99.0), sum(1 for x in ds if x < 1.5), float(np.median(hs))
for i in range(n):
    fi = int(np.argmin(np.abs(times - tt[i]))) if False else min(max(bisect.bisect_left(times.tolist() if False else times, tt[i]), 0), len(times) - 1)
    if fi > 0 and abs(times[fi - 1] - tt[i]) < abs(times[fi] - tt[i]): fi -= 1
    r = near(fi, int(tr[i]))
    if r is None: continue
    cx, cy, w, hh, md, cnt, medh = r
    mins = [md]
    for dfi in range(-15, 16, 3):
        j = fi + dfi
        if 0 <= j < len(frames):
            q = near(j, int(tr[i]))
            if q: mins.append(q[4])
    out[i] = [hh / medh, w * 16 / 9 / hh, md, min(mins), cnt, hh]
np.save(f"{D}/geom-{film}.npy", out)
print(film, "missing", int(np.isnan(out[:, 0]).sum()), "of", n, "near<1.5h at t:", float(np.nanmean(out[:, 2] < 1.5)))
