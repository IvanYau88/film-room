"""Fine-tuning the person detector on frames the coach checked: `tracker finetune VIDEO LABELS -o DIR`.

The labels come from the app's "Train the detector" panel ("Download labels"): frames where every person is
boxed, the tracker's misses added and its false boxes removed. Training on the tracker's own boxes alone
would only teach it what it already does.

Each checked frame is cut into the same tiles the tracker detects on (`tiling.py`, at the profile's scale), so
the detector learns at the size it is used. Every `holdout_every`-th frame is kept out of training, and both
the pretrained and the fine-tuned detector are scored on those: share of people found (recall) and share of
boxes that are people (precision), at IoU 0.5. Use the new weights only if they beat the old ones there:

    TRACKER_DETECTOR_DIR=DIR tracker track ...

The output directory holds `rf-detr-<variant>.pth`, `finetune.json` (what the detector needs to load it and
where it came from) and `eval.json`.
"""

from __future__ import annotations

import json
import logging
import shutil
from collections.abc import Callable
from dataclasses import dataclass
from pathlib import Path
from typing import Any

import cv2
import numpy as np

from film_room_tracker import tiling, video
from film_room_tracker.detection import BoxFilter, Detector
from film_room_tracker.profiles import FootageProfile

log = logging.getLogger(__name__)

LABELS_FORMAT = "film-room-detector-labels"
#: A box cut by a tile edge is kept in that tile when at least this share of it is inside.
MIN_INSIDE = 0.5
#: Frames are looked for this close to the labelled time (the app stores the tracking frame's own time).
FRAME_TOLERANCE_SEC = 0.05
MATCH_IOU = 0.5


class FinetuneError(ValueError):
    """The labels or the video cannot be used."""


@dataclass(frozen=True)
class LabelledFrame:
    t: float
    boxes: np.ndarray  # (N, 4) xyxy in source pixels


def load_labels(path: Path, info: video.VideoInfo) -> list[LabelledFrame]:
    """The checked frames, boxes in this video's pixels; refuses labels from a video of another size."""
    doc = json.loads(path.read_text())
    if doc.get("format") != LABELS_FORMAT or doc.get("version") != 1:
        raise FinetuneError(
            f"{path} is not a Film Room detector labels file (Train the detector, Download labels)"
        )
    size = doc.get("video") or {}
    if (size.get("width"), size.get("height")) != (info.width, info.height):
        raise FinetuneError(
            f"the labels are for a {size.get('width')}x{size.get('height')} video, this one is "
            f"{info.width}x{info.height}: use the video the film was tracked from"
        )
    frames = []
    for f in doc.get("frames") or []:
        b = np.asarray(f["boxes"], dtype=np.float32).reshape(-1, 4)
        xyxy = (
            np.stack(
                [
                    b[:, 0] * info.width,
                    b[:, 1] * info.height,
                    (b[:, 0] + b[:, 2]) * info.width,
                    (b[:, 1] + b[:, 3]) * info.height,
                ],
                axis=1,
            )
            if len(b)
            else np.zeros((0, 4), dtype=np.float32)
        )
        frames.append(LabelledFrame(float(f["t"]), xyxy))
    if not frames:
        raise FinetuneError("the labels file has no checked frames")
    return sorted(frames, key=lambda f: f.t)


def read_frames(path: Path, times: list[float]) -> dict[float, np.ndarray]:
    """The decoded frame nearest each time (within FRAME_TOLERANCE_SEC), as upright RGB."""
    windows = [(t - FRAME_TOLERANCE_SEC, t + FRAME_TOLERANCE_SEC) for t in times]
    best: dict[int, tuple[float, np.ndarray]] = {}
    for n, t, rgb in video.iter_windows(path, windows):
        if n not in best or abs(t - times[n]) < abs(best[n][0] - times[n]):
            best[n] = (t, rgb)
    missing = [times[n] for n in range(len(times)) if n not in best]
    if missing:
        raise FinetuneError(f"no frame in the video at {', '.join(f'{t:.2f}s' for t in missing[:5])}")
    return {times[n]: rgb for n, (_, rgb) in best.items()}


def split(frames: list[LabelledFrame], holdout_every: int) -> tuple[list[LabelledFrame], list[LabelledFrame]]:
    """Every holdout_every-th frame (in time order) is held out to score on; one at least, given two."""
    if len(frames) < 2:
        return frames, []
    held = [f for k, f in enumerate(frames) if k % holdout_every == holdout_every - 1] or [frames[-1]]
    return [f for f in frames if f not in held], held


