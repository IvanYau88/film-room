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
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any

import cv2
import numpy as np

from film_room_tracker import output, video

log = logging.getLogger(__name__)

METHOD = "reid-cnn"
VERSION = 1
DIMS = 64
#: The same looks from CLIP ViT-B/16 (OpenAI weights through open_clip, MIT) fine-tuned on the names, in place
#: of the small network trained from nothing: on 10-21, held out of training, 90% of named tracks went to the
#: right player first from earlier shots, against 84% (tracker README "Looks learned from names"). GPU only.
CLIP_METHOD = "reid-clip"
CLIP_VERSION = 1
BACKBONES = ("small", "clip")
CROP_H, CROP_W = 128, 64
#: A box shorter than this (pixels) is too small to read.
MIN_BOX_PX = 14.0
SAMPLE_EVERY_SEC = 0.5
MIN_SAMPLES = 3
#: A track's first and last looks: its samples over its first and last few seconds.
EDGE_SEC = 3.0
EDGE_MIN_SAMPLES = 2

#: Crossings (`swap_checks`): boxes overlapping by this share of the smaller one, for at least MIN_CROSS_SEC,
#: apart again after APART_SEC; looks compared over CHECK_SEC before and after, leaving out CHECK_MARGIN_SEC
#: next to the crossing.
CROSS_OVERLAP = 0.3
MIN_CROSS_SEC = 0.2
APART_SEC = 0.5
CHECK_SEC = 2.0
CHECK_MARGIN_SEC = 0.3
#: Crossings whose swapped pairing fits at most this share of the kept one are written down. On 11-11, at
#: 0.75 the model flagged 4 of the 5 swaps the coach had fixed, and most of the rest it flagged were swaps
#: the names had carried on unfixed.
SWAP_RATIO = 0.75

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


#: A crop of a name the coach confirmed in Check names (Looks right, It's X, a name picked for a suspect)
#: counts this many times an ordinary name: it was looked at twice.
CONFIRMED_WEIGHT = 2.0


@dataclass(frozen=True)
class Names:
    """The app's naming export (GET /api/films/<id>/tracking/naming-export): who each track is, when.

    Besides the names: the coach's answers. `confirmed` holds (track, player) pairs checked in Check names,
    `rejected` the players the coach said a track is not ("Not them").
    """

    labels: dict[int, list[tuple[float, float, str]]]
    confirmed: frozenset[tuple[int, str]] = frozenset()
    rejected: dict[int, frozenset[str]] = field(default_factory=dict)

    def player_at(self, track_id: int, t: float) -> str | None:
        for start, end, player in self.labels.get(track_id, ()):
            if start <= t <= end:
                return player
        return None


@dataclass
class Crops:
    """Training crops of one or more films: each crop's player ("" when only "Not them" answers are known),
    its weight, and the players it is known not to be."""

    images: np.ndarray
    players: list[str]
    weights: list[float]
    not_players: list[frozenset[str]]

    def __len__(self) -> int:
        return len(self.players)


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
    confirmed = frozenset((c["trackId"], c["playerId"]) for c in doc.get("nameChecks", []))
    rejected: dict[int, set[str]] = defaultdict(set)
    for r in doc.get("rejected", []):
        for tid in r["trackIds"]:
            if tid not in hidden:
                rejected[tid].add(r["playerId"])
    return Names(dict(labels), confirmed, {t: frozenset(p) for t, p in rejected.items()})


def named_crops(
    result_dir: Path, video_path: Path, names_path: Path, confirmed_weight: float = CONFIRMED_WEIGHT
) -> Crops:
    """Crops of the named players of one film, and of tracks the coach answered "Not them" for."""
    header = json.loads((result_dir / "header.json").read_text(encoding="utf-8"))
    _check_video(header, video_path)
    names = load_names(names_path, header)
    images: list[np.ndarray] = []
    players: list[str] = []
    weights: list[float] = []
    not_players: list[frozenset[str]] = []

    def wanted(tid: int, t: float) -> bool:
        return names.player_at(tid, t) is not None or tid in names.rejected

    for s in iter_samples(result_dir, header, video_path, wanted):
        player = names.player_at(s.track_id, s.t) or ""
        images.append(s.image)
        players.append(player)
        weight = 0.0 if not player else confirmed_weight if (s.track_id, player) in names.confirmed else 1.0
        weights.append(weight)
        not_players.append(names.rejected.get(s.track_id, frozenset()) - {player})
    stacked = np.stack(images) if images else np.zeros((0, CROP_H, CROP_W, 3), np.uint8)
    return Crops(stacked, players, weights, not_players)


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


