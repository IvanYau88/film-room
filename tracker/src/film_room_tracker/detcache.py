"""Record a run's detections once and replay them, to try tracker settings without the detector.

Detection is nearly all of a run's time (on a CPU, about 10 s a 1080p frame against well under a second for
everything else), while the tracker, the clean-up and the off-field rules are what is being tuned. With
`TRACKER_RECORD_DETECTIONS=FILE` a run saves every tile's boxes; with `TRACKER_REPLAY_DETECTIONS=FILE` a
later run of the same video, window, frame rate and tiling gets them back in the same order instead of
running the detector. A replay that asks for different tiles stops with an error rather than guess.

For experiments only: the result says the detector was a replay, and the app treats it like any run.
"""

from __future__ import annotations

import dataclasses
import gzip
import pickle
from pathlib import Path
from typing import Any

import numpy as np

from film_room_tracker.detection import Detector, DetectorInfo, TileDetections

RECORD_ENV = "TRACKER_RECORD_DETECTIONS"
REPLAY_ENV = "TRACKER_REPLAY_DETECTIONS"


class RecordingDetector:
    """Passes calls to `inner` and keeps every answer; `close` writes them to `path`."""

    def __init__(self, inner: Detector, path: Path) -> None:
        self.inner, self.path = inner, path
        self.info = inner.info
        self.calls: list[list[tuple[np.ndarray, np.ndarray]]] = []
        self.shapes: list[list[tuple[int, int]]] = []

    def detect(self, tiles: list[np.ndarray], threshold: float) -> list[TileDetections]:
        out = self.inner.detect(tiles, threshold)
        self.calls.append([(d.xyxy.copy(), d.conf.copy()) for d in out])
        self.shapes.append([t.shape[:2] for t in tiles])
        return out

    def pause(self) -> None:
        self.inner.pause()

    def close(self) -> None:
        self.inner.close()
        self.path.parent.mkdir(parents=True, exist_ok=True)
        doc: dict[str, Any] = {
            "info": dataclasses.asdict(self.info),
            "calls": self.calls,
            "shapes": self.shapes,
        }
        with gzip.open(self.path, "wb") as f:
            pickle.dump(doc, f)


class ReplayDetector:
    """Answers each call with the next recorded one."""

    def __init__(self, path: Path) -> None:
        with gzip.open(path, "rb") as f:
            doc = pickle.load(f)
        info = dict(doc["info"])
        info["classes"] = tuple(info.get("classes", ("person",)))
        info["runtime"] = f"replay of {path.name} ({info['runtime']})"
        self.info = DetectorInfo(**info)
        self.calls: list[list[tuple[np.ndarray, np.ndarray]]] = doc["calls"]
        self.shapes: list[list[tuple[int, int]]] = doc["shapes"]
        self.k = 0

    def detect(self, tiles: list[np.ndarray], threshold: float) -> list[TileDetections]:
        if self.k >= len(self.calls):
            raise RuntimeError(
                "the recording has no more frames: replay the same video window and frame rate"
            )
        want = [tuple(s) for s in self.shapes[self.k]]
        got = [t.shape[:2] for t in tiles]
        if want != got:
            raise RuntimeError(f"frame {self.k}: tiles differ from the recording ({len(got)} vs {len(want)})")
        out = []
        for xyxy, conf in self.calls[self.k]:
            keep = conf >= threshold
            out.append(TileDetections(xyxy[keep], conf[keep]))
        self.k += 1
        return out

    def pause(self) -> None:
        pass

    def close(self) -> None:
        pass
