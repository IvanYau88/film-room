"""How each track looks: a short appearance vector per track, so the app can tell a player again after a
cut, a pile-up or a long time off screen, plus a small picture strip for the coach to check by eye.

Players are 25 to 75 px tall on the drone footage, too small for a person re-identification network to
see faces or numbers; what tells them apart is what they wear (shirt, shorts, socks), their build and
their height. Each sample reads, from one box, the colour (CIELAB) of six bands from head to feet:
the median, the dark and light ends of the lightness, and how much of the band is not grass. The grass
colour is taken from the box's own left and right edges below the waist, so the field's lighting does
not count as clothing. The box's height relative to the other people in the frame and its width over
height are added.

Those 38 numbers are projected onto the 16 directions that best separate people (a linear discriminant,
`appearance_lda.json`, fitted on the 10-26 practice: the same track over time against the other tracks
on screen with it). A track's vector is the median of its samples' projections, so a few frames with
someone in front of the player do not move it. Two tracks of the same player are usually about 1.5 to 4
apart (Euclidean) and two different people 4 to 11 (tracker README, "Appearance").

The vector is an estimate and is only ever used as evidence for names the coach confirms.
"""

from __future__ import annotations

import base64
import json
from dataclasses import dataclass
from functools import cache
from pathlib import Path

import cv2
import numpy as np

METHOD = "region-lab-lda"
VERSION = 1
# Bands of the box, as fractions of its height from the top.
BANDS = ((0.0, 0.16), (0.17, 0.33), (0.33, 0.49), (0.50, 0.66), (0.68, 0.86), (0.86, 1.0))
# Columns read inside the box (the middle; the sides are mostly grass).
COLUMNS = (0.2, 0.8)
# A pixel this far (Lab) from the grass colour counts as the player.
GRASS_TOL = 12.0
RAW_DIMS = len(BANDS) * 6 + 2
# Boxes shorter than this (source pixels) are mostly blur and are not sampled.
MIN_BOX_PX = 14.0
# A track is sampled at most this often.
SAMPLE_EVERY_SEC = 0.5
# Fewer samples than this and the track gets no vector.
MIN_SAMPLES = 3
# How a track looks at its start and at its end: the samples of its first and last few seconds, at least
# EDGE_MIN_SAMPLES of them. The tracker sometimes swaps two players inside a track; the end then shows
# whoever it swapped to, and the app does not carry a name across a break from an end that is someone else.
EDGE_SEC = 3.0
EDGE_MIN_SAMPLES = 2
# A frame needs at least this many people for a box's relative height to mean anything.
MIN_PEOPLE_FOR_HEIGHT = 4

# Thumbnails: crops kept per track at most this often, at most this many (thinned evenly as it grows).
THUMB_EVERY_SEC = 2.0
THUMB_KEEP = 16
THUMB_PICTURES = 3
THUMB_H = 64
THUMB_MARGIN = 0.15  # of the box width, each side
THUMB_QUALITY = 80

LDA_PATH = Path(__file__).resolve().parent / "appearance_lda.json"


@dataclass(frozen=True)
class Lda:
    mean: np.ndarray  # (RAW_DIMS,)
    scale: np.ndarray  # (RAW_DIMS,)
    project: np.ndarray  # (RAW_DIMS, dims)

    @property
    def dims(self) -> int:
        return int(self.project.shape[1])


@cache
def lda() -> Lda:
    doc = json.loads(LDA_PATH.read_text(encoding="utf-8"))
    out = Lda(
        mean=np.asarray(doc["mean"], dtype=np.float64),
        scale=np.asarray(doc["scale"], dtype=np.float64),
        project=np.asarray(doc["project"], dtype=np.float64),
    )
    if out.mean.shape != (RAW_DIMS,) or out.project.shape[0] != RAW_DIMS:
        raise ValueError(f"{LDA_PATH.name} does not match {RAW_DIMS} raw features")
    return out


