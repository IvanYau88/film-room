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
import itertools
import json
import logging
import math
import time
from collections import defaultdict
from collections.abc import Callable, Iterable, Iterator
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
#: "clip-l": the same with CLIP ViT-L/14 (3 times slower; the best model in CLIP-ReIdent, arXiv
#: 2303.11855). Its looks are method reid-clip too: each model carries its own link numbers.
#: "siglip" (SigLIP ViT-B/16, Google, Apache-2.0) and "dinov2" (DINOv2 ViT-B/14, Meta, Apache-2.0), through
#: timm: other pretrained image towers fine-tuned the same way, also method reid-clip. Used as they come (no
#: fine-tuning) on the BBQ film, SigLIP2 looks did worse than the colour looks (IMPOSSIBLE.md, 2026-12-03).
BACKBONES = ("small", "clip", "clip-l", "siglip", "dinov2")
CLIP_ARCH = {"clip": "ViT-B-16", "clip-l": "ViT-L-14"}
TIMM_ARCH = {"siglip": "vit_base_patch16_siglip_224.webli", "dinov2": "vit_base_patch14_dinov2.lvd142m"}
#: Backbones with a pretrained image tower: fine-tuned slowly, saved in half precision, method reid-clip.
PRETRAINED = (*CLIP_ARCH, *TIMM_ARCH)
CROP_H, CROP_W = 128, 64
#: A box shorter than this (pixels) is too small to read.
MIN_BOX_PX = 14.0
SAMPLE_EVERY_SEC = 0.5
MIN_SAMPLES = 3
#: A crop whose box is covered this much (share of its area) by another person's box shows two people: left
#: out of training by recipe v2. On 10-21, 11-11 and 11-02,
#: 35 to 45% of named crops overlapped someone by more than 10%, and 14 to 21% by more than 30%.
MAX_OVERLAP = 0.25
#: Two crops of one track this alike (mean absolute difference of a 16 x 8 grey thumbnail, 0 to 255) are the
#: same picture of someone standing still: only the first is kept for training.
DUPLICATE_DIFF = 3.0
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

#: Close approaches (`switch_checks`): another box's centre within this many of the track's box heights. On
#: 11-11, 189 of the 209 places the coach split a track between two names (90%) were inside one, against a
#: median of 0.38 box heights at ordinary moments of named tracks (`tracker switch-eval`).
APPROACH_NEAR = 0.35
#: A track's look is compared over SWITCH_SEC before and after an approach (leaving out CHECK_MARGIN_SEC next
#: to it), against how much its look drifts between other SWITCH_SEC stretches of the same track.
SWITCH_SEC = 3.0
SWITCH_MIN_SAMPLES = 2
#: Approaches whose change is at least this many times the track's usual drift are written down, with their
#: score, for `tracker switch-eval` to rank: what the coach sees is a choice of cut-off on top of this.
SWITCH_KEEP = 1.5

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
    #: The largest share of this box another person's box covers in the same frame (0 when alone).
    overlap: float = 0.0


def overlap_share(box: list[float], others: list[list[float]]) -> float:
    """The largest share of `box` ([x, y, w, h]) that any of `others` covers."""
    x, y, w, h = box
    area = w * h
    if area <= 0:
        return 0.0
    best = 0.0
    for ox, oy, ow, oh in others:
        iw = min(x + w, ox + ow) - max(x, ox)
        ih = min(y + h, oy + oh) - max(y, oy)
        if iw > 0 and ih > 0:
            best = max(best, iw * ih / area)
    return best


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
            others = [d["box"] for d in entry["dets"] if d is not det]
            yield Sample(tid, frame.t, image, overlap_share(det["box"], others))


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
    its weight, and the players it is known not to be; `films` says which film each came from."""

    images: np.ndarray
    players: list[str]
    weights: list[float]
    not_players: list[frozenset[str]]
    films: list[int] = field(default_factory=list)

    def __post_init__(self) -> None:
        if not self.films:
            self.films = [0] * len(self.players)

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


def _thumb(image: np.ndarray) -> np.ndarray:
    return cv2.resize(cv2.cvtColor(image, cv2.COLOR_RGB2GRAY), (8, 16), interpolation=cv2.INTER_AREA).astype(
        np.float32
    )


def named_crops(
    result_dir: Path,
    video_path: Path,
    names_path: Path,
    confirmed_weight: float = CONFIRMED_WEIGHT,
    max_overlap: float | None = MAX_OVERLAP,
    duplicate_diff: float | None = DUPLICATE_DIFF,
) -> Crops:
    """Crops of the named players of one film, and of tracks the coach answered "Not them" for.

    Crops showing two people (`max_overlap`) and repeats of a still player (`duplicate_diff`) are left out;
    None keeps them (as the first models were trained).
    """
    header = json.loads((result_dir / "header.json").read_text(encoding="utf-8"))
    _check_video(header, video_path)
    names = load_names(names_path, header)

    def wanted(tid: int, t: float) -> bool:
        return names.player_at(tid, t) is not None or tid in names.rejected

    samples = iter_samples(result_dir, header, video_path, wanted)
    return crops_from_samples(names, samples, confirmed_weight, max_overlap, duplicate_diff)


def crops_from_samples(
    names: Names,
    samples: Iterable[Sample],
    confirmed_weight: float = CONFIRMED_WEIGHT,
    max_overlap: float | None = MAX_OVERLAP,
    duplicate_diff: float | None = DUPLICATE_DIFF,
) -> Crops:
    """`named_crops` on crops already cut from the film (`iter_samples`)."""
    images: list[np.ndarray] = []
    players: list[str] = []
    weights: list[float] = []
    not_players: list[frozenset[str]] = []
    kept: dict[int, np.ndarray] = {}
    for s in samples:
        player = names.player_at(s.track_id, s.t) or ""
        if not player and s.track_id not in names.rejected:
            continue
        if max_overlap is not None and s.overlap > max_overlap:
            continue
        if duplicate_diff is not None:
            thumb = _thumb(s.image)
            prev = kept.get(s.track_id)
            if prev is not None and float(np.abs(thumb - prev).mean()) < duplicate_diff:
                continue
            kept[s.track_id] = thumb
        images.append(s.image)
        players.append(player)
        weight = 0.0 if not player else confirmed_weight if (s.track_id, player) in names.confirmed else 1.0
        weights.append(weight)
        not_players.append(names.rejected.get(s.track_id, frozenset()) - {player})
    stacked = np.stack(images) if images else np.zeros((0, CROP_H, CROP_W, 3), np.uint8)
    return Crops(stacked, players, weights, not_players)


def film_samples(
    result_dir: Path, video_path: Path, names_path: Path, cache: Path | None = None, every_track: bool = False
) -> tuple[dict[str, Any], Names, list[Sample]]:
    """A film's header, names and crops: of its named and "Not them" tracks, or of every track the coach did
    not hide with `every_track` (for pseudo-labels). With `cache` (a folder) every track's crops are cut once
    and kept there by the video's SHA-256, so further trainings and scorings of the film skip the video."""
    header = json.loads((result_dir / "header.json").read_text(encoding="utf-8"))
    names = load_names(names_path, header)
    hidden = set(json.loads(names_path.read_text(encoding="utf-8")).get("hidden", []))
    path = cache / f"{header['video']['sha256'][:16]}.npz" if cache is not None else None
    if path is not None and path.exists():
        z = np.load(path)
        samples = [
            Sample(int(tid), float(t), img, float(ov))
            for tid, t, ov, img in zip(z["track"], z["t"], z["overlap"], z["image"], strict=True)
        ]
        log.info("%s: %d cached crops", result_dir.name, len(samples))
        return header, names, samples
    _check_video(header, video_path)
    if path is not None or every_track:
        wanted = lambda tid, t: tid not in hidden  # noqa: E731
    else:
        wanted = lambda tid, t: names.player_at(tid, t) is not None or tid in names.rejected  # noqa: E731
    samples = list(iter_samples(result_dir, header, video_path, wanted))
    if path is not None:
        path.parent.mkdir(parents=True, exist_ok=True)
        np.savez(
            path,
            track=np.array([x.track_id for x in samples], np.int32),
            t=np.array([x.t for x in samples], np.float64),
            overlap=np.array([x.overlap for x in samples], np.float32),
            image=np.stack([x.image for x in samples])
            if samples
            else np.zeros((0, CROP_H, CROP_W, 3), np.uint8),
        )
    return header, names, samples


