"""Fine-tuning the person detector on frames the coach checked: `tracker finetune`.

The labels come from the app's "Train the detector" panel ("Download labels"): frames where every person is
boxed, the tracker's misses added and its false boxes removed. Training on the tracker's own boxes alone would
only teach it what it already does.

    tracker finetune --film night1.webm labels1.json --film night2.webm labels2.json \\
                     --test night3.webm labels3.json -o DIR

How it keeps itself honest (tracker README, "Fine-tuning the detector"):

- **Test on a night it never saw.** Frames a second apart in one shot are near copies, so a model scored on
  frames from shots it trained on looks better than it is. The `--test` film (or, without one, the last
  `--film` when there are two or more) is held out whole. With a single film, whole shots are held out and the
  report says the score is optimistic.
- **Tune nothing on the test frames.** Training picks its best epoch, and the fine-tuned detector's threshold
  is set, on whole shots held out of the training films (`valid`).
- **Compare at the same number of false boxes.** Both detectors run at a low threshold; the new one is scored
  at the threshold that gives it the old one's false boxes per frame on `valid`, with recall by player height
  and a confidence interval for the gain from resampling test shots.

Each frame is cut into the tiles the tracker detects on (`tiling.py`, at the profile's scale), so the detector
learns at the size it is used. The output directory holds `rf-detr-<variant>.pth`, `finetune.json` (what the
detector needs to load it, its threshold, and where it came from) and `eval.json`.
"""

from __future__ import annotations

import json
import logging
import shutil
from collections.abc import Callable, Sequence
from dataclasses import dataclass, field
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
#: Tiles with nobody in them are mostly grass; one in this many is kept, so training is not mostly background.
EMPTY_TILE_EVERY = 4
#: Both detectors are run this low and scored at higher thresholds afterwards.
SCORE_FLOOR = 0.05
#: Recall is reported per player height in source pixels: below 32, 32-48, 48-64, above 64.
HEIGHT_BINS = (32.0, 48.0, 64.0)
BOOTSTRAP_ROUNDS = 1000

#: Photometric augmentation for stadium light and night video (Albumentations names, rfdetr's `aug_config`).
NIGHT_AUG: dict[str, Any] = {
    "HorizontalFlip": {"p": 0.5},
    "RandomBrightnessContrast": {"brightness_limit": 0.2, "contrast_limit": 0.2, "p": 0.5},
    "RandomGamma": {"gamma_limit": (80, 125), "p": 0.3},
    "GaussNoise": {"std_range": (0.01, 0.04), "p": 0.3},
    "MotionBlur": {"blur_limit": 3, "p": 0.2},
    "ImageCompression": {"quality_range": (60, 95), "p": 0.3},
}
#: The recipe: a gentle learning rate for a few hundred frames, an effective batch of 16, early stopping
#: on the held-out shots (after the first epochs, whose scores from the pretrained weights can be
#: inflated), and no expanded scale jitter, so 25 px players are not shrunk out of sight.
DEFAULT_TRAIN_OPTIONS: dict[str, Any] = {
    "epochs": 80,
    "lr": 5e-5,
    "lr_encoder": 5e-5,
    "batch_size": 4,
    "grad_accum_steps": 4,
    "drop_path": 0.1,
    "early_stopping": True,
    "early_stopping_patience": 15,
    "skip_best_epochs": 5,
    "expanded_scales": False,
    "aug_config": NIGHT_AUG,
}


class FinetuneError(ValueError):
    """The labels or the video cannot be used."""


_NO_BOXES = np.zeros((0, 4), dtype=np.float32)


@dataclass(frozen=True)
class LabelledFrame:
    t: float
    boxes: np.ndarray  # (N, 4) xyxy in source pixels
    shot: int = 0
    film: int = 0
    #: Boxes the coach could not tell were people: their tiles are left out of training, and a detection on
    #: one counts neither as a find nor as a false box.
    unsure: np.ndarray = field(default_factory=lambda: _NO_BOXES)


@dataclass(frozen=True)
class Film:
    """One night's video and the frames checked on it."""

    video: Path
    labels: Path
    info: video.VideoInfo
    frames: list[LabelledFrame]
    images: dict[float, np.ndarray] = field(repr=False)


