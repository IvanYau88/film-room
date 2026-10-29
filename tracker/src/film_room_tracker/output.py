"""Writes tracking schema v1 and validates it against the JSON Schema generated from the app's zod schema.

A finished job directory holds:
- result.json.gz: the whole document,
- header.json: everything but the frames, plus the chunk list,
- chunks/NNNN.json.gz: frames in fixed windows (default 10 s), for bounded-memory ingest.
"""

from __future__ import annotations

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


def build_frames(tracks: list[RawTrack], width: int, height: int) -> list[dict[str, Any]]:
    """Per-frame entries in frame order; frames with no boxes are omitted."""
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
            by_frame.setdefault(o.i, (o.t, []))[1].append(det)
    frames = []
    for i in sorted(by_frame):
        t, dets = by_frame[i]
        dets.sort(key=lambda d: d["track_id"])
        frames.append({"i": i, "t": _round(t, 3), "dets": dets})
    return frames


def track_summaries(tracks: list[RawTrack], teams: dict[int, Any]) -> list[dict[str, Any]]:
    out = []
    for tr in sorted(tracks, key=lambda tr: tr.track_id):
        team = teams.get(tr.track_id)
        out.append(
            {
                "track_id": tr.track_id,
                "first_t": _round(tr.first_t, 3),
                "last_t": _round(tr.last_t, 3),
                "frames": len(tr.obs),
                "mean_conf": _round(mean_conf(tr), 3),
                "team": team.as_dict() if team is not None else None,
            }
        )
    return out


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
) -> WrittenResult:
    """Validate and write the result files. `header` is the document without `frames`."""
    job_id = header["job"]["id"]
    base = math.floor(window_start_sec / chunk_sec) * chunk_sec
    grouped: dict[int, list[dict[str, Any]]] = defaultdict(list)
    for f in frames:
        grouped[int((f["t"] - base) // chunk_sec)].append(f)
    count = (max(grouped) + 1) if grouped else 0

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
    _atomic_write_bytes(header_path, (json.dumps(header_doc, indent=2, ensure_ascii=False) + "\n").encode())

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