def tile_boxes(boxes: np.ndarray, grid: tiling.TileGrid, tile: tiling.Tile) -> np.ndarray:
    """The boxes (source xyxy) that belong in a tile, in tile pixels, clipped to it."""
    if not len(boxes):
        return np.zeros((0, 4), dtype=np.float32)
    s = boxes * grid.scale - np.array([tile.x, tile.y, tile.x, tile.y], dtype=np.float32)
    clipped = s.clip(0, grid.tile_px)
    area = (s[:, 2] - s[:, 0]) * (s[:, 3] - s[:, 1])
    inside = (clipped[:, 2] - clipped[:, 0]).clip(0) * (clipped[:, 3] - clipped[:, 1]).clip(0)
    keep = (area > 0) & (inside >= MIN_INSIDE * area)
    return clipped[keep]


def write_dataset(
    root: Path,
    parts: dict[str, list[LabelledFrame]],
    images: dict[float, np.ndarray],
    grid: tiling.TileGrid,
) -> dict[str, dict[str, int]]:
    """COCO-style folders (train/, valid/, test/ = valid/) of tiles and their person boxes."""
    stats: dict[str, dict[str, int]] = {}
    for name, frames in parts.items():
        folder = root / name
        folder.mkdir(parents=True, exist_ok=True)
        imgs: list[dict[str, Any]] = []
        anns: list[dict[str, Any]] = []
        for f in frames:
            tiles = tiling.cut_tiles(tiling.resize_frame(images[f.t], grid), grid)
            for k, (tile, pixels) in enumerate(zip(grid.tiles, tiles, strict=True)):
                file = f"t{f.t:010.3f}-{k:02d}.jpg"
                cv2.imwrite(
                    str(folder / file),
                    cv2.cvtColor(pixels, cv2.COLOR_RGB2BGR),
                    [cv2.IMWRITE_JPEG_QUALITY, 95],
                )
                image_id = len(imgs)
                imgs.append(
                    {"id": image_id, "file_name": file, "width": grid.tile_px, "height": grid.tile_px}
                )
                for x0, y0, x1, y1 in tile_boxes(f.boxes, grid, tile):
                    w, h = float(x1 - x0), float(y1 - y0)
                    anns.append(
                        {
                            "id": len(anns),
                            "image_id": image_id,
                            "category_id": 1,
                            "bbox": [float(x0), float(y0), w, h],
                            "area": w * h,
                            "iscrowd": 0,
                        }
                    )
        doc = {
            "images": imgs,
            "annotations": anns,
            "categories": [{"id": 1, "name": "person", "supercategory": "none"}],
        }
        (folder / "_annotations.coco.json").write_text(json.dumps(doc))
        stats[name] = {"frames": len(frames), "tiles": len(imgs), "boxes": len(anns)}
    if "valid" in parts:
        shutil.copytree(root / "valid", root / "test", dirs_exist_ok=True)
    return stats


def iou(a: np.ndarray, b: np.ndarray) -> np.ndarray:
    return tiling.iou_matrix(a, b) if len(a) and len(b) else np.zeros((len(a), len(b)), dtype=np.float32)


def score(found: np.ndarray, truth: np.ndarray, match_iou: float = MATCH_IOU) -> tuple[int, int, int]:
    """(true positives, boxes found, people there): each person matched to at most one box, best first."""
    m = iou(found, truth)
    hits = 0
    used_f: set[int] = set()
    used_t: set[int] = set()
    for flat in np.argsort(-m, axis=None):
        i, j = np.unravel_index(flat, m.shape)
        if m[i, j] < match_iou:
            break
        if i in used_f or j in used_t:
            continue
        used_f.add(int(i))
        used_t.add(int(j))
        hits += 1
    return hits, len(found), len(truth)


def detect_frame(
    detector: Detector, rgb: np.ndarray, grid: tiling.TileGrid, profile: FootageProfile, box_filter: BoxFilter
) -> np.ndarray:
    """Person boxes in one frame, the way the tracker finds them: tiles, merge, size filter."""
    tiles = tiling.cut_tiles(tiling.resize_frame(rgb, grid), grid)
    per_tile = detector.detect(tiles, profile.detector.conf_threshold)
    xyxy, conf = tiling.merge_tile_detections(
        grid, [(d.xyxy, d.conf) for d in per_tile], profile.tiling.merge_iou
    )
    xyxy, _ = box_filter.apply(xyxy, conf)
    return xyxy


