"""The link numbers for a look model (`lookSame`, `lookDiff`, `endLookMaxDistance` in src/tracking/links.ts), fitted
the way REID_LOOKS was: a named track's first half against its second half (same player), and two named tracks
on screen together (different players), as log Euclidean distance between unit looks, which `lookLogRatio` reads.
endLookMaxDistance is where the two fitted normals cross. Fit on a film the model never trained on.

    tracker/.venv/bin/python scripts/reid-compare/fit_looks.py RESULT_DIR VIDEO NAMES.json MODEL.pt
"""
import json
import math
import sys
from collections import defaultdict
from pathlib import Path

import numpy as np

from film_room_tracker.reid import iter_samples, load_embedder, load_names

result, video, names_path, model = (Path(a) for a in sys.argv[1:5])
h = json.loads((result / "header.json").read_text())
n = load_names(names_path, h)
embed, model_id = load_embedder(model)
who = {}
for tid, labs in n.labels.items():
    ps = {p for *_, p in labs}
    if len(ps) == 1:
        who[tid] = ps.pop()
samples: dict[int, list[tuple[float, np.ndarray]]] = defaultdict(list)
batch = []


def flush() -> None:
    if batch:
        for s, v in zip(batch, embed(np.stack([s.image for s in batch])), strict=True):
            samples[s.track_id].append((s.t, v))
        batch.clear()


for s in iter_samples(result, h, video, lambda tid, t: tid in who):
    batch.append(s)
    if len(batch) >= 256:
        flush()
flush()
unit = lambda v: v / (np.linalg.norm(v) + 1e-9)  # noqa: E731
same = []
for tid, got in samples.items():
    if len(got) >= 6:
        half = len(got) // 2
        a, b = unit(np.mean([v for _, v in got[:half]], 0)), unit(np.mean([v for _, v in got[half:]], 0))
        same.append(math.log(max(float(np.linalg.norm(a - b)), 1e-3)))
span = {t["track_id"]: (t["first_t"], t["last_t"]) for t in h["tracks"]}
look = {tid: unit(np.mean([v for _, v in got], 0)) for tid, got in samples.items() if len(got) >= 3}
ids = sorted(look)
diff = []
for i, x in enumerate(ids):
    for y in ids[i + 1 :]:
        if who[x] != who[y] and span[x][0] <= span[y][1] and span[y][0] <= span[x][1]:
            diff.append(math.log(max(float(np.linalg.norm(look[x] - look[y])), 1e-3)))
ms, ss, md, sd = (float(v) for v in (np.mean(same), np.std(same), np.mean(diff), np.std(diff)))
f = lambda x, m, s: -math.log(s) - (x - m) ** 2 / (2 * s * s)  # noqa: E731
cross = next((x for x in np.linspace(ms, md, 2001) if f(x, md, sd) >= f(x, ms, ss)), md)
print(json.dumps({
    "model": model_id, "film": h["video"].get("source_name") or result.name,
    "same_pairs": len(same), "diff_pairs": len(diff),
    "lookSame": {"mean": round(ms, 2), "sd": round(ss, 2)},
    "lookDiff": {"mean": round(md, 2), "sd": round(sd, 2)},
    "endLookMaxDistance": round(math.exp(cross), 2),
}))