#: Pseudo-labels (`--pseudo TEACHER`): an unnamed track is taken as a player when the teacher's look of it is
#: this much nearer that player's mean look than the next player's (unit looks), and its crops weigh this
#: much.
PSEUDO_MARGIN = 0.4
PSEUDO_WEIGHT = 0.5


def pseudo_crops(
    embedder: Embedder,
    header: dict[str, Any],
    names: Names,
    samples: list[Sample],
    margin: float = PSEUDO_MARGIN,
) -> tuple[Crops, int]:
    """Crops of the film's unnamed tracks the teacher is sure of, as weak names (PSEUDO_WEIGHT), and how many
    tracks that is. Never a player the coach said a track is not, a player named on another track at the same
    time, or one player on two tracks at once."""
    by_track: dict[int, list[Sample]] = defaultdict(list)
    for x in samples:
        by_track[x.track_id].append(x)
    looked = [tid for tid, xs in by_track.items() if len(xs) >= MIN_SAMPLES]
    looks: dict[int, np.ndarray] = {}
    for k in range(0, len(looked), 64):
        chunk = looked[k : k + 64]
        flat = [x for tid in chunk for x in by_track[tid]]
        vectors = embedder(np.stack([x.image for x in flat]))
        at = 0
        for tid in chunk:
            n = len(by_track[tid])
            looks[tid] = _unit(np.asarray(vectors[at : at + n], np.float64).mean(0))
            at += n
    who = _single_names(names)
    span = {t["track_id"]: (t["first_t"], t["last_t"]) for t in header["tracks"]}
    centre: dict[str, np.ndarray] = {}
    for p in set(who.values()):
        mine = [looks[t] for t, q in who.items() if q == p and t in looks]
        if mine:
            centre[p] = _unit(np.mean(mine, axis=0))
    busy: dict[str, list[tuple[float, float]]] = defaultdict(list)
    for labs in names.labels.values():
        for start, end, p in labs:
            busy[p].append((start, end))
    guesses: list[tuple[float, int, str]] = []
    for tid, look in looks.items():
        if tid in names.labels:
            continue
        a, b = span[tid]
        options = sorted(
            (float(np.linalg.norm(look - c)), p)
            for p, c in centre.items()
            if p not in names.rejected.get(tid, frozenset())
            and not any(s <= b and a <= e for s, e in busy[p])
        )
        if len(options) >= 2 and options[1][0] - options[0][0] >= margin:
            guesses.append((options[1][0] - options[0][0], tid, options[0][1]))
    taken: dict[str, list[tuple[float, float]]] = defaultdict(list)
    images: list[np.ndarray] = []
    players: list[str] = []
    accepted = 0
    for _, tid, p in sorted(guesses, reverse=True):
        a, b = span[tid]
        if any(s <= b and a <= e for s, e in taken[p]):
            continue
        taken[p].append((a, b))
        accepted += 1
        for x in by_track[tid]:
            images.append(x.image)
            players.append(p)
    stacked = np.stack(images) if images else np.zeros((0, CROP_H, CROP_W, 3), np.uint8)
    n = len(players)
    return Crops(stacked, players, [PSEUDO_WEIGHT] * n, [frozenset()] * n), accepted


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

        def head(self, e: Any) -> Any:
            return self.cls(F.normalize(e)) * 16

        def forward(self, x: Any) -> Any:
            return self.head(self.embed(x))

    return Net()


def _pretrained_net(n_classes: int, backbone: str, pretrained: bool = True) -> Any:
    """The network for a backbone in `PRETRAINED`; `pretrained=False` builds it to load a model file into."""
    if backbone in TIMM_ARCH:
        return _timm_net(n_classes, TIMM_ARCH[backbone], pretrained)
    return _clip_net(n_classes, pretrained, CLIP_ARCH[backbone])


def _timm_net(n_classes: int, name: str, pretrained: bool = True) -> Any:
    """A timm image tower (`name`) built for 224 x 112 crops, with the neck and head of `_clip_net`.

    timm resizes the position embedding to that grid when it loads the weights, and the model's own
    normalization comes from its pretrained config.
    """
    import timm
    import torch
    import torch.nn as nn
    import torch.nn.functional as F  # noqa: N812

    trunk = timm.create_model(name, pretrained=pretrained, num_classes=0, img_size=(224, 112))
    cfg = trunk.pretrained_cfg
    mean = torch.tensor(cfg.get("mean", (0.5, 0.5, 0.5))).view(1, 3, 1, 1)
    std = torch.tensor(cfg.get("std", (0.5, 0.5, 0.5))).view(1, 3, 1, 1)

    class TimmNet(nn.Module):
        def __init__(self) -> None:
            super().__init__()
            self.trunk = trunk
            self.emb = nn.Linear(trunk.num_features, DIMS)
            self.bn = nn.BatchNorm1d(DIMS)
            self.cls = nn.Linear(DIMS, max(n_classes, 1), bias=False)
            self.register_buffer("mean", mean, persistent=False)
            self.register_buffer("std", std, persistent=False)

        def embed(self, x: Any) -> Any:
            x = x * 0.25 + 0.45  # back to 0..1 from `_to_tensor`
            x = F.interpolate(x, size=(224, 112), mode="bilinear", align_corners=False)
            return self.bn(self.emb(self.trunk((x - self.mean) / self.std).float()))

        def head(self, e: Any) -> Any:
            return F.linear(F.normalize(e), F.normalize(self.cls.weight)) * 16

        def forward(self, x: Any) -> Any:
            return self.head(self.embed(x))

    return TimmNet()


