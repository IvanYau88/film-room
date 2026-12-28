"""Writes tracking schema v1 and validates it against the JSON Schema generated from the app's zod schema.

A finished job directory holds:
- result.json.gz: the whole document,
- header.json: everything but the frames, plus the chunk list,
- chunks/NNNN.json.gz: frames in fixed windows (default 10 s), for bounded-memory ingest.
"""

from __future__ import annotations

import base64
import gzip
import json
import math
from collections import defaultdict
from collections.abc import Iterable
from dataclasses import dataclass
from functools import cache
from pathlib import Path
from typing import Any

import fastjsonschema

from film_room_tracker.appearance import thumb_entry
from film_room_tracker.postprocess import RawTrack, mean_conf

SCHEMA = "film-room.tracking"
CHUNK_SCHEMA = "film-room.tracking.chunk"
SCHEMA_VERSION = 1
SCHEMA_DIR = Path(__file__).resolve().parent / "schema"
DEFAULT_CHUNK_SEC = 10.0

_UUID = r"^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$"


class SchemaValidationError(ValueError):
    pass


@cache
def _validator(kind: str) -> Any:
    path = SCHEMA_DIR / f"tracking-v{SCHEMA_VERSION}.{kind}.schema.json"
    schema = json.loads(path.read_text(encoding="utf-8"))
    return fastjsonschema.compile(schema, formats={"uuid": _UUID})


def validate(kind: str, data: dict[str, Any]) -> None:
    """Validate against the generated JSON Schema ("document", "header" or "chunk")."""
    try:
        _validator(kind)(data)
    except fastjsonschema.JsonSchemaValueException as e:
        raise SchemaValidationError(
            f"tracking {kind} does not match schema v{SCHEMA_VERSION}: {e.message}"
        ) from e


def _round(x: float, nd: int) -> float:
    return round(float(x), nd)


def normalize_box(box: Iterable[float], width: int, height: int) -> list[float]:
    x1, y1, x2, y2 = (float(v) for v in box)
    x1, x2 = min(max(x1, 0.0), width), min(max(x2, 0.0), width)
    y1, y2 = min(max(y1, 0.0), height), min(max(y2, 0.0), height)
    return [
        _round(x1 / width, 4),
        _round(y1 / height, 4),
        _round((x2 - x1) / width, 4),
        _round((y2 - y1) / height, 4),
    ]


def build_frames(
    tracks: list[RawTrack],
    width: int,
    height: int,
    cams: dict[int, tuple[float, list[float] | None]] | None = None,
) -> list[dict[str, Any]]:
    """Per-frame entries in frame order. Frames with no boxes are omitted, unless `cams` (frame index ->
    time and camera motion, for every processed frame) is given: then every processed frame is listed
    with its `cam`, so the motions chain."""
    by_frame: dict[int, tuple[float, list[dict[str, Any]]]] = {}
    for tr in tracks:
        for o in tr.obs:
            det: dict[str, Any] = {
                "track_id": tr.track_id,
                "box": normalize_box(o.box, width, height),
                "conf": None if o.conf is None else _round(o.conf, 3),
            }
            if o.interp:
                det["interp"] = True
            if o.outline is not None:
                det["outline"] = o.outline
            by_frame.setdefault(o.i, (o.t, []))[1].append(det)
    if cams is not None:
        for i, (t, _cam) in cams.items():
            by_frame.setdefault(i, (t, []))
    frames = []
    for i in sorted(by_frame):
        t, dets = by_frame[i]
        dets.sort(key=lambda d: d["track_id"])
        frame: dict[str, Any] = {"i": i, "t": _round(t, 3), "dets": dets}
        if cams is not None:
            frame["cam"] = cams[i][1] if i in cams else None
        frames.append(frame)
    return frames


def track_summaries(
    tracks: list[RawTrack], teams: dict[int, Any], looks: bool = False
) -> list[dict[str, Any]]:
    """Per-track summaries; with `looks`, each carries its appearance vector (null when too few samples)."""
    out = []
    for tr in sorted(tracks, key=lambda tr: tr.track_id):
        team = teams.get(tr.track_id)
        summary: dict[str, Any] = {
            "track_id": tr.track_id,
            "first_t": _round(tr.first_t, 3),
            "last_t": _round(tr.last_t, 3),
            "frames": len(tr.obs),
            "mean_conf": _round(mean_conf(tr), 3),
            "team": team.as_dict() if team is not None else None,
        }
        if looks:
            summary["appearance"] = tr.looks.as_dict()
        if tr.off_field is not None:
            summary["off_field"] = {"reason": tr.off_field.reason}
            if tr.off_field.reason in ("ground", "line"):
                summary["off_field"]["outside_share"] = tr.off_field.outside_share
        out.append(summary)
    return out