def load_labels(path: Path, info: video.VideoInfo, film: int = 0) -> list[LabelledFrame]:
    """The checked frames, boxes in this video's pixels; refuses labels from a video of another size."""
    doc = json.loads(path.read_text())
    if doc.get("format") != LABELS_FORMAT or doc.get("version") != 1:
        raise FinetuneError(
            f"{path} is not a Film Room detector labels file (Train the detector, Download labels)"
        )
    size = doc.get("video") or {}
    if (size.get("width"), size.get("height")) != (info.width, info.height):
        raise FinetuneError(
            f"{path.name} is for a {size.get('width')}x{size.get('height')} video, this one is "
            f"{info.width}x{info.height}: use the video the film was tracked from"
        )
    scale = np.array([info.width, info.height, info.width, info.height], dtype=np.float32)

    def xyxy(boxes: object) -> np.ndarray:
        b = np.asarray(boxes, dtype=np.float32).reshape(-1, 4)
        return np.concatenate([b[:, :2], b[:, :2] + b[:, 2:]], axis=1) * scale

    frames = []
    for f in doc.get("frames") or []:
        frames.append(
            LabelledFrame(
                float(f["t"]), xyxy(f["boxes"]), int(f.get("shot", 0)), film, xyxy(f.get("unsure") or [])
            )
        )
    if not frames:
        raise FinetuneError(f"{path.name} has no checked frames")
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
        raise FinetuneError(f"no frame in {path.name} at {', '.join(f'{t:.2f}s' for t in missing[:5])}")
    return {times[n]: rgb for n, (_, rgb) in best.items()}


def load_film(video_path: Path, labels_path: Path, index: int) -> Film:
    info = video.probe(video_path)
    frames = load_labels(labels_path, info, index)
    return Film(video_path, labels_path, info, frames, read_frames(video_path, [f.t for f in frames]))


