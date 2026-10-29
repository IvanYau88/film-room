"""Tiled inference geometry: cut a resized frame into overlapping square tiles and merge the results.

Players are small, so frames are resized (usually up for 1080p, about 1x for 4K) and cut into tiles at
the detector's native input size. The overlap is larger than a player at model scale, so every player
is whole in at least one tile. A box cut by an inner tile edge is only kept when no whole box covers
it, which avoids half-player duplicates without suppressing players standing close together.
"""

from __future__ import annotations

from dataclasses import dataclass

import cv2
import numpy as np


@dataclass(frozen=True)
class Tile:
    x: int  # left edge in resized-frame pixels
    y: int  # top edge in resized-frame pixels
    left_inner: bool  # the left edge is inside the frame (another tile overlaps it)
    top_inner: bool
    right_inner: bool
    bottom_inner: bool


@dataclass(frozen=True)
class TileGrid:
    scale: float
    tile_px: int
    width: int  # resized frame size
    height: int
    tiles: tuple[Tile, ...]


def _starts(length: int, tile: int, stride: int) -> list[int]:
    if length <= tile:
        return [0]
    starts = list(range(0, length - tile + 1, stride))
    if starts[-1] + tile < length:
        starts.append(length - tile)
    return starts


def make_grid(frame_w: int, frame_h: int, scale: float, tile_px: int, overlap: float) -> TileGrid:
    """Tile layout for a frame resized by `scale`. Frames smaller than a tile are padded, not tiled."""
    width = max(1, round(frame_w * scale))
    height = max(1, round(frame_h * scale))
    stride = max(1, round(tile_px * (1 - overlap)))
    xs = _starts(width, tile_px, stride)
    ys = _starts(height, tile_px, stride)
    tiles = tuple(
        Tile(
            x=x,
            y=y,
            left_inner=x > 0,
            top_inner=y > 0,
            right_inner=x + tile_px < width,
            bottom_inner=y + tile_px < height,
        )
        for y in ys
        for x in xs
    )
    return TileGrid(scale=scale, tile_px=tile_px, width=width, height=height, tiles=tiles)


def resize_frame(frame: np.ndarray, grid: TileGrid) -> np.ndarray:
    h, w = frame.shape[:2]
    if (w, h) == (grid.width, grid.height):
        return frame
    interp = cv2.INTER_CUBIC if grid.scale > 1 else cv2.INTER_AREA
    return cv2.resize(frame, (grid.width, grid.height), interpolation=interp)


def cut_tiles(resized: np.ndarray, grid: TileGrid) -> list[np.ndarray]:
    """Tiles as contiguous arrays of tile_px x tile_px (edge tiles of tiny frames are zero-padded)."""
    t = grid.tile_px
    out: list[np.ndarray] = []
    for tile in grid.tiles:
        crop = resized[tile.y : tile.y + t, tile.x : tile.x + t]
        if crop.shape[0] != t or crop.shape[1] != t:
            padded = np.zeros((t, t, resized.shape[2]), dtype=resized.dtype)
            padded[: crop.shape[0], : crop.shape[1]] = crop
            crop = padded
        out.append(np.ascontiguousarray(crop))
    return out


def iou_matrix(a: np.ndarray, b: np.ndarray) -> np.ndarray:
    """Pairwise IoU of xyxy boxes, shape (len(a), len(b))."""
    if len(a) == 0 or len(b) == 0:
        return np.zeros((len(a), len(b)), dtype=np.float32)
    x1 = np.maximum(a[:, None, 0], b[None, :, 0])
    y1 = np.maximum(a[:, None, 1], b[None, :, 1])
    x2 = np.minimum(a[:, None, 2], b[None, :, 2])
    y2 = np.minimum(a[:, None, 3], b[None, :, 3])
    inter = np.clip(x2 - x1, 0, None) * np.clip(y2 - y1, 0, None)
    area_a = (a[:, 2] - a[:, 0]) * (a[:, 3] - a[:, 1])
    area_b = (b[:, 2] - b[:, 0]) * (b[:, 3] - b[:, 1])
    union = area_a[:, None] + area_b[None, :] - inter
    return np.where(union > 0, inter / np.maximum(union, 1e-9), 0.0).astype(np.float32)


