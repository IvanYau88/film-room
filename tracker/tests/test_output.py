import gzip
import json
from pathlib import Path

import numpy as np
import pytest

from film_room_tracker.output import (
    SchemaValidationError,
    build_frames,
    normalize_box,
    read_document,
    track_summaries,
    validate,
    write_result,
)
from film_room_tracker.postprocess import Obs, RawTrack
from film_room_tracker.teams import TeamEstimate

from .conftest import SCHEMA_FIXTURES


def _fixture(rel: str) -> dict:  # type: ignore[type-arg]
    return json.loads((SCHEMA_FIXTURES / rel).read_text())


@pytest.mark.parametrize("path", sorted((SCHEMA_FIXTURES / "valid").glob("*.json")), ids=lambda p: p.stem)
def test_valid_fixtures_pass(path: Path) -> None:
    validate("document", json.loads(path.read_text()))


@pytest.mark.parametrize(
    "path", sorted((SCHEMA_FIXTURES / "invalid-shape").glob("*.json")), ids=lambda p: p.stem
)
def test_invalid_shape_fixtures_fail(path: Path) -> None:
    with pytest.raises(SchemaValidationError):
        validate("document", json.loads(path.read_text()))


def test_unknown_fields_are_refused_by_the_worker_schema() -> None:
    doc = _fixture("valid/minimal-document.json")
    doc["video"]["full_path"] = "C:/secret/path.mp4"
    with pytest.raises(SchemaValidationError, match="must not contain"):
        validate("document", doc)


def test_normalize_box_clips_to_the_frame() -> None:
    assert normalize_box([-10, 50, 970, 590], 1920, 1080) == [0.0, 0.0463, 0.5052, 0.5]
    x, y, w, h = normalize_box([1900, 1000, 1950, 1100], 1920, 1080)
    assert x + w <= 1 and y + h <= 1


def _tracks() -> list[RawTrack]:
    a = RawTrack(track_id=1)
    b = RawTrack(track_id=2)
    for k in range(60):  # 60 frames at 10 Hz from t=5.0: crosses the 10 s chunk boundary
        t = 5.0 + k * 0.1
        a.obs.append(Obs(i=150 + 3 * k, t=t, box=np.array([100 + k, 200, 110 + k, 230.0]), conf=0.8))
        if k % 2 == 0:
            b.obs.append(
                Obs(
                    i=150 + 3 * k,
                    t=t,
                    box=np.array([400, 300, 412, 332.0]),
                    conf=None if k == 4 else 0.6,
                    interp=k == 4,
                )
            )
    return [a, b]


def _header(tracks: list[RawTrack]) -> dict:  # type: ignore[type-arg]
    doc = _fixture("valid/minimal-document.json")
    doc.pop("frames")
    teams = {1: TeamEstimate("A", [230, 220, 200], 0.9)}
    doc["tracks"] = track_summaries(tracks, teams)
    doc["pipeline"]["window"] = {"start_sec": 5.0, "end_sec": 11.0}
    return doc


def test_write_result_round_trips_and_chunks(tmp_path: Path) -> None:
    tracks = _tracks()
    frames = build_frames(tracks, 1920, 1080)
    assert len(frames) == 60
    assert frames[0]["dets"][0]["track_id"] == 1
    assert frames[4]["dets"][1] == {
        "track_id": 2,
        "box": [0.2083, 0.2778, 0.0063, 0.0296],
        "conf": None,
        "interp": True,
    }
    written = write_result(tmp_path, _header(tracks), frames, window_start_sec=5.0)

    doc = read_document(written.result_path)
    validate("document", doc)
    assert doc["frames"] == frames
    assert doc["tracks"][0]["team"]["estimate"] is True

    header = json.loads(written.header_path.read_text())
    validate("header", header)
    items = header["chunks"]["items"]
    # Window starts at 5 s, so chunks are [0, 10) and [10, 20).
    assert [(c["start_t"], c["end_t"]) for c in items] == [(0.0, 10.0), (10.0, 20.0)]
    assert sum(c["frames"] for c in items) == 60
    assert sum(c["dets"] for c in items) == written.dets

    rebuilt = []
    for item, path in zip(items, written.chunk_paths, strict=True):
        with gzip.open(path, "rt") as f:
            chunk = json.load(f)
        validate("chunk", chunk)
        assert chunk["job_id"] == header["job"]["id"]
        assert all(item["start_t"] <= fr["t"] < item["end_t"] for fr in chunk["frames"])
        rebuilt += chunk["frames"]
    assert rebuilt == frames


def test_write_result_rejects_invalid_data_before_writing(tmp_path: Path) -> None:
    tracks = _tracks()
    header = _header(tracks)
    header["video"]["fps"] = -1
    with pytest.raises(SchemaValidationError):
        write_result(tmp_path, header, build_frames(tracks, 1920, 1080))
    assert not (tmp_path / "result.json.gz").exists()


def test_empty_result_is_valid(tmp_path: Path) -> None:
    header = _header([])
    written = write_result(tmp_path, header, [])
    assert written.chunk_paths == []
    validate("document", read_document(written.result_path))


def test_real_run_fixture_matches_the_schema() -> None:
    """Header and first chunk of the test-clip run on the RX 7800 XT (shared with the app's tests)."""
    header = _fixture("real-run/header.json")
    validate("header", header)
    with gzip.open(SCHEMA_FIXTURES / "real-run" / "0000.json.gz", "rt") as f:
        chunk = json.load(f)
    validate("chunk", chunk)
    ids = {t["track_id"] for t in header["tracks"]}
    assert all(d["track_id"] in ids for fr in chunk["frames"] for d in fr["dets"])
