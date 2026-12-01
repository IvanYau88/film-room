"""Venue matching: anchor a few frames of a film, then propose anchors for its other flights.

Within one night the field keeps its look: the same paint, cones, bags and wear in the grass. (Across nights
it does not at our night venue: see the tracker README, "Venue matching".) A venue is one anchored frame
(the app's field anchor: the frame-to-field homography) and that frame's picture. For each shot of a film,
frames are matched to the venue's picture by SIFT features on the ground (only the venue's field area, so
lights, fences and trees, which are off the field's plane, do not bend the fit), a homography is fitted with
RANSAC, and chained onto the venue's mapping. The result is a proposed anchor per shot that the coach
accepts or rejects in the app.

Two checks keep a wrong match out: enough ground features agree (`MIN_INLIERS`), and the frame, warped onto
the venue's picture, lines up with it (`alignment`: correlation of the bright thin structures, the paint,
inside the field area). Proposals are never used until the coach accepts them.

- `save_venue`: the app's venue export (an anchor) plus the video it was made on -> a venue file.
- `match_film`: a result, its video and one or more venue files -> proposed anchors (JSON for the app).
"""

from __future__ import annotations

import base64
import json
import logging
from bisect import bisect_right
from collections.abc import Callable
from pathlib import Path
from typing import Any

import cv2
import numpy as np

from film_room_tracker import output, video

log = logging.getLogger(__name__)

KIND = "film-room-venue"
PROPOSALS_KIND = "film-room-venue-proposals"
VERSION = 1
#: Pictures are matched at this longest side, pixels.
WORK_SIDE = 960
#: Ground around the field kept for matching, metres: the runoff's paint and wear help too.
FIELD_MARGIN_M = 8.0
#: Frames tried per shot: one every SAMPLE_EVERY_SEC, at most MAX_TRIES per stretch.
SAMPLE_EVERY_SEC = 3.0
MAX_TRIES = 20
#: A long shot gets a proposal per stretch this long: the app carries an anchor up to 90 s either way.
STRETCH_SEC = 150.0
#: Lowe's ratio test, and the RANSAC reprojection limit at WORK_SIDE.
RATIO = 0.8
RANSAC_PX = 4.0
MIN_INLIERS = 40
#: Correlation of the paint between the warped frame and the venue picture, inside the field area.
MIN_ALIGNMENT = 0.3
#: Field area of the venue picture the frame must overlap after warping.
MIN_OVERLAP = 0.15
#: Stop looking in a stretch once a match is this good.
GOOD_INLIERS = 150
GOOD_ALIGNMENT = 0.55


# ---- pictures ----


def _gray(rgb: np.ndarray) -> tuple[np.ndarray, float]:
    """Greyscale at WORK_SIDE, local contrast equalized (the field is dim at night), and the scale used."""
    f = min(1.0, WORK_SIDE / max(rgb.shape[:2]))
    g = cv2.cvtColor(rgb, cv2.COLOR_RGB2GRAY)
    if f < 1.0:
        g = cv2.resize(g, None, fx=f, fy=f, interpolation=cv2.INTER_AREA)
    return cv2.createCLAHE(clipLimit=3.0, tileGridSize=(8, 8)).apply(g), f


def _paint(gray: np.ndarray) -> np.ndarray:
    """Thin bright structures (lines, cones) as floats: a white top-hat."""
    kernel = cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (15, 15))
    return cv2.morphologyEx(gray, cv2.MORPH_TOPHAT, kernel).astype(np.float32)


def _norm_to_px(w: int, h: int) -> np.ndarray:
    return np.diag([float(w), float(h), 1.0])


def field_mask(h_norm_to_field: np.ndarray, w: int, h: int, length: float, width: float) -> np.ndarray:
    """Pixels (of a w x h picture) that land on the field plus FIELD_MARGIN_M, in front of the camera."""
    ys, xs = np.mgrid[0:h, 0:w].astype(np.float64)
    pts = np.stack([(xs + 0.5) / w, (ys + 0.5) / h, np.ones_like(xs)], axis=-1) @ h_norm_to_field.T
    wz = pts[..., 2]
    # A homography's sign is arbitrary: in front is the side the picture's centre is on.
    centre = h_norm_to_field @ np.array([0.5, 0.5, 1.0])
    front = np.sign(wz) == np.sign(centre[2])
    with np.errstate(divide="ignore", invalid="ignore"):
        fx = pts[..., 0] / wz
        fy = pts[..., 1] / wz
    m = FIELD_MARGIN_M
    inside = front & (fx >= -m) & (fx <= length + m) & (fy >= -m) & (fy <= width + m)
    return inside.astype(np.uint8) * 255


# ---- the venue ----


