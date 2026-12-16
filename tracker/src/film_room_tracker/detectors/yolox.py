"""CPU-only YOLOX-Tiny using OpenCV, with the official COCO export (416 px, raw outputs)."""

from __future__ import annotations

import hashlib
from pathlib import Path

import cv2
import numpy as np

from film_room_tracker.detection import DetectorInfo, TileDetections

SHA256 = "427cc366d34e27ff7a03e2899b5e3671425c262ea2291f88bb942bc1cc70b0f7"


def checked_weights(directory: Path) -> Path:
    path = directory / "yolox_tiny.onnx"
    if not path.is_file():
        raise ValueError(f"CPU mode needs YOLOX-Tiny at {path}. See tracker README.")
    with path.open("rb") as f:
        if hashlib.file_digest(f, "sha256").hexdigest() != SHA256:
            raise ValueError("Unexpected YOLOX-Tiny checksum. Use the official 0.1.1rc0 ONNX export.")
    return path


def decode(output: np.ndarray, threshold: float) -> TileDetections:
    # Outputs for the three feature maps are concatenated in raster order.
    raw = output.reshape(-1, 85)
    scores = raw[:, 4] * raw[:, 5]  # objectness times COCO person
    selected = np.flatnonzero(scores > threshold)
    if not selected.size:
        return TileDetections()
    offsets = np.array([0, 52**2, 52**2 + 26**2])
    level = np.searchsorted(offsets, selected, side="right") - 1
    stride = (8 << level)[:, None]
    y, x = np.divmod(selected - offsets[level], 416 // stride[:, 0])
    pred = raw[selected]
    wh = np.exp(pred[:, 2:4]) * stride
    xy = (pred[:, :2] + np.column_stack((x, y))) * stride - wh / 2
    boxes = np.column_stack((xy, wh)).astype(np.float32)
    conf = scores[selected].astype(np.float32)
    keep = np.asarray(cv2.dnn.NMSBoxes(boxes.tolist(), conf.tolist(), threshold, 0.45), dtype=int).ravel()
    boxes[:, 2:] += boxes[:, :2]
    return TileDetections(boxes[keep], conf[keep])


class YoloX:
    def __init__(self, directory: Path):
        # Bound OpenCV's thread pool in the worker so video decoding can keep up.
        cv2.setNumThreads(min(4, cv2.getNumThreads()))
        self.net = cv2.dnn.readNetFromONNX(str(checked_weights(directory)))
        self.info = DetectorInfo(
            name="yolox",
            variant="tiny",
            package="opencv-python",
            package_version=cv2.__version__,
            weights_sha256=SHA256,
            license="Apache-2.0",
            input_px=416,
            precision="fp32",
            runtime="opencv-dnn",
            device="cpu",
        )

    def detect(self, tiles: list[np.ndarray], threshold: float) -> list[TileDetections]:
        detections = []
        for tile in tiles:
            # Tracker tiles are RGB. This particular model takes unscaled BGR.
            self.net.setInput(cv2.dnn.blobFromImage(tile, swapRB=True))
            detections.append(decode(self.net.forward(), threshold))
        return detections

    def pause(self) -> None:
        pass

    def close(self) -> None:
        del self.net
