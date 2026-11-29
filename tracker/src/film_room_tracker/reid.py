"""How players look, learned from the coach's names (re-identification), in place of `appearance.py`'s vector.

The colour-and-height vector (`appearance.py`) cannot tell most teammates apart. A small network trained on
crops of the players the coach has named learns what does: shirts, hats, shorts, build. On the 11-11 practice
it put the right player first for 76% of first appearances in later shots, against 63% for the colour vector
(tracker README, "Looks learned from names").

- `train`: crops of the named players from one or more films (result folder, video, and the app's naming
  export), and a network trained to tell them apart. CPU is enough: about 10 minutes for 14,000 crops.
- `embed`: every track's look from the trained network, written into the result as its appearance (method
  `reid-cnn`), the same fields the colour vector uses (`vector`, `first`, `last`), so the app reads it the
  same way. Boxes, ids and thumbnails stay as they were.

PyTorch is imported only inside the functions that need it; the network is passed in as an `Embedder`
(crops to vectors), so tests run with a fake one.
"""

from __future__ import annotations

import hashlib
import json
import logging
import time
from collections import defaultdict
from collections.abc import Callable, Iterator
from dataclasses import dataclass
from pathlib import Path
from typing import Any

import cv2
import numpy as np

from film_room_tracker import output, video

log = logging.getLogger(__name__)

METHOD = "reid-cnn"
VERSION = 1
DIMS = 64
CROP_H, CROP_W = 128, 64
#: A box shorter than this (pixels) is too small to read.
MIN_BOX_PX = 14.0
SAMPLE_EVERY_SEC = 0.5
MIN_SAMPLES = 3
#: A track's first and last looks: its samples over its first and last few seconds.
EDGE_SEC = 3.0
EDGE_MIN_SAMPLES = 2

#: Crops (N, CROP_H, CROP_W, 3) uint8 RGB to vectors (N, DIMS).
Embedder = Callable[[np.ndarray], np.ndarray]


def crop(rgb: np.ndarray, xyxy: np.ndarray) -> np.ndarray | None:
    """The box grown 10% each side (5% top and bottom), resized to CROP_H x CROP_W."""
    x1, y1, x2, y2 = (float(v) for v in xyxy)
    w, h = x2 - x1, y2 - y1
    if h < MIN_BOX_PX or w < 2:
        return None
    frame_h, frame_w = rgb.shape[:2]
    ix1, ix2 = max(0, int(x1 - 0.1 * w)), min(frame_w, int(x2 + 0.1 * w))
    iy1, iy2 = max(0, int(y1 - 0.05 * h)), min(frame_h, int(y2 + 0.05 * h))
    if ix2 - ix1 < 2 or iy2 - iy1 < 4:
        return None
    return cv2.resize(rgb[iy1:iy2, ix1:ix2], (CROP_W, CROP_H), interpolation=cv2.INTER_LINEAR)


@dataclass(frozen=True)
class Sample:
    track_id: int
    t: float
    image: np.ndarray


def iter_samples(
    result_dir: Path,
    header: dict[str, Any],
    video_path: Path,
    wanted: Callable[[int, float], bool],
    frames: list[dict[str, Any]] | None = None,
) -> Iterator[Sample]:
    """A crop of each track every SAMPLE_EVERY_SEC s where `wanted(track_id, t)`, from detected boxes only."""
    if frames is None:
        frames, _ = output.read_chunks(result_dir, header)
    width, height = header["video"]["width"], header["video"]["height"]
    by_index = {f["i"]: f for f in frames}
    window = header["pipeline"]["window"]
    last: dict[int, float] = {}
    for frame in video.iter_frames(
        video_path,
        stride=header["pipeline"]["frame_stride"],
        start_sec=window["start_sec"],
        end_sec=window["end_sec"],
    ):
        entry = by_index.get(frame.index)
        if entry is None:
            continue
        for det in entry["dets"]:
            tid = det["track_id"]
            if det.get("interp") or frame.t - last.get(tid, -1e9) < SAMPLE_EVERY_SEC - 1e-6:
                continue
            if not wanted(tid, frame.t):
                continue
            x, y, w, h = det["box"]
            image = crop(frame.rgb, np.array([x * width, y * height, (x + w) * width, (y + h) * height]))
            if image is None:
                continue
            last[tid] = frame.t
            yield Sample(tid, frame.t, image)


def _check_video(header: dict[str, Any], video_path: Path) -> None:
    if video.sha256_file(video_path) != header["video"]["sha256"]:
        raise ValueError(f"{video_path.name} is not the file this result was tracked from (SHA-256 differs)")


# ---- the coach's names ----


@dataclass(frozen=True)
class Names:
    """The app's naming export (GET /api/films/<id>/tracking/naming-export): who each track is, when."""

    labels: dict[int, list[tuple[float, float, str]]]

    def player_at(self, track_id: int, t: float) -> str | None:
        for start, end, player in self.labels.get(track_id, ()):
            if start <= t <= end:
                return player
        return None


