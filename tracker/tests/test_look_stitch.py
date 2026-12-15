import json
from pathlib import Path

import numpy as np
import pytest

from film_room_tracker.look_stitch import EndpointLooks, link_result, stitch_with_looks
from film_room_tracker.output import build_frames, read_document, track_summaries, validate, write_result
from film_room_tracker.postprocess import Obs, OffField, RawTrack

from .conftest import SCHEMA_FIXTURES


def _track(tid: int, start: float, end: float, x: float, speed: float) -> RawTrack:
    track = RawTrack(track_id=tid)
    for k in range(round((end - start) * 10) + 1):
        t = start + k / 10
        left = x + speed * (t - start)
        track.obs.append(
            Obs(
                i=round(t * 30),
                t=t,
                box=np.asarray([left, 100, left + 10, 130], dtype=np.float32),
                conf=0.8,
            )
        )
    track.looks = EndpointLooks(np.eye(64, dtype=np.float32)[0], np.eye(64, dtype=np.float32)[0])
    return track


def test_stitches_a_nearby_fragment_with_the_same_clip_look() -> None:
    a = _track(1, 0, 2, 0, 20)
    b = _track(2, 2.6, 4, 52, 20)

    joined, count = stitch_with_looks([a, b], {1: None, 2: None})

    assert count == 1
    assert len(joined) == 1
    assert joined[0].track_id == 1
    assert joined[0].first_t == 0 and joined[0].last_t == 4


def test_does_not_join_different_looks_or_cross_a_confident_team_conflict() -> None:
    a = _track(1, 0, 2, 0, 20)
    b = _track(2, 2.6, 4, 52, 20)
    b.looks = EndpointLooks(np.eye(64, dtype=np.float32)[1], np.eye(64, dtype=np.float32)[1])
    assert stitch_with_looks([a, b], {1: None, 2: None})[1] == 0

    b.looks = EndpointLooks(np.eye(64, dtype=np.float32)[0], np.eye(64, dtype=np.float32)[0])
    teams = {
        1: {"label": "A", "confidence": 0.8, "estimate": True},
        2: {"label": "B", "confidence": 0.8, "estimate": True},
    }
    assert stitch_with_looks([a, b], teams)[1] == 0


def test_uncertain_team_needs_the_stricter_motion_match() -> None:
    a = _track(1, 0, 2, 0, 0)
    b = _track(2, 2.6, 4, 20, 0)
    teams = {
        1: {"label": "A", "confidence": 0.1, "estimate": True},
        2: {"label": "A", "confidence": 0.1, "estimate": True},
    }

    assert stitch_with_looks([a, b], teams)[1] == 0


def test_off_field_tracks_are_not_linked() -> None:
    a = _track(1, 0, 2, 0, 20)
    b = _track(2, 2.6, 4, 52, 20)
    b.off_field = OffField("crowd")

    assert stitch_with_looks([a, b], {1: None, 2: None})[1] == 0


def _write_clip_result(directory: Path) -> None:
    a = _track(1, 0, 2, 0, 20)
    b = _track(2, 2.6, 4, 52, 20)
    header = json.loads((SCHEMA_FIXTURES / "valid" / "minimal-document.json").read_text())
    header.pop("frames")
    header["pipeline"]["appearance"] = {
        "method": "reid-clip",
        "version": 1,
        "dims": 64,
        "min_box_h_px": 14,
        "sample_every_sec": 0.5,
        "min_samples": 3,
        "model": "fixture",
    }
    header["tracks"] = track_summaries([a, b], {})
    for summary in header["tracks"]:
        summary["appearance"] = {
            "vector": [1.0] + [0.0] * 63,
            "samples": 8,
            "first": [1.0] + [0.0] * 63,
            "last": [1.0] + [0.0] * 63,
        }
    header["disc"] = {
        "method": "motion",
        "version": 1,
        "params": {},
        "candidates": 2,
        "flights": [
            {
                "flight_id": 1,
                "first_t": 2.6,
                "last_t": 3.0,
                "points": [
                    {"t": 2.6, "xy": [0.5, 0.5]},
                    {"t": 3.0, "xy": [0.6, 0.5]},
                ],
                "speed": 0.2,
                "thrower_track_id": 2,
                "receiver_track_id": 2,
                "estimate": True,
                "thrower_candidates": [
                    {"track_id": 2, "p": 0.6},
                    {"track_id": 1, "p": 0.3},
                ],
            }
        ],
    }
    header["swap_checks"] = [{"a": 1, "b": 2, "start_t": 2.6, "end_t": 3.0, "ratio": 0.7}]
    write_result(directory, header, build_frames([a, b], 1920, 1080))


def test_link_result_writes_new_ids_and_a_source_to_output_map(tmp_path: Path) -> None:
    source, destination = tmp_path / "source", tmp_path / "linked"
    _write_clip_result(source)

    report = link_result(source, destination)

    assert report["joins"] == 1
    doc = read_document(destination / "result.json.gz")
    validate("document", doc)
    assert len(doc["tracks"]) == 1
    assert doc["tracks"][0]["track_id"] == 1
    assert doc["stats"]["stitched_joins"] == 1
    assert {d["track_id"] for f in doc["frames"] for d in f["dets"]} == {1}
    flight = doc["disc"]["flights"][0]
    assert flight["thrower_track_id"] == flight["receiver_track_id"] == 1
    assert flight["thrower_candidates"] == [{"track_id": 1, "p": 0.9}]
    assert doc["swap_checks"] == []
    id_map = json.loads((destination / "track-id-map.json").read_text())
    assert id_map["track_id_map"] == {"1": 1, "2": 1}
    assert (source / "header.json").exists()


def test_link_result_never_overwrites_its_source(tmp_path: Path) -> None:
    source = tmp_path / "source"
    _write_clip_result(source)

    with pytest.raises(ValueError, match="source is never changed"):
        link_result(source, source)
