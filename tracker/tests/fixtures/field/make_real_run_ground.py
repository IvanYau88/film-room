"""Regenerates `real-run-ground.json.gz`: the ground brightness under every box of the real-run fixture.

The real-run schema fixture (`../schema/real-run/`) holds boxes only, and the off-field filter judges boxes by
the ground around the feet, so this file keeps those readings for the fixture's first chunk, taken from the
45 s test clip with the filter's own `GroundSampler`. Run it only if the sampler changes:

    .venv/bin/python tests/fixtures/field/make_real_run_ground.py practice-1026-t900-45s.mp4
"""

from __future__ import annotations

import gzip
import json
import sys
from pathlib import Path

import cv2
import numpy as np

from film_room_tracker.field_filter import GroundSampler

HERE = Path(__file__).resolve().parent
REAL_RUN = HERE.parent / "schema" / "real-run"


def main(video: Path) -> None:
    header = json.loads((REAL_RUN / "header.json").read_text())
    with gzip.open(REAL_RUN / "0000.json.gz", "rt") as f:
        chunk = json.load(f)
    width, height = header["video"]["width"], header["video"]["height"]
    sampler = GroundSampler(width, height)
    wanted = {fr["i"]: fr for fr in chunk["frames"]}
    cap = cv2.VideoCapture(str(video))
    readings: dict[str, dict[str, float]] = {}
    index = 0
    while index <= max(wanted):
        ok, bgr = cap.read()
        if not ok:
            raise SystemExit(f"{video} ended at frame {index}")
        if index in wanted:
            dets = wanted[index]["dets"]
            xyxy = np.array(
                [
                    [
                        d["box"][0] * width,
                        d["box"][1] * height,
                        (d["box"][0] + d["box"][2]) * width,
                        (d["box"][1] + d["box"][3]) * height,
                    ]
                    for d in dets
                ],
                dtype=np.float32,
            )
            luma = sampler.sample(sampler.prepare(cv2.cvtColor(bgr, cv2.COLOR_BGR2RGB)), xyxy)
            readings[str(index)] = {
                str(d["track_id"]): round(float(v), 1) for d, v in zip(dets, luma, strict=True)
            }
        index += 1
    out = HERE / "real-run-ground.json.gz"
    with gzip.open(out, "wt", compresslevel=9) as f:
        json.dump({"source": video.name, "ground": readings}, f, separators=(",", ":"))
    print(f"wrote {out} ({len(readings)} frames)")


if __name__ == "__main__":
    main(Path(sys.argv[1]))
