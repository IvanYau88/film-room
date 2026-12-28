"""Person outlines (`[outlines]`): each tracked player's shape, so the app can draw them instead of boxes.

Each tracked box is cut out of the frame as a square crop a little larger than the player, and RF-DETR Seg
(Apache-2.0 sizes only) outlines the people in it. Working on crops rather than whole tiles shows the model
far-side players several times larger, so their outlines follow arms and legs instead of being blobs.

The mask that best covers the tracked box becomes a closed outline of `POINTS` points: smoothed, spaced
evenly along its length and starting at the top of the head, going clockwise. A fixed count and start let
the app morph one frame's outline into the next. Points are stored relative to the box (0 to 255 across
its width and height, two bytes per point, base64), so an outline moves with its box when the app slides
the box between frames.
"""

from __future__ import annotations

import base64
import logging
from pathlib import Path
from typing import Any, Protocol

import numpy as np

from film_room_tracker.detection import RFDETR_VARIANTS

log = logging.getLogger(__name__)

#: Points per outline: enough for arms and legs, 88 characters of base64 per box.
POINTS = 32
#: Crop side as a multiple of the box height, so a stretched-out arm still fits.
CROP_SCALE = 1.35
#: Format tag in the header, for readers of the result.
FORMAT = "box-relative-u8-b64"

_SEG_CLASSES = {
    "nano": "RFDETRSegNano",
    "small": "RFDETRSegSmall",
    "medium": "RFDETRSegMedium",
    "large": "RFDETRSegLarge",
}


def encode(points: np.ndarray, box: np.ndarray) -> str:
    """Points (N, 2) in source pixels, as base64 bytes relative to the box xyxy (clamped to it)."""
    x1, y1, x2, y2 = (float(v) for v in box)
    w, h = max(x2 - x1, 1e-6), max(y2 - y1, 1e-6)
    rel = np.stack([(points[:, 0] - x1) / w, (points[:, 1] - y1) / h], axis=1)
    q = np.clip(np.rint(rel * 255), 0, 255).astype(np.uint8)
    return base64.b64encode(q.tobytes()).decode("ascii")


def decode(text: str, box: np.ndarray) -> np.ndarray:
    """The points of an encoded outline, in source pixels for the box xyxy."""
    q = np.frombuffer(base64.b64decode(text), dtype=np.uint8).reshape(-1, 2).astype(np.float32) / 255
    x1, y1, x2, y2 = (float(v) for v in box)
    return np.stack([x1 + q[:, 0] * (x2 - x1), y1 + q[:, 1] * (y2 - y1)], axis=1)