def evaluate(
    detector: Detector,
    frames: list[LabelledFrame],
    images: dict[float, np.ndarray],
    grid: tiling.TileGrid,
    profile: FootageProfile,
    box_filter: BoxFilter,
) -> dict[str, float | int]:
    hits = found = there = 0
    for f in frames:
        h, n, m = score(detect_frame(detector, images[f.t], grid, profile, box_filter), f.boxes)
        hits, found, there = hits + h, found + n, there + m
    return {
        "frames": len(frames),
        "people": there,
        "found": found,
        "matched": hits,
        "recall": round(hits / there, 4) if there else 0.0,
        "precision": round(hits / found, 4) if found else 0.0,
    }


Trainer = Callable[[Path, Path, dict[str, Any]], Path]


def rfdetr_trainer(variant: str, base_models_dir: Path) -> Trainer:
    """Train RF-DETR from the pretrained weights on a dataset folder; returns the best checkpoint."""

    def train(dataset_dir: Path, output_dir: Path, options: dict[str, Any]) -> Path:
        from film_room_tracker.detectors.rfdetr import _load_torch_model

        model, _ = _load_torch_model(variant, base_models_dir)
        model.train(dataset_dir=str(dataset_dir), output_dir=str(output_dir), **options)
        for name in ("checkpoint_best_total.pth", "checkpoint_best_ema.pth", "checkpoint_best_regular.pth"):
            if (output_dir / name).is_file():
                return output_dir / name
        raise FinetuneError(f"training wrote no best checkpoint in {output_dir}")

    return train


def finetune(
    video_path: Path,
    labels_path: Path,
    out_dir: Path,
    profile: FootageProfile,
    variant: str,
    tile_px: int,
    trainer: Trainer,
    open_detector: Callable[[Path], Detector],
    base_models_dir: Path,
    *,
    holdout_every: int = 5,
    train_options: dict[str, Any] | None = None,
) -> dict[str, Any]:
    """Build the dataset, train, score both detectors on the held-out frames, and write the new weights."""
    info = video.probe(video_path)
    frames = load_labels(labels_path, info)
    train_frames, held = split(frames, holdout_every)
    log.info(
        "%d checked frames: %d to train on, %d held out to score", len(frames), len(train_frames), len(held)
    )
    images = read_frames(video_path, [f.t for f in frames])
    grid = tiling.make_grid(
        info.width, info.height, profile.tile_scale(info.height), tile_px, profile.tiling.overlap
    )
    min_h, max_h = profile.box_height_range(info.height)
    box_filter = BoxFilter(min_h, max_h, profile.filters.min_aspect, profile.filters.max_aspect, None)

    out_dir.mkdir(parents=True, exist_ok=True)
    work = out_dir / "work"
    stats = write_dataset(
        work / "dataset", {"train": train_frames, "valid": held or train_frames[-1:]}, images, grid
    )
    log.info("dataset: %s", stats)
    best = trainer(work / "dataset", work / "training", train_options or {})
    weights = out_dir / f"rf-detr-{variant}.pth"
    shutil.copy(best, weights)
    meta = {
        "variant": variant,
        # One category, remapped to label 0 by RF-DETR's COCO loader.
        "num_classes": 1,
        "person_slot": 0,
        "base_models_dir": str(base_models_dir),
        "labels": str(labels_path),
        "video": video_path.name,
        "dataset": stats,
        "profile": profile.name,
        "train_options": train_options or {},
    }
    (out_dir / "finetune.json").write_text(json.dumps(meta, indent=2))

    report: dict[str, Any] = {"held_out_frames": len(held)}
    if held:
        for name, models_dir in (("pretrained", base_models_dir), ("finetuned", out_dir)):
            det = open_detector(models_dir)
            try:
                report[name] = evaluate(det, held, images, grid, profile, box_filter)
            finally:
                det.close()
    (out_dir / "eval.json").write_text(json.dumps(report, indent=2))
    return report


def format_report(report: dict[str, Any]) -> str:
    if "pretrained" not in report:
        return "no frames were held out, so nothing was scored: check more frames"
    lines = [
        f"scored on {report['held_out_frames']} held-out frames ({report['pretrained']['people']} people)"
    ]
    for name in ("pretrained", "finetuned"):
        r = report[name]
        lines.append(
            f"  {name:<10} found {r['recall']:.1%} of people, {r['precision']:.1%} of boxes were people"
        )
    better = report["finetuned"]["recall"] > report["pretrained"]["recall"] and (
        report["finetuned"]["precision"] >= report["pretrained"]["precision"] - 0.02
    )
    lines.append("use it: TRACKER_DETECTOR_DIR=<this folder>" if better else "keep the pretrained detector")
    return "\n".join(lines)
