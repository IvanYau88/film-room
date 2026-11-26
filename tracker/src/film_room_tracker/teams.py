"""Team estimate per track from shirt colour: median torso colour in CIELAB, clustered into two groups.

Always an estimate: coloured stadium lights shift shirt colours and cream, white and light grey sit
close together. Group "A" is the lighter shirt colour, "B" the darker; the coach maps them to teams.
"""

from __future__ import annotations

from dataclasses import dataclass

import cv2
import numpy as np

from film_room_tracker.postprocess import RawTrack

METHOD = "torso-lab-kmeans"
VERSION = 1
K = 2
# Below this separation the track is reported as "unknown" rather than forced into a group.
MIN_CONFIDENCE = 0.15
MIN_TORSO_PX = 2


def torso_lab(rgb: np.ndarray, box: np.ndarray) -> np.ndarray | None:
    """Median CIELAB colour of the torso: the middle of the box, below the head, above the legs."""
    x1, y1, x2, y2 = (float(v) for v in box)
    w, h = x2 - x1, y2 - y1
    tx1, tx2 = round(x1 + 0.3 * w), round(x1 + 0.7 * w)
    ty1, ty2 = round(y1 + 0.2 * h), round(y1 + 0.45 * h)
    frame_h, frame_w = rgb.shape[:2]
    tx1, tx2 = max(0, tx1), min(frame_w, tx2)
    ty1, ty2 = max(0, ty1), min(frame_h, ty2)
    if tx2 - tx1 < MIN_TORSO_PX or ty2 - ty1 < MIN_TORSO_PX:
        return None
    crop = rgb[ty1:ty2, tx1:tx2].astype(np.float32) / 255.0
    lab = cv2.cvtColor(crop, cv2.COLOR_RGB2Lab).reshape(-1, 3)
    return np.median(lab, axis=0)


def lab_to_rgb(lab: np.ndarray) -> list[int]:
    px = np.asarray(lab, dtype=np.float32).reshape(1, 1, 3)
    rgb = cv2.cvtColor(px, cv2.COLOR_Lab2RGB).reshape(3)
    return [round(float(c) * 255) for c in np.clip(rgb, 0, 1)]


@dataclass(frozen=True)
class TeamEstimate:
    label: str  # "A", "B" or "unknown"
    color_rgb: list[int]
    confidence: float

    def as_dict(self) -> dict[str, object]:
        return {
            "label": self.label,
            "color_rgb": self.color_rgb,
            "confidence": self.confidence,
            "estimate": True,
        }


def _kmeans2(x: np.ndarray, w: np.ndarray, iters: int = 50) -> np.ndarray:
    """Weighted 2-means with a deterministic start: the lightest and darkest points."""
    centers = np.stack([x[np.argmax(x[:, 0])], x[np.argmin(x[:, 0])]])
    for _ in range(iters):
        d = np.linalg.norm(x[:, None, :] - centers[None, :, :], axis=2)
        assign = d.argmin(axis=1)
        new = centers.copy()
        for k in range(K):
            mask = assign == k
            if mask.any():
                new[k] = np.average(x[mask], axis=0, weights=w[mask])
        if np.allclose(new, centers):
            break
        centers = new
    return centers


def estimate_teams(
    tracks: list[RawTrack], min_samples: int, centers_from: list[RawTrack] | None = None
) -> dict[int, TeamEstimate]:
    """Team estimate for every track with enough torso samples; other tracks get none.

    The two shirt groups are found among `centers_from` (default: all `tracks`), so tracks that are not on
    the field can be given a group without pulling the groups towards bench clothes.
    """
    eligible = [tr for tr in tracks if len(tr.colors) >= min_samples]
    fit = eligible if centers_from is None else [tr for tr in centers_from if len(tr.colors) >= min_samples]
    if len(fit) < K:
        return {}
    medians = np.stack([np.median(np.stack(tr.colors), axis=0) for tr in eligible])
    fit_medians = np.stack([np.median(np.stack(tr.colors), axis=0) for tr in fit])
    weights = np.sqrt([len(tr.colors) for tr in fit])
    centers = _kmeans2(fit_medians, weights)
    if np.linalg.norm(centers[0] - centers[1]) < 1e-6:
        return {}
    lighter = int(np.argmax(centers[:, 0]))
    labels = {lighter: "A", 1 - lighter: "B"}
    out: dict[int, TeamEstimate] = {}
    for tr, lab in zip(eligible, medians, strict=True):
        d = np.linalg.norm(centers - lab, axis=1)
        own = int(d.argmin())
        conf = float((d[1 - own] - d[own]) / max(d[1 - own] + d[own], 1e-6))
        label = labels[own] if conf >= MIN_CONFIDENCE else "unknown"
        out[tr.track_id] = TeamEstimate(label=label, color_rgb=lab_to_rgb(lab), confidence=round(conf, 3))
    return out


# How much closer (Euclidean, in the appearance space) a track's look must be to one team's mean look than
# to the other's before a track without a shirt-colour team is given that team. On the 10-26 and 11-9
# practices, tracks above this margin matched their shirt-colour team 36 times out of 37 (leave-one-out).
LOOKS_MARGIN = 1.0


def fill_from_looks(tracks: list[RawTrack], estimates: dict[int, TeamEstimate]) -> int:
    """Give a team to tracks the shirt colours left without one ("unknown", or too few torso samples) when
    their look is clearly nearer one team's. The filled estimate gets MIN_CONFIDENCE, the weakest a named
    team can have, and the team's colour. Returns how many tracks were filled."""
    looks = {tr.track_id: tr.looks.vector() for tr in tracks}
    groups: dict[str, list[np.ndarray]] = {"A": [], "B": []}
    colors: dict[str, list[list[int]]] = {"A": [], "B": []}
    for tr in tracks:
        est = estimates.get(tr.track_id)
        look = looks[tr.track_id]
        if est is None or est.label not in groups or look is None or tr.off_field is not None:
            continue
        groups[est.label].append(look)
        colors[est.label].append(est.color_rgb)
    if not groups["A"] or not groups["B"]:
        return 0
    means = {lab: np.mean(np.stack(v), axis=0) for lab, v in groups.items()}
    filled = 0
    for tr in tracks:
        est = estimates.get(tr.track_id)
        look = looks[tr.track_id]
        if (est is not None and est.label != "unknown") or look is None:
            continue
        d = {lab: float(np.linalg.norm(look - m)) for lab, m in means.items()}
        own = min(d, key=lambda k: d[k])
        other = "B" if own == "A" else "A"
        if d[other] - d[own] < LOOKS_MARGIN:
            continue
        color = (
            est.color_rgb
            if est is not None
            else [int(np.median([c[i] for c in colors[own]])) for i in range(3)]
        )
        estimates[tr.track_id] = TeamEstimate(label=own, color_rgb=color, confidence=MIN_CONFIDENCE)
        filled += 1
    return filled