def read_chunks(result_dir: Path, header: dict[str, Any]) -> tuple[list[dict[str, Any]], dict[int, bytes]]:
    """Every frame of a written result (schema-checked chunk by chunk), and each track's thumbnail JPEG."""
    frames: list[dict[str, Any]] = []
    thumbs: dict[int, bytes] = {}
    for item in header["chunks"]["items"]:
        path = result_dir / "chunks" / f"{item['index']:04d}.json.gz"
        with gzip.open(path, "rt", encoding="utf-8") as f:
            chunk = json.load(f)
        validate("chunk", chunk)
        frames += chunk["frames"]
        for thumb in chunk.get("thumbs", []):
            thumbs[thumb["track_id"]] = base64.b64decode(thumb["jpeg"])
    return frames, thumbs


@dataclass(frozen=True)
class WrittenResult:
    result_path: Path
    header_path: Path
    chunk_paths: list[Path]
    frames: int
    dets: int


def _atomic_write_bytes(path: Path, data: bytes) -> None:
    tmp = path.with_name(path.name + ".tmp")
    tmp.write_bytes(data)
    tmp.replace(path)


def _dumps(obj: Any) -> str:
    return json.dumps(obj, separators=(",", ":"), ensure_ascii=False, allow_nan=False)


def write_result(
    out_dir: Path,
    header: dict[str, Any],
    frames: list[dict[str, Any]],
    window_start_sec: float = 0.0,
    chunk_sec: float = DEFAULT_CHUNK_SEC,
    thumbs: dict[int, bytes] | None = None,
) -> WrittenResult:
    """Validate and write the result files. `header` is the document without `frames`.

    `thumbs` (track id to JPEG) go in the chunk that holds the track's first frame, so no one file grows
    with the length of the film (each chunk is uploaded in its own request).
    """
    job_id = header["job"]["id"]
    base = math.floor(window_start_sec / chunk_sec) * chunk_sec
    grouped: dict[int, list[dict[str, Any]]] = defaultdict(list)
    for f in frames:
        grouped[int((f["t"] - base) // chunk_sec)].append(f)
    count = (max(grouped) + 1) if grouped else 0
    thumbs_in: dict[int, list[dict[str, Any]]] = defaultdict(list)
    first_t = {t["track_id"]: t["first_t"] for t in header["tracks"]}
    for track_id, jpeg in sorted((thumbs or {}).items()):
        if track_id in first_t:
            n = min(max(int((first_t[track_id] - base) // chunk_sec), 0), max(count - 1, 0))
            thumbs_in[n].append(thumb_entry(track_id, jpeg))

    chunks_dir = out_dir / "chunks"
    chunks_dir.mkdir(parents=True, exist_ok=True)
    items: list[dict[str, Any]] = []
    chunk_paths: list[Path] = []
    for n in range(count):
        start_t, end_t = _round(base + n * chunk_sec, 3), _round(base + (n + 1) * chunk_sec, 3)
        chunk_frames = grouped.get(n, [])
        chunk = {
            "schema": CHUNK_SCHEMA,
            "schema_version": SCHEMA_VERSION,
            "job_id": job_id,
            "index": n,
            "start_t": start_t,
            "end_t": end_t,
            "frames": chunk_frames,
        }
        if thumbs_in.get(n):
            chunk["thumbs"] = thumbs_in[n]
        validate("chunk", chunk)
        path = chunks_dir / f"{n:04d}.json.gz"
        _atomic_write_bytes(path, gzip.compress(_dumps(chunk).encode(), compresslevel=6, mtime=0))
        chunk_paths.append(path)
        items.append(
            {
                "index": n,
                "start_t": start_t,
                "end_t": end_t,
                "frames": len(chunk_frames),
                "dets": sum(len(f["dets"]) for f in chunk_frames),
            }
        )

    header_doc = {**header, "chunks": {"window_sec": chunk_sec, "items": items}}
    validate("header", header_doc)
    header_path = out_dir / "header.json"
    # Compact: with appearance, a 90-minute game's header is about 1.5 MB, and it goes up in one request.
    _atomic_write_bytes(header_path, (_dumps(header_doc) + "\n").encode())

    # The whole document, streamed: header fields first, then frames, without building one giant string.
    result_path = out_dir / "result.json.gz"
    tmp = result_path.with_name(result_path.name + ".tmp")
    head = _dumps(header)
    with gzip.open(tmp, "wt", encoding="utf-8", compresslevel=6) as gz:
        gz.write(head[:-1] + ',"frames":[')
        for k, f in enumerate(frames):
            if k:
                gz.write(",")
            gz.write(_dumps(f))
        gz.write("]}")
    tmp.replace(result_path)
    return WrittenResult(
        result_path=result_path,
        header_path=header_path,
        chunk_paths=chunk_paths,
        frames=len(frames),
        dets=sum(len(f["dets"]) for f in frames),
    )


def read_document(path: Path) -> dict[str, Any]:
    with gzip.open(path, "rt", encoding="utf-8") as f:
        result: dict[str, Any] = json.load(f)
        return result