class Venue:
    """A venue file loaded for matching: its picture, field area and features."""

    def __init__(self, doc: dict[str, Any]) -> None:
        if doc.get("kind") != KIND or doc.get("version") != VERSION:
            raise ValueError("not a Film Room venue file (make one with `tracker venue-save`)")
        self.doc = doc
        self.name: str = doc["name"]
        rgb = cv2.cvtColor(
            cv2.imdecode(np.frombuffer(base64.b64decode(doc["image"]), np.uint8), cv2.IMREAD_COLOR),
            cv2.COLOR_BGR2RGB,
        )
        self.gray, _ = _gray(rgb)
        self.h, self.w = self.gray.shape
        self.to_field = np.asarray(doc["homography"], dtype=np.float64).reshape(3, 3)
        self.mask = field_mask(self.to_field, self.w, self.h, doc["length"], doc["width"])
        self.paint = _paint(self.gray)
        self.sift = cv2.SIFT_create(nfeatures=4000)
        self.kp, self.desc = self.sift.detectAndCompute(self.gray, self.mask)
        if self.desc is None or len(self.kp) < MIN_INLIERS:
            raise ValueError(f"venue {self.name}: too few features on the field to match against")


def save_venue(anchor: dict[str, Any], video_path: Path, name: str | None = None) -> dict[str, Any]:
    """A venue file from the app's venue export of an anchor and the video it was anchored on."""
    if anchor.get("kind") != "film-room-anchor":
        raise ValueError("not an anchor export from the app's Field panel (Save as venue)")
    sha = anchor.get("videoSha256")
    if sha and video.sha256_file(video_path) != sha:
        raise ValueError(f"{video_path.name} is not the video this anchor was made on (SHA-256 differs)")
    rgb = _frame_at(video_path, float(anchor["t"]))
    if rgb is None:
        raise ValueError(f"no frame at {anchor['t']:.2f} s in {video_path.name}")
    doc = venue_doc(rgb, anchor, name or anchor.get("name") or video_path.stem)
    doc["source"] = {"video_sha256": sha, "t": float(anchor["t"])}
    Venue(doc)  # refuse a venue that could never match
    return doc


def venue_doc(rgb: np.ndarray, anchor: dict[str, Any], name: str) -> dict[str, Any]:
    """A venue from a frame and its anchor (field, size, length, width, homography)."""
    f = min(1.0, WORK_SIDE / max(rgb.shape[:2]))
    small = cv2.resize(rgb, None, fx=f, fy=f, interpolation=cv2.INTER_AREA) if f < 1 else rgb
    ok, jpeg = cv2.imencode(".jpg", cv2.cvtColor(small, cv2.COLOR_RGB2BGR), [cv2.IMWRITE_JPEG_QUALITY, 92])
    if not ok:
        raise ValueError("could not encode the venue picture")
    return {
        "kind": KIND,
        "version": VERSION,
        "name": name,
        "field": anchor["field"],
        "size": anchor.get("size"),
        "length": float(anchor["length"]),
        "width": float(anchor["width"]),
        "homography": [float(v) for v in anchor["homography"]],
        "image": base64.b64encode(jpeg.tobytes()).decode("ascii"),
        "source": {"t": float(anchor["t"])},
    }


def venues_from_anchors(video_path: Path, anchors: list[dict[str, Any]]) -> list[Venue]:
    """Venues from the coach's anchors on this very video (times on its clock); unusable ones are skipped."""
    out: list[Venue] = []
    for a in anchors:
        rgb = _frame_at(video_path, float(a["t"]))
        if rgb is None:
            log.warning("no frame at %.2f s for anchor %s", a["t"], a.get("id"))
            continue
        try:
            out.append(Venue(venue_doc(rgb, a, f"anchor at {a['t']:.0f} s")))
        except ValueError as e:
            log.warning("anchor %s skipped: %s", a.get("id"), e)
    return out


def _frame_at(video_path: Path, t: float) -> np.ndarray | None:
    best: tuple[float, np.ndarray] | None = None
    for _, ft, rgb in video.iter_windows(video_path, [(max(0.0, t - 0.1), t + 0.1)]):
        if best is None or abs(ft - t) < abs(best[0] - t):
            best = (ft, rgb)
    return None if best is None else best[1]


# ---- matching ----


