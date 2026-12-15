import json, sys, collections
import numpy as np
ROOT = "/mnt/user-data/uploads/Film Room"
def swaps(film, gap=3.0):
    d = json.load(open(f"{ROOT}/naming-{film}/naming-{film}.json"))
    by = collections.defaultdict(list)
    for l in d["labels"]: by[l["trackId"]].append(l)
    out = []
    for tid, ls in by.items():
        ls.sort(key=lambda l: l["startT"])
        for x, y in zip(ls, ls[1:]):
            if x["playerId"] != y["playerId"] and y["startT"] - x["endT"] <= gap:
                out.append((tid, (x["endT"] + y["startT"]) / 2, x["playerId"], y["playerId"], y["startT"] - x["endT"]))
    return d, by, out
if __name__ == "__main__":
    for f in sys.argv[1:]:
        d, by, s = swaps(f)
        allpairs = sum(1 for ls in by.values() for x, y in zip(sorted(ls,key=lambda l:l['startT']), sorted(ls,key=lambda l:l['startT'])[1:]) if x['playerId']!=y['playerId'])
        print(f, "labels", len(d["labels"]), "named tracks", len(by), "swaps(gap<=3s)", len(s), "all X->Y changes", allpairs, "gaps", np.percentile([x[4] for x in s],[50,90]) if s else None)