def _clip_net(n_classes: int, pretrained: bool = True, arch: str = "ViT-B-16") -> Any:
    """CLIP's image tower (ViT-B/16, or `arch`) with the same 64-number neck and cosine head as `_net`.

    Takes the crops as `_to_tensor` makes them (128 x 64, the small network's normalization), resizes them to
    224 x 112 and normalizes them as CLIP expects; the position embedding is resized to that grid of patches
    (14 x 7 for ViT-B/16, 16 x 8 for ViT-L/14).
    """
    import open_clip
    import torch
    import torch.nn as nn
    import torch.nn.functional as F  # noqa: N812

    if pretrained:
        model, _, _ = open_clip.create_model_and_transforms(arch, pretrained="openai")
    else:
        model = open_clip.create_model(arch)
    trunk = model.visual
    patch = int(trunk.conv1.kernel_size[0])
    rows, cols = 224 // patch, 112 // patch
    pe = trunk.positional_embedding.data
    cls, grid = pe[:1], pe[1:]
    if grid.shape[0] != rows * cols:
        g = int(grid.shape[0] ** 0.5)
        grid = grid.reshape(1, g, g, -1).permute(0, 3, 1, 2)
        grid = F.interpolate(grid, size=(rows, cols), mode="bicubic", align_corners=False)
        grid = grid.permute(0, 2, 3, 1).reshape(rows * cols, -1)
        trunk.positional_embedding = nn.Parameter(torch.cat([cls, grid]))
    trunk.grid_size = (rows, cols)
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

        def head(self, e: Any) -> Any:
            return F.linear(F.normalize(e), F.normalize(self.cls.weight)) * 16

        def forward(self, x: Any) -> Any:
            return self.head(self.embed(x))

    return ClipNet()


def _device() -> Any:
    import torch

    return torch.device("cuda" if torch.cuda.is_available() else "cpu")


def _to_tensor(images: np.ndarray) -> Any:
    import torch

    x = torch.from_numpy(np.ascontiguousarray(images)).permute(0, 3, 1, 2).float() / 255
    return (x - 0.45) / 0.25


#: Training recipes. "v1" (the default) is the recipe the models in use were trained with. "v2": crops
#: showing two people and repeats left out, a class per player per night (looks are only ever compared within
#: one film, where clothes stay the same), batches of a few players of one night with several crops each
#: (players named a lot no longer dominate) and a term pushing apart the closest teammates of that night,
#: plus occlusion and box-jitter augmentation. On the small network, trained
#: on 11-11 and scored on 10-21, neither it nor any part of it beat v1 beyond the noise between seeds
#: (tracker README "Retraining"); kept to try again with CLIP and more named nights. "v3": v2 with a centroid
#: term in place of the triplet one, after Sports Re-ID (arXiv 2206.02373): on SoccerNet, batches from one
#: game plus a centroid loss gained 10 points of mAP on ViT-B/16 (CLIP's size) but lost on CNNs, and the
#: triplet term added nothing. Here, on CLIP, it cost 9 points on 10-21 (tracker README "Retraining").
#: "pairs": after CLIP-ReIdent, no classifier: one-night batches and a supervised contrastive loss pulling
#: each crop toward the player's other crops in the batch and away from the rest.
RECIPES = ("v1", "v2", "v3", "pairs")
#: The training parts each recipe uses (see `fit`); "filter" leaves out crops of two people and repeats
#: (MAX_OVERLAP, DUPLICATE_DIFF). A recipe can also be a base plus parts, "v1+night+pk", to try them one by
#: one.
RECIPE_PARTS: dict[str, frozenset[str]] = {
    "v1": frozenset(),
    "v2": frozenset({"filter", "night", "pk", "triplet", "occlude"}),
    "v3": frozenset({"filter", "night", "pk", "centroid", "occlude"}),
    "pairs": frozenset({"pk", "supcon", "noce"}),
}
PARTS = frozenset({"filter", "night", "pk", "triplet", "centroid", "occlude", "supcon", "noce", "attn"})
#: Temperature of the supervised contrastive loss ("supcon").
SUPCON_TEMPERATURE = 0.07


def recipe_parts(recipe: str) -> frozenset[str]:
    """The parts of a recipe name: one of RECIPES, optionally followed by "+part" for each part added."""
    base, *extra = recipe.split("+")
    if base not in RECIPE_PARTS or any(p not in PARTS for p in extra):
        raise ValueError(
            f"recipe {recipe!r}: use one of {', '.join(RECIPES)}, optionally +{'/+'.join(sorted(PARTS))}"
        )
    use = RECIPE_PARTS[base] | frozenset(extra)
    if ("triplet" in use or "centroid" in use or "supcon" in use) and "pk" not in use:
        raise ValueError(
            f"recipe {recipe!r}: triplet, centroid and supcon need +pk (several crops of a player per batch)"
        )
    return use


#: Weight of the centroid term (each crop's distance to the mean of its player's other crops in the batch).
CENTROID_WEIGHT = 1.0
#: Crops of each player in a v2 batch.
PER_PLAYER = 4
#: Margin and weight of the term keeping teammates of one night apart (batch-hard triplet on unit looks).
TRIPLET_MARGIN = 0.3
TRIPLET_WEIGHT = 1.0
#: A retrained model is set aside when, track by track on the held-out film, it gets clearly more wrong that
#: the current one got right than the other way round: a one-sided sign test at this level. Comparing the two
#: shares instead does not work: the same recipe trained with another seed moved the share right first on
#: 10-21 by 7 points (76% and 84% of 97 tracks, small network, 2026-12-04).
GATE_P = 0.05


def sign_test(lost: int, won: int) -> float:
    """One-sided p of losing at least `lost` of the `lost + won` tracks that changed, if neither is better."""
    n = lost + won
    if n == 0:
        return 1.0
    return sum(math.comb(n, k) for k in range(lost, n + 1)) / 2**n


