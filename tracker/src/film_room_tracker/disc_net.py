"""A disc finder learned from hand labels: a TrackNet-style network (tracker README, "A learned disc finder").

The motion finder (`disc.py`) looks for newly bright blobs. It misses a disc that is faint on light grass,
blurred into a streak, or close to a player, and it is fooled by anything else small that moves. TrackNet
(Huang et al. 2019, and its successors V2 to V5) learns the ball from labelled frames instead: it looks at
three frames in a row and draws a heatmap with a peak where the ball is. This is our own small version of
that idea, trained on our drone footage from `tracker disc-label` files:

- Input: the frame before, the frame and the frame after (`gap_sec` apart), as colour, plus the signed
  change between them in grey (TrackNetV5's point: the sign says which way the disc went, which a plain
  difference loses). Eleven channels.
- Network: a small U-Net, fully convolutional, so it is trained on crops and run on whole frames.
- Output: a heatmap for the middle frame. Peaks above the threshold are disc candidates, handed to the same
  linking as the motion finder's (`disc.link_flights`), so flights, releases and throwers work as before.

Frames are shrunk to at most `work_height` tall (1080 by default): a far disc is only a few pixels even at
1080p, so shrinking 4K further would lose it.

Training (`train`) needs PyTorch and should run on a GPU; building the crops (`build_crops`), the heatmap
targets and peak finding are plain numpy, so they are tested without PyTorch.
"""

from __future__ import annotations

import hashlib
import logging
import math
from collections.abc import Callable, Sequence
from dataclasses import dataclass
from pathlib import Path
from typing import Any

import cv2
import numpy as np

from film_room_tracker import video
from film_room_tracker.disc import DiscCandidate
from film_room_tracker.disc_eval import DEFAULT_TOL, LabelFile, load_labels
from film_room_tracker.profiles import DiscSection

log = logging.getLogger(__name__)

METHOD = "tracknet"
VERSION = 1
IN_CHANNELS = 11
#: Frames are shrunk to at most this tall before the network sees them.
WORK_HEIGHT = 1080
#: Time between the three input frames.
GAP_SEC = 1 / 30
#: Training crops are this many work pixels square.
CROP = 256
#: Width of the target's peak, work pixels: about a far disc's radius at 1080p.
SIGMA_PX = 2.5
#: A positive crop keeps the disc at least this far from its edges.
CROP_MARGIN = 24
#: Validation: frames in every fifth stretch of this many seconds, so no frame is next to one trained on.
VAL_CHUNK_SEC = 10.0
#: Peaks kept per frame at most, strongest first.
MAX_PEAKS = 20
#: Thresholds tried on the validation crops; the best one is stored with the model.
THRESHOLDS = (0.2, 0.3, 0.4, 0.5, 0.6, 0.7, 0.8)


# ---------------------------------------------------------------------------------------- plain numpy


def work_scale(height: int, work_height: int = WORK_HEIGHT) -> float:
    """Source -> work pixels: shrink to `work_height`, never enlarge."""
    return min(1.0, work_height / max(1, height))


def frame_gap(fps: float, gap_sec: float = GAP_SEC) -> int:
    """How many frames (at `fps`) apart the three input frames are: at least one."""
    return max(1, round(gap_sec * fps))


def grey(rgb: np.ndarray) -> np.ndarray:
    """Grey levels as float32 (0 to 255)."""
    return rgb.astype(np.float32) @ np.array([0.299, 0.587, 0.114], dtype=np.float32)


def net_input(prev: np.ndarray, cur: np.ndarray, nxt: np.ndarray) -> np.ndarray:
    """The network's input for the middle frame, HxWx11 float32: three RGB frames scaled to 0..1, then the
    signed grey change into the frame and out of it, scaled to -1..1."""
    g0, g1, g2 = grey(prev), grey(cur), grey(nxt)
    rgb = np.concatenate([prev, cur, nxt], axis=2).astype(np.float32) / 255.0
    return np.concatenate([rgb, ((g1 - g0) / 255.0)[..., None], ((g2 - g1) / 255.0)[..., None]], axis=2)


