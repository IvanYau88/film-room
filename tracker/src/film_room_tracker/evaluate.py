"""Evidence for choosing defaults when no hand-labelled ground truth exists.

None of these are accuracy metrics (HOTA, IDF1 and ID switches need ground-truth labels). They are
proxies that move the right way:
- Players do not appear or vanish in the middle of the field, so a track that starts or ends away
  from the frame edge is almost always a break or a swap. Fewer mid-field starts and ends is better.
- A run with steady, long tracks and a tracked count near the real number of people is better.
- Two detector settings that find the same boxes on the same frames are interchangeable.
"""

from __future__ import annotations

import statistics
from typing import Any

import numpy as np
from scipy.optimize import linear_sum_assignment

from film_room_tracker.tiling import iou_matrix

EDGE_MARGIN = 0.03  # normalized distance from the frame border that counts as "at the edge"


def _box_at_edge(box: list[float], margin: float = EDGE_MARGIN) -> bool:
    x, y, w, h = box
    return x <= margin or y <= margin or x + w >= 1 - margin or y + h >= 1 - margin


def track_quality(doc: dict[str, Any], window: tuple[float, float] | None = None) -> dict[str, Any]:
    """Proxy metrics for one tracking result. `window` limits to file times [start, end).

    Tracks tagged as off the field (`off_field`) are left out: the proxies are about the players.
    """
    off_field = {t["track_id"] for t in doc.get("tracks", []) if t.get("off_field")}
    frames = [
        {**f, "dets": [d for d in f["dets"] if d["track_id"] not in off_field]} if off_field else f
        for f in doc["frames"]
        if window is None or window[0] <= f["t"] < window[1]
    ]
    if not frames:
        return {"frames": 0}
    t0, t1 = frames[0]["t"], frames[-1]["t"]
    first: dict[int, tuple[float, list[float]]] = {}
    last: dict[int, tuple[float, list[float]]] = {}
    real_boxes = interp_boxes = 0
    counts = []
    for f in frames:
        counts.append(len(f["dets"]))
        for d in f["dets"]:
            tid = d["track_id"]
            first.setdefault(tid, (f["t"], d["box"]))
            last[tid] = (f["t"], d["box"])
            if d.get("interp"):
                interp_boxes += 1
            else:
                real_boxes += 1
    span_min = max((t1 - t0) / 60, 1e-9)
    lengths = [last[tid][0] - first[tid][0] for tid in first]
    # Starts and ends at the start or end of the window, or at a scene cut, are not breaks.
    cuts = doc.get("scene_cuts") or []

    def at_cut(t: float) -> bool:
        return any(abs(t - c) <= 0.5 for c in cuts)

    start_boxes = [
        box for t, box in first.values() if t > t0 + 0.5 and not at_cut(t) and not _box_at_edge(box)
    ]
    end_boxes = [box for t, box in last.values() if t < t1 - 0.5 and not at_cut(t) and not _box_at_edge(box)]
    mid_starts, mid_ends = len(start_boxes), len(end_boxes)
    # Breaks on boxes at least the profile's smallest expected player height are breaks on players
    # the coach cares about; smaller ones are mostly far-field people and the bench.
    profile = (doc.get("pipeline") or {}).get("footage_profile")
    player_breaks = None
    if profile:
        # Pixel sizes scale with frame height, so as a fraction of the frame this is resolution-free.
        min_h = profile["expected_player_px"][0] / profile["reference_height_px"]
        player_breaks = sum(1 for box in start_boxes + end_boxes if box[3] >= min_h)
    return {
        "frames": len(frames),
        "duration_sec": round(t1 - t0, 2),
        "tracks": len(first),
        "tracks_ge_5s": sum(1 for x in lengths if x >= 5),
        "median_track_sec": round(statistics.median(lengths), 2),
        "mean_tracked_per_frame": round(float(np.mean(counts)), 2),
        "p10_p90_tracked_per_frame": [int(np.percentile(counts, 10)), int(np.percentile(counts, 90))],
        "mid_field_starts": mid_starts,
        "mid_field_ends": mid_ends,
        "mid_field_starts_per_min": round(mid_starts / span_min, 2),
        "mid_field_ends_per_min": round(mid_ends / span_min, 2),
        "player_sized_breaks": player_breaks,
        "interpolated_share": round(interp_boxes / max(real_boxes + interp_boxes, 1), 3),
        "scene_cuts": len(cuts),
    }


