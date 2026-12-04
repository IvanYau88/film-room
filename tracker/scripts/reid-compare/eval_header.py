"""How well a result's looks put each named track on the right player, from the players' looks in earlier shots:
every named track in a later shot, nearest player by whole-track look (players on a track on screen at the same
time left out), and how right the surest answers are at several shares answered.

    python eval_header.py RESULT_DIR NAMES.json
"""
import json
import sys
from collections import defaultdict
from pathlib import Path

import numpy as np

from film_room_tracker.reid import load_names

result, names_path = Path(sys.argv[1]), Path(sys.argv[2])
h = json.loads((result / "header.json").read_text())
n = load_names(names_path, h)
cuts = sorted(h.get("scene_cuts") or [])
shot = lambda t: int(np.searchsorted(cuts, t, side="right"))  # noqa: E731
tr = {t["track_id"]: t for t in h["tracks"] if (t.get("appearance") or {}).get("vector")}
tp = {}
for tid, labs in n.labels.items():
    ps = {p for *_, p in labs}
    if len(ps) == 1 and tid in tr:
        tp[tid] = ps.pop()
ts = {t: shot(tr[t]["first_t"]) for t in tp}
vec = {t: np.array(tr[t]["appearance"]["vector"]) for t in tp}
u = lambda v: v / (np.linalg.norm(v) + 1e-9)  # noqa: E731
rows = []
for q in tp:
    if ts[q] < 1:
        continue
    gal = defaultdict(list)
    for t in tp:
        if ts[t] < ts[q]:
            gal[tp[t]].append(vec[t])
    if tp[q] not in gal:
        continue
    qa, qb = tr[q]["first_t"], tr[q]["last_t"]
    busy = {tp[t] for t in tp if t != q and ts[t] == ts[q] and tr[t]["first_t"] <= qb and qa <= tr[t]["last_t"]}
    c = [k for k in gal if k == tp[q] or k not in busy]
    d = {k: float(np.linalg.norm(u(vec[q]) - u(np.mean(gal[k], 0)))) for k in c}
    o = sorted(c, key=d.get)
    rows.append((o[0] == tp[q], d[o[1]] - d[o[0]] if len(o) > 1 else 9))
rows.sort(key=lambda r: -r[1])
m = h["pipeline"]["appearance"]
print(f"{m['method']} {m.get('model', '')}: {len(rows)} named tracks in later shots, right first at share answered "
      + "  ".join(f"{int(f * 100)}%:{100 * np.mean([r[0] for r in rows[: max(1, int(f * len(rows)))]]):.0f}"
                  for f in (0.5, 0.75, 0.9, 1.0)))
