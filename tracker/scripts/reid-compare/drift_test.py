"""Does a named track still look like its player, second by second? Scored against the coach's own fixes.

The pooled look and its two ends cannot say where a track slid onto another player (the tracker's swap
checks compare 2 s against 2 s of the two crossing tracks only). With every crop's look (`tracker reid
--samples`), each second of a named track is compared with the player's look from the coach's names in other
shots, and against every other named player's; a CUSUM over log(own / nearest other) flags the first point
where it keeps looking like someone else. Run it only on a film the look model never trained on.

    python drift_test.py samples.npz names-1111.json header.json

A "fix" is where the coach's name on a track changes to another player, or ends more than 1 s before the
track does. A flag is right when a fix on its track is within TOL s.
"""

import itertools
import json
import sys
from collections import defaultdict
from pathlib import Path

import numpy as np

TOL = 2.0
WINDOW = 1.0


def unit(v: np.ndarray) -> np.ndarray:
    return v / max(float(np.linalg.norm(v)), 1e-9)


def main(samples_path: str, names_path: str, header_path: str) -> None:
    z = np.load(samples_path)
    names = json.loads(Path(names_path).read_text())
    header = json.loads(Path(header_path).read_text())
    cuts = sorted(names.get("sceneCuts") or header.get("scene_cuts") or [])
    shot = lambda t: int(np.searchsorted(cuts, t, side="right"))  # noqa: E731
    span = {t["track_id"]: (t["first_t"], t["last_t"]) for t in header["tracks"]}
    labels = defaultdict(list)
    for lab in names["labels"]:
        labels[lab["trackId"]].append(lab)
    for ls in labels.values():
        ls.sort(key=lambda lab: lab["startT"])

    rows = defaultdict(list)
    for k, t, v in zip(z["track"], z["t"], z["vector"].astype(np.float32), strict=True):
        rows[int(k)].append((float(t), unit(v)))

    # Each player's look per shot from the coach's names: crops inside their labels, by shot.
    by_player_shot: dict[str, dict[int, list[np.ndarray]]] = defaultdict(lambda: defaultdict(list))
    for tid, ls in labels.items():
        for t, v in rows.get(tid, []):
            for lab in ls:
                if lab["startT"] <= t <= lab["endT"]:
                    by_player_shot[lab["playerId"]][shot(t)].append(v)
    players = list(by_player_shot)

    def look_of(p: str, s: int) -> np.ndarray | None:
        vs = [v for sh, xs in by_player_shot[p].items() if sh != s for v in xs]
        return unit(np.median(np.stack(vs), axis=0)) if len(vs) >= 4 else None

    # The coach's fixes, and the named tracks to test: named from their first second.
    fixes: dict[int, list[float]] = defaultdict(list)
    tested: list[tuple[int, str]] = []
    for tid, ls in labels.items():
        if tid not in span:
            continue
        first, last = span[tid]
        if ls[0]["startT"] - first > 0.5:
            continue
        tested.append((tid, ls[0]["playerId"]))
        for a, b in itertools.pairwise(ls):
            if a["playerId"] != b["playerId"]:
                fixes[tid].append(b["startT"])
        end = max(lab["endT"] for lab in ls)
        if last - end > 1.0:
            fixes[tid].append(end)
    tested_ids = {tid for tid, _ in tested}
    n_fix = sum(len(fixes[t]) for t in tested_ids)

    # Per track: the windows' log(own / nearest other).
    series: dict[int, list[tuple[float, float]]] = {}
    for tid, p in tested:
        xs = rows.get(tid, [])
        if len(xs) < 4:
            continue
        s = shot(span[tid][0])
        own = look_of(p, s)
        if own is None:
            continue
        others = [lk for q in players if q != p and (lk := look_of(q, s)) is not None]
        if not others:
            continue
        o = np.stack(others)
        out = []
        t0 = xs[0][0]
        while t0 <= xs[-1][0]:
            w = [v for t, v in xs if t0 <= t < t0 + WINDOW]
            if w:
                m = unit(np.mean(np.stack(w), axis=0))
                d_own = float(np.linalg.norm(m - own))
                d_other = float(np.linalg.norm(o - m, axis=1).min())
                out.append((t0, float(np.log(max(d_own, 1e-6) / max(d_other, 1e-6)))))
            t0 += WINDOW
        series[tid] = out

    def score(flags: dict[int, float]) -> str:
        right = sum(1 for tid, t in flags.items() if any(abs(t - f) <= TOL for f in fixes[tid]))
        found = sum(
            1 for tid in tested_ids for f in fixes[tid] if tid in flags and abs(flags[tid] - f) <= TOL
        )
        prec = right / len(flags) if flags else 0.0
        return f"flags {len(flags):4d}  right {right:4d} ({100 * prec:4.1f}%)  found {found:4d} of {n_fix}"

    print(f"DRIFT tested tracks {len(series)} of {len(tested)} named-at-start, fixes on them {n_fix}")
    base = sum(len(fixes[t]) for t in series) / max(1, sum(len(v) for v in series.values()))
    print(f"DRIFT base rate (fixes per window) {base:.4f}")
    for k in (0.0, 0.05, 0.1, 0.2):
        for h in (0.3, 0.6, 1.0, 2.0):
            flags = {}
            for tid, out in series.items():
                acc, start = 0.0, None
                for t, x in out:
                    nxt = max(0.0, acc + x - k)
                    if acc == 0.0 and nxt > 0.0:
                        start = t
                    acc = nxt
                    if acc > h:
                        flags[tid] = start if start is not None else t
                        break
            print(f"DRIFT cusum k={k:<4} h={h:<3} {score(flags)}")
    checks: dict[int, float] = {}
    for c in header.get("swap_checks") or []:
        for tid in (c["a"], c["b"]):
            if tid in series and (tid not in checks or c["start_t"] < checks[tid]):
                checks[tid] = c["start_t"]
    print(f"DRIFT swap_checks (first per track)  {score(checks)}")


if __name__ == "__main__":
    main(*sys.argv[1:4])