def hold_out_shots(
    frames: list[LabelledFrame], every: int
) -> tuple[list[LabelledFrame], list[LabelledFrame]]:
    """Every `every`-th shot (per film) held out whole; a one-shot film loses its last stretch instead."""
    kept: list[LabelledFrame] = []
    held: list[LabelledFrame] = []
    for film in sorted({f.film for f in frames}):
        mine = [f for f in frames if f.film == film]
        shots = sorted({f.shot for f in mine})
        if len(shots) >= 2:
            out = {s for k, s in enumerate(shots) if k % every == every - 1} or {shots[-1]}
            held += [f for f in mine if f.shot in out]
            kept += [f for f in mine if f.shot not in out]
        elif len(mine) >= 2:
            cut = max(1, len(mine) // every)
            kept += mine[:-cut]
            held += mine[-cut:]
        else:
            kept += mine
    return kept, held


@dataclass(frozen=True)
class Plan:
    train: list[LabelledFrame]
    valid: list[LabelledFrame]
    test: list[LabelledFrame]
    #: How the test frames were chosen: "night" (a film never trained on) or "shots" (same night, optimistic).
    test_kind: str


def plan_splits(train_films: Sequence[Film], test_film: Film | None) -> Plan:
    """Test on a whole night when there is one; checkpoints and thresholds use shots held out of training."""
    films = list(train_films)
    if test_film is None and len(films) >= 2:
        test_film = films.pop()
    pool = [f for film in films for f in film.frames]
    if test_film is not None:
        test, kind = list(test_film.frames), "night"
    else:
        pool, test = hold_out_shots(pool, 4)
        kind = "shots"
    train, valid = hold_out_shots(pool, 6)
    if not train or not valid or not test:
        raise FinetuneError(
            "too few checked frames to train, pick a checkpoint and test: check more frames or shots"
        )
    return Plan(train, valid, test, kind)


def tile_boxes(
    boxes: np.ndarray, grid: tiling.TileGrid, tile: tiling.Tile, min_inside: float = MIN_INSIDE
) -> np.ndarray:
    """The boxes (source xyxy) that belong in a tile, in tile pixels, clipped to it."""
    if not len(boxes):
        return np.zeros((0, 4), dtype=np.float32)
    s = boxes * grid.scale - np.array([tile.x, tile.y, tile.x, tile.y], dtype=np.float32)
    clipped = s.clip(0, grid.tile_px)
    area = (s[:, 2] - s[:, 0]) * (s[:, 3] - s[:, 1])
    inside = (clipped[:, 2] - clipped[:, 0]).clip(0) * (clipped[:, 3] - clipped[:, 1]).clip(0)
    keep = (area > 0) & (inside >= min_inside * area)
    return clipped[keep]


Images = dict[tuple[int, float], np.ndarray]


def write_split(
    folder: Path,
    frames: list[LabelledFrame],
    images: Images,
    grids: dict[int, tiling.TileGrid],
    keep_empty_every: int = EMPTY_TILE_EVERY,
) -> dict[str, int]:
    """One COCO folder of tiles and their person boxes; most tiles with nobody in them are left out."""
    folder.mkdir(parents=True, exist_ok=True)
    imgs: list[dict[str, Any]] = []
    anns: list[dict[str, Any]] = []
    empty = 0
    for f in frames:
        grid = grids[f.film]
        tiles = tiling.cut_tiles(tiling.resize_frame(images[(f.film, f.t)], grid), grid)
        for k, (tile, pixels) in enumerate(zip(grid.tiles, tiles, strict=True)):
            # A tile with an unsure box in it would teach either answer; it is left out.
            if len(tile_boxes(f.unsure, grid, tile, min_inside=0.25)):
                continue
            boxes = tile_boxes(f.boxes, grid, tile)
            if not len(boxes):
                empty += 1
                if (empty - 1) % keep_empty_every:
                    continue
            file = f"f{f.film}-t{f.t:010.3f}-{k:02d}.jpg"
            cv2.imwrite(
                str(folder / file), cv2.cvtColor(pixels, cv2.COLOR_RGB2BGR), [cv2.IMWRITE_JPEG_QUALITY, 95]
            )
            image_id = len(imgs)
            imgs.append({"id": image_id, "file_name": file, "width": grid.tile_px, "height": grid.tile_px})
            for x0, y0, x1, y1 in boxes:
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
    return {"frames": len(frames), "tiles": len(imgs), "boxes": len(anns)}


# -- images from outside datasets ----------------------------------------------------------------------

#: Class names in an outside dataset that are people. The sideline crowd counts too: the detector finds people
#: and the tracker decides who is on the field, as with the coach's own labels.
EXTRA_PERSON_CLASSES = frozenset(
    {
        "person",
        "people",
        "player",
        "players",
        "observer",
        "observers",
        "viewer",
        "viewers",
        "spectator",
        "spectators",
    }
)
#: A typical person's width for their height; boxes far off it mean the export stretched its images.
TYPICAL_ASPECT = (0.2, 0.8)


@dataclass(frozen=True)
class ExtraImage:
    path: Path
    boxes: np.ndarray  # (N, 4) xyxy in the image's own pixels


def load_coco_export(folder: Path, classes: frozenset[str] = EXTRA_PERSON_CLASSES) -> list[ExtraImage]:
    """Images with people boxed, from a COCO export (Roboflow's "COCO" download: train, valid and test
    folders, each with `_annotations.coco.json`). Every split is used for training: the coach's own nights
    do the choosing and the scoring. Images with nobody boxed are left out: an outside set may not have
    boxed everyone, and a picture of grass teaches little."""
    files = sorted(folder.rglob("_annotations.coco.json"))
    if not files:
        raise FinetuneError(f"{folder} has no _annotations.coco.json: download the dataset in COCO format")
    out: list[ExtraImage] = []
    names: set[str] = set()
    for ann_file in files:
        doc = json.loads(ann_file.read_text(encoding="utf-8"))
        cats = doc.get("categories") or []
        names |= {str(c.get("name", "")) for c in cats}
        people = {c["id"] for c in cats if str(c.get("name", "")).strip().lower() in classes}
        boxes: dict[int, list[list[float]]] = {}
        for a in doc.get("annotations") or []:
            if a.get("category_id") in people:
                x, y, w, h = (float(v) for v in a["bbox"])
                if w > 0 and h > 0:
                    boxes.setdefault(a["image_id"], []).append([x, y, x + w, y + h])
        for img in doc.get("images") or []:
            path = ann_file.parent / img["file_name"]
            if img["id"] in boxes and path.is_file():
                out.append(ExtraImage(path, np.array(boxes[img["id"]], dtype=np.float32)))
    if not out:
        raise FinetuneError(
            f"{folder} has no images with people boxed; its classes are {', '.join(sorted(names)) or 'none'}"
        )
    return out


def write_extra(
    folder: Path,
    extras: Sequence[ExtraImage],
    tile_px: int,
    profile: FootageProfile,
    keep_empty_every: int = EMPTY_TILE_EVERY,
) -> dict[str, Any]:
    """Add outside images to a split's COCO folder, each resized so its typical person is drawn at the size
    the tracker draws players on its tiles, then cut into the same tiles."""
    ann_file = folder / "_annotations.coco.json"
    doc = json.loads(ann_file.read_text())
    imgs, anns = doc["images"], doc["annotations"]
    before = (len(imgs), len(anns))
    t = profile.tiling
    aspects: list[float] = []
    empty = 0
    for n, ex in enumerate(extras):
        rgb = cv2.imread(str(ex.path))
        if rgb is None:
            continue
        rgb = cv2.cvtColor(rgb, cv2.COLOR_BGR2RGB)
        heights = ex.boxes[:, 3] - ex.boxes[:, 1]
        aspects.extend(((ex.boxes[:, 2] - ex.boxes[:, 0]) / heights).tolist())
        scale = round(min(t.max_scale, max(t.min_scale, t.target_player_px / float(np.median(heights)))), 4)
        grid = tiling.make_grid(rgb.shape[1], rgb.shape[0], scale, tile_px, t.overlap)
        tiles = tiling.cut_tiles(tiling.resize_frame(rgb, grid), grid)
        for k, (tile, pixels) in enumerate(zip(grid.tiles, tiles, strict=True)):
            boxes = tile_boxes(ex.boxes, grid, tile)
            if not len(boxes):
                empty += 1
                if (empty - 1) % keep_empty_every:
                    continue
            file = f"x{n:05d}-{k:02d}.jpg"
            cv2.imwrite(
                str(folder / file), cv2.cvtColor(pixels, cv2.COLOR_RGB2BGR), [cv2.IMWRITE_JPEG_QUALITY, 95]
            )
            image_id = len(imgs)
            imgs.append({"id": image_id, "file_name": file, "width": tile_px, "height": tile_px})
            for x0, y0, x1, y1 in boxes:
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
    ann_file.write_text(json.dumps(doc))
    aspect = float(np.median(aspects)) if aspects else None
    if aspect is not None and not TYPICAL_ASPECT[0] <= aspect <= TYPICAL_ASPECT[1]:
        log.warning(
            "the outside people are %.2f as wide as tall (typical 0.2-0.8): the export may have stretched "
            "its images, which would teach the detector misshapen people",
            aspect,
        )
    return {
        "images": len(extras),
        "tiles": len(imgs) - before[0],
        "boxes": len(anns) - before[1],
        "median_aspect": None if aspect is None else round(aspect, 3),
    }


# -- scoring ---------------------------------------------------------------------------------------------


def iou(a: np.ndarray, b: np.ndarray) -> np.ndarray:
    return tiling.iou_matrix(a, b) if len(a) and len(b) else np.zeros((len(a), len(b)), dtype=np.float32)


#: Below this height (source px) a few pixels between the coach's box and the detector's sink IoU, so a box
#: also counts when it overlaps by SMALL_IOU, or sits on the person (centre inside, height within 2x).
SMALL_PX = 48.0
SMALL_IOU = 0.3


def pair_ok(found: np.ndarray, truth: np.ndarray, m: np.ndarray, match_iou: float = MATCH_IOU) -> np.ndarray:
    """Which (found, true) pairs count as the same person: IoU at least match_iou, or, for small people,
    IoU at least SMALL_IOU or the found box centred on the person at a similar height."""
    ok = m >= match_iou
    if not len(found) or not len(truth):
        return ok
    th = truth[:, 3] - truth[:, 1]
    small = th < SMALL_PX
    if not small.any():
        return ok
    cx = (found[:, 0] + found[:, 2]) / 2
    cy = (found[:, 1] + found[:, 3]) / 2
    fh = found[:, 3] - found[:, 1]
    inside = (
        (cx[:, None] >= truth[None, :, 0])
        & (cx[:, None] <= truth[None, :, 2])
        & (cy[:, None] >= truth[None, :, 1])
        & (cy[:, None] <= truth[None, :, 3])
    )
    ratio = fh[:, None] / np.maximum(th[None, :], 1e-6)
    near = (m >= SMALL_IOU) | (inside & (ratio >= 0.5) & (ratio <= 2.0))
    return ok | (near & small[None, :])


def match(found: np.ndarray, truth: np.ndarray, match_iou: float = MATCH_IOU) -> np.ndarray:
    """For each true box, whether a found box matched it (`pair_ok`); best overlaps first, each box once."""
    m = iou(found, truth)
    ok = pair_ok(found, truth, m, match_iou)
    hit = np.zeros(len(truth), dtype=bool)
    used: set[int] = set()
    # Pairs that count, most overlap first; a centred small box with little overlap still gets its turn.
    order = np.argsort(-(m + ok), axis=None)
    for flat in order:
        i, j = np.unravel_index(flat, m.shape)
        if not ok[i, j]:
            break
        if i in used or hit[j]:
            continue
        used.add(int(i))
        hit[j] = True
    return hit


def score(found: np.ndarray, truth: np.ndarray, match_iou: float = MATCH_IOU) -> tuple[int, int, int]:
    """(people matched, boxes found, people there)."""
    return int(match(found, truth, match_iou).sum()), len(found), len(truth)


def detect_frame(
    detector: Detector,
    rgb: np.ndarray,
    grid: tiling.TileGrid,
    profile: FootageProfile,
    box_filter: BoxFilter,
    threshold: float | None = None,
) -> tuple[np.ndarray, np.ndarray]:
    """Person boxes and scores in one frame, the way the tracker finds them: tiles, merge, size filter."""
    tiles = tiling.cut_tiles(tiling.resize_frame(rgb, grid), grid)
    th = profile.detector.conf_threshold if threshold is None else threshold
    per_tile = detector.detect(tiles, th)
    xyxy, conf = tiling.merge_tile_detections(
        grid, [(d.xyxy, d.conf) for d in per_tile], profile.tiling.merge_iou
    )
    return box_filter.apply(xyxy, conf)


@dataclass
class Scored:
    """One detector on one frame: its boxes and scores, and the frame's true boxes."""

    shot: tuple[int, int]
    boxes: np.ndarray
    scores: np.ndarray
    truth: np.ndarray
    unsure: np.ndarray = field(default_factory=lambda: _NO_BOXES)


def off_unsure(boxes: np.ndarray, unsure: np.ndarray) -> np.ndarray:
    """Which found boxes are not on an unsure box (their centre outside every unsure box)."""
    if not len(unsure) or not len(boxes):
        return np.ones(len(boxes), dtype=bool)
    cx = (boxes[:, 0] + boxes[:, 2]) / 2
    cy = (boxes[:, 1] + boxes[:, 3]) / 2
    on = (
        (cx[:, None] >= unsure[None, :, 0])
        & (cx[:, None] <= unsure[None, :, 2])
        & (cy[:, None] >= unsure[None, :, 1])
        & (cy[:, None] <= unsure[None, :, 3])
    )
    return ~on.any(axis=1)


def at_threshold(frames: list[Scored], th: float) -> tuple[int, int, int, list[np.ndarray]]:
    """Matched, false boxes, people, and per-frame hit masks, keeping boxes scored at least th."""
    hits = fp = people = 0
    masks = []
    for s in frames:
        keep = (s.scores >= th) & off_unsure(s.boxes, s.unsure)
        mask = match(s.boxes[keep], s.truth)
        hits += int(mask.sum())
        fp += int(keep.sum() - mask.sum())
        people += len(s.truth)
        masks.append(mask)
    return hits, fp, people, masks


def threshold_for_fp(frames: list[Scored], fp_per_frame: float) -> float:
    """The lowest threshold keeping false boxes per frame within budget: most recall for that noise."""
    best = 1.0
    for th in sorted({float(x) for s in frames for x in s.scores}, reverse=True):
        _, fp, _, _ = at_threshold(frames, th)
        if fp / max(len(frames), 1) > fp_per_frame:
            break
        best = th
    return best


def recall_by_height(frames: list[Scored], masks: list[np.ndarray]) -> dict[str, float | None]:
    edges = (0.0, *HEIGHT_BINS, float("inf"))
    names = ("<32", "32-48", "48-64", ">64")
    out: dict[str, float | None] = {}
    for name, lo, hi in zip(names, edges[:-1], edges[1:], strict=True):
        hit = there = 0
        for s, mask in zip(frames, masks, strict=True):
            h = s.truth[:, 3] - s.truth[:, 1] if len(s.truth) else np.zeros(0)
            sel = (h >= lo) & (h < hi)
            hit += int(mask[sel].sum())
            there += int(sel.sum())
        out[name] = round(hit / there, 4) if there else None
    return out


def summary(frames: list[Scored], th: float) -> dict[str, Any]:
    hits, fp, people, masks = at_threshold(frames, th)
    return {
        "threshold": round(th, 4),
        "recall": round(hits / people, 4) if people else 0.0,
        "false_per_frame": round(fp / max(len(frames), 1), 3),
        "precision": round(hits / (hits + fp), 4) if hits + fp else 0.0,
        "recall_by_height_px": recall_by_height(frames, masks),
    }


def bootstrap_recall_gain(
    old: list[Scored],
    old_th: float,
    new: list[Scored],
    new_th: float,
    rounds: int = BOOTSTRAP_ROUNDS,
    seed: int = 0,
) -> tuple[float, float]:
    """95% interval for new recall minus old, resampling whole shots (a shot's frames are not independent)."""
    _, _, _, old_masks = at_threshold(old, old_th)
    _, _, _, new_masks = at_threshold(new, new_th)
    shots = sorted({s.shot for s in old})
    per_shot = {
        shot: (
            sum(int(m.sum()) for s, m in zip(old, old_masks, strict=True) if s.shot == shot),
            sum(int(m.sum()) for s, m in zip(new, new_masks, strict=True) if s.shot == shot),
            sum(len(s.truth) for s in old if s.shot == shot),
        )
        for shot in shots
    }
    rng = np.random.default_rng(seed)
    gains = []
    for _ in range(rounds):
        a = b = n = 0
        for k in rng.integers(0, len(shots), len(shots)):
            o, w, p = per_shot[shots[k]]
            a, b, n = a + o, b + w, n + p
        if n:
            gains.append((b - a) / n)
    if not gains:
        return 0.0, 0.0
    lo, hi = np.percentile(gains, [2.5, 97.5])
    return round(float(lo), 4), round(float(hi), 4)


def scored_truth(f: LabelledFrame, box_filter: BoxFilter) -> tuple[np.ndarray, np.ndarray]:
    """The people a detector is scored on, and the boxes it is not scored on: people shorter than the
    tracker's size filter keeps (it drops them whatever the detector finds) join the unsure ones."""
    h = f.boxes[:, 3] - f.boxes[:, 1] if len(f.boxes) else np.zeros(0)
    small = h < box_filter.min_h
    return f.boxes[~small], np.concatenate([f.unsure, f.boxes[small]]) if small.any() else f.unsure


def run_detector(
    detector: Detector,
    frames: list[LabelledFrame],
    images: Images,
    grids: dict[int, tiling.TileGrid],
    profile: FootageProfile,
    filters: dict[int, BoxFilter],
) -> list[Scored]:
    out = []
    for f in frames:
        boxes, scores = detect_frame(
            detector, images[(f.film, f.t)], grids[f.film], profile, filters[f.film], threshold=SCORE_FLOOR
        )
        truth, ignored = scored_truth(f, filters[f.film])
        out.append(Scored((f.film, f.shot), boxes, scores, truth, ignored))
    return out


def compare(
    old_valid: list[Scored],
    new_valid: list[Scored],
    old_test: list[Scored],
    new_test: list[Scored],
    profile: FootageProfile,
) -> dict[str, Any]:
    """Both detectors at the profile threshold, and the new one at its matched threshold (set on valid)."""
    th = profile.detector.conf_threshold
    budget = summary(old_valid, th)["false_per_frame"]
    matched_th = threshold_for_fp(new_valid, budget)
    return {
        "pretrained": summary(old_test, th),
        "finetuned": summary(new_test, th),
        "finetuned_at_same_false_boxes": summary(new_test, matched_th),
        "recall_gain_95": bootstrap_recall_gain(old_test, th, new_test, matched_th),
    }


# -- training -------------------------------------------------------------------------------------------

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
    films: Sequence[tuple[Path, Path]],
    test: tuple[Path, Path] | None,
    out_dir: Path,
    profile: FootageProfile,
    variant: str,
    tile_px: int,
    trainer: Trainer,
    open_detector: Callable[[Path], Detector],
    base_models_dir: Path,
    *,
    train_options: dict[str, Any] | None = None,
    extra: Sequence[Path] = (),
) -> dict[str, Any]:
    """Build the splits, train, score both detectors, and write the new weights with their threshold.

    `extra` are outside COCO datasets (`--extra`): their people are added to training only, never to the
    shots that pick the checkpoint or to the test, so the score is still on the coach's own footage."""
    if not films:
        raise FinetuneError("give at least one --film VIDEO LABELS")
    extras = {folder: load_coco_export(folder) for folder in extra}
    loaded = [load_film(v, lab, k) for k, (v, lab) in enumerate(films)]
    test_film = load_film(test[0], test[1], len(loaded)) if test else None
    plan = plan_splits(loaded, test_film)
    everything = [*loaded, *([test_film] if test_film else [])]
    images: Images = {(film.frames[0].film, t): rgb for film in everything for t, rgb in film.images.items()}
    grids: dict[int, tiling.TileGrid] = {}
    filters: dict[int, BoxFilter] = {}
    for film in everything:
        k = film.frames[0].film
        h = film.info.height
        grids[k] = tiling.make_grid(
            film.info.width, h, profile.tile_scale(h), tile_px, profile.tiling.overlap
        )
        min_h, max_h = profile.box_height_range(h)
        filters[k] = BoxFilter(min_h, max_h, profile.filters.min_aspect, profile.filters.max_aspect, None)
    log.info(
        "%d frames to train on, %d to pick the checkpoint and threshold, %d to test (%s)",
        len(plan.train),
        len(plan.valid),
        len(plan.test),
        "a night never trained on" if plan.test_kind == "night" else "held-out shots of the same nights",
    )

    out_dir.mkdir(parents=True, exist_ok=True)
    dataset = out_dir / "work" / "dataset"
    stats = {
        "train": write_split(dataset / "train", plan.train, images, grids),
        "valid": write_split(dataset / "valid", plan.valid, images, grids),
    }
    if extras:
        stats["extra"] = {
            folder.name: write_extra(dataset / "train", found, tile_px, profile)
            for folder, found in extras.items()
        }
    shutil.copytree(dataset / "valid", dataset / "test", dirs_exist_ok=True)
    log.info("dataset: %s", stats)
    options = {**DEFAULT_TRAIN_OPTIONS, **(train_options or {})}
    best = trainer(dataset, out_dir / "work" / "training", options)
    from film_room_tracker.detectors.rfdetr import weights_name

    shutil.copy(best, out_dir / weights_name(variant))

    meta: dict[str, Any] = {
        "variant": variant,
        # One category, remapped to label 0 by RF-DETR's COCO loader.
        "num_classes": 1,
        "person_slot": 0,
        "base_models_dir": str(base_models_dir),
        "films": [{"video": f.video.name, "labels": f.labels.name, "frames": len(f.frames)} for f in loaded],
        "test": {"video": test_film.video.name, "labels": test_film.labels.name} if test_film else None,
        "test_kind": plan.test_kind,
        "dataset": stats,
        "profile": profile.name,
        "train_options": {k: v for k, v in options.items() if k != "aug_config"},
        "aug_config": {k: str(v) for k, v in options.get("aug_config", {}).items()},
    }
    (out_dir / "finetune.json").write_text(json.dumps(meta, indent=2))

    scored: dict[str, tuple[list[Scored], list[Scored]]] = {}
    for name, models_dir in (("pretrained", base_models_dir), ("finetuned", out_dir)):
        det = open_detector(models_dir)
        try:
            scored[name] = (
                run_detector(det, plan.valid, images, grids, profile, filters),
                run_detector(det, plan.test, images, grids, profile, filters),
            )
        finally:
            det.close()
    (old_valid, old_test), (new_valid, new_test) = scored["pretrained"], scored["finetuned"]
    report = {
        "test_kind": plan.test_kind,
        "test_frames": len(plan.test),
        "test_shots": len({s.shot for s in old_test}),
        "people": sum(len(s.truth) for s in old_test),
        "too_small_to_score": sum(len(f.boxes) for f in plan.test) - sum(len(s.truth) for s in old_test),
        "extra": stats.get("extra", {}),
        **compare(old_valid, new_valid, old_test, new_test, profile),
    }
    meta["suggested_conf_threshold"] = report["finetuned_at_same_false_boxes"]["threshold"]
    (out_dir / "finetune.json").write_text(json.dumps(meta, indent=2))
    (out_dir / "eval.json").write_text(json.dumps(report, indent=2))
    return report


