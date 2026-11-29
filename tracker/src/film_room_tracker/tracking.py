"""The tracker seam: assigns persistent IDs to each frame's detections.

Wraps Roboflow `trackers` (Apache-2.0): BoT-SORT (default, with camera-motion compensation for drone
drift) or ByteTrack. Appearance re-identification is not used: small players in identical shirts give it
almost nothing to work with.
"""

from __future__ import annotations

import importlib.metadata
from dataclasses import dataclass
from typing import Literal, Protocol

import numpy as np

TrackerAlgo = Literal["botsort", "bytetrack"]


@dataclass(frozen=True)
class TrackerInfo:
    name: TrackerAlgo
    package: str
    package_version: str
    params: dict[str, object]


class Tracker(Protocol):
    info: TrackerInfo

    def update(
        self, xyxy: np.ndarray, conf: np.ndarray, frame_bgr: np.ndarray | None, t: float
    ) -> np.ndarray:
        """Track IDs for each input detection, in input order; -1 where no confirmed track owns it."""
        ...


@dataclass(frozen=True)
class TrackerParams:
    algo: TrackerAlgo
    process_fps: float
    track_buffer_sec: float
    track_activation_threshold: float
    high_conf_det_threshold: float
    minimum_consecutive_frames: int
    cmc: bool
    # Smallest overlap that lets a detection continue a track (first association step).
    # None keeps each tracker's own default: 0.2 (IoU x confidence) for BoT-SORT, 0.1 IoU for ByteTrack.
    min_match_iou: float | None = None
    # Boxes are grown by this factor about their centre for matching only (`TrackerSection.match_box_scale`).
    match_box_scale: float = 1.0


def grow_boxes(xyxy: np.ndarray, scale: float) -> np.ndarray:
    """Boxes grown by `scale` in width and height about their centres."""
    if scale == 1.0 or not len(xyxy):
        return xyxy
    centre = (xyxy[:, :2] + xyxy[:, 2:]) / 2
    half = (xyxy[:, 2:] - xyxy[:, :2]) * (scale / 2)
    return np.concatenate([centre - half, centre + half], axis=1).astype(xyxy.dtype)


class RoboflowTracker:
    def __init__(self, params: TrackerParams) -> None:
        import supervision as sv
        from trackers import BoTSORTTracker, ByteTrackTracker

        self._sv = sv
        # `trackers` counts its lost-track buffer in frames at 30 fps and rescales it by frame_rate.
        common: dict[str, object] = {
            "lost_track_buffer": round(params.track_buffer_sec * 30),
            "frame_rate": params.process_fps,
            "track_activation_threshold": params.track_activation_threshold,
            "high_conf_det_threshold": params.high_conf_det_threshold,
            "minimum_consecutive_frames": params.minimum_consecutive_frames,
        }
        if params.algo == "botsort":
            if params.min_match_iou is not None:
                common["minimum_iou_threshold_first_assoc"] = params.min_match_iou
            self._impl = BoTSORTTracker(**common, enable_cmc=params.cmc, cmc_method="sparseOptFlow")
            extra: dict[str, object] = {"cmc": "sparseOptFlow" if params.cmc else None}
        elif params.algo == "bytetrack":
            if params.min_match_iou is not None:
                common["minimum_iou_threshold"] = params.min_match_iou
            self._impl = ByteTrackTracker(**common)
            extra = {}
        else:
            raise ValueError(f"unknown tracker {params.algo!r} (botsort or bytetrack)")
        self._wants_frame = params.algo == "botsort" and params.cmc
        self._box_scale = params.match_box_scale
        if params.match_box_scale != 1.0:
            extra["match_box_scale"] = params.match_box_scale
        self.info = TrackerInfo(
            name=params.algo,
            package="trackers",
            package_version=importlib.metadata.version("trackers"),
            params={**common, "track_buffer_sec": params.track_buffer_sec, **extra},
        )

    def update(
        self, xyxy: np.ndarray, conf: np.ndarray, frame_bgr: np.ndarray | None, t: float
    ) -> np.ndarray:
        sv = self._sv
        n = len(xyxy)
        dets = sv.Detections(
            xyxy=grow_boxes(np.asarray(xyxy, dtype=np.float32).reshape(-1, 4), self._box_scale),
            confidence=np.asarray(conf, dtype=np.float32),
            class_id=np.zeros(n, dtype=int),
            data={"det_index": np.arange(n)},
        )
        out = self._impl.update(dets, frame=frame_bgr if self._wants_frame else None, timestamp=t)
        ids = np.full(n, -1, dtype=np.int64)
        if len(out):
            ids[np.asarray(out.data["det_index"], dtype=np.int64)] = np.asarray(
                out.tracker_id, dtype=np.int64
            )
        return ids


def build_tracker(params: TrackerParams) -> Tracker:
    return RoboflowTracker(params)
