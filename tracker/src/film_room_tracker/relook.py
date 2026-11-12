"""Add appearance (`appearance.py`) to a result tracked before it existed, from the same video file.

Only the frames are decoded and the boxes already in the result are read: no detector, no graphics card,
and the tracks, their IDs and every box stay exactly as they were. A 23-minute 1080p film takes a few
minutes on a desktop CPU, against well over an hour to track it again.
"""

from __future__ import annotations

import gzip
import json
import logging
import time
from collections.abc import Callable
from pathlib import Path
from typing import Any

import numpy as np

from film_room_tracker import appearance, output, video

log = logging.getLogger(__name__)


def _read_chunks(result_dir: Path, header: dict[str, Any]) -> list[dict[str, Any]]:
    frames: list[dict[str, Any]] = []
    for item in header["chunks"]["items"]:
        path = result_dir / "chunks" / f"{item['index']:04d}.json.gz"
        with gzip.open(path, "rt", encoding="utf-8") as f:
            chunk = json.load(f)
        output.validate("chunk", chunk)
        frames += chunk["frames"]
    return frames


def add_looks(
    result_dir: Path,
    video_path: Path,
    out_dir: Path,
    on_progress: Callable[[float], None] = lambda t: None,
) -> dict[str, Any]:
    """Write `result_dir` again to `out_dir` (which may be the same folder) with appearance added.

    The video must be the file the result was tracked from (its SHA-256 is checked). Returns the new header.
    """
    header = json.loads((result_dir / "header.json").read_text(encoding="utf-8"))
    output.validate("header", header)
    sha = video.sha256_file(video_path)
    if sha != header["video"]["sha256"]:
        raise ValueError(f"{video_path.name} is not the file this result was tracked from (SHA-256 differs)")
    frames = _read_chunks(result_dir, header)
    width, height = header["video"]["width"], header["video"]["height"]
    by_index = {f["i"]: f for f in frames}
    window = header["pipeline"]["window"]
    stride = header["pipeline"]["frame_stride"]

    started = time.monotonic()
    looks_sec = 0.0
    looks: dict[int, appearance.Looks] = {}
    for frame in video.iter_frames(
        video_path, stride=stride, start_sec=window["start_sec"], end_sec=window["end_sec"]
    ):
        entry = by_index.get(frame.index)
        if entry is None or not entry["dets"]:
            continue
        on_progress(frame.t)
        t0 = time.perf_counter()
        xyxy = np.array(
            [
                [x * width, y * height, (x + w) * width, (y + h) * height]
                for x, y, w, h in (d["box"] for d in entry["dets"])
            ],
            dtype=np.float64,
        )
        rel = appearance.relative_heights(xyxy)
        for k, det in enumerate(entry["dets"]):
            if det.get("interp"):
                continue
            tr = looks.setdefault(det["track_id"], appearance.Looks.empty())
            if tr.due(frame.t):
                tr.add(frame.t, frame.rgb, xyxy[k], None if rel is None else float(rel[k]))
        looks_sec += time.perf_counter() - t0

    t0 = time.perf_counter()
    thumbs: dict[int, bytes] = {}
    for track in header["tracks"]:
        tr = looks.get(track["track_id"], appearance.Looks.empty())
        track["appearance"] = tr.as_dict()
        jpeg = tr.thumbnail()
        if jpeg is not None:
            thumbs[track["track_id"]] = jpeg
    looks_sec += time.perf_counter() - t0
    header["pipeline"]["appearance"] = {**appearance.header_params(), "wall_sec": round(looks_sec, 2)}
    chunk_sec = header["chunks"]["window_sec"]
    base_header = {k: v for k, v in header.items() if k != "chunks"}
    output.write_result(
        out_dir, base_header, frames, window_start_sec=window["start_sec"], chunk_sec=chunk_sec, thumbs=thumbs
    )
    log.info(
        "looks: %d of %d tracks, %d thumbnails; %.1fs reading appearance, %.1fs in all",
        sum(1 for t in header["tracks"] if t["appearance"]),
        len(header["tracks"]),
        len(thumbs),
        looks_sec,
        time.monotonic() - started,
    )
    written: dict[str, Any] = json.loads((out_dir / "header.json").read_text(encoding="utf-8"))
    return written