def format_report(report: dict[str, Any]) -> str:
    where = (
        "a night it never trained on"
        if report["test_kind"] == "night"
        else "held-out shots of the same nights (optimistic: add --test with another night)"
    )
    old, same, matched = report["pretrained"], report["finetuned"], report["finetuned_at_same_false_boxes"]
    lo, hi = report["recall_gain_95"]
    heights = old["recall_by_height_px"]
    lines = [
        f"scored on {report['test_frames']} frames from {report['test_shots']} shots of {where}, "
        f"{report['people']} people (not scored: {report.get('too_small_to_score', 0)} too short to track)",
        *(
            f"  trained with {x['images']} outside images from {name} "
            f"({x['tiles']} tiles, {x['boxes']} people)"
            for name, x in report.get("extra", {}).items()
        ),
        f"  pretrained  found {old['recall']:.1%} of people, {old['false_per_frame']} false per frame",
        f"  fine-tuned  found {same['recall']:.1%} of people, {same['false_per_frame']} false per frame",
        f"  fine-tuned at the same false boxes: {matched['recall']:.1%} "
        f"(threshold {matched['threshold']}, {matched['false_per_frame']} false per frame)",
        f"  recall gain, 95% interval over shots: {lo:+.1%} to {hi:+.1%}",
        "  by player height: "
        + ", ".join(
            f"{k} px {heights[k]:.0%} -> {matched['recall_by_height_px'][k] or 0:.0%}"
            for k in heights
            if heights[k] is not None
        ),
    ]
    if lo > 0 and report["test_kind"] == "night":
        lines.append(
            "use it: TRACKER_DETECTOR_DIR=<this folder> with "
            f"--set detector.conf_threshold={matched['threshold']}"
        )
    elif lo > 0:
        lines.append("better on these shots; confirm on another night (--test) before using it")
    else:
        lines.append("keep the pretrained detector: the gain is not clear yet")
    return "\n".join(lines)