def raw_features(rgb: np.ndarray, box: np.ndarray, rel_height: float | None) -> np.ndarray | None:
    """The 38 raw numbers of one box (xyxy, source pixels) in an RGB frame, or None when it is too small."""
    x1, y1, x2, y2 = (float(v) for v in box)
    frame_h, frame_w = rgb.shape[:2]
    ix1, iy1 = max(0, round(x1)), max(0, round(y1))
    ix2, iy2 = min(frame_w, round(x2)), min(frame_h, round(y2))
    h, w = iy2 - iy1, ix2 - ix1
    if h < MIN_BOX_PX or w < 3:
        return None
    lab = cv2.cvtColor(rgb[iy1:iy2, ix1:ix2].astype(np.float32) / 255.0, cv2.COLOR_RGB2Lab)
    edge = max(1, w // 7)
    lower = lab[h // 2 :]
    border = np.concatenate([lower[:, :edge].reshape(-1, 3), lower[:, -edge:].reshape(-1, 3)])
    grass = np.median(border, axis=0)
    player = np.linalg.norm(lab - grass, axis=2) > GRASS_TOL
    cx1, cx2 = int(COLUMNS[0] * w), max(int(COLUMNS[0] * w) + 1, int(COLUMNS[1] * w))
    out = np.empty(RAW_DIMS, dtype=np.float64)
    for k, (lo, hi) in enumerate(BANDS):
        by1 = int(lo * h)
        by2 = max(by1 + 1, int(hi * h))
        px = lab[by1:by2, cx1:cx2].reshape(-1, 3)
        mask = player[by1:by2, cx1:cx2].reshape(-1)
        sel = px[mask] if mask.sum() >= 3 else px
        med = np.median(sel, axis=0)
        lo_l, hi_l = np.percentile(sel[:, 0], (20, 80))
        out[k * 6 : k * 6 + 6] = (med[0], med[1], med[2], lo_l, hi_l, mask.mean())
    out[-2] = np.nan if rel_height is None or rel_height <= 0 else np.log(rel_height)
    out[-1] = np.log(w / h)
    return out


def project(raw: np.ndarray) -> np.ndarray:
    """A sample's raw numbers on the discriminant directions; a missing number counts as average."""
    m = lda()
    filled = np.where(np.isnan(raw), m.mean, raw)
    return ((filled - m.mean) / m.scale) @ m.project


def relative_heights(xyxy: np.ndarray) -> np.ndarray | None:
    """Each box's height over the median height of the frame's boxes, or None with too few people."""
    if len(xyxy) < MIN_PEOPLE_FOR_HEIGHT:
        return None
    heights = xyxy[:, 3] - xyxy[:, 1]
    med = float(np.median(heights))
    return heights / med if med > 0 else None


@dataclass
class Looks:
    """What the tracker keeps about one track's appearance while it runs."""

    times: list[float]
    vectors: list[np.ndarray]  # projected samples
    crops: list[tuple[float, bytes]]  # (t, JPEG) for the thumbnail strip, in time order

    @classmethod
    def empty(cls) -> Looks:
        return cls([], [], [])

    def due(self, t: float) -> bool:
        return not self.times or t - self.times[-1] >= SAMPLE_EVERY_SEC - 1e-6

    def add(self, t: float, rgb: np.ndarray, box: np.ndarray, rel_height: float | None) -> None:
        raw = raw_features(rgb, box, rel_height)
        if raw is None:
            return
        self.times.append(t)
        self.vectors.append(project(raw))
        if not self.crops or t - self.crops[-1][0] >= THUMB_EVERY_SEC - 1e-6:
            jpeg = _crop_jpeg(rgb, box)
            if jpeg is not None:
                self.crops.append((t, jpeg))
                if len(self.crops) > THUMB_KEEP:
                    self.crops = self.crops[::2]

    def extend(self, other: Looks) -> None:
        """Another track joined on the end of this one (stitching)."""
        self.times += other.times
        self.vectors += other.vectors
        self.crops = _thin(self.crops + other.crops)

    def vector(self) -> np.ndarray | None:
        if len(self.vectors) < MIN_SAMPLES:
            return None
        return np.median(np.stack(self.vectors), axis=0)

    def edge(self, end: bool) -> np.ndarray | None:
        """How the track looks over its first (or last) EDGE_SEC seconds."""
        if not self.times:
            return None
        if end:
            picked = [
                v for t, v in zip(self.times, self.vectors, strict=True) if t >= self.times[-1] - EDGE_SEC
            ]
        else:
            picked = [
                v for t, v in zip(self.times, self.vectors, strict=True) if t <= self.times[0] + EDGE_SEC
            ]
        if len(picked) < EDGE_MIN_SAMPLES:
            return None
        return np.median(np.stack(picked), axis=0)

    def as_dict(self) -> dict[str, object] | None:
        v = self.vector()
        if v is None:
            return None
        out: dict[str, object] = {"vector": _rounded(v), "samples": len(self.vectors)}
        # On a track this short the start and end looks are mostly the whole look again; leaving them out
        # keeps a big game's header within one upload request (as `reid` does).
        if self.times and self.times[-1] - self.times[0] <= 2 * EDGE_SEC + 1:
            return out
        for key, end in (("first", False), ("last", True)):
            edge = self.edge(end)
            if edge is not None:
                out[key] = _rounded(edge)
        return out

    def thumbnail(self) -> bytes | None:
        """A strip of up to three pictures spread over the track, as a JPEG."""
        if not self.crops:
            return None
        picks = np.unique(np.linspace(0, len(self.crops) - 1, THUMB_PICTURES).round().astype(int))
        images = [cv2.imdecode(np.frombuffer(self.crops[k][1], np.uint8), cv2.IMREAD_COLOR) for k in picks]
        gap = np.zeros((THUMB_H, 2, 3), dtype=np.uint8)
        parts: list[np.ndarray] = []
        for img in images:
            if parts:
                parts.append(gap)
            parts.append(img)
        ok, buf = cv2.imencode(
            ".jpg", np.concatenate(parts, axis=1), [cv2.IMWRITE_JPEG_QUALITY, THUMB_QUALITY]
        )
        return buf.tobytes() if ok else None


def _rounded(v: np.ndarray) -> list[float]:
    # Two decimals: looks are compared by distances of about 1, and a game's header stays small.
    return [round(float(x), 2) for x in v]


def _thin(crops: list[tuple[float, bytes]]) -> list[tuple[float, bytes]]:
    while len(crops) > THUMB_KEEP:
        crops = crops[::2]
    return crops


def _crop_jpeg(rgb: np.ndarray, box: np.ndarray) -> bytes | None:
    """The box with a little room each side, THUMB_H tall, as a JPEG (BGR order, as OpenCV writes)."""
    x1, y1, x2, y2 = (float(v) for v in box)
    margin = THUMB_MARGIN * (x2 - x1)
    frame_h, frame_w = rgb.shape[:2]
    ix1, ix2 = max(0, round(x1 - margin)), min(frame_w, round(x2 + margin))
    iy1, iy2 = max(0, round(y1)), min(frame_h, round(y2))
    if ix2 - ix1 < 2 or iy2 - iy1 < 2:
        return None
    crop = rgb[iy1:iy2, ix1:ix2]
    width = max(1, round(crop.shape[1] * THUMB_H / crop.shape[0]))
    small = cv2.resize(
        crop, (width, THUMB_H), interpolation=cv2.INTER_CUBIC if crop.shape[0] < THUMB_H else cv2.INTER_AREA
    )
    ok, buf = cv2.imencode(".jpg", cv2.cvtColor(small, cv2.COLOR_RGB2BGR), [cv2.IMWRITE_JPEG_QUALITY, 90])
    return buf.tobytes() if ok else None


def header_params() -> dict[str, object]:
    """`pipeline.appearance` in the result header."""
    return {
        "method": METHOD,
        "version": VERSION,
        "dims": lda().dims,
        "min_box_h_px": MIN_BOX_PX,
        "sample_every_sec": SAMPLE_EVERY_SEC,
        "min_samples": MIN_SAMPLES,
    }


def thumb_entry(track_id: int, jpeg: bytes) -> dict[str, object]:
    return {"track_id": track_id, "jpeg": base64.b64encode(jpeg).decode("ascii")}