def contour_points(mask: np.ndarray, n: int = POINTS) -> np.ndarray | None:
    """An even, clockwise outline of n points around the largest region of a boolean mask, starting at its
    top; None when the mask is empty or too small to outline."""
    import cv2

    m = mask.astype(np.uint8) * 255
    if m.sum() == 0:
        return None
    # Model masks are blocky at the edges when upscaled: blur and re-threshold for a smooth edge.
    k = max(3, (min(m.shape) // 40) | 1)
    m = cv2.GaussianBlur(m, (k, k), 0)
    m = (m >= 128).astype(np.uint8)
    contours, _ = cv2.findContours(m, cv2.RETR_EXTERNAL, cv2.CHAIN_APPROX_NONE)
    if not contours:
        return None
    c = max(contours, key=cv2.contourArea)
    if cv2.contourArea(c) < 9 or len(c) < 4:
        return None
    pts = c.reshape(-1, 2).astype(np.float64)
    # OpenCV's outer contours run counter-clockwise in image coordinates (y down) when the signed area is
    # negative; make them clockwise on screen.
    x, y = pts[:, 0], pts[:, 1]
    signed = 0.5 * float(np.sum(x * np.roll(y, -1) - np.roll(x, -1) * y))
    if signed < 0:
        pts = pts[::-1]
    # Resample evenly by length along the closed contour.
    closed = np.vstack([pts, pts[:1]])
    seg = np.hypot(*np.diff(closed, axis=0).T)
    along = np.concatenate([[0.0], np.cumsum(seg)])
    total = along[-1]
    if total <= 0:
        return None
    top = int(np.argmin(pts[:, 1] + 1e-3 * np.abs(pts[:, 0] - pts[:, 0].mean())))
    start = along[top]
    targets = (start + np.arange(n) * total / n) % total
    xs = np.interp(targets, along, closed[:, 0])
    ys = np.interp(targets, along, closed[:, 1])
    return np.stack([xs, ys], axis=1)


def square_crop(box: np.ndarray, width: int, height: int) -> tuple[int, int, int]:
    """The square crop (x, y, side) around a box xyxy, CROP_SCALE times its height, kept in the frame."""
    x1, y1, x2, y2 = (float(v) for v in box)
    side = round(max(y2 - y1, x2 - x1) * CROP_SCALE)
    side = max(8, min(side, width, height))
    cx, cy = (x1 + x2) / 2, (y1 + y2) / 2
    x = round(min(max(cx - side / 2, 0), width - side))
    y = round(min(max(cy - side / 2, 0), height - side))
    return x, y, side


def best_mask(masks: np.ndarray, box_in_crop: np.ndarray) -> np.ndarray | None:
    """Of the person masks (K, S, S) in a crop, the one that best fills the tracked box and stays in it."""
    if len(masks) == 0:
        return None
    x1, y1, x2, y2 = (round(v) for v in box_in_crop)
    inside = np.zeros(masks.shape[1:], dtype=bool)
    inside[max(y1, 0) : max(y2, 0), max(x1, 0) : max(x2, 0)] = True
    area_box = max(int(inside.sum()), 1)
    best, best_score = None, 0.0
    for m in masks:
        hit = int((m & inside).sum())
        total = int(m.sum())
        if hit == 0 or total == 0:
            continue
        # Fill of the box times how much of the mask is in it: a neighbour in the crop scores low on both.
        score = (hit / area_box) ** 0.5 * (hit / total)
        if score > best_score:
            best, best_score = m, score
    return best if best_score >= 0.15 else None


class Outliner(Protocol):
    name: str
    variant: str

    def outline(self, rgb: np.ndarray, boxes: np.ndarray) -> list[str | None]:
        """An encoded outline (or None) for each box xyxy of the RGB frame, in order."""
        ...

    def header(self) -> dict[str, Any]: ...

    def pause(self) -> None:
        """Give cached device memory back while another program has the GPU."""

    def close(self) -> None: ...


def _outline_from_masks(
    masks_per_crop: list[np.ndarray], crops: list[tuple[int, int, int]], boxes: np.ndarray, crop_px: list[int]
) -> list[str | None]:
    out: list[str | None] = []
    for masks, (x, y, side), box, px in zip(masks_per_crop, crops, boxes, crop_px, strict=True):
        k = px / side
        in_crop = np.array([(box[0] - x) * k, (box[1] - y) * k, (box[2] - x) * k, (box[3] - y) * k])
        m = best_mask(masks, in_crop)
        pts = contour_points(m) if m is not None else None
        if pts is None:
            out.append(None)
            continue
        out.append(encode(pts / k + np.array([x, y]), box))
    return out


class FakeOutliner:
    """Test stand-in that outlines the bright blob in each crop (the fake detector's players)."""

    name = "fake"
    variant = "blob"

    def outline(self, rgb: np.ndarray, boxes: np.ndarray) -> list[str | None]:
        h, w = rgb.shape[:2]
        crops = [square_crop(b, w, h) for b in boxes]
        masks = []
        for x, y, side in crops:
            tile = rgb[y : y + side, x : x + side]
            masks.append((tile.max(axis=2) >= 96)[None])
        return _outline_from_masks(masks, crops, boxes, [side for _, _, side in crops])

    def header(self) -> dict[str, Any]:
        return {"model": "fake", "points": POINTS, "format": FORMAT}

    def pause(self) -> None:
        pass

    def close(self) -> None:
        pass


# PyTorch keeps memory for every batch size it has seen. With a game's sidelines in view (18 to 45 people a
# frame) whole-frame batches held 7.9 GB, which overflowed a 12 GB card; 16 at a time hold 1.6 GB, as fast.
MAX_BATCH = 16


class RfDetrSegOutliner:
    """RF-DETR Seg on PyTorch (GPU or CPU), at most MAX_BATCH crops at a time."""

    def __init__(self, variant: str, models_dir: Path, device: str, threshold: float = 0.3) -> None:
        import os

        if variant not in RFDETR_VARIANTS:
            raise ValueError(
                f"outline variant {variant!r} is not allowed; use one of {', '.join(RFDETR_VARIANTS)}"
            )
        models_dir.mkdir(parents=True, exist_ok=True)
        os.environ["RF_HOME"] = str(models_dir)
        import rfdetr

        logging.getLogger("rf-detr").setLevel(logging.ERROR)
        cls = getattr(rfdetr, _SEG_CLASSES[variant])
        weights = models_dir / f"rf-detr-seg-{variant}.pt"
        if not weights.is_file():
            log.info("downloading RF-DETR Seg %s weights into %s", variant, models_dir)
        self._model = cls(pretrain_weights=str(weights), device=device)
        self.px = int(self._model.model_config.resolution)
        self.name = "rf-detr-seg"
        self.variant = variant
        self.threshold = threshold
        self._device = device

    def outline(self, rgb: np.ndarray, boxes: np.ndarray) -> list[str | None]:
        import cv2

        if len(boxes) == 0:
            return []
        h, w = rgb.shape[:2]
        crops = [square_crop(b, w, h) for b in boxes]
        images = [
            cv2.resize(rgb[y : y + side, x : x + side], (self.px, self.px), interpolation=cv2.INTER_LINEAR)
            for x, y, side in crops
        ]
        res: list[Any] = []
        for i in range(0, len(images), MAX_BATCH):
            got = self._model.predict(images[i : i + MAX_BATCH], threshold=self.threshold)
            res += got if isinstance(got, list) else [got]
        masks = []
        for r in res:
            people = np.asarray(r.class_id) == 1  # COCO person
            m = getattr(r, "mask", None)
            masks.append(
                np.asarray(m)[people] if m is not None else np.zeros((0, self.px, self.px), dtype=bool)
            )
        return _outline_from_masks(masks, crops, boxes, [self.px] * len(crops))

    def header(self) -> dict[str, Any]:
        import importlib.metadata

        return {
            "model": f"rf-detr-seg-{self.variant}",
            "package_version": importlib.metadata.version("rfdetr"),
            "license": "Apache-2.0",
            "points": POINTS,
            "format": FORMAT,
            "threshold": self.threshold,
        }

    def pause(self) -> None:
        if self._device.startswith("cuda"):
            import torch

            torch.cuda.empty_cache()

    def close(self) -> None:
        del self._model
        if self._device.startswith("cuda"):
            import torch

            torch.cuda.empty_cache()


def open_outliner(
    detector: str, device_kind: str, variant: str, models_dir: Path, force_cpu: bool
) -> Outliner | None:
    """The outliner for the loaded detector (`DetectorInfo.name`), or None when outlines would be too slow
    here (no PyTorch GPU) or the detector is not one that finds real people."""
    if detector == "fake":
        return FakeOutliner()
    if detector != "rf-detr":
        return None
    if device_kind in ("rocm", "cuda"):
        return RfDetrSegOutliner(variant, models_dir, "cuda")
    if force_cpu:
        return RfDetrSegOutliner(variant, models_dir, "cpu")
    log.info("outlines: skipped on %s (they need a PyTorch GPU, or outlines.on_cpu = true)", device_kind)
    return None