# -- scoring a detector without training: `tracker detscore` --------------------------------------------


def missed_sheet(
    frames: list[LabelledFrame],
    scored: list[Scored],
    images: Images,
    th: float,
    path: Path,
    per_bin: int = 24,
    crop_heights: float = 3.0,
) -> dict[str, int]:
    """A contact sheet of people the detector missed, by height bin (rows), each crop centred on the person
    with the missed box drawn in red: to see what the misses are (far players, the bench, sitting people)."""
    _, _, _, masks = at_threshold(scored, th)
    edges = (0.0, *HEIGHT_BINS, float("inf"))
    names = ("<32", "32-48", "48-64", ">64")
    cell = 96
    rows: list[np.ndarray] = []
    counts: dict[str, int] = {}
    for name, lo, hi in zip(names, edges[:-1], edges[1:], strict=True):
        crops = []
        total = 0
        for f, s, mask in zip(frames, scored, masks, strict=True):
            for box, hit in zip(s.truth, mask, strict=True):
                h = float(box[3] - box[1])
                if hit or not lo <= h < hi:
                    continue
                total += 1
                if len(crops) >= per_bin:
                    continue
                img = images[(f.film, f.t)]
                half = max(h * crop_heights / 2, 16)
                cx, cy = (box[0] + box[2]) / 2, (box[1] + box[3]) / 2
                x0, y0 = int(max(0, cx - half)), int(max(0, cy - half))
                x1, y1 = int(min(img.shape[1], cx + half)), int(min(img.shape[0], cy + half))
                crop = cv2.cvtColor(np.ascontiguousarray(img[y0:y1, x0:x1]), cv2.COLOR_RGB2BGR)
                cv2.rectangle(
                    crop,
                    (int(box[0] - x0), int(box[1] - y0)),
                    (int(box[2] - x0), int(box[3] - y0)),
                    (0, 0, 255),
                    1,
                )
                crops.append(cv2.resize(crop, (cell, cell), interpolation=cv2.INTER_NEAREST))
        counts[name] = total
        label = np.zeros((cell, 120, 3), dtype=np.uint8)
        cv2.putText(label, f"{name} px", (4, 40), cv2.FONT_HERSHEY_SIMPLEX, 0.6, (255, 255, 255), 1)
        cv2.putText(label, f"{total} missed", (4, 70), cv2.FONT_HERSHEY_SIMPLEX, 0.5, (200, 200, 200), 1)
        cells = crops + [np.zeros((cell, cell, 3), dtype=np.uint8)] * (per_bin - len(crops))
        rows.append(np.concatenate([label, *cells], axis=1))
    cv2.imwrite(str(path), np.concatenate(rows, axis=0))
    return counts


