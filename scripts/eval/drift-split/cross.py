"""Crossings from the tracker's frames, as tracker reid's crossings(): overlap >= 0.3 of the smaller box for >= 0.2 s."""
import json, gzip, sys, pickle
film = sys.argv[1]; D = "/tmp/claude-0/s/130447061082/scratchpad/split"; run = f"{D}/data/run{film}-clip"
h = json.load(open(f"{run}/header.json"))
def share(p, q):
    ax0, ay0, ax1, ay1 = p[0] - p[2] / 2, p[1] - p[3] / 2, p[0] + p[2] / 2, p[1] + p[3] / 2
    bx0, by0, bx1, by1 = q[0] - q[2] / 2, q[1] - q[3] / 2, q[0] + q[2] / 2, q[1] + q[3] / 2
    iw, ih = min(ax1, bx1) - max(ax0, bx0), min(ay1, by1) - max(ay0, by0)
    if iw <= 0 or ih <= 0: return 0.0
    return iw * ih / min(p[2] * p[3], q[2] * q[3])
open_, done = {}, []
spans = {t["track_id"]: (t["first_t"], t["last_t"]) for t in h["tracks"]}
for it in h["chunks"]["items"]:
    for f in json.load(gzip.open(f"{run}/chunks/{it['index']:04d}.json.gz"))["frames"]:
        ds = f["dets"]
        for i in range(len(ds)):
            for j in range(i + 1, len(ds)):
                if share(ds[i]["box"], ds[j]["box"]) < 0.3: continue
                a, b = sorted((ds[i]["track_id"], ds[j]["track_id"]))
                sp = open_.get((a, b))
                if sp and f["t"] - sp[1] <= 0.5: sp[1] = f["t"]; continue
                if sp: done.append((a, b, sp[0], sp[1]))
                open_[(a, b)] = [f["t"], f["t"]]
done += [(a, b, s[0], s[1]) for (a, b), s in open_.items()]
done = sorted((c for c in done if c[3] - c[2] >= 0.2), key=lambda c: c[2])
pickle.dump({"cross": done, "spans": spans}, open(f"{D}/cross-{film}.pkl", "wb"))
print(film, "crossings", len(done))