def _clip_net(n_classes: int, pretrained: bool = True) -> Any:
    """CLIP ViT-B/16's image tower with the same 64-number neck and cosine head as `_net`.

    Takes the crops as `_to_tensor` makes them (128 x 64, the small network's normalization), resizes them to
    224 x 112 and normalizes them as CLIP expects; the position embedding is resized to that 14 x 7 grid.
    """
    import open_clip
    import torch
    import torch.nn as nn
    import torch.nn.functional as F  # noqa: N812

    if pretrained:
        model, _, _ = open_clip.create_model_and_transforms("ViT-B-16", pretrained="openai")
    else:
        model = open_clip.create_model("ViT-B-16")
    trunk = model.visual
    pe = trunk.positional_embedding.data
    cls, grid = pe[:1], pe[1:]
    if grid.shape[0] != 14 * 7:
        g = int(grid.shape[0] ** 0.5)
        grid = grid.reshape(1, g, g, -1).permute(0, 3, 1, 2)
        grid = F.interpolate(grid, size=(14, 7), mode="bicubic", align_corners=False)
        grid = grid.permute(0, 2, 3, 1).reshape(14 * 7, -1)
        trunk.positional_embedding = nn.Parameter(torch.cat([cls, grid]))
    trunk.grid_size = (14, 7)
    if hasattr(trunk, "image_size"):
        trunk.image_size = (224, 112)
    mean = torch.tensor([0.4815, 0.4578, 0.4082]).view(1, 3, 1, 1)
    std = torch.tensor([0.2686, 0.2613, 0.2758]).view(1, 3, 1, 1)

    class ClipNet(nn.Module):
        def __init__(self) -> None:
            super().__init__()
            self.trunk = trunk
            self.emb = nn.Linear(trunk.output_dim, DIMS)
            self.bn = nn.BatchNorm1d(DIMS)
            self.cls = nn.Linear(DIMS, max(n_classes, 1), bias=False)
            self.register_buffer("mean", mean, persistent=False)
            self.register_buffer("std", std, persistent=False)

        def embed(self, x: Any) -> Any:
            x = x * 0.25 + 0.45  # back to 0..1 from `_to_tensor`
            x = F.interpolate(x, size=(224, 112), mode="bilinear", align_corners=False)
            return self.bn(self.emb(self.trunk((x - self.mean) / self.std).float()))

        def forward(self, x: Any) -> Any:
            return F.linear(F.normalize(self.embed(x)), F.normalize(self.cls.weight)) * 16

    return ClipNet()


