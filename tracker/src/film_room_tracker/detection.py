"""The detector seam: anything that turns square RGB tiles into person boxes.

Real implementations live in `detectors/` and import torch or ONNX Runtime lazily, so the rest of the
worker (and its tests) never needs the ml extra.
"""

from __future__ import annotations

from dataclasses import asdict, dataclass, field
from typing import Literal, Protocol

import numpy as np

Precision = Literal["fp16", "fp32"]

# Only the Apache-2.0 RF-DETR sizes. The Atto/Femto/Pico/XL/2XL sizes are under Roboflow's PML licence.
RFDETR_VARIANTS = ("nano", "small", "medium", "large")
RFDETR_LICENSE = "Apache-2.0"


@dataclass(frozen=True)
class DetectorInfo:
    name: str
    variant: str
    package: str
    package_version: str
    weights_sha256: str | None
    license: str
    input_px: int
    precision: Precision
    runtime: str  # "torch", "onnxruntime" or "fake"
    device: str  # e.g. "rocm:0 AMD Radeon RX 7800 XT", "cuda:0 NVIDIA A10", "directml:0", "cpu"
    classes: tuple[str, ...] = ("person",)

    def as_dict(self) -> dict[str, object]:
        d = asdict(self)
        d["classes"] = list(self.classes)
        return d


@dataclass
class TileDetections:
    """Person boxes for one tile: xyxy in tile pixels and confidences, both float32."""

    xyxy: np.ndarray = field(default_factory=lambda: np.zeros((0, 4), dtype=np.float32))
    conf: np.ndarray = field(default_factory=lambda: np.zeros((0,), dtype=np.float32))

    def __len__(self) -> int:
        return len(self.conf)


class Detector(Protocol):
    info: DetectorInfo

    def detect(self, tiles: list[np.ndarray], threshold: float) -> list[TileDetections]:
        """Person detections for each RGB uint8 tile of info.input_px square, in the same order."""
        ...

    def pause(self) -> None:
        """Hand cached device memory back while tracking waits for another GPU user."""
        ...

    def close(self) -> None:
        """Release device memory. The detector is unusable afterwards."""
        ...


class FakeDetector:
    """Content-driven stand-in for tests and dry runs: reports every blob that stands out from a dark
    or uniform background as a person.

    Tests render synthetic videos with coloured rectangles as players, so the whole pipeline (tiling,
    merging, tracking, team colours, schema output) runs for real without a neural network.
    """

    def __init__(self, input_px: int = 64, min_area_px: int = 12) -> None:
        self.info = DetectorInfo(
            name="fake",
            variant="blob",
            package="film-room-tracker",
            package_version="0",
            weights_sha256=None,
            license=RFDETR_LICENSE,
            input_px=input_px,
            precision="fp32",
            runtime="fake",
            device="cpu",
        )
        self.min_area_px = min_area_px
        self.calls = 0

    def detect(self, tiles: list[np.ndarray], threshold: float) -> list[TileDetections]:
        import cv2

        self.calls += 1
        out: list[TileDetections] = []
        for tile in tiles:
            mask = (tile.max(axis=2) >= 96).astype(np.uint8)
            n, _labels, stats, _ = cv2.connectedComponentsWithStats(mask, connectivity=4)
            boxes = [(x, y, x + w, y + h) for x, y, w, h, area in stats[1:n] if area >= self.min_area_px]
            conf = np.full(len(boxes), 0.9, dtype=np.float32)
            xyxy = np.array(boxes, dtype=np.float32).reshape(-1, 4)
            keep = conf >= threshold
            out.append(TileDetections(xyxy[keep], conf[keep]))
        return out

    def pause(self) -> None:
        pass

    def close(self) -> None:
        pass


@dataclass(frozen=True)
class BoxFilter:
    """Footage-profile priors that drop boxes that cannot be a player (too small, too big, lying flat)."""

    min_h: float
    max_h: float
    min_aspect: float
    max_aspect: float
    roi: np.ndarray | None = None  # polygon in source pixels; box bottom-centre must be inside

    def apply(self, xyxy: np.ndarray, conf: np.ndarray) -> tuple[np.ndarray, np.ndarray]:
        if len(xyxy) == 0:
            return xyxy, conf
        w = xyxy[:, 2] - xyxy[:, 0]
        h = xyxy[:, 3] - xyxy[:, 1]
        aspect = np.where(w > 0, h / np.maximum(w, 1e-6), 0)
        keep = (
            (h >= self.min_h) & (h <= self.max_h) & (aspect >= self.min_aspect) & (aspect <= self.max_aspect)
        )
        if self.roi is not None and len(self.roi) >= 3:
            import cv2

            contour = self.roi.astype(np.float32).reshape(-1, 1, 2)
            feet = np.stack([(xyxy[:, 0] + xyxy[:, 2]) / 2, xyxy[:, 3]], axis=1)
            inside = np.array(
                [cv2.pointPolygonTest(contour, (float(x), float(y)), False) >= 0 for x, y in feet]
            )
            keep &= inside
        return xyxy[keep], conf[keep]
