"""Which grid settings pass the ship rule on one half: at some switch cut-off, found >= 2x the swap checks'
found at some swap cut-off, with precision no worse. Prints the swap rows and the best settings.
Usage: python pick.py first|second GRID.json HEADER.json NAMING.json   (GRID from tune.py --grid --json)"""
import json, sys
from film_room_tracker import switch_eval
half = sys.argv[1]
naming = json.load(open(sys.argv[4], encoding="utf-8"))
h = json.load(open(sys.argv[3], encoding="utf-8"))
frames_mid = h["video"]["duration_sec"] / 2
inside = (lambda t: t < frames_mid) if half == "first" else (lambda t: t >= frames_mid)
orig = switch_eval.truth_switches
switch_eval.truth_switches = lambda n: [x for x in orig(n) if inside(x[1])]
h["swap_checks"] = [c for c in h["swap_checks"] if inside(c["start_t"])]
swap = switch_eval.score(h, naming, "swap", [None, -0.5, -0.4, -0.3])
for r in swap: print("swap", r)
grid = json.load(open(sys.argv[2]))
res = []
for g in grid:
    for r in g["rows"]:
        if r["precision"] is None: continue
        for s in swap:
            if s["precision"] is None or s["found"] == 0: continue
            if r["found"] >= 2 * s["found"] and r["precision"] >= s["precision"]:
                res.append((r["found"] / (2 * s["found"]), r["precision"] - s["precision"], g["near"], g["sec"], g["margin"], g["drift"], r["cut"], r["found"], r["precision"], r["checks"], s["cut"], s["found"], s["precision"]))
res.sort(reverse=True)
print(len(res), "passing (setting, cut, swap cut) on", half)
for x in res[:25]: print(x)