def disc_quality(doc: dict[str, Any]) -> dict[str, Any] | None:
    """Disc flight counts for a result that looked for the disc; None when it did not."""
    disc = doc.get("disc")
    if not disc:
        return None
    flights = disc["flights"]
    lengths = [f["last_t"] - f["first_t"] for f in flights]
    points = [p for f in flights for p in f["points"]]
    return {
        "candidates": disc["candidates"],
        "flights": len(flights),
        "flight_sec_total": round(sum(lengths), 2),
        "median_flight_sec": round(statistics.median(lengths), 2) if lengths else None,
        "interpolated_share": round(sum(1 for p in points if p.get("interp")) / max(len(points), 1), 3),
        "with_thrower": sum(1 for f in flights if f["thrower_track_id"] is not None),
        "with_receiver": sum(1 for f in flights if f["receiver_track_id"] is not None),
    }


def match_boxes(a: np.ndarray, b: np.ndarray, iou_threshold: float = 0.5) -> list[tuple[int, int, float]]:
    """One-to-one matches between two xyxy box sets (Hungarian on IoU); (index_a, index_b, iou)."""
    if len(a) == 0 or len(b) == 0:
        return []
    iou = iou_matrix(a, b)
    rows, cols = linear_sum_assignment(-iou)
    return [
        (int(r), int(c), float(iou[r, c]))
        for r, c in zip(rows, cols, strict=True)
        if iou[r, c] >= iou_threshold
    ]


def detection_agreement(
    reference: list[tuple[np.ndarray, np.ndarray]],
    candidate: list[tuple[np.ndarray, np.ndarray]],
    iou_threshold: float = 0.5,
    strong_conf: float = 0.45,
) -> dict[str, Any]:
    """How closely `candidate` reproduces `reference`, frame by frame: lists of (xyxy, conf).

    Boxes at or above `strong_conf` are the ones that start and carry tracks (the tracker's
    high-confidence threshold); weaker ones only extend existing tracks. Both recalls are reported.
    """
    matched = ref_total = cand_total = strong_total = strong_matched = 0
    ious: list[float] = []
    conf_deltas: list[float] = []
    missed_conf: list[float] = []
    for (ra, rc), (ca, cc) in zip(reference, candidate, strict=True):
        ref_total += len(ra)
        cand_total += len(ca)
        strong_total += int((rc >= strong_conf).sum())
        hit = set()
        for i, j, iou in match_boxes(ra, ca, iou_threshold):
            matched += 1
            hit.add(i)
            strong_matched += int(rc[i] >= strong_conf)
            ious.append(iou)
            conf_deltas.append(abs(float(rc[i]) - float(cc[j])))
        missed_conf += [float(rc[i]) for i in range(len(ra)) if i not in hit]
    return {
        "frames": len(reference),
        "reference_boxes": ref_total,
        "candidate_boxes": cand_total,
        "matched": matched,
        "recall_vs_reference": round(matched / max(ref_total, 1), 4),
        "strong_recall_vs_reference": round(strong_matched / max(strong_total, 1), 4),
        "strong_conf": strong_conf,
        "missed_max_conf": round(max(missed_conf), 3) if missed_conf else None,
        "precision_vs_reference": round(matched / max(cand_total, 1), 4),
        "mean_iou": round(float(np.mean(ious)), 4) if ious else None,
        "mean_abs_conf_delta": round(float(np.mean(conf_deltas)), 4) if conf_deltas else None,
        "max_abs_conf_delta": round(float(np.max(conf_deltas)), 4) if conf_deltas else None,
    }
