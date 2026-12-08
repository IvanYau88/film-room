"""How well a result's switch checks find the switches the coach fixed (`tracker switch-eval`).

The answer key is the app's naming export of the film (Name tab, coach only: `.../tracking/naming-export`): a
switch is where one track's name changes to another player, or ends more than END_GAP_SEC before the track
does (the tracker went on with someone the coach did not name). Only named tracks have an answer, so a check
on a track the coach never named is counted apart, neither right nor wrong.

Both kinds of check are scored: `swap_checks` (a crossing where two tracks look swapped) and `switch_checks`
(a close approach after which one track looks like someone else), each at several cut-offs of its own score.
"""

from __future__ import annotations

import itertools
import json
from collections import defaultdict
from pathlib import Path
from typing import Any

#: A name ending this long before its track does is the tracker carrying on with someone else.
END_GAP_SEC = 2.0
#: A check finds a switch within this many seconds of its stretch.
WINDOW_SEC = 1.5


def truth_switches(naming: dict[str, Any]) -> list[tuple[int, float]]:
    """(track, time) of every switch in the coach's names, on tracks not hidden."""
    hidden = set(naming.get("hidden") or [])
    last = {t["trackId"]: t["lastT"] for t in naming["tracks"]}
    by: dict[int, list[dict[str, Any]]] = defaultdict(list)
    for label in naming["labels"]:
        if label["trackId"] not in hidden:
            by[label["trackId"]].append(label)
    out: list[tuple[int, float]] = []
    for tid, labels in by.items():
        labels.sort(key=lambda lab: lab["startT"])
        for a, b in itertools.pairwise(labels):
            if a["playerId"] != b["playerId"]:
                out.append((tid, float(a["endT"])))
        if last.get(tid, 0.0) - labels[-1]["endT"] > END_GAP_SEC:
            out.append((tid, float(labels[-1]["endT"])))
    return sorted(out, key=lambda x: x[1])


def named_at(naming: dict[str, Any]) -> dict[int, list[tuple[float, float]]]:
    """Each track's named stretches."""
    out: dict[int, list[tuple[float, float]]] = defaultdict(list)
    for label in naming["labels"]:
        out[label["trackId"]].append((float(label["startT"]), float(label["endT"])))
    return out


def _checks(header: dict[str, Any], kind: str) -> list[tuple[list[int], float, float, float]]:
    """(tracks, start, end, sureness: higher is surer) of one kind of check."""
    if kind == "swap":
        return [
            ([c["a"], c["b"]], c["start_t"], c["end_t"], -c["ratio"]) for c in header.get("swap_checks") or []
        ]
    return [([c["track"]], c["start_t"], c["end_t"], c["score"]) for c in header.get("switch_checks") or []]


def score(
    header: dict[str, Any],
    naming: dict[str, Any],
    kind: str,
    keep: list[float | None],
    window: float = WINDOW_SEC,
) -> list[dict[str, Any]]:
    """For each cut-off (None: every check), how many checks and switches there are and how many match."""
    truth = truth_switches(naming)
    named = named_at(naming)
    hidden = set(naming.get("hidden") or [])
    rows = []
    for cut in keep:
        checks = [c for c in _checks(header, kind) if cut is None or c[3] >= cut]
        checks = [c for c in checks if not any(t in hidden for t in c[0])]

        def near(c: tuple[list[int], float, float, float], tid: int, t: float) -> bool:
            return tid in c[0] and c[1] - window <= t <= c[2] + window

        found = sum(1 for tid, t in truth if any(near(c, tid, t) for c in checks))
        right = unknown = 0
        for c in checks:
            if any(near(c, tid, t) for tid, t in truth):
                right += 1
            elif not any(s - window <= c[1] <= e + window for tid in c[0] for s, e in named.get(tid, [])):
                unknown += 1
        judged = len(checks) - unknown
        rows.append(
            {
                "cut": cut,
                "checks": len(checks),
                "right": right,
                "wrong": judged - right,
                "unknown": unknown,
                "precision": round(right / judged, 3) if judged else None,
                "switches": len(truth),
                "found": found,
                "recall": round(found / len(truth), 3) if truth else None,
            }
        )
    return rows


def evaluate(result_dir: Path, naming_path: Path) -> dict[str, Any]:
    header = json.loads((result_dir / "header.json").read_text(encoding="utf-8"))
    naming = json.loads(naming_path.read_text(encoding="utf-8"))
    return {
        "swap_checks": score(header, naming, "swap", [None, -0.5, -0.4, -0.3]),
        "switch_checks": score(header, naming, "switch", [None, 2.0, 2.5, 3.0, 4.0, 5.0]),
    }
