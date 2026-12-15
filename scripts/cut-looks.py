"""Can a player's identity cross a scene cut by looks alone? (diagnostic, not the app)

For every track of the team that starts right after a scene cut (within CUT_SEC), with the coach's player at
its start: is that player's look (median of the looks of their named tracks before the cut, as `linkContext`
builds `playerLooks`) the nearest of all the players named before the cut, and by what margin?
Players "named before the cut" come from the coach's finished names (the most the app could know), so this is
the in-principle ceiling for a look-only carry. The looks are the export's own (the app's), so only 10-21, which
the look model did not train on, is held-out-fair.

    python3 -I scripts/cut-looks.py "<Film Room>" [films...] [--traces DIR] [--out FILE]

With --traces (DIR/<film>-off-mtoff.json from `naming-check.ts --trace`), the players and looks before each cut
are the names the simulated coach had given by then at 5 clicks a point, not the coach's finished names.
"""

import json
import sys
from collections import defaultdict
from pathlib import Path

import numpy as np

CUT_SEC = 1.0
LOOK_MIN_COVER = 0.5  # links.ts DEFAULT_LINKS.lookMinCover


def load(root: Path, film: str):
    d = root / ("bbq" if film == "bbq" else f"naming-{film}")
    naming = json.loads((d / f"naming-{film}.json").read_text())
    players = json.loads((d / f"players-{film}.json").read_text())["players"]
    team = "Texas BBQ" if film == "bbq" else ""
    ours = {p["id"] for p in players if (p.get("team") or "") == team}
    return naming, ours


def shot_of(cuts, t):
    return sum(1 for c in cuts if c <= t)


def analyse(root: Path, film: str, trace: Path | None = None):
    naming, ours = load(root, film)
    cuts = sorted(naming["sceneCuts"])
    hidden = set(naming["hidden"])
    tracks = {t["trackId"]: t for t in naming["tracks"] if t["trackId"] not in hidden}
    labels = [l for l in naming["labels"] if l["playerId"] in ours and l["trackId"] in tracks]
    by_track = defaultdict(list)
    for l in labels:
        by_track[l["trackId"]].append(l)

    def player_at(tid, t):
        for l in by_track.get(tid, []):
            if l["startT"] <= t <= l["endT"]:
                return l["playerId"]
        return None

    # Each named track's look, per player, with the shot it is in (named where its label covers enough of it).
    looks = defaultdict(list)  # player -> [(shot, look)]
    if trace is not None:
        # The run's names, each a whole track; a name counts before a cut when its shot comes before it.
        tr = json.loads(trace.read_text())
        named_in = {}
        for e in tr["events"]:
            for tid in e["named"]:
                named_in[tid] = e["shot"]
        for g in tr["given"]:
            t = tracks.get(g["trackId"])
            if t and t.get("look"):
                looks[g["playerId"]].append((named_in.get(g["trackId"], -1), np.array(t["look"], dtype=float)))
    for l in labels if trace is None else []:
        t = tracks[l["trackId"]]
        span = t["lastT"] - t["firstT"]
        cover = min(l["endT"], t["lastT"]) - max(l["startT"], t["firstT"])
        if t.get("look") and (span <= 0 or cover >= LOOK_MIN_COVER * span):
            looks[l["playerId"]].append((shot_of(cuts, t["firstT"]), np.array(t["look"], dtype=float)))

    rows = []
    for k, c in enumerate(cuts, start=1):
        before = {}
        for p, ls in looks.items():
            prior = [v for s, v in ls if s < k]
            if prior:
                before[p] = np.median(np.stack(prior), axis=0)
        # The players on screen in the last second before the cut: the "same point continues" candidates.
        end_prev = set()
        for tid, t in tracks.items():
            if shot_of(cuts, t["firstT"]) == k - 1 and t["lastT"] >= c - CUT_SEC:
                p = player_at(tid, t["lastT"])
                if p:
                    end_prev.add(p)
        for tid, t in tracks.items():
            if not (c <= t["firstT"] <= c + CUT_SEC):
                continue
            p = player_at(tid, t["firstT"])
            if not p:
                continue
            row = {"film": film, "cut": k, "track": tid, "known": p in before, "onAtCut": p in end_prev,
                   "sec": t["lastT"] - t["firstT"], "hasLook": bool(t.get("look"))}
            if p in before and t.get("look") and len(before) >= 2:
                q = np.array(t["look"], dtype=float)
                dist = {pp: float(np.linalg.norm(q - v)) for pp, v in before.items()}
                order = sorted(dist, key=dist.get)
                other = min(v for pp, v in dist.items() if pp != p)
                row.update(rank=order.index(p) + 1, n=len(before), ratio=other / max(dist[p], 1e-6),
                           dRight=dist[p], dOther=other)
                # Only the players seen in the last second before the cut (when the shot just continues).
                near = {pp: v for pp, v in dist.items() if pp in end_prev}
                if p in near and len(near) >= 2:
                    row["rankAtCut"] = sorted(near, key=near.get).index(p) + 1
                    row["nAtCut"] = len(near)
            if p not in before and t.get("look") and len(before) >= 2:
                # Not named before the cut: whatever look carry would name here is wrong.
                q = np.array(t["look"], dtype=float)
                ds = sorted(float(np.linalg.norm(q - v)) for v in before.values())
                row["falseRatio"] = ds[1] / max(ds[0], 1e-6)
            rows.append(row)
    return rows