def heatmap_target(
    height: int, width: int, xy: tuple[float, float] | None, sigma: float = SIGMA_PX
) -> np.ndarray:
    """The target: a Gaussian peak of 1 at `xy` (work pixels), zero everywhere else or without a disc."""
    out = np.zeros((height, width), dtype=np.float32)
    if xy is None or not all(math.isfinite(v) for v in xy):
        return out
    x, y = xy
    r = math.ceil(3 * sigma)
    x0, x1 = max(0, math.floor(x) - r), min(width, math.floor(x) + r + 2)
    y0, y1 = max(0, math.floor(y) - r), min(height, math.floor(y) + r + 2)
    if x0 >= x1 or y0 >= y1:
        return out
    gx = np.arange(x0, x1, dtype=np.float32) - x
    gy = np.arange(y0, y1, dtype=np.float32) - y
    out[y0:y1, x0:x1] = np.exp(-(gy[:, None] ** 2 + gx[None, :] ** 2) / (2 * sigma * sigma))
    return out


def ignore_mask(
    height: int, width: int, xy: tuple[float, float] | None, sigma: float = SIGMA_PX
) -> np.ndarray:
    """1 where the loss counts, 0 around a disc held in a hand (labelled `held`): it is neither a flight to
    find nor something to unlearn."""
    out = np.ones((height, width), dtype=np.float32)
    if xy is None or not all(math.isfinite(v) for v in xy):
        return out
    cv2.circle(out, (round(xy[0]), round(xy[1])), max(2, round(4 * sigma)), 0.0, -1)
    return out


@dataclass(frozen=True)
class Peak:
    x: float  # work pixels, score-weighted centre
    y: float
    score: float
    area: int  # pixels above the threshold


def peaks(heat: np.ndarray, threshold: float, max_peaks: int = MAX_PEAKS) -> list[Peak]:
    """Blobs of the heatmap at or above `threshold`, strongest first."""
    mask = (heat >= threshold).astype(np.uint8)
    if not mask.any():
        return []
    n, lab, stats, _ = cv2.connectedComponentsWithStats(mask, connectivity=8)
    out: list[Peak] = []
    for k in range(1, n):
        x, y, w, h, area = (int(v) for v in stats[k])
        sub = heat[y : y + h, x : x + w] * (lab[y : y + h, x : x + w] == k)
        total = float(sub.sum())
        if total <= 0:
            continue
        ys, xs = np.mgrid[y : y + h, x : x + w]
        out.append(
            Peak(float((xs * sub).sum() / total), float((ys * sub).sum() / total), float(sub.max()), area)
        )
    out.sort(key=lambda p: p.score, reverse=True)
    return out[:max_peaks]


