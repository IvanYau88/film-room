"""Are the tracker's scene cuts real changes of camera, or breaks it declared during a fast drone pan? (diagnostic)

For each cut, compares the people boxes in the last processed frame before it with the first frame at it: the
time step, how many people, their median box height (the drone's height), and how far the layout moved (mean
distance from each box centre to the nearest one in the other frame, in frame heights). The same layout distance
between consecutive frames inside shots, and at the fastest-moving frames inside shots, says what a pan does.

    python3 -I scripts/cut-layout.py RUNS_DIR [films...]     (RUNS_DIR holds run<film>-clip/ from sure-test/)
"""

import gzip
import json
import sys
from pathlib import Path

import numpy as np


def frames(clip: Path):
    for f in sorted((clip / "chunks").glob("*.json.gz")):
        for fr in json.load(gzip.open(f))["frames"]:
            yield fr["t"], np.array([d["box"] for d in fr["dets"]], dtype=float).reshape(-1, 4)


def layout_dist(a: np.ndarray, b: np.ndarray, aspect: float) -> float:
    if len(a) == 0 or len(b) == 0:
        return float("nan")
    pa = a[:, :2] * [aspect, 1]
    pb = b[:, :2] * [aspect, 1]
    d = np.linalg.norm(pa[:, None] - pb[None], axis=2)
    return float((d.min(1).mean() + d.min(0).mean()) / 2)


def main():
    root = Path(sys.argv[1])
    films = sys.argv[2:] or ["1021", "1026", "1028", "1102", "1104", "1109", "1111", "1114"]
    for film in films:
        clip = root / f"run{film}-clip"
        h = json.loads((clip / "header.json").read_text())
        aspect = h["video"]["width"] / h["video"]["height"]
        cuts = sorted(h["scene_cuts"])
        prev = None
        inside, at = [], []
        for t, boxes in frames(clip):
            if prev is not None:
                pt, pb = prev
                cut = next((c for c in cuts if pt < c <= t + 1e-6), None)
                d = layout_dist(pb, boxes, aspect)
                if cut is None:
                    inside.append(d)
                else:
                    hb = np.median(pb[:, 3]) if len(pb) else float("nan")
                    ha = np.median(boxes[:, 3]) if len(boxes) else float("nan")
                    at.append((cut, t - pt, len(pb), len(boxes), hb, ha, d))
            prev = (t, boxes)
        ins = np.array([x for x in inside if x == x])
        print(f"{film}: inside shots, layout step median {np.median(ins):.4f}, 99th pct {np.percentile(ins, 99):.4f}, max {ins.max():.4f} (frame heights)")
        for cut, dt, nb, na, hb, ha, d in at:
            pct = 100 * (ins < d).mean()
            print(f"   cut {cut:8.2f}: step {dt:.3f}s, people {nb}->{na}, box height {hb:.3f}->{ha:.3f}, layout {d:.4f} (above {pct:.1f}% of in-shot steps)")


if __name__ == "__main__":
    main()