def train(
    films: list[tuple[Path, Path, Path]],
    model_path: Path,
    epochs: int = 10,
    batch: int = 64,
    seed: int = 0,
    confirmed_weight: float = CONFIRMED_WEIGHT,
    on_epoch: Callable[[int, float], None] = lambda e, loss: None,
    backbone: str = "small",
    recipe: str = "v1",
    holdout: tuple[Path, Path, Path] | None = None,
    baseline: Path | None = None,
    cache: Path | None = None,
    pseudo: Path | None = None,
    pseudo_margin: float = PSEUDO_MARGIN,
) -> dict[str, Any]:
    """Train on the named players of `films` (result folder, video, naming export) and save the model.

    `backbone` "small" is the small network trained from nothing (method reid-cnn, a CPU is enough); "clip"
    fine-tunes CLIP ViT-B/16 (method reid-clip, needs a GPU and `scripts/cuda.sh setup-clip`). `recipe`: see
    RECIPES.

    With `holdout` (a named film left out of training) the model is scored on it (`evaluate`) and its link
    numbers are fitted there and saved with it, so the app weighs its looks by its own distances
    (`pipeline.appearance.links`). With `baseline` (the model in use) too, a model that does worse on the
    held-out film is not saved as `model_path` but beside it as `<name>.rejected.pt`, and the report says so.

    `cache`: a folder where each film's crops are kept (`film_samples`). `pseudo`: a teacher model; the
    training films' unnamed tracks it is sure of (`pseudo_crops`, `pseudo_margin`) are added as weak names.
    """
    filtered = "filter" in recipe_parts(recipe)
    parts: list[Crops] = []
    shas: list[str] = []
    attn = "attn" in recipe_parts(recipe)
    sets: list[tuple[str, np.ndarray, np.ndarray]] = []
    teacher = load_embedder(pseudo)[0] if pseudo is not None else None
    pseudo_tracks = 0
    for result_dir, video_path, names_path in films:
        header, names, samples = film_samples(
            result_dir, video_path, names_path, cache, every_track=teacher is not None
        )
        crops = crops_from_samples(
            names,
            samples,
            confirmed_weight,
            max_overlap=MAX_OVERLAP if filtered else None,
            duplicate_diff=DUPLICATE_DIFF if filtered else None,
        )
        named = [p for p in crops.players if p]
        log.info(
            "%s: %d crops of %d players, %d confirmed, %d with Not them",
            result_dir.name,
            len(named),
            len(set(named)),
            sum(1 for w in crops.weights if w > 1),
            sum(1 for n in crops.not_players if n),
        )
        if teacher is not None:
            extra, n = pseudo_crops(teacher, header, names, samples, pseudo_margin)
            pseudo_tracks += n
            log.info(
                "%s: %d unnamed tracks taken from the teacher (%d crops)", result_dir.name, n, len(extra)
            )
            crops = Crops(
                np.concatenate([crops.images, extra.images]),
                crops.players + extra.players,
                crops.weights + extra.weights,
                crops.not_players + extra.not_players,
            )
        parts.append(crops)
        shas.append(header["video"]["sha256"])
        if attn:
            sets.extend(pool_sets(names, samples))
        del samples
    if holdout is not None:
        held = json.loads((holdout[0] / "header.json").read_text(encoding="utf-8"))["video"]["sha256"]
        if held in shas:
            raise ValueError("the held-out film is also a training film: leave it out of --film")
    report = fit(parts, shas, model_path, epochs, batch, seed, on_epoch, backbone, recipe)
    if attn:
        report |= fit_pool(model_path, sets, seed)
    if teacher is not None:
        report["pseudo_tracks"] = pseudo_tracks
    if holdout is None:
        return report
    return report | gate(model_path, holdout, baseline, cache)


def gate(
    model_path: Path, holdout: tuple[Path, Path, Path], baseline: Path | None, cache: Path | None = None
) -> dict[str, Any]:
    """Score `model_path` on the held-out film, save its link numbers in it, and set it aside when it does
    worse than `baseline` there."""
    import torch

    header, names, samples = film_samples(*holdout, cache)

    def evaluate_on(e: Embedder) -> dict[str, Any]:
        return score_samples(e, header, names, samples, name=holdout[0].name)

    embedder, _ = load_embedder(model_path)
    scored = evaluate_on(embedder)
    doc = torch.load(model_path, map_location="cpu", weights_only=True)
    doc["links"] = scored["links"]
    doc["holdout"] = {k: v for k, v in scored.items() if k not in ("links", "per_track")}
    torch.save(doc, model_path)
    out: dict[str, Any] = {"holdout": scored}
    if getattr(embedder, "pool", None):
        # The same network with the plain mean: what the learned pooling adds, track by track.
        mean = score_samples(embedder, header, names, samples, name=holdout[0].name, use_pool=False)
        out["holdout_mean"] = mean
        lost = sum(1 for t, ok in mean["per_track"].items() if ok and not scored["per_track"].get(t, False))
        won = sum(1 for t, ok in scored["per_track"].items() if ok and not mean["per_track"].get(t, False))
        out["pool_changed"] = {"lost": lost, "won": won}
    if baseline is None:
        return out
    base_embedder, _ = load_embedder(baseline)
    base = evaluate_on(base_embedder)
    out["baseline"] = base
    lost = sum(1 for t, ok in base["per_track"].items() if ok and not scored["per_track"].get(t, False))
    won = sum(1 for t, ok in scored["per_track"].items() if ok and not base["per_track"].get(t, False))
    out["changed"] = {"lost": lost, "won": won, "p": round(sign_test(lost, won), 4)}
    if lost > won and sign_test(lost, won) < GATE_P:
        rejected = model_path.with_name(model_path.stem + ".rejected.pt")
        model_path.replace(rejected)
        out["rejected"] = str(rejected)
        log.warning(
            "the new model put the right player first for %.1f%% of held-out tracks against %.1f%%: kept %s",
            100 * scored["right_first"],
            100 * base["right_first"],
            baseline.name,
        )
    return out