def is_val(t: float) -> bool:
    """Validation frames: every fifth `VAL_CHUNK_SEC` stretch of each video."""
    return int(t // VAL_CHUNK_SEC) % 5 == 4


@dataclass
class CropSet:
    """Training crops: three frames each (work pixels), where the disc is in the middle one (nan if none) and
    where a held disc is (nan if none), and which are kept for validation."""

    frames: np.ndarray  # (N, CROP, CROP, 9) uint8: before, frame, after
    disc: np.ndarray  # (N, 2) float32, crop pixels
    held: np.ndarray  # (N, 2) float32, crop pixels
    val: np.ndarray  # (N,) bool
    tol_px: float  # a hit's tolerance, work pixels

    def __len__(self) -> int:
        return len(self.disc)


def _crop_origin(
    xy: tuple[float, float] | None, size: tuple[int, int], crop: int, rng: np.random.Generator
) -> tuple[int, int]:
    """Top-left corner of a crop: around the disc (anywhere inside the margin) or anywhere at all."""
    w, h = size
    if xy is None:
        return int(rng.integers(0, w - crop + 1)), int(rng.integers(0, h - crop + 1))
    m = min(CROP_MARGIN, crop // 2 - 1)
    x0 = round(xy[0]) - int(rng.integers(m, crop - m))
    y0 = round(xy[1]) - int(rng.integers(m, crop - m))
    return min(max(0, x0), w - crop), min(max(0, y0), h - crop)


def plan_crops(
    labels: LabelFile,
    scale: float,
    size: tuple[int, int],
    crop: int,
    rng: np.random.Generator,
    per_flight: int = 2,
) -> list[tuple[int, int, int]]:
    """(frame index, x0, y0) for every crop of one label file: `per_flight` crops around the disc of each
    `flight` frame, and one crop anywhere of every labelled frame (mostly negatives; the disc is in it now
    and then, and then it is a positive too)."""
    out: list[tuple[int, int, int]] = []
    for lab in sorted(labels.labels, key=lambda lab: lab.i):
        if lab.state == "flight" and lab.xy is not None:
            xy = (lab.xy[0] * scale, lab.xy[1] * scale)
            out.extend((lab.i, *_crop_origin(xy, size, crop, rng)) for _ in range(per_flight))
        out.append((lab.i, *_crop_origin(None, size, crop, rng)))
    return out


def _resize(rgb: np.ndarray, scale: float, size: tuple[int, int]) -> np.ndarray:
    return rgb if scale == 1.0 else cv2.resize(rgb, size, interpolation=cv2.INTER_AREA)


def _pad_to(rgb: np.ndarray, crop: int) -> np.ndarray:
    h, w = rgb.shape[:2]
    if h >= crop and w >= crop:
        return rgb
    return np.pad(rgb, ((0, max(0, crop - h)), (0, max(0, crop - w)), (0, 0)))


def build_crops(
    pairs: Sequence[tuple[Path, Path]],
    cache: Path,
    *,
    gap_sec: float = GAP_SEC,
    work_height: int = WORK_HEIGHT,
    crop: int = CROP,
    per_flight: int = 2,
    seed: int = 0,
    tol: float = DEFAULT_TOL,
) -> tuple[CropSet, list[str]]:
    """Crops from (label file, video) pairs, written to `cache` (a .npy file read back as a memory map: a few
    thousand crops of three frames run to gigabytes). Each video must be the file its labels were made on.
    Returns the crops and the videos' SHA-256s."""
    rng = np.random.default_rng(seed)
    plans: list[
        tuple[LabelFile, Path, video.VideoInfo, float, tuple[int, int], list[tuple[int, int, int]]]
    ] = []
    shas: list[str] = []
    for labels_path, video_path in pairs:
        labels = load_labels(labels_path)
        sha = labels.video.get("sha256")
        if sha and video.sha256_file(video_path) != sha:
            raise ValueError(f"{video_path.name} is not the video {labels_path.name} was labelled on")
        info = video.probe(video_path)
        scale = work_scale(info.height, work_height)
        size = (max(crop, round(info.width * scale)), max(crop, round(info.height * scale)))
        plans.append(
            (labels, video_path, info, scale, size, plan_crops(labels, scale, size, crop, rng, per_flight))
        )
        shas.append(sha or video.sha256_file(video_path))
    total = sum(len(p[-1]) for p in plans)
    if total == 0:
        raise ValueError("no labelled frames to learn from")
    cache.parent.mkdir(parents=True, exist_ok=True)
    frames = np.lib.format.open_memmap(cache, mode="w+", dtype=np.uint8, shape=(total, crop, crop, 9))
    disc = np.full((total, 2), np.nan, dtype=np.float32)
    held = np.full((total, 2), np.nan, dtype=np.float32)
    val = np.zeros(total, dtype=bool)
    n = 0
    tol_px = 0.0
    for labels, video_path, info, scale, _size, crops in plans:
        tol_px = max(tol_px, tol * info.height * scale)
        by_i = labels.by_index()
        d = frame_gap(info.fps, gap_sec)
        wanted: dict[int, list[tuple[int, int]]] = {}
        for i, x0, y0 in crops:
            wanted.setdefault(i, []).append((x0, y0))
        need = {j for i in wanted for j in (i - d, i, i + d)}
        times = [lab.t for lab in labels.labels]
        start, end = max(0.0, min(times) - 1.0), max(times) + 1.0
        kept: dict[int, np.ndarray] = {}
        dropped = 0
        last = -1
        for frame in video.iter_frames(video_path, start_sec=start, end_sec=end):
            if frame.index in need:
                kept[frame.index] = _pad_to(_resize(frame.rgb, scale, _size), crop)
            i = frame.index - d  # the labelled frame whose three frames are now all read
            if i in wanted:
                three = [kept.get(i - d), kept.get(i), kept.get(i + d)]
                lab = by_i[i]
                if any(f is None for f in three):
                    dropped += len(wanted[i])
                else:
                    for x0, y0 in wanted[i]:
                        frames[n] = np.concatenate([f[y0 : y0 + crop, x0 : x0 + crop] for f in three], axis=2)  # type: ignore[index]
                        if lab.xy is not None:
                            xy = (lab.xy[0] * scale - x0, lab.xy[1] * scale - y0)
                            inside = 0 <= xy[0] < crop and 0 <= xy[1] < crop
                            if lab.state == "flight" and inside:
                                disc[n] = xy
                            elif lab.state == "held" and inside:
                                held[n] = xy
                        val[n] = is_val(lab.t)
                        n += 1
            # Drop frames no later labelled frame needs (the next one needs frame.index - 2d at the earliest).
            for j in [j for j in kept if j < frame.index - 2 * d]:
                del kept[j]
            last = frame.index
        # Labelled frames at the end of the video: the frame after them never came.
        dropped += sum(len(v) for i, v in wanted.items() if i > last - d)
        if dropped:
            log.warning("%s: %d crops skipped (frames at the ends of the video)", video_path.name, dropped)
    frames.flush()
    del frames
    stored = np.load(cache, mmap_mode="r")[:n]
    return CropSet(stored, disc[:n], held[:n], val[:n], tol_px), shas


def match(found: list[Peak], truth: tuple[float, float] | None, tol_px: float) -> tuple[int, int, int]:
    """(hits, misses, false peaks) of one frame's peaks against its disc (or none)."""
    if truth is None or not all(math.isfinite(v) for v in truth):
        return 0, 0, len(found)
    near = [p for p in found if math.hypot(p.x - truth[0], p.y - truth[1]) <= tol_px]
    return (1, 0, len(found) - 1) if near else (0, 1, len(found))


# --------------------------------------------------------------------------------------------- PyTorch


def _net(base: int = 32) -> Any:
    import torch
    import torch.nn as nn

    def block(cin: int, cout: int) -> nn.Sequential:
        return nn.Sequential(
            nn.Conv2d(cin, cout, 3, padding=1, bias=False),
            nn.BatchNorm2d(cout),
            nn.ReLU(inplace=True),
            nn.Conv2d(cout, cout, 3, padding=1, bias=False),
            nn.BatchNorm2d(cout),
            nn.ReLU(inplace=True),
        )

    class UNet(nn.Module):
        def __init__(self) -> None:
            super().__init__()
            b = base
            self.e1, self.e2, self.e3, self.e4 = (
                block(IN_CHANNELS, b),
                block(b, 2 * b),
                block(2 * b, 4 * b),
                block(4 * b, 8 * b),
            )
            self.pool = nn.MaxPool2d(2)
            self.u3, self.d3 = nn.ConvTranspose2d(8 * b, 4 * b, 2, stride=2), block(8 * b, 4 * b)
            self.u2, self.d2 = nn.ConvTranspose2d(4 * b, 2 * b, 2, stride=2), block(4 * b, 2 * b)
            self.u1, self.d1 = nn.ConvTranspose2d(2 * b, b, 2, stride=2), block(2 * b, b)
            self.head = nn.Conv2d(b, 1, 1)

        def forward(self, x: torch.Tensor) -> torch.Tensor:
            x1 = self.e1(x)
            x2 = self.e2(self.pool(x1))
            x3 = self.e3(self.pool(x2))
            x4 = self.e4(self.pool(x3))
            y = self.d3(torch.cat([self.u3(x4), x3], 1))
            y = self.d2(torch.cat([self.u2(y), x2], 1))
            y = self.d1(torch.cat([self.u1(y), x1], 1))
            return self.head(y)[:, 0]

    return UNet()


def _device() -> Any:
    import torch

    return torch.device("cuda" if torch.cuda.is_available() else "cpu")


def _loss(logits: Any, target: Any, mask: Any) -> Any:
    """TrackNetV2's weighted cross-entropy: each pixel weighed by how wrong it is, so the few disc pixels are
    not drowned out by the many empty ones; pixels around a held disc do not count."""
    import torch

    p = torch.sigmoid(logits).clamp(1e-6, 1 - 1e-6)
    loss = -((1 - p) ** 2 * target * torch.log(p) + p**2 * (1 - target) * torch.log(1 - p))
    return (loss * mask).sum() / mask.sum().clamp(min=1)


def _batch(crops: CropSet, idx: np.ndarray, rng: np.random.Generator | None) -> tuple[Any, Any, Any]:
    """Inputs, targets and masks for crops `idx`, flipped, turned and brightened at random given `rng`."""
    import torch

    xs, ts, ms = [], [], []
    for k in idx:
        f = np.asarray(crops.frames[k])
        disc = tuple(float(v) for v in crops.disc[k])
        held = tuple(float(v) for v in crops.held[k])
        size = f.shape[0]
        x = net_input(f[..., 0:3], f[..., 3:6], f[..., 6:9])
        t = heatmap_target(size, size, disc if math.isfinite(disc[0]) else None)
        m = ignore_mask(size, size, held if math.isfinite(held[0]) else None)
        if rng is not None:
            if rng.random() < 0.5:
                x, t, m = x[:, ::-1], t[:, ::-1], m[:, ::-1]
            if rng.random() < 0.5:
                x, t, m = x[::-1], t[::-1], m[::-1]
            if rng.random() < 0.5:
                x, t, m = x.transpose(1, 0, 2), t.T, m.T
            gain, shift = rng.uniform(0.75, 1.25), rng.uniform(-0.1, 0.1)
            x = x.copy()
            x[..., :9] = np.clip(x[..., :9] * gain + shift, 0, 1)
            x[..., 9:] *= gain
        xs.append(np.ascontiguousarray(x.transpose(2, 0, 1)))
        ts.append(np.ascontiguousarray(t))
        ms.append(np.ascontiguousarray(m))
    return torch.from_numpy(np.stack(xs)), torch.from_numpy(np.stack(ts)), torch.from_numpy(np.stack(ms))


def _evaluate(net: Any, crops: CropSet, idx: np.ndarray, device: Any) -> dict[float, tuple[int, int, int]]:
    """(hits, misses, false peaks) over crops `idx` at each of `THRESHOLDS`."""
    import torch

    out = dict.fromkeys(THRESHOLDS, (0, 0, 0))
    net.eval()
    with torch.no_grad():
        for k in range(0, len(idx), 16):
            part = idx[k : k + 16]
            x, _, _ = _batch(crops, part, None)
            heat = torch.sigmoid(net(x.to(device))).cpu().numpy()
            for h, c in zip(heat, part, strict=True):
                truth = tuple(float(v) for v in crops.disc[c])
                for th in THRESHOLDS:
                    a, b, f = out[th]
                    da, db, df = match(peaks(h, th), truth, crops.tol_px)  # type: ignore[arg-type]
                    out[th] = (a + da, b + db, f + df)
    net.train()
    return out


def _f1(hits: int, misses: int, false: int) -> float:
    return 2 * hits / max(1, 2 * hits + misses + false)


def train(
    pairs: Sequence[tuple[Path, Path]],
    model_path: Path,
    *,
    epochs: int = 30,
    batch: int = 16,
    base: int = 32,
    gap_sec: float = GAP_SEC,
    work_height: int = WORK_HEIGHT,
    per_flight: int = 2,
    seed: int = 0,
    cache: Path | None = None,
    on_epoch: Callable[[int, float, dict[str, Any]], None] = lambda e, loss, val: None,
) -> dict[str, Any]:
    """Train on labelled frames of `pairs` (label file, video) and save the epoch that did best on the frames
    held out (`is_val`), with the threshold that did best there."""
    import torch

    torch.manual_seed(seed)
    rng = np.random.default_rng(seed)
    cache = cache or model_path.with_suffix(".crops.npy")
    crops, shas = build_crops(
        pairs, cache, gap_sec=gap_sec, work_height=work_height, per_flight=per_flight, seed=seed
    )
    train_idx = np.flatnonzero(~crops.val)
    val_idx = np.flatnonzero(crops.val)
    positives = int(np.isfinite(crops.disc[train_idx, 0]).sum())
    log.info(
        "%d crops (%d with the disc in flight), %d kept back to choose the epoch and threshold",
        len(train_idx),
        positives,
        len(val_idx),
    )
    if positives < batch:
        raise ValueError("too few frames with the disc in flight: label more throws with tracker disc-label")
    if len(val_idx) == 0:
        log.warning(
            "no frames kept back (every fifth %d s of the video is, from %d s on): the last epoch and a "
            "threshold of 0.5 are saved untested; label a longer stretch",
            VAL_CHUNK_SEC,
            4 * VAL_CHUNK_SEC,
        )
    device = _device()
    if device.type == "cpu":
        log.warning("no GPU: training on the CPU is very slow")
    net = _net(base).to(device)
    steps = max(1, epochs * (len(train_idx) // batch))
    opt = torch.optim.AdamW(net.parameters(), lr=1e-3, weight_decay=1e-4)
    sched = torch.optim.lr_scheduler.OneCycleLR(opt, max_lr=1e-3, total_steps=steps)
    best: dict[str, Any] = {"f1": -1.0}
    net.train()
    for epoch in range(epochs):
        order = rng.permutation(train_idx)
        total = 0.0
        for k in range(0, len(order) - batch + 1, batch):
            x, t, m = _batch(crops, order[k : k + batch], rng)
            loss = _loss(net(x.to(device)), t.to(device), m.to(device))
            opt.zero_grad()
            loss.backward()
            opt.step()
            sched.step()
            total += float(loss.detach())
        mean = total / max(1, len(order) // batch)
        scores = _evaluate(net, crops, val_idx, device) if len(val_idx) else {}
        th, (h, mi, fa) = max(scores.items(), key=lambda kv: _f1(*kv[1])) if scores else (0.5, (0, 0, 0))
        val = {"threshold": th, "hits": h, "misses": mi, "false": fa, "f1": round(_f1(h, mi, fa), 4)}
        on_epoch(epoch, mean, val)
        if val["f1"] > best["f1"] or not scores:
            best = {
                **val,
                "epoch": epoch + 1,
                "state": {k: v.detach().cpu().clone() for k, v in net.state_dict().items()},
            }
    model_path.parent.mkdir(parents=True, exist_ok=True)
    doc = {
        "method": METHOD,
        "version": VERSION,
        "base": base,
        "gap_sec": gap_sec,
        "work_height": work_height,
        "threshold": float(best["threshold"]),
        "state": best["state"],
        "trained_on": shas,
        "val": {k: best[k] for k in ("epoch", "hits", "misses", "false", "f1")},
    }
    torch.save(doc, model_path)
    return {
        "model": str(model_path),
        "crops": len(train_idx),
        "with_disc": positives,
        "val_crops": len(val_idx),
        "threshold": doc["threshold"],
        **doc["val"],
    }


def model_info(model_path: Path) -> dict[str, Any]:
    """What a model file says about itself (without its weights), and a short id from its bytes."""
    import torch

    doc = torch.load(model_path, map_location="cpu", weights_only=True)
    if doc.get("method") != METHOD or doc.get("version") != VERSION:
        raise ValueError(f"{model_path.name} is not a {METHOD} v{VERSION} disc model")
    info = {k: v for k, v in doc.items() if k != "state"}
    info["id"] = hashlib.sha256(model_path.read_bytes()).hexdigest()[:12]
    return info


# ------------------------------------------------------------------------------------------- finding


def _grow(xyxy: np.ndarray, margin: float) -> np.ndarray:
    if not len(xyxy):
        return xyxy
    h = (xyxy[:, 3] - xyxy[:, 1])[:, None] * margin
    return xyxy + np.concatenate([-h, -h, h, h], axis=1)


class NetFinder:
    """Disc candidates from a trained network, fed frames in order like `disc.DiscFinder`. A frame is seen
    once the frame after it has arrived; `reset` (at a scene cut) and `finish` look at the frames still
    waiting, with the edge frame standing in for the missing neighbour."""

    def __init__(
        self,
        model_path: Path,
        section: DiscSection,
        width: int,
        height: int,
        fed_fps: float,
        roi_px: np.ndarray | None = None,
    ) -> None:
        import torch

        doc = torch.load(model_path, map_location="cpu", weights_only=True)
        if doc.get("method") != METHOD or doc.get("version") != VERSION:
            raise ValueError(f"{model_path.name} is not a {METHOD} v{VERSION} disc model")
        self.device = _device()
        if self.device.type == "cpu":
            log.warning("disc network on the CPU: expect it to take far longer than the video")
        self.net = _net(int(doc["base"])).to(self.device).eval()
        self.net.load_state_dict(doc["state"])
        self.model_id = hashlib.sha256(model_path.read_bytes()).hexdigest()[:12]
        self.threshold = float(
            section.net_threshold if section.net_threshold is not None else doc["threshold"]
        )
        self.section = section
        self.width, self.height = width, height
        self.scale = work_scale(height, int(doc["work_height"]))
        self.size = (max(1, round(width * self.scale)), max(1, round(height * self.scale)))
        self.k = max(1, round(float(doc["gap_sec"]) * fed_fps))
        self.roi = (
            np.asarray(roi_px, dtype=np.float32)
            if section.use_roi and roi_px is not None and len(roi_px) >= 3
            else None
        )
        self._buf: list[tuple[int, float, np.ndarray, np.ndarray]] = []  # (i, t, work rgb, grown boxes)
        self._next = 0  # position in _buf of the next frame to look at
        self.candidates: list[DiscCandidate] = []
        self.frames_seen = 0

    def header_params(self) -> dict[str, Any]:
        return {"net_model": self.model_id, "net_threshold": self.threshold, "net_frames": self.frames_seen}

    def update(self, rgb: np.ndarray, i: int, t: float, player_xyxy: np.ndarray) -> None:
        boxes = _grow(np.asarray(player_xyxy, dtype=np.float32).reshape(-1, 4), self.section.box_margin)
        self._buf.append((i, t, _resize(rgb, self.scale, self.size), boxes))
        while self._next + self.k < len(self._buf):
            self._look(self._next)
            self._next += 1
        # Keep what the frames still to be looked at need.
        drop = max(0, self._next - self.k)
        if drop:
            del self._buf[:drop]
            self._next -= drop

    def finish(self) -> None:
        while self._next < len(self._buf):
            self._look(self._next)
            self._next += 1
        self._buf, self._next = [], 0

    reset = finish

    def _look(self, j: int) -> None:
        import torch

        n = len(self._buf)
        i, t, cur, boxes = self._buf[j]
        prev = self._buf[max(0, j - self.k)][2]
        nxt = self._buf[min(n - 1, j + self.k)][2]
        x = net_input(prev, cur, nxt)
        h, w = x.shape[:2]
        ph, pw = (-h) % 8, (-w) % 8
        x = np.pad(x, ((0, ph), (0, pw), (0, 0)))
        with torch.no_grad():
            inp = torch.from_numpy(np.ascontiguousarray(x.transpose(2, 0, 1)))[None].to(self.device)
            if self.device.type == "cuda":
                with torch.autocast("cuda", dtype=torch.float16):
                    logits = self.net(inp)
            else:
                logits = self.net(inp)
            heat = torch.sigmoid(logits.float())[0, :h, :w].cpu().numpy()
        self.frames_seen += 1
        g = grey(cur)
        for p in peaks(heat, self.threshold):
            sx, sy = p.x / self.scale, p.y / self.scale
            if self.section.net_skip_boxes and any(b[0] <= sx <= b[2] and b[1] <= sy <= b[3] for b in boxes):
                continue
            if self.roi is not None and cv2.pointPolygonTest(self.roi, (sx, sy), False) < 0:
                continue
            gx, gy = min(w - 1, max(0, round(p.x))), min(h - 1, max(0, round(p.y)))
            luma = float(g[max(0, gy - 1) : gy + 2, max(0, gx - 1) : gx + 2].max())
            self.candidates.append(
                DiscCandidate(i=i, t=t, x=sx, y=sy, area=p.area / (self.scale**2), luma=luma, source="net")
            )


def merge_candidates(
    motion: list[DiscCandidate], net: list[DiscCandidate], radius: float
) -> list[DiscCandidate]:
    """Both finders' candidates, without the network's where the motion finder already has one that close in
    the same frame (the motion finder's centre is kept: it is where the blob is)."""
    by_frame: dict[int, list[DiscCandidate]] = {}
    for c in motion:
        by_frame.setdefault(c.i, []).append(c)
    extra = [
        c for c in net if not any(math.hypot(c.x - m.x, c.y - m.y) <= radius for m in by_frame.get(c.i, []))
    ]
    return sorted([*motion, *extra], key=lambda c: (c.t, c.x))


def finder_for(
    section: DiscSection, width: int, height: int, fed_fps: float, roi_px: np.ndarray | None = None
) -> NetFinder | None:
    """The network's finder when the profile asks for it (`disc.method` "net" or "both"), else None."""
    if section.method == "motion":
        return None
    if not section.net_model:
        raise ValueError(
            f"disc.method={section.method} needs disc.net_model (a model from tracker disc-train)"
        )
    return NetFinder(Path(section.net_model), section, width, height, fed_fps, roi_px)


def candidates_of(
    section: DiscSection, motion: list[DiscCandidate], net: NetFinder | None, height: int
) -> list[DiscCandidate]:
    """The candidates to link into flights, by `disc.method`."""
    if net is None:
        return motion
    if section.method == "net":
        return sorted(net.candidates, key=lambda c: (c.t, c.x))
    return merge_candidates(motion, net.candidates, radius=max(3.0, 0.006 * height))