def detscore(
    films: Sequence[tuple[Path, Path]],
    profile: FootageProfile,
    variants: Sequence[tuple[str, dict[str, Any]]],
    tile_px: int,
    open_detector: Callable[[], Detector],
    out_dir: Path,
) -> dict[str, Any]:
    """Score one detector on checked frames under several profile variants (a larger tile scale, say), with
    a contact sheet of the misses for each. No training: tells whether a setting helps before any is done."""
    loaded = [load_film(v, lab, k) for k, (v, lab) in enumerate(films)]
    frames = [f for film in loaded for f in film.frames]
    images: Images = {(film.frames[0].film, t): rgb for film in loaded for t, rgb in film.images.items()}
    out_dir.mkdir(parents=True, exist_ok=True)
    det = open_detector()
    report: dict[str, Any] = {"frames": len(frames), "variants": {}}
    try:
        for name, overrides in variants:
            p = profile.with_overrides(overrides)
            grids: dict[int, tiling.TileGrid] = {}
            filters: dict[int, BoxFilter] = {}
            for film in loaded:
                k, h = film.frames[0].film, film.info.height
                grids[k] = tiling.make_grid(film.info.width, h, p.tile_scale(h), tile_px, p.tiling.overlap)
                lo, hi = p.box_height_range(h)
                filters[k] = BoxFilter(lo, hi, p.filters.min_aspect, p.filters.max_aspect, None)
            scored = run_detector(det, frames, images, grids, p, filters)
            th = p.detector.conf_threshold
            row = summary(scored, th)
            k0 = loaded[0].frames[0].film
            row["tiles_per_frame"] = len(grids[k0].tiles)
            row["scale"] = p.tile_scale(loaded[0].info.height)
            row["people"] = sum(len(s.truth) for s in scored)
            row["missed_by_height"] = missed_sheet(frames, scored, images, th, out_dir / f"missed-{name}.jpg")
            report["variants"][name] = row
            log.info("%s: %s", name, row)
    finally:
        det.close()
    (out_dir / "detscore.json").write_text(json.dumps(report, indent=2))
    return report


def format_detscore(report: dict[str, Any]) -> str:
    lines = [f"{report['frames']} checked frames"]
    for name, r in report["variants"].items():
        heights = ", ".join(f"{k} {v:.0%}" for k, v in r["recall_by_height_px"].items() if v is not None)
        lines.append(
            f"  {name:<14} scale {r['scale']}, {r['tiles_per_frame']} tiles/frame: "
            f"found {r['recall']:.1%} of {r['people']} people, {r['false_per_frame']} false per frame; "
            f"by height {heights}"
        )
    lines.append("missed people: missed-<variant>.jpg in the output folder, one row per height")
    return "\n".join(lines)