def match_frame(venue: Venue, rgb: np.ndarray) -> dict[str, Any] | None:
    """The frame's normalized frame-to-field homography through the venue, with its checks, or None."""
    gray, _ = _gray(rgb)
    fh, fw = gray.shape
    kp, desc = venue.sift.detectAndCompute(gray, None)
    if desc is None or len(kp) < MIN_INLIERS:
        return None
    pairs = cv2.BFMatcher(cv2.NORM_L2).knnMatch(desc, venue.desc, k=2)
    good = [m for m, *rest in pairs if rest and m.distance < RATIO * rest[0].distance]
    if len(good) < MIN_INLIERS:
        return None
    src = np.float32([kp[m.queryIdx].pt for m in good])
    dst = np.float32([venue.kp[m.trainIdx].pt for m in good])
    g, inl = cv2.findHomography(src, dst, cv2.USAC_MAGSAC, RANSAC_PX, maxIters=5000, confidence=0.999)
    if g is None or inl is None or int(inl.sum()) < MIN_INLIERS:
        return None
    inliers = int(inl.sum())
    # The frame warped onto the venue picture: does the paint line up inside the field area?
    warped = cv2.warpPerspective(_paint(gray), g, (venue.w, venue.h))
    covered = cv2.warpPerspective(np.full((fh, fw), 255, np.uint8), g, (venue.w, venue.h))
    area = (venue.mask > 0) & (covered > 0)
    overlap = float(area.sum()) / max(1, int((venue.mask > 0).sum()))
    if overlap < MIN_OVERLAP:
        return None
    a = warped[area] - warped[area].mean()
    b = venue.paint[area] - venue.paint[area].mean()
    denom = float(np.sqrt((a * a).sum() * (b * b).sum()))
    alignment = float((a * b).sum() / denom) if denom > 0 else 0.0
    # frame normalized -> frame px -> venue px -> venue normalized -> field
    h = venue.to_field @ np.linalg.inv(_norm_to_px(venue.w, venue.h)) @ g @ _norm_to_px(fw, fh)
    if abs(h[2, 2]) < 1e-12:
        return None
    h = h / h[2, 2]
    return {
        "homography": [round(float(v), 9) for v in h.ravel()],
        "inliers": inliers,
        "alignment": round(alignment, 3),
        "overlap": round(overlap, 3),
    }


def _stretches(times: list[float], cuts: list[float]) -> list[list[float]]:
    """Processed frame times split at scene cuts, and long shots into STRETCH_SEC pieces."""
    out: dict[tuple[int, int], list[float]] = {}
    for t in times:
        shot = bisect_right(cuts, t)
        start = cuts[shot - 1] if shot > 0 else (times[0] if times else 0.0)
        out.setdefault((shot, int((t - start) // STRETCH_SEC)), []).append(t)
    return [ts for _, ts in sorted(out.items())]


def _tries(ts: list[float]) -> list[float]:
    """Frames to try in a stretch: one every SAMPLE_EVERY_SEC, at most MAX_TRIES, spread over it."""
    picks: list[float] = []
    for t in ts:
        if not picks or t - picks[-1] >= SAMPLE_EVERY_SEC:
            picks.append(t)
    if len(picks) > MAX_TRIES:
        idx = np.linspace(0, len(picks) - 1, MAX_TRIES).round().astype(int)
        picks = [picks[i] for i in idx]
    return picks


def match_film(
    result_dir: Path,
    video_path: Path,
    venues: list[Venue],
    on_progress: Callable[[int, int], None] = lambda done, total: None,
) -> dict[str, Any]:
    """Proposed anchors for a tracked film: the best venue match in each stretch of each shot."""
    header = json.loads((result_dir / "header.json").read_text(encoding="utf-8"))
    frames, _ = output.read_chunks(result_dir, header)
    times = sorted(f["t"] for f in frames)
    out = match_times(video_path, venues, times, sorted(header.get("scene_cuts", [])), on_progress)
    out["video_sha256"] = header["video"]["sha256"]
    return out


def match_span(
    video_path: Path,
    venues: list[Venue],
    start: float,
    end: float,
    cuts: list[float],
    on_progress: Callable[[int, int], None] = lambda done, total: None,
) -> dict[str, Any]:
    """The same for a stretch of a video with no result at hand (the tracking helper's Fill in this film)."""
    times = [float(t) for t in np.arange(start, end, 1.0)]
    return match_times(video_path, venues, times, sorted(cuts), on_progress)


def match_times(
    video_path: Path,
    venues: list[Venue],
    times: list[float],
    cuts: list[float],
    on_progress: Callable[[int, int], None] = lambda done, total: None,
) -> dict[str, Any]:
    """Try frames near `times`, stretch by stretch, and keep each stretch's best match."""
    stretches = _stretches(times, cuts)
    proposals: list[dict[str, Any]] = []
    for k, ts in enumerate(stretches):
        best: dict[str, Any] | None = None
        tries = _tries(ts)
        # The first frame at or after each try (a processed frame's own time when the times are a result's).
        windows = [(t - 0.005, t + 0.05) for t in tries]
        seen: set[int] = set()
        for n, ft, rgb in video.iter_windows(video_path, windows):
            if n in seen:
                continue
            seen.add(n)
            for v in venues:
                m = match_frame(v, rgb)
                if m is None or m["alignment"] < MIN_ALIGNMENT:
                    continue
                score = m["alignment"] * np.log1p(m["inliers"])
                if best is None or score > best["_score"]:
                    best = {"t": round(ft, 3), "venue": v.name, **_field_of(v), **m, "_score": score}
            if best and best["inliers"] >= GOOD_INLIERS and best["alignment"] >= GOOD_ALIGNMENT:
                break
        if best:
            best.pop("_score")
            proposals.append(best)
        on_progress(k + 1, len(stretches))
    log.info("%d of %d stretches matched a venue", len(proposals), len(stretches))
    return {"kind": PROPOSALS_KIND, "version": VERSION, "stretches": len(stretches), "proposals": proposals}


def _field_of(v: Venue) -> dict[str, Any]:
    return {"field": v.doc["field"], "size": v.doc.get("size")}