def _device() -> Any:
    import torch

    return torch.device("cuda" if torch.cuda.is_available() else "cpu")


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
    confirmed_weight: float = CONFIRMED_WEIGHT,
    on_epoch: Callable[[int, float], None] = lambda e, loss: None,
    backbone: str = "small",
) -> dict[str, Any]:
    """Train on the named players of `films` (result folder, video, naming export) and save the model.

    `backbone` "small" is the small network trained from nothing (method reid-cnn, a CPU is enough); "clip"
    fine-tunes CLIP ViT-B/16 (method reid-clip, needs a GPU and `scripts/cuda.sh setup-clip`).

    Each crop is a player to tell apart from every other (cross-entropy over the named players), so players
    on screen together are kept apart by construction. Names confirmed in Check names weigh
    `confirmed_weight`; "Not them" answers push the crop away from that player (an unlikelihood term),
    including on tracks with no name. The model records which videos it learned from, so a film held out for
    testing can be checked (`trained_on`).
    """
    import torch

    torch.manual_seed(seed)
    rng = np.random.default_rng(seed)
    parts: list[Crops] = []
    shas: list[str] = []
    for result_dir, video_path, names_path in films:
        crops = named_crops(result_dir, video_path, names_path, confirmed_weight)
        named = [p for p in crops.players if p]
        log.info(
            "%s: %d crops of %d players, %d confirmed, %d with Not them",
            result_dir.name,
            len(named),
            len(set(named)),
            sum(1 for w in crops.weights if w > 1),
            sum(1 for n in crops.not_players if n),
        )
        parts.append(crops)
        shas.append(json.loads((result_dir / "header.json").read_text(encoding="utf-8"))["video"]["sha256"])
    empty = np.zeros((0, CROP_H, CROP_W, 3), np.uint8)
    images = np.concatenate([c.images for c in parts]) if parts else empty
    owners = [p for c in parts for p in c.players]
    classes = sorted(set(owners) - {""})
    if len(classes) < 2 or sum(1 for p in owners if p) < batch:
        raise ValueError("too few named players to learn from: name at least two players over a few minutes")
    index = {p: k for k, p in enumerate(classes)}
    labels = torch.tensor([index.get(p, -1) for p in owners])
    weights = torch.tensor([w for c in parts for w in c.weights], dtype=torch.float32)
    not_mask = torch.zeros(len(owners), len(classes), dtype=torch.bool)
    for k, nots in enumerate(n for c in parts for n in c.not_players):
        for p in nots:
            if p in index:
                not_mask[k, index[p]] = True
    if backbone not in BACKBONES:
        raise ValueError(f"backbone {backbone!r}: use one of {', '.join(BACKBONES)}")
    dev = _device()
    steps = max(1, epochs * (len(images) // batch))
    if backbone == "clip":
        # Measured settings (scripts/reid-compare): the pretrained trunk moves little, the new neck fast.
        net = _clip_net(len(classes)).to(dev)
        head = [p for n, p in net.named_parameters() if n.startswith(("emb", "bn", "cls"))]
        trunk = [p for n, p in net.named_parameters() if not n.startswith(("emb", "bn", "cls"))]
        lrs = [1e-5, 1e-4]
        opt = torch.optim.AdamW(
            [{"params": trunk, "lr": lrs[0]}, {"params": head, "lr": lrs[1]}], weight_decay=5e-4
        )
        sched = torch.optim.lr_scheduler.OneCycleLR(opt, max_lr=lrs, total_steps=steps, pct_start=0.1)
    else:
        net = _net(len(classes)).to(dev)
        opt = torch.optim.AdamW(net.parameters(), lr=2e-3, weight_decay=5e-4)
        sched = torch.optim.lr_scheduler.OneCycleLR(opt, max_lr=2e-3, total_steps=steps)
    labels, weights, not_mask = labels.to(dev), weights.to(dev), not_mask.to(dev)
    amp = dev.type == "cuda" and backbone == "clip"
    net.train()
    for epoch in range(epochs):
        order = torch.randperm(len(images))
        total = 0.0
        for k in range(0, len(images) - batch + 1, batch):
            idx = order[k : k + batch]
            # Bytes made floats a batch at a time: a few films of crops as floats run to gigabytes.
            x = _augment(_to_tensor(images[idx.numpy()]), rng).to(dev)
            idx = idx.to(dev)
            with torch.autocast(dev.type, dtype=torch.bfloat16, enabled=amp):
                logits = net(x)
            loss = _loss(logits.float(), labels[idx], weights[idx], not_mask[idx])
            if not loss.requires_grad:
                continue
            opt.zero_grad()
            loss.backward()
            opt.step()
            sched.step()
            total += float(loss.detach())
        on_epoch(epoch, total / max(1, len(images) // batch))
    state = {k: v.cpu() for k, v in net.state_dict().items() if not k.startswith("cls.")}
    if backbone == "clip":
        # Half precision on disk: 170 MB instead of 340; the looks it writes keep 2 decimals anyway.
        state = {k: v.half() if v.is_floating_point() else v for k, v in state.items()}
    model_path.parent.mkdir(parents=True, exist_ok=True)
    torch.save(
        {
            "method": CLIP_METHOD if backbone == "clip" else METHOD,
            "version": CLIP_VERSION if backbone == "clip" else VERSION,
            "backbone": backbone,
            "dims": DIMS,
            "state": state,
            "players": len(classes),
            "trained_on": shas,
        },
        model_path,
    )
    return {
        "crops": int((labels >= 0).sum()),
        "not_them_crops": int(not_mask.any(1).sum()),
        "confirmed_crops": int((weights > 1).sum()),
        "players": len(classes),
        "model": str(model_path),
    }


def _loss(logits: Any, labels: Any, weights: Any, not_mask: Any) -> Any:
    """Weighted cross-entropy on named crops, plus -log(1 - p) of the players a crop is known not to be."""
    import torch
    import torch.nn.functional as F  # noqa: N812

    named = labels >= 0
    total = logits.new_zeros(())
    if bool(named.any()):
        ce = F.cross_entropy(logits[named], labels[named], label_smoothing=0.1, reduction="none")
        w = weights[named]
        total = total + (ce * w).sum() / w.sum().clamp(min=1e-6)
    answered = not_mask.any(1)
    if bool(answered.any()):
        p_not = (F.softmax(logits[answered], 1) * not_mask[answered]).sum(1)
        total = total + (-torch.log1p(-p_not.clamp(max=1 - 1e-4))).mean()
    return total


def trained_on(model_path: Path) -> list[str]:
    """SHA-256 of the videos a reid-train model learned from (empty for models made before it was kept)."""
    import torch

    return list(torch.load(model_path, map_location="cpu", weights_only=True).get("trained_on", []))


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
    kind = (doc.get("method"), doc.get("version"))
    if kind == (METHOD, VERSION):
        net = _net(1)
    elif kind == (CLIP_METHOD, CLIP_VERSION):
        net = _clip_net(1, pretrained=False)  # every weight comes from the model file
    else:
        raise ValueError(
            f"{model_path.name} is not a {METHOD} v{VERSION} or {CLIP_METHOD} v{CLIP_VERSION} model"
        )
    net.load_state_dict({k: v.float() for k, v in doc["state"].items()}, strict=False)
    dev = _device()
    net.to(dev).eval()

    @torch.no_grad()
    def embed(images: np.ndarray) -> np.ndarray:
        out = []
        for k in range(0, len(images), 256):
            x = _to_tensor(images[k : k + 256]).to(dev)
            out.append(F.normalize(net.embed(x) + net.embed(x.flip(3))).float().cpu().numpy())
        return np.concatenate(out) if out else np.zeros((0, DIMS), np.float32)

    embed.method = kind[0]  # type: ignore[attr-defined]
    embed.version = kind[1]  # type: ignore[attr-defined]

    digest = hashlib.sha256(model_path.read_bytes()).hexdigest()[:12]
    return embed, digest


# ---- crossings: did the tracker swap two players? ----


def _share(p: list[float], q: list[float]) -> float:
    w = min(p[0] + p[2], q[0] + q[2]) - max(p[0], q[0])
    h = min(p[1] + p[3], q[1] + q[3]) - max(p[1], q[1])
    if w <= 0 or h <= 0:
        return 0.0
    smaller = min(p[2] * p[3], q[2] * q[3])
    return w * h / smaller if smaller > 0 else 0.0


def crossings(frames: list[dict[str, Any]]) -> list[tuple[int, int, float, float]]:
    """(a, b, start_t, end_t) for every pair of tracks whose boxes overlapped a while and came apart."""
    open_: dict[tuple[int, int], list[float]] = {}
    done: list[tuple[int, int, float, float]] = []
    for f in frames:
        dets = f["dets"]
        for i in range(len(dets)):
            for j in range(i + 1, len(dets)):
                if _share(dets[i]["box"], dets[j]["box"]) < CROSS_OVERLAP:
                    continue
                a, b = sorted((dets[i]["track_id"], dets[j]["track_id"]))
                span = open_.get((a, b))
                if span and f["t"] - span[1] <= APART_SEC:
                    span[1] = f["t"]
                    continue
                if span:
                    done.append((a, b, span[0], span[1]))
                open_[(a, b)] = [f["t"], f["t"]]
    done += [(a, b, s[0], s[1]) for (a, b), s in open_.items()]
    return sorted((c for c in done if c[3] - c[2] >= MIN_CROSS_SEC), key=lambda c: c[2])


def swap_checks(
    frames: list[dict[str, Any]],
    samples: dict[int, list[tuple[float, np.ndarray]]],
    spans: dict[int, tuple[float, float]],
) -> list[dict[str, Any]]:
    """Crossings where each track afterwards looks more like the other one before (`SWAP_RATIO`)."""
    out: list[dict[str, Any]] = []

    def look(track: int, t0: float, t1: float) -> np.ndarray | None:
        vs = [v for t, v in samples.get(track, []) if t0 <= t <= t1]
        return _unit(np.mean(vs, axis=0)) if len(vs) >= 2 else None

    for a, b, start, end in crossings(frames):
        if any(
            spans[x][0] > start - CHECK_MARGIN_SEC or spans[x][1] < end + CHECK_MARGIN_SEC for x in (a, b)
        ):
            continue  # one of them starts or ends there: a break, not a swap
        before = [look(x, start - CHECK_SEC, start - CHECK_MARGIN_SEC) for x in (a, b)]
        after = [look(x, end + CHECK_MARGIN_SEC, end + CHECK_SEC) for x in (a, b)]
        if any(v is None for v in (*before, *after)):
            continue
        ab, bb, aa, ba = before[0], before[1], after[0], after[1]
        assert ab is not None and bb is not None and aa is not None and ba is not None
        kept = float(np.linalg.norm(ab - aa) + np.linalg.norm(bb - ba))
        swapped = float(np.linalg.norm(ab - ba) + np.linalg.norm(bb - aa))
        if kept > 0 and swapped / kept <= SWAP_RATIO:
            out.append(
                {
                    "a": a,
                    "b": b,
                    "start_t": round(start, 3),
                    "end_t": round(end, 3),
                    "ratio": round(swapped / kept, 3),
                }
            )
    return out


# ---- writing looks into a result ----


def _unit(v: np.ndarray) -> np.ndarray:
    n = float(np.linalg.norm(v))
    return v / n if n > 0 else v


def _rounded(v: np.ndarray) -> list[float]:
    # Two decimals of a unit vector move a distance by well under 0.05; three would put a long film's
    # header.json over the 4 MB the app takes in one upload request.
    return [round(float(x), 2) for x in v]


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
        if t1 - t0 <= 2 * EDGE_SEC + 1:
            track["appearance"] = look  # short: its start and end look like the whole of it
            continue
        for key, pick in (
            ("first", [v for t, v in got if t <= t0 + EDGE_SEC]),
            ("last", [v for t, v in got if t >= t1 - EDGE_SEC]),
        ):
            if len(pick) >= EDGE_MIN_SAMPLES:
                look[key] = _rounded(_unit(np.mean(pick, axis=0)))
        track["appearance"] = look
    params: dict[str, Any] = {
        "method": getattr(embedder, "method", METHOD),
        "version": getattr(embedder, "version", VERSION),
        "dims": DIMS,
        "min_box_h_px": MIN_BOX_PX,
        "sample_every_sec": SAMPLE_EVERY_SEC,
        "min_samples": MIN_SAMPLES,
        "wall_sec": round(time.monotonic() - started, 2),
    }
    if model_id:
        params["model"] = model_id
    header["pipeline"]["appearance"] = params
    spans = {t["track_id"]: (t["first_t"], t["last_t"]) for t in header["tracks"]}
    header["swap_checks"] = swap_checks(frames, samples, spans)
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
    log.info("reid: %d crossings look swapped", len(header["swap_checks"]))
    log.info(
        "reid looks: %d of %d tracks in %.1fs",
        sum(1 for t in header["tracks"] if t["appearance"]),
        len(header["tracks"]),
        time.monotonic() - started,
    )
    written: dict[str, Any] = json.loads((out_dir / "header.json").read_text(encoding="utf-8"))
    return written
