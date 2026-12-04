"""Find throws (`disc.py`, `release.py`) in a finished result, from its video, without tracking again.

The disc finder needs the player boxes (to ignore blobs on players) and the pixels; the boxes are already
in the result, so only the frames are decoded: no detector, no graphics card. That makes it cheap to add
throws to a result tracked without them, and to try disc settings (`--set disc.<name>=...`) against known
throws in seconds instead of a full tracking run. The tracks, their IDs and every box stay as they were;
only the header's `disc` changes.

The finder looks at `disc.fps` frames a second (30 by default), whatever rate the result was tracked at,
with the boxes of the tracked frames around each frame standing in for the players.
"""

from __future__ import annotations

import json
import logging
import time
from pathlib import Path
from typing import Any

import numpy as np

from film_room_tracker import disc, disc_net, output, release, video
from film_room_tracker.postprocess import Obs, RawTrack
from film_room_tracker.profiles import load_profile

log = logging.getLogger(__name__)


def tracks_from_frames(header: dict[str, Any], frames: list[dict[str, Any]]) -> list[RawTrack]:
    """The result's tracks as the pipeline holds them (boxes in source pixels), for handing the disc out."""
    width, height = header["video"]["width"], header["video"]["height"]
    by_id: dict[int, RawTrack] = {}
    for frame in frames:
        for det in frame["dets"]:
            x, y, w, h = det["box"]
            box = np.array([x * width, y * height, (x + w) * width, (y + h) * height])
            tr = by_id.setdefault(det["track_id"], RawTrack(track_id=det["track_id"]))
            tr.obs.append(
                Obs(i=frame["i"], t=frame["t"], box=box, conf=det.get("conf"), interp=bool(det.get("interp")))
            )
    off = {t["track_id"] for t in header["tracks"] if t.get("off_field")}
    return [tr for tid, tr in sorted(by_id.items()) if tid not in off]


def add_throws(
    result_dir: Path,
    video_path: Path,
    out_dir: Path,
    profile_name: str | None = None,
    overrides: dict[str, Any] | None = None,
    profiles_dir: Path | None = None,
) -> dict[str, Any]:
    """Write `result_dir` again to `out_dir` (may be the same folder) with the disc's flights found anew.

    The video must be the file the result was tracked from (its SHA-256 is checked). The disc section of
    the profile (the result's, unless `profile_name` says another, with `overrides`) is used, enabled or not.
    Returns the new header.
    """
    header = json.loads((result_dir / "header.json").read_text(encoding="utf-8"))
    output.validate("header", header)
    if video.sha256_file(video_path) != header["video"]["sha256"]:
        raise ValueError(f"{video_path.name} is not the file this result was tracked from (SHA-256 differs)")
    used = header["pipeline"]["footage_profile"]
    name = profile_name or used["name"]
    # The run's own footage sizes (they may have been overridden when it was tracked): the disc's pixel
    # sizes are scaled from them.
    footage = {
        "footage.expected_player_px": used["expected_player_px"],
        "footage.reference_height_px": used["reference_height_px"],
    }
    profile = load_profile(name, profiles_dir).with_overrides(
        {**footage, "disc.enabled": True, **(overrides or {})}
    )
    frames, thumbs = output.read_chunks(result_dir, header)
    width, height = header["video"]["width"], header["video"]["height"]
    pipeline = header["pipeline"]
    window = pipeline["window"]
    roi = pipeline["tiling"].get("roi")
    roi_px = np.array([[x * width, y * height] for x, y in roi], dtype=np.float32) if roi else None
    lo_px, hi_px = profile.player_px_at(height)
    finder = disc.DiscFinder(
        profile.disc, width, height, profile.footage.reference_height_px, (lo_px * hi_px) ** 0.5, roi_px
    )
    cuts = sorted(header.get("scene_cuts") or [])
    boxes = {
        f["i"]: np.array(
            [
                [x * width, y * height, (x + w) * width, (y + h) * height]
                for x, y, w, h in (d["box"] for d in f["dets"])
            ],
            dtype=np.float32,
        ).reshape(-1, 4)
        for f in frames
    }
    # Every frame the disc's rate asks for (`disc.fps`), with the boxes of the tracked frames around it; never
    # fewer than the result's own tracked frames.
    step = min(disc.disc_stride(float(header["video"]["fps"]), profile.disc), int(pipeline["frame_stride"]))
    process_fps = float(header["video"]["fps"]) / step
    net = disc_net.finder_for(profile.disc, width, height, process_fps, roi_px)
    started = time.monotonic()
    processed = disc.scan_video(
        video_path, finder, step, window["start_sec"], window["end_sec"], boxes, cuts, net=net
    )
    candidates = disc_net.candidates_of(profile.disc, finder.candidates, net, height)
    if finder.repeated_frames > len(processed) / 3:
        log.warning(
            "%d of %d processed frames repeat the one before: this video stutters (a screen capture?), so "
            "the disc is seen in only %.1f frames a second; use the original file if there is one",
            finder.repeated_frames,
            len(processed),
            (len(processed) - finder.repeated_frames) / max(1e-6, processed[-1] - processed[0])
            if processed
            else 0.0,
        )
    tracks = tracks_from_frames(header, frames)
    flights = disc.link_flights(candidates, processed, finder.link_params(process_fps, tuple(cuts)))
    found = len(flights)
    flights = disc.drop_riders(flights, tracks, profile.disc)
    if found > len(flights):
        log.info("throws: %d flight(s) moving with a player dropped", found - len(flights))
    release.find_releases(flights, video_path, finder, processed, process_fps, cuts)
    disc.assign_owners(flights, tracks, profile.disc)
    params = finder.header_params(round(process_fps, 6)) | (net.header_params() if net else {})
    header["disc"] = disc.to_document(flights, len(candidates), params, width, height)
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
        "throws: %d candidates (%d noisy and %d repeated frames skipped), %d flights, "
        "%d followed back, %.1fs",
        len(candidates),
        finder.noisy_frames,
        finder.repeated_frames,
        len(flights),
        sum(1 for f in flights if f.release),
        time.monotonic() - started,
    )
    written: dict[str, Any] = json.loads((out_dir / "header.json").read_text(encoding="utf-8"))
    return written