def summary(rows, name):
    n = len(rows)
    if not n:
        return f"{name}: no post-cut tracks"
    known = [r for r in rows if r["known"]]
    judged = [r for r in known if "rank" in r]
    first = [r for r in judged if r["rank"] == 1]
    sec = lambda rs: sum(r["sec"] for r in rs)
    m15 = [r for r in judged if r["ratio"] >= 1.5]
    m15ok = [r for r in m15 if r["rank"] == 1]
    at = [r for r in judged if "rankAtCut" in r]
    at1 = [r for r in at if r["rankAtCut"] == 1]
    chance = np.mean([1 / r["n"] for r in judged]) if judged else 0
    ratios = sorted(r["ratio"] for r in first)
    return (f"{name}: {n} team tracks start within {CUT_SEC:.0f}s after a cut ({sec(rows):.0f} s); "
            f"player named before the cut {len(known)} ({100*len(known)/n:.0f}%, {sec(known):.0f} s); "
            f"look judged {len(judged)}: nearest is right {len(first)} ({100*len(first)/max(1,len(judged)):.0f}%, "
            f"{100*sec(first)/max(1e-9,sec(judged)):.0f}% of seconds; chance {100*chance:.0f}%, mean {np.mean([r['n'] for r in judged]) if judged else 0:.1f} players); "
            f"margin >=1.5x: {len(m15)} tracks, right {len(m15ok)}; median margin of right ones {np.median(ratios) if ratios else 0:.2f}; "
            f"among only the players on screen just before the cut: right {len(at1)}/{len(at)}; "
            f"player NOT named before: {sum(1 for r in rows if 'falseRatio' in r)} tracks, nearest named player 1.5x clear anyway (a wrong carry) {sum(1 for r in rows if r.get('falseRatio', 0) >= 1.5)}")


def main():
    args = sys.argv[1:]
    opt = lambda k: args[args.index(k) + 1] if k in args else None
    traces, out = opt("--traces"), opt("--out")
    args = [a for i, a in enumerate(args) if a not in ("--traces", "--out") and (i == 0 or args[i - 1] not in ("--traces", "--out"))]
    root = Path(args[0])
    films = args[1:] or ["1021", "1026", "1028", "1102", "1104", "1109", "1111", "1114", "bbq"]
    allrows = []
    for f in films:
        rows = analyse(root, f, Path(traces) / f"{f}-off-mtoff.json" if traces else None)
        allrows += rows
        print(summary(rows, f))
    print(summary([r for r in allrows if r["film"] not in ("1021", "bbq")], "7 trained-on practices"))
    if out:
        Path(out).write_text(json.dumps(allrows))


if __name__ == "__main__":
    main()