def load_names(path: Path, header: dict[str, Any]) -> Names:
    """The export's labels, checked against the result: its tracks must be this result's tracks."""
    doc = json.loads(path.read_text(encoding="utf-8"))
    ours = {t["track_id"]: t for t in header["tracks"]}
    for t in doc.get("tracks", [])[:200]:
        mine = ours.get(t["trackId"])
        if mine is None or abs(mine["first_t"] - t["firstT"]) > 0.01:
            raise ValueError(
                f"{path.name} names another tracking of the film than this result (track {t['trackId']})"
            )
    hidden = set(doc.get("hidden", []))
    labels: dict[int, list[tuple[float, float, str]]] = defaultdict(list)
    for lab in doc["labels"]:
        if lab["trackId"] not in hidden:
            labels[lab["trackId"]].append((lab["startT"], lab["endT"], lab["playerId"]))
    return Names(dict(labels))


def named_crops(result_dir: Path, video_path: Path, names_path: Path) -> tuple[np.ndarray, list[str]]:
    """Crops of the named players of one film, and each crop's player id."""
    header = json.loads((result_dir / "header.json").read_text(encoding="utf-8"))
    _check_video(header, video_path)
    names = load_names(names_path, header)
    images: list[np.ndarray] = []
    players: list[str] = []
    for s in iter_samples(result_dir, header, video_path, lambda tid, t: names.player_at(tid, t) is not None):
        images.append(s.image)
        players.append(names.player_at(s.track_id, s.t) or "")
    if not images:
        return np.zeros((0, CROP_H, CROP_W, 3), np.uint8), []
    return np.stack(images), players


# ---- the network (PyTorch) ----


def _net(n_classes: int) -> Any:
    import torch.nn as nn
    import torch.nn.functional as F  # noqa: N812

    def block(i: int, o: int) -> nn.Module:
        return nn.Sequential(
            nn.Conv2d(i, o, 3, 2, 1, bias=False),
            nn.BatchNorm2d(o),
            nn.ReLU(inplace=True),
            nn.Conv2d(o, o, 3, 1, 1, bias=False),
            nn.BatchNorm2d(o),
            nn.ReLU(inplace=True),
        )

    class Net(nn.Module):
        def __init__(self) -> None:
            super().__init__()
            self.f = nn.Sequential(block(3, 32), block(32, 64), block(64, 128), block(128, 256))
            self.emb = nn.Linear(256, DIMS)
            self.bn = nn.BatchNorm1d(DIMS)
            self.cls = nn.Linear(DIMS, max(n_classes, 1), bias=False)

        def embed(self, x: Any) -> Any:
            return self.bn(self.emb(self.f(x).mean((2, 3))))

        def forward(self, x: Any) -> Any:
            return self.cls(F.normalize(self.embed(x))) * 16

    return Net()


def _to_tensor(images: np.ndarray) -> Any:
    import torch

    x = torch.from_numpy(np.ascontiguousarray(images)).permute(0, 3, 1, 2).float() / 255
    return (x - 0.45) / 0.25


