"""Where the naming check's clicks and missed seconds go with respect to scene cuts (diagnostic, not the app).

Reads the traces `scripts/naming-check.ts --trace FILE` writes (every click and name of the budgeted run) and the
film's answer key. For each point (a shot, cut to cut, as the check counts them) it splits:

- clicks: naming a player already named in an earlier shot (a re-name across a cut), naming a player new to the
  film, and turning down wrong proposals; a set's confirm click is shared among the names it gave;
- the coach's player-seconds left unnamed or wrong: on players named before the shot (a name that did not carry
  over the cut), on tracks starting at the cut (within 1 s) and later in the shot, and on players new to the film.

    python3 -I scripts/cut-diag.py "<Film Room>" TRACE.json...
"""

import json
import sys
from collections import defaultdict
from pathlib import Path

CUT_SEC = 1.0


def answer_key(root: Path, film: str):
    d = root / ("bbq" if film == "bbq" else f"naming-{film}")
    naming = json.loads((d / f"naming-{film}.json").read_text())
    players = json.loads((d / f"players-{film}.json").read_text())["players"]
    team = "Texas BBQ" if film == "bbq" else ""
    ours = {p["id"] for p in players if (p.get("team") or "") == team}
    hidden = set(naming["hidden"])
    labels = [l for l in naming["labels"] if l["playerId"] in ours and l["trackId"] not in hidden]
    tracks = {t["trackId"]: t for t in naming["tracks"] if t["trackId"] not in hidden}
    return tracks, labels


def shot_of(cuts, t):
    return sum(1 for c in cuts if c <= t)


def analyse(root: Path, trace_path: Path):
    tr = json.loads(trace_path.read_text())
    film = tr["film"]
    cuts = sorted(tr["sceneCuts"])
    tracks, labels = answer_key(root, film)
    by_track = defaultdict(list)
    for l in labels:
        by_track[l["trackId"]].append(l)

    def player_at(tid, t):
        return next((l["playerId"] for l in by_track.get(tid, []) if l["startT"] <= t <= l["endT"]), None)

    truth = {tid: player_at(tid, t["firstT"]) for tid, t in tracks.items()}
    given_by = defaultdict(list)
    for g in tr["given"]:
        given_by[g["trackId"]].append(g)

    # Players named before each shot, in the order the trace names them.
    known_at = {}
    named_so_far = set()
    clicks = defaultdict(lambda: defaultdict(float))
    for e in tr["events"]:
        s = e["shot"]
        if s not in known_at:
            known_at[s] = set(named_so_far)
        before = known_at[s]
        names = [truth.get(t) for t in e["named"]]
        wrong = e["rejected"]
        spent = e["clicks"]
        c = clicks[s]
        c["wrongProposal"] += wrong
        rest = spent - wrong
        if e["kind"] in ("line", "meet") and not names:
            c["other"] += rest
        elif names and rest > 0:
            for p in names:
                c["renameKnown" if p in before else "newPlayer"] += rest / len(names)
        elif rest > 0:
            c["other"] += rest
        for p in names:
            named_so_far.add(p)
    meet_clicks = sum(clicks[-1].values()) if -1 in clicks else 0

    # Players the coach named in an earlier shot: whom a perfect carry could reach, named by the run or not.
    first_shot = {}
    for l in labels:
        sh = shot_of(cuts, tracks[l["trackId"]]["firstT"])
        first_shot[l["playerId"]] = min(first_shot.get(l["playerId"], sh), sh)
    rows = []
    shots = sorted({shot_of(cuts, t["firstT"]) for tid, t in tracks.items() if truth.get(tid)})
    for s in shots:
        before = known_at.get(s, set(named_so_far))
        agg = defaultdict(float)
        for tid, t in tracks.items():
            if shot_of(cuts, t["firstT"]) != s:
                continue
            at_cut = s > 0 and t["firstT"] <= cuts[s - 1] + CUT_SEC
            for l in by_track.get(tid, []):
                sec = l["endT"] - l["startT"]
                right = sum(max(0.0, min(g["endT"], l["endT"]) - max(g["startT"], l["startT"])) for g in given_by.get(tid, []) if g["playerId"] == l["playerId"])
                kind = "known" if (s > 0 and l["playerId"] in before) else "seen" if first_shot[l["playerId"]] < s else "new"
                where = "atCut" if at_cut else "later"
                agg[f"{kind}_{where}_truth"] += sec
                agg[f"{kind}_{where}_right"] += right
        rows.append({"shot": s, "clicks": dict(clicks.get(s, {})), "sec": dict(agg)})
    return film, rows, meet_clicks


def main():
    root = Path(sys.argv[1])
    tot_all = defaultdict(float)
    for p in sys.argv[2:]:
        film, rows, meet = analyse(root, Path(p))
        tot = defaultdict(float)
        for r in rows:
            for k, v in r["clicks"].items():
                tot["c_" + k] += v
            for k, v in r["sec"].items():
                tot[k] += v
        for k, v in tot.items():
            tot_all[k] += v
        tot_all["points"] += len(rows)
        tot_all["meet"] += meet
        print(fmt(film + f" ({len(rows)} points, {meet:.0f} Meet the team clicks)", tot, len(rows)))
        for r in rows:
            c = r["clicks"]
            sec = r["sec"]
            lost = lambda k: sec.get(f"{k}_truth", 0) - sec.get(f"{k}_right", 0)
            print(f"   shot {r['shot']:2d}: clicks re-name {c.get('renameKnown', 0):.1f} new {c.get('newPlayer', 0):.1f} wrong {c.get('wrongProposal', 0):.0f}"
                  f" | lost s: named-before@cut {lost('known_atCut'):.0f} later {lost('known_later'):.0f}; seen-before@cut {lost('seen_atCut'):.0f} later {lost('seen_later'):.0f}; first-shot {lost('new_atCut') + lost('new_later'):.0f}"
                  f" of {sum(v for k, v in sec.items() if k.endswith('_truth')):.0f}")
    print(fmt("ALL", tot_all, tot_all["points"]))


def fmt(name, t, n):
    truth = sum(v for k, v in t.items() if k.endswith("_truth"))
    lost = {k: t.get(f"{k}_truth", 0) - t.get(f"{k}_right", 0) for k in ("known_atCut", "known_later", "seen_atCut", "seen_later", "new_atCut", "new_later")}
    c = {k: t.get("c_" + k, 0) for k in ("renameKnown", "newPlayer", "wrongProposal", "other")}
    ct = sum(c.values())
    pct = lambda x: 100 * x / truth if truth else 0
    return (f"{name}: clicks/point {ct / max(1, n):.2f} = re-name known {c['renameKnown'] / max(1, n):.2f}, new {c['newPlayer'] / max(1, n):.2f},"
            f" wrong proposals {c['wrongProposal'] / max(1, n):.2f}, other {c['other'] / max(1, n):.2f}; "
            f"player-seconds {truth:.0f}: named right {pct(truth - sum(lost.values())):.1f}%, not named right: "
            f"player named before the shot, track at the cut {pct(lost['known_atCut']):.1f}%, later in the shot {pct(lost['known_later']):.1f}%; "
            f"in an earlier shot but not named by the run, at the cut {pct(lost['seen_atCut']):.1f}%, later {pct(lost['seen_later']):.1f}%; "
            f"first shot in the film {pct(lost['new_atCut'] + lost['new_later']):.1f}%")


if __name__ == "__main__":
    main()