def fit(
    parts: list[Crops],
    shas: list[str],
    model_path: Path,
    epochs: int = 10,
    batch: int = 64,
    seed: int = 0,
    on_epoch: Callable[[int, float], None] = lambda e, loss: None,
    backbone: str = "small",
    recipe: str = "v1",
    use: frozenset[str] | None = None,
) -> dict[str, Any]:
    """Train on crops already gathered (`named_crops` per film, in the order of `shas`) and save the model.

    `use` picks parts of the training recipe by name, for measuring them one at a time: "night" (a class per
    player per night), "pk" (one-night batches of a few players), "triplet" (teammates pushed apart; needs
    "pk") and "occlude" (box jitter and blanked patches). By default, all of them for v2 and none for v1.
    """
    import torch

    torch.manual_seed(seed)
    rng = np.random.default_rng(seed)
    if use is None:
        use = recipe_parts(recipe)
    for k, c in enumerate(parts):
        c.films = [k] * len(c)
    empty = np.zeros((0, CROP_H, CROP_W, 3), np.uint8)
    images = np.concatenate([c.images for c in parts]) if parts else empty
    film_of = np.array([f for c in parts for f in c.films], dtype=np.int64)
    owners = [p for c in parts for p in c.players]
    # v2: a class per player per night; v1: per player across nights.
    keys = [
        (f"{f}:{p}" if "night" in use else p) if p else ""
        for f, p in zip(film_of.tolist(), owners, strict=True)
    ]
    classes = sorted(set(keys) - {""})
    if len({p for p in owners if p}) < 2 or sum(1 for p in owners if p) < batch:
        raise ValueError("too few named players to learn from: name at least two players over a few minutes")
    index = {p: k for k, p in enumerate(classes)}
    labels = torch.tensor([index.get(p, -1) for p in keys])
    weights = torch.tensor([w for c in parts for w in c.weights], dtype=torch.float32)
    not_mask = torch.zeros(len(owners), len(classes), dtype=torch.bool)
    for k, nots in enumerate(n for c in parts for n in c.not_players):
        for p in nots:
            key = f"{film_of[k]}:{p}" if "night" in use else p
            if key in index:
                not_mask[k, index[key]] = True
    if backbone not in BACKBONES:
        raise ValueError(f"backbone {backbone!r}: use one of {', '.join(BACKBONES)}")
    dev = _device()
    n_batches = max(1, len(images) // batch)
    steps = max(1, epochs * n_batches)
    if backbone in PRETRAINED:
        # Measured settings (scripts/reid-compare): the pretrained trunk moves little, the new neck fast.
        net = _pretrained_net(len(classes), backbone).to(dev)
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
    batches = (
        _pk_batches(labels.numpy(), film_of, not_mask.any(1).numpy(), batch, rng) if "pk" in use else None
    )
    labels, weights, not_mask = labels.to(dev), weights.to(dev), not_mask.to(dev)
    amp = dev.type == "cuda" and backbone in PRETRAINED
    net.train()
    for epoch in range(epochs):
        order = torch.randperm(len(images))
        plan = (
            [batches() for _ in range(n_batches)]
            if batches is not None
            else [order[k : k + batch].numpy() for k in range(0, len(images) - batch + 1, batch)]
        )
        total = 0.0
        for chosen in plan:
            idx = torch.from_numpy(np.asarray(chosen, dtype=np.int64))
            # Bytes made floats a batch at a time: a few films of crops as floats run to gigabytes.
            x = _augment(_to_tensor(images[idx.numpy()]), rng, occlude="occlude" in use).to(dev)
            idx = idx.to(dev)
            with torch.autocast(dev.type, dtype=torch.bfloat16, enabled=amp):
                emb = net.embed(x)
                logits = net.head(emb)
            loss = (
                logits.new_zeros(())
                if "noce" in use
                else _loss(logits.float(), labels[idx], weights[idx], not_mask[idx])
            )
            if "supcon" in use:
                loss = loss + _supcon(emb.float(), labels[idx], SUPCON_TEMPERATURE)
            if "triplet" in use:
                loss = loss + TRIPLET_WEIGHT * _batch_hard(emb.float(), labels[idx], TRIPLET_MARGIN)
            if "centroid" in use:
                loss = loss + CENTROID_WEIGHT * _centroid(emb.float(), labels[idx])
            if not loss.requires_grad:
                continue
            opt.zero_grad()
            loss.backward()
            opt.step()
            sched.step()
            total += float(loss.detach())
        on_epoch(epoch, total / max(1, len(plan)))
    state = {k: v.cpu() for k, v in net.state_dict().items() if not k.startswith("cls.")}
    if backbone in PRETRAINED:
        # Half precision on disk: 170 MB instead of 340; the looks it writes keep 2 decimals anyway.
        state = {k: v.half() if v.is_floating_point() else v for k, v in state.items()}
    model_path.parent.mkdir(parents=True, exist_ok=True)
    torch.save(
        {
            "method": CLIP_METHOD if backbone in PRETRAINED else METHOD,
            "version": CLIP_VERSION if backbone in PRETRAINED else VERSION,
            "backbone": backbone,
            "recipe": recipe,
            "parts": sorted(use),
            "dims": DIMS,
            "state": state,
            "players": len({p for p in owners if p}),
            "trained_on": shas,
        },
        model_path,
    )
    return {
        "crops": int((labels >= 0).sum()),
        "not_them_crops": int(not_mask.any(1).sum()),
        "confirmed_crops": int((weights > 1).sum()),
        "players": len({p for p in owners if p}),
        "classes": len(classes),
        "recipe": recipe,
        "model": str(model_path),
    }


def _pk_batches(
    labels: np.ndarray, films: np.ndarray, answered: np.ndarray, batch: int, rng: np.random.Generator
) -> Callable[[], np.ndarray]:
    """A maker of v2 batches: one night, a few of its players with PER_PLAYER crops each, and a few of its
    crops known only by "Not them" answers. Each night is picked as often as its share of named crops."""
    by_film: dict[int, dict[int, np.ndarray]] = {}
    for f in np.unique(films):
        here = (films == f) & (labels >= 0)
        by_film[int(f)] = {int(c): np.flatnonzero(here & (labels == c)) for c in np.unique(labels[here])}
    nots = {int(f): np.flatnonzero((films == f) & answered & (labels < 0)) for f in np.unique(films)}
    order = sorted(by_film)
    share = np.array([sum(len(v) for v in by_film[f].values()) for f in order], dtype=np.float64)
    share /= share.sum()
    players_per = max(2, batch // PER_PLAYER)

    def make() -> np.ndarray:
        f = order[int(rng.choice(len(order), p=share))]
        players = list(by_film[f])
        chosen = rng.choice(players, size=min(players_per, len(players)), replace=False)
        idx = [
            rng.choice(by_film[f][int(c)], size=PER_PLAYER, replace=len(by_film[f][int(c)]) < PER_PLAYER)
            for c in chosen
        ]
        extra = nots[f]
        if len(extra):
            idx.append(rng.choice(extra, size=min(len(extra), max(1, batch // 8)), replace=False))
        return np.concatenate(idx)

    return make


def _supcon(emb: Any, labels: Any, temperature: float) -> Any:
    """Supervised contrastive loss (Khosla et al. 2020) over the batch's named crops: each crop against every
    other, its own player's crops as positives."""
    import torch
    import torch.nn.functional as F  # noqa: N812

    named = labels >= 0
    e = F.normalize(emb[named], dim=1)
    y = labels[named]
    n = len(y)
    if n < 2:
        return emb.new_zeros(())
    sim = e @ e.T / temperature
    eye = torch.eye(n, dtype=torch.bool, device=e.device)
    sim = sim.masked_fill(eye, float("-inf"))
    log_p = sim - torch.logsumexp(sim, dim=1, keepdim=True)
    pos = (y[:, None] == y[None, :]) & ~eye
    has = pos.any(1)
    if not bool(has.any()):
        return emb.new_zeros(())
    return -(log_p.masked_fill(~pos, 0).sum(1)[has] / pos.sum(1)[has]).mean()


def _centroid(emb: Any, labels: Any) -> Any:
    """Each named crop's Euclidean distance (unit looks) to the mean of its player's other crops in the batch:
    the app matches a track to a player's mean look, so training pulls crops toward that mean."""
    import torch
    import torch.nn.functional as F  # noqa: N812

    named = labels >= 0
    e = F.normalize(emb[named], dim=1)
    y = labels[named]
    if len(y) < 2:
        return emb.new_zeros(())
    same = (y[:, None] == y[None, :]).float()
    same.fill_diagonal_(0)
    count = same.sum(1)
    ok = count > 0
    if not bool(ok.any()):
        return emb.new_zeros(())
    centre = F.normalize((same @ e)[ok] / count[ok, None], dim=1)
    return torch.linalg.vector_norm(e[ok] - centre, dim=1).mean()


def _batch_hard(emb: Any, labels: Any, margin: float) -> Any:
    """For each named crop, its furthest same-player crop against its closest other player in the batch."""
    import torch
    import torch.nn.functional as F  # noqa: N812

    named = labels >= 0
    if int(named.sum()) < 2:
        return emb.new_zeros(())
    e = F.normalize(emb[named], dim=1)
    y = labels[named]
    d = torch.cdist(e, e)
    same = y[:, None] == y[None, :]
    eye = torch.eye(len(y), dtype=torch.bool, device=e.device)
    pos = (d * (same & ~eye)).max(1).values
    neg = d.masked_fill(same, float("inf")).min(1).values
    ok = (same & ~eye).any(1) & torch.isfinite(neg)
    if not bool(ok.any()):
        return emb.new_zeros(())
    return F.relu(pos[ok] - neg[ok] + margin).mean()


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


def _augment(x: Any, rng: np.random.Generator, occlude: bool = False) -> Any:
    """Mirror, light and contrast, and sometimes the blur of a farther player. With `occlude` (recipe v2)
    also the tracker's jittery boxes (a crop shifted and scaled a little) and a player partly hidden (a patch
    blanked out), as in crossings."""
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
    if occlude:
        scale = torch.empty(n).uniform_(0.9, 1.1)
        theta = torch.zeros(n, 2, 3)
        theta[:, 0, 0] = scale
        theta[:, 1, 1] = scale
        theta[:, :, 2] = torch.empty(n, 2).uniform_(-0.08, 0.08)
        grid = F.affine_grid(theta, list(x.shape), align_corners=False)
        x = F.grid_sample(x, grid, mode="bilinear", padding_mode="border", align_corners=False)
        for k in np.flatnonzero(rng.random(n) < 0.5):
            area = rng.uniform(0.05, 0.25) * CROP_H * CROP_W
            aspect = rng.uniform(0.5, 2.0)
            h = min(CROP_H, max(4, round((area * aspect) ** 0.5)))
            w = min(CROP_W, max(4, round((area / aspect) ** 0.5)))
            top, left = int(rng.integers(0, CROP_H - h + 1)), int(rng.integers(0, CROP_W - w + 1))
            x[k, :, top : top + h, left : left + w] = float(rng.normal(0, 1))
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
        # Every weight comes from the model file; models from before clip-l carry no backbone: ViT-B/16.
        backbone = doc.get("backbone", "clip")
        net = _pretrained_net(1, backbone if backbone in PRETRAINED else "clip", pretrained=False)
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
    # Its own link numbers, fitted on a held-out film when it was trained (`gate`), or None.
    embed.links = doc.get("links")  # type: ignore[attr-defined]
    # How it weighs a track's crops into its look (`fit_pool`), or None for the plain mean.
    embed.pool = doc.get("pool")  # type: ignore[attr-defined]

    digest = hashlib.sha256(model_path.read_bytes()).hexdigest()[:12]
    return embed, digest


# ---- scoring a model on a film it never trained on ----


#: Fewest crops for a named track's look in `evaluate`, and for each half of it in the same-player pairs.
EVAL_MIN_SAMPLES = 3


def _clean_mean(got: list[tuple[float, np.ndarray, float]], pool: dict[str, Any] | None = None) -> np.ndarray:
    """The unit look of a track from its crops' looks, as `embed` writes it: their mean (all its crops:
    leaving out the ones showing two people did not help on 10-21, see tracker README "Retraining"), or
    weighed by the model's learned `pool`."""
    return pooled(np.stack([v for _, v, _ in got]), np.array([o for *_, o in got]), pool)


def pooled(vectors: np.ndarray, overlaps: np.ndarray, pool: dict[str, Any] | None) -> np.ndarray:
    """A track's crops' looks (rows) made one unit look: the plain mean, or with a model's learned `pool`
    (recipe part "attn", `fit_pool`) each crop weighed by softmax(w . look + c * overlap) over the track."""
    if not pool:
        return _unit(vectors.mean(0))
    score = vectors @ np.asarray(pool["w"], dtype=np.float64) + float(pool["overlap"]) * overlaps
    a = np.exp(score - score.max())
    return _unit((a / a.sum()) @ vectors)


#: Crops per track (evenly spaced) the pooling is learned from, and the steps it is learned in.
POOL_CROPS = 16
POOL_STEPS = 300


def pool_sets(names: Names, samples: Iterable[Sample]) -> list[tuple[str, np.ndarray, np.ndarray]]:
    """The tracks of one film named as one player all along, with up to POOL_CROPS of their crops and how much
    each is covered by another box: what `fit_pool` learns from."""
    who = _single_names(names)
    by: dict[int, list[Sample]] = defaultdict(list)
    for s in samples:
        if s.track_id in who:
            by[s.track_id].append(s)
    out = []
    for tid, got in by.items():
        if len(got) < EVAL_MIN_SAMPLES:
            continue
        pick = [got[i] for i in np.linspace(0, len(got) - 1, min(POOL_CROPS, len(got))).round().astype(int)]
        out.append(
            (who[tid], np.stack([x.image for x in pick]), np.array([x.overlap for x in pick], np.float32))
        )
    return out


def fit_pool(
    model_path: Path, sets: list[tuple[str, np.ndarray, np.ndarray]], seed: int = 0
) -> dict[str, Any]:
    """Learn how to weigh a track's crops into its look (attention pooling) on the training films' named
    tracks, with the trained network frozen, and save it in the model (`pool`). It starts from the plain mean
    (all weights 0) and learns to put each track nearer its own player than the others (cosine classifier
    over the players, as the network's own head)."""
    import torch
    import torch.nn.functional as F  # noqa: N812

    embedder, _ = load_embedder(model_path)
    players = sorted({p for p, _, _ in sets})
    if len(players) < 2:
        raise ValueError("attn: needs named tracks of two or more players")
    index = {p: i for i, p in enumerate(players)}
    n = max(len(im) for _, im, _ in sets)
    looks = np.zeros((len(sets), n, DIMS), np.float32)
    cover = np.zeros((len(sets), n), np.float32)
    mask = np.zeros((len(sets), n), bool)
    for k, (_, images, overlaps) in enumerate(sets):
        looks[k, : len(images)] = embedder(images)
        cover[k, : len(images)] = overlaps
        mask[k, : len(images)] = True
    torch.manual_seed(seed)
    e, o, m = torch.from_numpy(looks), torch.from_numpy(cover), torch.from_numpy(mask)
    y = torch.tensor([index[p] for p, _, _ in sets])
    w = torch.zeros(DIMS, requires_grad=True)
    c = torch.zeros(1, requires_grad=True)
    proto = torch.nn.Parameter(
        F.normalize(torch.stack([e[y == i][m[y == i]].mean(0) for i in range(len(players))]))
    )
    opt = torch.optim.Adam([{"params": [w, c], "lr": 0.05}, {"params": [proto], "lr": 0.01}])

    def loss_now() -> Any:
        score = (e @ w + c * o).masked_fill(~m, -1e9)
        track = F.normalize((score.softmax(1).unsqueeze(2) * e).sum(1))
        return F.cross_entropy(16 * track @ F.normalize(proto).T, y) + 1e-3 * (w @ w)

    first = float(loss_now())
    for _ in range(POOL_STEPS):
        opt.zero_grad()
        loss = loss_now()
        loss.backward()
        opt.step()
    pool = {"w": [round(float(v), 5) for v in w.detach()], "overlap": round(float(c.detach()), 5)}
    doc = torch.load(model_path, map_location="cpu", weights_only=True)
    doc["pool"] = pool
    torch.save(doc, model_path)
    return {"pool_tracks": len(sets), "pool_loss": [round(first, 4), round(float(loss_now()), 4)]}


def _log_distance(a: np.ndarray, b: np.ndarray) -> float:
    return math.log(max(float(np.linalg.norm(a - b)), 1e-3))


def fit_links(same: list[float], diff: list[float]) -> dict[str, Any]:
    """Normals over log distance for the same player and for two players on screen together, and where
    they cross (`end_look_max_distance`), as `pipeline.appearance.links` and the app's `lookSame` and
    `lookDiff` read them."""
    ms, ss = float(np.mean(same)), max(float(np.std(same)), 0.05)
    md, sd = float(np.mean(diff)), max(float(np.std(diff)), 0.05)

    def logpdf(x: float, m: float, s: float) -> float:
        return -math.log(s) - (x - m) ** 2 / (2 * s * s)

    cross = next((float(x) for x in np.linspace(ms, md, 2001) if logpdf(x, md, sd) >= logpdf(x, ms, ss)), md)
    return {
        "look_same": {"mean": round(ms, 3), "sd": round(ss, 3)},
        "look_diff": {"mean": round(md, 3), "sd": round(sd, 3)},
        "end_look_max_distance": round(math.exp(cross), 3),
        "same_pairs": len(same),
        "diff_pairs": len(diff),
    }


def evaluate(embedder: Embedder, result_dir: Path, video_path: Path, names_path: Path) -> dict[str, Any]:
    """How well `embedder` names the named tracks of one film, as the app uses looks, and its link numbers.

    Each named track from the second shot on is matched to the players named in earlier shots (the mean look
    of each one's tracks there), leaving out players busy on another track at the same time: `right_first` is
    the share whose nearest player is the right one, `right_at` the same over the surest 50, 75 and 90% (by
    the margin to the runner-up). The link numbers (`fit_links`) come from a track's first half against its
    second (same player) and named tracks on screen together (different players).
    """
    header = json.loads((result_dir / "header.json").read_text(encoding="utf-8"))
    _check_video(header, video_path)
    names = load_names(names_path, header)
    who = _single_names(names)
    samples = iter_samples(result_dir, header, video_path, lambda tid, t: tid in who)
    return score_samples(embedder, header, names, samples, name=result_dir.name)


def _single_names(names: Names) -> dict[int, str]:
    """Tracks named as one player all along."""
    who: dict[int, str] = {}
    for tid, labs in names.labels.items():
        players = {p for *_, p in labs}
        if len(players) == 1:
            who[tid] = players.pop()
    return who


def score_samples(
    embedder: Embedder,
    header: dict[str, Any],
    names: Names,
    samples: Iterable[Sample],
    name: str = "",
    use_pool: bool = True,
) -> dict[str, Any]:
    """`evaluate` on crops already cut from the film (`iter_samples`); `use_pool` False scores the plain mean
    of each track's crops even when the model learned a pooling."""
    pool = getattr(embedder, "pool", None) if use_pool else None
    who = _single_names(names)
    got: dict[int, list[tuple[float, np.ndarray, float]]] = defaultdict(list)
    pending: list[Sample] = []

    def flush() -> None:
        if pending:
            for s, v in zip(pending, embedder(np.stack([s.image for s in pending])), strict=True):
                got[s.track_id].append((s.t, np.asarray(v, dtype=np.float64), s.overlap))
            pending.clear()

    for s in samples:
        if s.track_id not in who:
            continue
        pending.append(s)
        if len(pending) >= 256:
            flush()
    flush()

    span = {t["track_id"]: (t["first_t"], t["last_t"]) for t in header["tracks"]}
    cuts = sorted(header.get("scene_cuts") or [])
    shot = {tid: sum(1 for c in cuts if c <= span[tid][0]) for tid in got}
    look = {tid: _clean_mean(g, pool) for tid, g in got.items() if len(g) >= EVAL_MIN_SAMPLES}

    same: list[float] = []
    for g in got.values():
        if len(g) >= 2 * EVAL_MIN_SAMPLES:
            half = len(g) // 2
            same.append(_log_distance(_clean_mean(g[:half], pool), _clean_mean(g[half:], pool)))
    diff: list[float] = []
    ids = sorted(look)
    for i, a in enumerate(ids):
        for b in ids[i + 1 :]:
            if who[a] != who[b] and span[a][0] <= span[b][1] and span[b][0] <= span[a][1]:
                diff.append(_log_distance(look[a], look[b]))

    rows: list[tuple[bool, float]] = []
    per_track: dict[int, bool] = {}
    for q in ids:
        if shot[q] < 1:
            continue
        gallery: dict[str, list[np.ndarray]] = defaultdict(list)
        for t in ids:
            if shot[t] < shot[q]:
                gallery[who[t]].append(look[t])
        if who[q] not in gallery:
            continue
        busy = {
            who[t]
            for t in ids
            if t != q and shot[t] == shot[q] and span[t][0] <= span[q][1] and span[q][0] <= span[t][1]
        }
        candidates = [p for p in gallery if p == who[q] or p not in busy]
        d = {p: float(np.linalg.norm(look[q] - _unit(np.mean(gallery[p], axis=0)))) for p in candidates}
        ranked = sorted(candidates, key=d.__getitem__)
        margin = d[ranked[1]] - d[ranked[0]] if len(ranked) > 1 else 9.0
        rows.append((ranked[0] == who[q], margin))
        per_track[q] = ranked[0] == who[q]
    rows.sort(key=lambda r: -r[1])

    def right(share: float) -> float:
        top = rows[: max(1, round(share * len(rows)))]
        return round(sum(r for r, _ in top) / len(top), 4) if top else 0.0

    if len(same) < 2 or len(diff) < 2:
        raise ValueError(f"{name}: too few named tracks to score a model on; name more of it")
    return {
        "film": header["video"].get("source_name") or name,
        "tracks": len(rows),
        "right_first": right(1.0),
        "per_track": per_track,
        "right_at": {"50": right(0.5), "75": right(0.75), "90": right(0.9)},
        "links": fit_links(same, diff),
    }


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


def approaches(
    frames: list[dict[str, Any]], near: float = APPROACH_NEAR
) -> list[tuple[int, int, float, float]]:
    """(track, other, start_t, end_t) for every stretch another box's centre came within `near` of the track's
    box heights (a crossing, a near miss or one box taking over from another), apart again after APART_SEC.
    Each pair comes twice, once from each side, since the box heights differ."""
    open_: dict[tuple[int, int], list[float]] = {}
    done: list[tuple[int, int, float, float]] = []
    for f in frames:
        dets = f["dets"]
        for d in dets:
            x, y, w, h = d["box"]
            if h <= 0:
                continue
            for o in dets:
                if o is d:
                    continue
                ox, oy, ow, oh = o["box"]
                # Boxes are fractions of a 16:9 frame: widths in units of the height.
                dist = math.hypot((ox + ow / 2 - x - w / 2) * 16 / 9, oy + oh / 2 - y - h / 2) / h
                if dist >= near:
                    continue
                key = (d["track_id"], o["track_id"])
                span = open_.get(key)
                if span and f["t"] - span[1] <= APART_SEC:
                    span[1] = f["t"]
                    continue
                if span:
                    done.append((*key, span[0], span[1]))
                open_[key] = [f["t"], f["t"]]
    done += [(*key, s[0], s[1]) for key, s in open_.items()]
    return sorted(done, key=lambda c: (c[2], c[0], c[1]))


def _drift(got: list[tuple[float, np.ndarray]]) -> float | None:
    """How far a track's look moves between its consecutive SWITCH_SEC stretches: the median, leaving out
    the largest step when there are three or more (a switch in the track would raise its own yardstick), or
    None if the track has fewer than two stretches with enough samples."""
    if not got:
        return None
    t0 = got[0][0]
    bins: dict[int, list[np.ndarray]] = defaultdict(list)
    for t, v in got:
        bins[int((t - t0) // SWITCH_SEC)].append(v)
    looks = [_unit(np.mean(bins[k], axis=0)) for k in sorted(bins) if len(bins[k]) >= SWITCH_MIN_SAMPLES]
    steps = sorted(float(np.linalg.norm(a - b)) for a, b in itertools.pairwise(looks))
    if len(steps) >= 3:
        steps = steps[:-1]
    return float(np.median(steps)) if steps else None


def switch_checks(
    frames: list[dict[str, Any]],
    samples: dict[int, list[tuple[float, np.ndarray]]],
    spans: dict[int, tuple[float, float]],
) -> list[dict[str, Any]]:
    """Close approaches after which a track looks like someone else: its look over SWITCH_SEC after against
    SWITCH_SEC before, as a multiple of how much its look usually drifts (`score`). One-sided, so it also
    finds a track that took over another player whose own track ends there, which `swap_checks` leaves out."""
    drift = {tid: _drift(got) for tid, got in samples.items()}
    known = [d for d in drift.values() if d]
    usual = float(np.median(known)) if known else None
    out: list[dict[str, Any]] = []
    seen: dict[int, float] = {}
    for track, other, start, end in approaches(frames):
        span = spans.get(track)
        if (
            span is None
            or span[0] > start - CHECK_MARGIN_SEC - SWITCH_SEC / 2
            or span[1] < end + CHECK_MARGIN_SEC + SWITCH_SEC / 2
        ):
            continue  # the track starts or ends there: nothing on one side to compare
        if seen.get(track, -1.0) >= start:
            continue  # already checked through this stretch with another box
        got = samples.get(track, [])
        before = [v for t, v in got if start - CHECK_MARGIN_SEC - SWITCH_SEC <= t <= start - CHECK_MARGIN_SEC]
        after = [v for t, v in got if end + CHECK_MARGIN_SEC <= t <= end + CHECK_MARGIN_SEC + SWITCH_SEC]
        base = drift.get(track) or usual
        if len(before) < SWITCH_MIN_SAMPLES or len(after) < SWITCH_MIN_SAMPLES or not base:
            continue
        change = float(np.linalg.norm(_unit(np.mean(before, axis=0)) - _unit(np.mean(after, axis=0))))
        seen[track] = end
        score = change / base
        if score >= SWITCH_KEEP:
            out.append(
                {
                    "track": track,
                    "other": other,
                    "start_t": round(start, 3),
                    "end_t": round(end, 3),
                    "change": round(change, 4),
                    "score": round(score, 3),
                }
            )
    return sorted(out, key=lambda c: -c["score"])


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
    covered: dict[int, list[float]] = defaultdict(list)
    pool = getattr(embedder, "pool", None)
    pending: list[Sample] = []

    def flush() -> None:
        if not pending:
            return
        vectors = embedder(np.stack([s.image for s in pending]))
        for s, v in zip(pending, vectors, strict=True):
            samples[s.track_id].append((s.t, np.asarray(v, dtype=np.float64)))
            covered[s.track_id].append(s.overlap)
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
        overlaps = np.array(covered[track["track_id"]])
        look: dict[str, Any] = {"vector": _rounded(pooled(vectors, overlaps, pool)), "samples": len(got)}
        t0, t1 = got[0][0], got[-1][0]
        if t1 - t0 <= 2 * EDGE_SEC + 1:
            track["appearance"] = look  # short: its start and end look like the whole of it
            continue
        times = np.array([t for t, _ in got])
        for key, pick in (("first", times <= t0 + EDGE_SEC), ("last", times >= t1 - EDGE_SEC)):
            if int(pick.sum()) >= EDGE_MIN_SAMPLES:
                look[key] = _rounded(pooled(vectors[pick], overlaps[pick], pool))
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
    links = getattr(embedder, "links", None)
    if links:
        params["links"] = links
    header["pipeline"]["appearance"] = params
    spans = {t["track_id"]: (t["first_t"], t["last_t"]) for t in header["tracks"]}
    header["swap_checks"] = swap_checks(frames, samples, spans)
    header["switch_checks"] = switch_checks(frames, samples, spans)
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
        "reid: %d crossings look swapped, %d close approaches look like a switch",
        len(header["swap_checks"]),
        len(header["switch_checks"]),
    )
    log.info(
        "reid looks: %d of %d tracks in %.1fs",
        sum(1 for t in header["tracks"] if t["appearance"]),
        len(header["tracks"]),
        time.monotonic() - started,
    )
    written: dict[str, Any] = json.loads((out_dir / "header.json").read_text(encoding="utf-8"))
    return written
