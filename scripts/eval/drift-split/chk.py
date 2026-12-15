import numpy as np, collections, sys
sys.path.insert(0, "/tmp/claude-0/s/130447061082/scratchpad/split/py")
from gt import swaps
z = np.load("/mnt/user-data/uploads/Film Room/reid-all/crops-1111j.npz")
d, by, s = swaps("1111", gap=1e9)
ids = list(z["player_ids"]); tr = z["track"]; t = z["t"]; pl = z["player"]
mism = 0
for i in range(0, len(tr), 7):
    ls = [l for l in by[int(tr[i])] if l["startT"] - 0.05 <= t[i] <= l["endT"] + 0.05]
    if not ls or ls[0]["playerId"] != ids[pl[i]]: mism += 1
print("mismatch sample", mism, "of", len(range(0, len(tr), 7)))
multi = [k for k in set(tr.tolist()) if len(set(pl[tr == k].tolist())) > 1]
print("tracks with 2+ players in crops", len(multi), "swap tracks", len({x[0] for x in s}))
cov = sum(1 for x in s if ((tr == x[0]) & (t < x[1])).any() and ((tr == x[0]) & (t > x[1])).any())
print("swaps with crops both sides", cov, "of", len(s))
# named seconds per track
print("crops/track median", np.median(list(collections.Counter(tr.tolist()).values())))
nol = wrong = 0; ex=[]
for i in range(len(tr)):
    ls = [l for l in by[int(tr[i])] if l["startT"] - 0.05 <= t[i] <= l["endT"] + 0.05]
    if not ls: nol += 1; ex.append((int(tr[i]), t[i], [(l['startT'],l['endT']) for l in by[int(tr[i])]]))
    elif all(l["playerId"] != ids[pl[i]] for l in ls): wrong += 1
print("no label", nol, "wrong player", wrong); print(ex[:5])