def train(
    films: list[tuple[Path, Path, Path]],
    model_path: Path,
    epochs: int = 10,
    batch: int = 64,
    seed: int = 0,
    on_epoch: Callable[[int, float], None] = lambda e, loss: None,
) -> dict[str, Any]:
    """Train on the named players of `films` (result folder, video, naming export) and save the model."""
    import torch
    import torch.nn.functional as F  # noqa: N812

    torch.manual_seed(seed)
    rng = np.random.default_rng(seed)
    parts: list[np.ndarray] = []
    owners: list[str] = []
    for result_dir, video_path, names_path in films:
        images, players = named_crops(result_dir, video_path, names_path)
        log.info("%s: %d crops of %d players", result_dir.name, len(players), len(set(players)))
        parts.append(images)
        owners += players
    images = np.concatenate(parts) if parts else np.zeros((0, CROP_H, CROP_W, 3), np.uint8)
    classes = sorted(set(owners))
    if len(classes) < 2 or len(images) < batch:
        raise ValueError("too few named players to learn from: name at least two players over a few minutes")
    labels = torch.tensor([classes.index(p) for p in owners])
    x_all = _to_tensor(images)
    net = _net(len(classes))
    steps = max(1, epochs * (len(images) // batch))
    opt = torch.optim.AdamW(net.parameters(), lr=2e-3, weight_decay=5e-4)
    sched = torch.optim.lr_scheduler.OneCycleLR(opt, max_lr=2e-3, total_steps=steps)
    net.train()
    for epoch in range(epochs):
        order = torch.randperm(len(images))
        total = 0.0
        for k in range(0, len(images) - batch + 1, batch):
            idx = order[k : k + batch]
            x = _augment(x_all[idx], rng)
            loss = F.cross_entropy(net(x), labels[idx], label_smoothing=0.1)
            opt.zero_grad()
            loss.backward()
            opt.step()
            sched.step()
            total += float(loss)
        on_epoch(epoch, total / max(1, len(images) // batch))
    state = {k: v.cpu() for k, v in net.state_dict().items() if not k.startswith("cls.")}
    model_path.parent.mkdir(parents=True, exist_ok=True)
    torch.save(
        {"method": METHOD, "version": VERSION, "dims": DIMS, "state": state, "players": len(classes)},
        model_path,
    )
    return {"crops": len(images), "players": len(classes), "model": str(model_path)}


def _augment(x: Any, rng: np.random.Generator) -> Any:
    """Mirror, light and contrast, and sometimes the blur of a farther player."""
    import torch
    import torch.nn.functional as F  # noqa: N812

    if rng.random() < 0.5:
        x = x.flip(3)
    n = x.shape[0]
    x = x * torch.empty(n, 1, 1, 1).uniform_(0.8, 1.2) + torch.empty(n, 1, 1, 1).uniform_(-0.2, 0.2)
    if rng.random() < 0.5:
        s = float(rng.uniform(0.35, 0.8))
        small = F.interpolate(x, scale_factor=s, mode="bilinear", align_corners=False)
        x = F.interpolate(small, size=(CROP_H, CROP_W), mode="bilinear", align_corners=False)
    return x


def load_embedder(model_path: Path) -> tuple[Embedder, str]:
    """The trained network as an `Embedder` (mirror-averaged, unit length), and a short id of the model."""
    import torch
    import torch.nn.functional as F  # noqa: N812

    doc = torch.load(model_path, map_location="cpu", weights_only=True)
    if doc.get("method") != METHOD or doc.get("version") != VERSION:
        raise ValueError(f"{model_path.name} is not a {METHOD} v{VERSION} model")
    net = _net(1)
    net.load_state_dict(doc["state"], strict=False)
    net.eval()

    @torch.no_grad()
    def embed(images: np.ndarray) -> np.ndarray:
        out = []
        for k in range(0, len(images), 256):
            x = _to_tensor(images[k : k + 256])
            out.append(F.normalize(net.embed(x) + net.embed(x.flip(3))).numpy())
        return np.concatenate(out) if out else np.zeros((0, DIMS), np.float32)

    digest = hashlib.sha256(model_path.read_bytes()).hexdigest()[:12]
    return embed, digest


# ---- writing looks into a result ----


def _unit(v: np.ndarray) -> np.ndarray:
    n = float(np.linalg.norm(v))
    return v / n if n > 0 else v


def _rounded(v: np.ndarray) -> list[float]:
    return [round(float(x), 3) for x in v]


def embed(
    result_dir: Path,
    video_path: Path,
    embedder: Embedder,
    out_dir: Path,
    model_id: str = "",
    check_video: bool = True,
) -> dict[str, Any]:
    """Write `result_dir` again to `out_dir` (may be the same folder), each track's look from `embedder`."""
    header = json.loads((result_dir / "header.json").read_text(encoding="utf-8"))
    output.validate("header", header)
    if check_video:
        _check_video(header, video_path)
    frames, thumbs = output.read_chunks(result_dir, header)
    started = time.monotonic()
    samples: dict[int, list[tuple[float, np.ndarray]]] = defaultdict(list)
    pending: list[Sample] = []

    def flush() -> None:
        if not pending:
            return
        vectors = embedder(np.stack([s.image for s in pending]))
        for s, v in zip(pending, vectors, strict=True):
            samples[s.track_id].append((s.t, np.asarray(v, dtype=np.float64)))
        pending.clear()

    for s in iter_samples(result_dir, header, video_path, lambda tid, t: True, frames):
        pending.append(s)
        if len(pending) >= 256:
            flush()
    flush()

    for track in header["tracks"]:
        got = samples.get(track["track_id"], [])
        if len(got) < MIN_SAMPLES:
            track["appearance"] = None
            continue
        vectors = np.stack([v for _, v in got])
        look: dict[str, Any] = {"vector": _rounded(_unit(vectors.mean(0))), "samples": len(got)}
        t0, t1 = got[0][0], got[-1][0]
        for key, pick in (
            ("first", [v for t, v in got if t <= t0 + EDGE_SEC]),
            ("last", [v for t, v in got if t >= t1 - EDGE_SEC]),
        ):
            if len(pick) >= EDGE_MIN_SAMPLES:
                look[key] = _rounded(_unit(np.mean(pick, axis=0)))
        track["appearance"] = look
    params: dict[str, Any] = {
        "method": METHOD,
        "version": VERSION,
        "dims": DIMS,
        "min_box_h_px": MIN_BOX_PX,
        "sample_every_sec": SAMPLE_EVERY_SEC,
        "min_samples": MIN_SAMPLES,
        "wall_sec": round(time.monotonic() - started, 2),
    }
    if model_id:
        params["model"] = model_id
    header["pipeline"]["appearance"] = params
    window = header["pipeline"]["window"]
    base_header = {k: v for k, v in header.items() if k != "chunks"}
    output.write_result(
        out_dir,
        base_header,
        frames,
        window_start_sec=window["start_sec"],
        chunk_sec=header["chunks"]["window_sec"],
        thumbs=thumbs,
    )
    log.info(
        "reid looks: %d of %d tracks in %.1fs",
        sum(1 for t in header["tracks"] if t["appearance"]),
        len(header["tracks"]),
        time.monotonic() - started,
    )
    written: dict[str, Any] = json.loads((out_dir / "header.json").read_text(encoding="utf-8"))
    return written
