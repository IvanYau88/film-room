"""Re-apply the off-field tags (`field_filter.py`) to a finished result, without the video or a graphics card.

The stray and crowd rules only read the boxes already in the result, so a result tracked before they
existed (or with other settings) can be tagged again in seconds: the tracks, their IDs and every box stay
exactly as they were, and only each track's `off_field` and the header's `pipeline.field_filter` change.
Tags from the ground and line rules are kept as they are, since those read pixels; the people an older tracker
left out entirely (listed in `pipeline.field_filter.excluded`) have no boxes in the result and stay out.
"""

from __future__ import annotations

import json
import logging
from pathlib import Path
from typing import Any

import numpy as np

from film_room_tracker import field_filter, output
from film_room_tracker.profiles import FootageProfile, load_profile

log = logging.getLogger(__name__)


def shapes_from_frames(
    frames: list[dict[str, Any]], width: int, height: int, skip: set[int]
) -> field_filter.Shapes:
    """The geometry of every detected (not filled-in) box of the tracks not in `skip`, in source pixels."""
    rows: dict[int, list[tuple[float, ...]]] = {}
    for frame in frames:
        for det in frame["dets"]:
            tid = det["track_id"]
            if det.get("interp") or tid in skip:
                continue
            x, y, w, h = det["box"]
            rows.setdefault(tid, []).append(
                (
                    frame["i"],
                    frame["t"],
                    (x + w / 2) * width,
                    (y + h / 2) * height,
                    (x + w / 2) * width,
                    (y + h) * height,
                    h * height,
                )
            )
    return {tid: np.array(r, dtype=np.float64) for tid, r in rows.items()}


def retag_header(
    header: dict[str, Any], frames: list[dict[str, Any]], profile: FootageProfile
) -> tuple[dict[str, Any], dict[str, int]]:
    """A copy of `header` with its tracks tagged by the profile's geometric rules, and the tag counts."""
    params = field_filter.params_of(profile.field)
    video = header["video"]
    old = header["pipeline"].get("field_filter")
    tracks = [dict(t) for t in header["tracks"]]
    pixel_tagged = {
        t["track_id"]
        for t in tracks
        if (t.get("off_field") or {}).get("reason") in field_filter.PIXEL_REASONS
    }
    shapes = shapes_from_frames(frames, video["width"], video["height"], pixel_tagged)
    tags = field_filter.geometry_tags(shapes, params)
    for t in tracks:
        if t["track_id"] in pixel_tagged:
            continue
        tag = tags.get(t["track_id"])
        if tag is None:
            t.pop("off_field", None)
        else:
            t["off_field"] = {"reason": tag.reason}

    # The ground and line rules did not run now: their settings (and the tracks left out) are the original
    # run's.
    ground_ran = old is not None and old.get("ground", True)
    doc = field_filter.to_document(
        field_filter.FieldParams(
            old["min_ground_ratio"] if old else params.min_ground_ratio,
            old["max_outside_share"] if old else params.max_outside_share,
            old["min_reference_tracks"] if old else params.min_reference_tracks,
            old["min_judged_obs"] if old else params.min_judged_obs,
            ground=ground_ran,
            line=old is not None and old.get("line", False),
            stray=params.stray,
            crowd=params.crowd,
        ),
        (field_filter.OffField(t["off_field"]["reason"]) if t.get("off_field") else None for t in tracks),
    )
    if old:
        doc["excluded"] = old.get("excluded", [])
    out = {**header, "tracks": tracks, "pipeline": {**header["pipeline"], "field_filter": doc}}
    return out, dict(doc["tagged"])  # type: ignore[call-overload]


def retag(
    result_dir: Path,
    out_dir: Path,
    profile_name: str | None = None,
    overrides: dict[str, Any] | None = None,
    profiles_dir: Path | None = None,
) -> dict[str, Any]:
    """Write `result_dir` again to `out_dir` (may be the same folder) with the off-field tags re-applied.

    The profile is the one the result was tracked with unless `profile_name` says another; its `[field]`
    section must be enabled. Returns what changed.
    """
    header = json.loads((result_dir / "header.json").read_text(encoding="utf-8"))
    output.validate("header", header)
    name = profile_name or header["pipeline"]["footage_profile"]["name"]
    profile = load_profile(name, profiles_dir).with_overrides(overrides or {})
    if not profile.field.enabled:
        raise ValueError(
            f"the {name} profile does not look for people off the field ([field] enabled = false); "
            "pass --profile drone-night, or --set field.enabled=true"
        )
    frames, thumbs = output.read_chunks(result_dir, header)
    before = {t["track_id"]: (t.get("off_field") or {}).get("reason") for t in header["tracks"]}
    new_header, counts = retag_header(header, frames, profile)
    after = {t["track_id"]: (t.get("off_field") or {}).get("reason") for t in new_header["tracks"]}
    window = new_header["pipeline"]["window"]
    chunk_sec = new_header["chunks"]["window_sec"]
    base_header = {k: v for k, v in new_header.items() if k != "chunks"}
    output.write_result(
        out_dir, base_header, frames, window_start_sec=window["start_sec"], chunk_sec=chunk_sec, thumbs=thumbs
    )
    summary = {
        "profile": name,
        "tracks": len(after),
        "tagged": counts,
        "tagged_total": sum(1 for r in after.values() if r),
        "newly_tagged": sum(1 for k, r in after.items() if r and not before.get(k)),
        "untagged": sum(1 for k, r in before.items() if r and not after.get(k)),
    }
    log.info("retag: %s", summary)
    return summary