def ios_matrix(a: np.ndarray, b: np.ndarray) -> np.ndarray:
    """Pairwise intersection over the smaller box's area."""
    if len(a) == 0 or len(b) == 0:
        return np.zeros((len(a), len(b)), dtype=np.float32)
    x1 = np.maximum(a[:, None, 0], b[None, :, 0])
    y1 = np.maximum(a[:, None, 1], b[None, :, 1])
    x2 = np.minimum(a[:, None, 2], b[None, :, 2])
    y2 = np.minimum(a[:, None, 3], b[None, :, 3])
    inter = np.clip(x2 - x1, 0, None) * np.clip(y2 - y1, 0, None)
    area_a = (a[:, 2] - a[:, 0]) * (a[:, 3] - a[:, 1])
    area_b = (b[:, 2] - b[:, 0]) * (b[:, 3] - b[:, 1])
    smaller = np.minimum(area_a[:, None], area_b[None, :])
    return np.where(smaller > 0, inter / np.maximum(smaller, 1e-9), 0.0).astype(np.float32)


def nms(boxes: np.ndarray, scores: np.ndarray, iou_threshold: float) -> np.ndarray:
    """Greedy class-agnostic NMS; returns kept indices, highest score first."""
    order = np.argsort(-scores, kind="stable")
    keep: list[int] = []
    while len(order):
        i = int(order[0])
        keep.append(i)
        if len(order) == 1:
            break
        rest = order[1:]
        ious = iou_matrix(boxes[i : i + 1], boxes[rest])[0]
        order = rest[ious <= iou_threshold]
    return np.array(keep, dtype=np.int64)


# A box this close (resized pixels) to an inner tile edge counts as cut by it.
EDGE_MARGIN_PX = 2.0
# A cut box is dropped when this much of it lies inside a kept whole box.
CUT_BOX_MAX_IOS = 0.3


def merge_tile_detections(
    grid: TileGrid,
    per_tile: list[tuple[np.ndarray, np.ndarray]],
    merge_iou: float,
) -> tuple[np.ndarray, np.ndarray]:
    """Merge per-tile (xyxy in tile pixels, scores) into one set of boxes in source-frame pixels."""
    whole_boxes: list[np.ndarray] = []
    whole_scores: list[np.ndarray] = []
    cut_boxes: list[np.ndarray] = []
    cut_scores: list[np.ndarray] = []
    t = grid.tile_px
    for tile, (xyxy, scores) in zip(grid.tiles, per_tile, strict=True):
        if len(xyxy) == 0:
            continue
        xyxy = np.asarray(xyxy, dtype=np.float32)
        scores = np.asarray(scores, dtype=np.float32)
        cut = np.zeros(len(xyxy), dtype=bool)
        if tile.left_inner:
            cut |= xyxy[:, 0] <= EDGE_MARGIN_PX
        if tile.top_inner:
            cut |= xyxy[:, 1] <= EDGE_MARGIN_PX
        if tile.right_inner:
            cut |= xyxy[:, 2] >= t - EDGE_MARGIN_PX
        if tile.bottom_inner:
            cut |= xyxy[:, 3] >= t - EDGE_MARGIN_PX
        shifted = xyxy + np.array([tile.x, tile.y, tile.x, tile.y], dtype=np.float32)
        whole_boxes.append(shifted[~cut])
        whole_scores.append(scores[~cut])
        cut_boxes.append(shifted[cut])
        cut_scores.append(scores[cut])

    def _cat(parts: list[np.ndarray], shape: tuple[int, ...]) -> np.ndarray:
        return np.concatenate(parts) if parts else np.zeros(shape, dtype=np.float32)

    wb, ws = _cat(whole_boxes, (0, 4)), _cat(whole_scores, (0,))
    cb, cs = _cat(cut_boxes, (0, 4)), _cat(cut_scores, (0,))
    keep = nms(wb, ws, merge_iou)
    boxes, scores = wb[keep], ws[keep]
    if len(cb):
        keep_cut = nms(cb, cs, merge_iou)
        cb, cs = cb[keep_cut], cs[keep_cut]
        covered = (
            ios_matrix(cb, boxes).max(axis=1) > CUT_BOX_MAX_IOS if len(boxes) else np.zeros(len(cb), bool)
        )
        boxes = np.concatenate([boxes, cb[~covered]])
        scores = np.concatenate([scores, cs[~covered]])
    # Back to source-frame pixels, clipped to the frame.
    src_w, src_h = grid.width / grid.scale, grid.height / grid.scale
    boxes = boxes / grid.scale
    boxes[:, [0, 2]] = boxes[:, [0, 2]].clip(0, src_w)
    boxes[:, [1, 3]] = boxes[:, [1, 3]].clip(0, src_h)
    return boxes.astype(np.float32), scores.astype(np.float32)
