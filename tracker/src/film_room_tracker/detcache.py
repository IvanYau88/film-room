"""Record a run's detections once and replay them, to try tracker settings without the detector.

Detection is nearly all of a run's time (on a CPU, about 10 s a 1080p frame against well under a second for
everything else), while the tracker, the clean-up and the off-field rules are what is being tuned. With
`TRACKER_RECORD_DETECTIONS=FILE` a run saves every tile's boxes; with `TRACKER_REPLAY_DETECTIONS=FILE` a
later run of the same video, window, frame rate and tiling gets them back in the same order instead of
running the detector. A replay that asks for different tiles stops with an error rather than guess.

A recording keeps each answer's source frame index, so a replay finds the answer for the frame it is on:
a recording of every frame (`tracker.detect_every = 1`) also replays with a larger `detect_every`, and over
any part of the recorded window (`--start`/`--end`). Record at 30 fps once, and both 30 fps and, with
`detect_every = 2`, 15 fps tracking of any stretch replay from it. Recordings made before indices were kept
are taken to start at frame 0.

For experiments only: the result says the detector was a replay, and the app treats it like any run.
"""

from __future__ import annotations

import dataclasses
import gzip
import json
import os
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
        #: How the run sampled frames (`stride`, `detect_every`), set by the pipeline, kept for the replay.
        self.meta: dict[str, Any] = {}
        self.indices: list[int] = []
        self._next_index = -1

    def at_frame(self, index: int) -> None:
        """The source frame the next `detect` is for."""
        self._next_index = index

    def detect(self, tiles: list[np.ndarray], threshold: float) -> list[TileDetections]:
        out = self.inner.detect(tiles, threshold)
        self.indices.append(self._next_index)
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
            "meta": self.meta,
            "indices": self.indices,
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
        #: Empty for recordings made before it was kept.
        self.meta: dict[str, Any] = doc.get("meta", {})
        indices = [i for i in doc.get("indices", []) if i >= 0]
        self.positions = {i: k for k, i in enumerate(indices)} if len(indices) == len(self.calls) else {}
        self.k = 0

    def at_frame(self, index: int) -> None:
        """Answer the next `detect` with the recording's answer for source frame `index`."""
        if self.positions:
            k = self.positions.get(index)
            if k is None:
                raise RuntimeError(f"frame {index} is not in the recording: replay inside its window")
            self.k = k
        elif self.meta.get("detect_every", 1) == 1 and self.meta.get("stride"):
            self.k = index // int(self.meta["stride"])  # older recordings: every frame from frame 0

    def check_settings(self, stride: int, detect_every: int) -> None:
        """Raises when the recording cannot serve these frame settings."""
        if not self.meta:
            return
        if self.meta.get("stride") != stride:
            raise RuntimeError(
                f"the recording was made with frame stride {self.meta.get('stride')}, not {stride}: "
                "replay at the same tracker.process_fps"
            )
        recorded = self.meta.get("detect_every", 1)
        if recorded in (1, detect_every):
            return
        raise RuntimeError(
            f"the recording detected every {recorded} frames: replay with detect_every {recorded}, "
            "or record with detect_every 1"
        )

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


class CheckpointMismatch(ValueError):
    """The checkpoint on disk is from another run (a different video, window, frame rate, tiling or model)."""


class CheckpointDetector:
    """Saves each frame's detections to `path` as they are made, so a stopped run picks up where it left off.

    On a CPU a full practice takes days; a crash, a restart or a laptop going to sleep used to lose all of it.
    The file starts with a fingerprint of everything detection depends on. When it exists and matches, the
    calls it holds are answered from it (the same tiles in the same order, checked) and the detector runs only
    for the rest, appending as it goes; the tracker then runs over the whole window as if nothing had stopped,
    so the result is the one an uninterrupted run gives. Each record is flushed to disk before the next frame,
    and a record cut short by the stop is dropped. Detection settings that differ stop the run
    (`CheckpointMismatch`) rather than mix two runs.
    """

    def __init__(self, inner: Detector, path: Path, fingerprint: dict[str, Any]) -> None:
        self.inner, self.path = inner, path
        self.info = inner.info
        self.fingerprint = json.loads(json.dumps(fingerprint, sort_keys=True, default=str))
        self.cached: list[tuple[list[tuple[int, int]], float, list[tuple[np.ndarray, np.ndarray]]]] = []
        self.k = 0
        records, good = _read_records(path) if path.exists() else ([], 0)
        if records:
            if not isinstance(records[0], dict) or records[0].get("fingerprint") != self.fingerprint:
                raise CheckpointMismatch(
                    f"{path} is from a different run (video, window, frame rate, tiling or model "
                    "changed): run with the same settings to carry on, or add --fresh to start over"
                )
            self.cached = records[1:]
        path.parent.mkdir(parents=True, exist_ok=True)
        if not records:
            self.out = path.open("wb")  # kept open for the run
            self._write({"fingerprint": self.fingerprint})
        else:
            self.out = path.open("r+b")
            self.out.truncate(good)  # drop a record cut short by the stop
            self.out.seek(good)

    def at_frame(self, index: int) -> None:
        inner = getattr(self.inner, "at_frame", None)
        if inner is not None:
            inner(index)

    @property
    def resumed_calls(self) -> int:
        return len(self.cached)

    def _write(self, record: Any) -> None:
        data = pickle.dumps(record, protocol=pickle.HIGHEST_PROTOCOL)
        self.out.write(len(data).to_bytes(_LEN_BYTES, "little") + data)
        self.out.flush()
        os.fsync(self.out.fileno())

    def detect(self, tiles: list[np.ndarray], threshold: float) -> list[TileDetections]:
        shapes = [tuple(t.shape[:2]) for t in tiles]
        if self.k < len(self.cached):
            want, saved_threshold, boxes = self.cached[self.k]
            if [tuple(s) for s in want] != shapes or saved_threshold != threshold:
                raise CheckpointMismatch(
                    f"{self.path}: frame {self.k} differs from the saved run; add --fresh to start over"
                )
            self.k += 1
            return [TileDetections(xyxy, conf) for xyxy, conf in boxes]
        out = self.inner.detect(tiles, threshold)
        self._write((shapes, threshold, [(d.xyxy.copy(), d.conf.copy()) for d in out]))
        self.k += 1
        return out

    def pause(self) -> None:
        self.inner.pause()

    def close(self) -> None:
        self.out.close()
        self.inner.close()

    def finish(self) -> None:
        """The run completed: the checkpoint is no longer needed."""
        self.path.unlink(missing_ok=True)


_LEN_BYTES = 8


def _read_records(path: Path) -> tuple[list[Any], int]:
    """The whole records in a checkpoint (each a length, then a pickle) and the byte offset after the last.

    A record whose length runs past the end of the file, or whose bytes do not unpickle, was cut short by the
    stop: it and anything after it are left out.
    """
    data = path.read_bytes()
    records: list[Any] = []
    at = 0
    while at + _LEN_BYTES <= len(data):
        n = int.from_bytes(data[at : at + _LEN_BYTES], "little")
        end = at + _LEN_BYTES + n
        if n == 0 or end > len(data):
            break
        try:
            records.append(pickle.loads(data[at + _LEN_BYTES : end]))
        except Exception:  # any damage ends the readable part
            break
        at = end
    return records, at
