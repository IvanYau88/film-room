"""reid.py without PyTorch: crops, the coach's names, and writing looks into a result with a fake network."""

import json
from pathlib import Path

import numpy as np
import pytest

from film_room_tracker import reid
from film_room_tracker.output import validate
from film_room_tracker.pipeline import PipelineSpec, run_pipeline
from film_room_tracker.profiles import FootageProfile

from .test_appearance import _chunks, result_frames


def _spec(video: Path, profile: FootageProfile, tmp_path: Path) -> PipelineSpec:
    return PipelineSpec(
        job_id="trk_reid",
        source_path=str(video),
        profile=profile,
        detector="fake",
        models_dir=str(tmp_path / "models"),
    )


def _mean_colour(images: np.ndarray) -> np.ndarray:
    """A stand-in network: the crop's mean colour, padded to DIMS."""
    out = np.zeros((len(images), reid.DIMS), np.float32)
    out[:, :3] = images.reshape(len(images), -1, 3).mean(1) / 255
    return out


def test_crop_is_the_grown_box_at_the_network_size() -> None:
    rgb = np.zeros((200, 300, 3), np.uint8)
    rgb[50:150, 100:140] = 255
    c = reid.crop(rgb, np.array([100, 50, 140, 150]))
    assert c is not None and c.shape == (reid.CROP_H, reid.CROP_W, 3)
    assert c[reid.CROP_H // 2, reid.CROP_W // 2].tolist() == [255, 255, 255]
    assert c[reid.CROP_H // 2, 0].tolist() == [0, 0, 0]  # the 10% margin each side
    assert reid.crop(rgb, np.array([100, 50, 140, 60])) is None  # too small to read


def test_embed_writes_unit_looks_and_keeps_tracks_boxes_and_thumbnails(
    synthetic_video: Path, fake_profile: FootageProfile, tmp_path: Path
) -> None:
    out = tmp_path / "old"
    run_pipeline(_spec(synthetic_video, fake_profile, tmp_path), out)
    before = json.loads((out / "header.json").read_text())
    header = reid.embed(out, synthetic_video, _mean_colour, tmp_path / "new", model_id="abc123")
    validate("header", header)
    assert header["pipeline"]["appearance"]["method"] == reid.METHOD
    assert header["pipeline"]["appearance"]["model"] == "abc123"
    looked = [t for t in header["tracks"] if t["appearance"]]
    assert looked
    for t in looked:
        v = np.array(t["appearance"]["vector"])
        assert len(v) == reid.DIMS and abs(np.linalg.norm(v) - 1) < 0.01
    assert [t["track_id"] for t in header["tracks"]] == [t["track_id"] for t in before["tracks"]]
    assert result_frames(tmp_path / "new") == result_frames(out)
    thumbs = lambda d: sorted(th["track_id"] for c in _chunks(d) for th in c.get("thumbs", []))  # noqa: E731
    assert thumbs(tmp_path / "new") == thumbs(out)


def test_names_must_be_from_the_same_tracking(
    synthetic_video: Path, fake_profile: FootageProfile, tmp_path: Path
) -> None:
    out = tmp_path / "run"
    header = run_pipeline(_spec(synthetic_video, fake_profile, tmp_path), out).header
    t = header["tracks"][0]
    export = {
        "tracks": [{"trackId": t["track_id"], "firstT": t["first_t"]}],
        "hidden": [],
        "labels": [{"trackId": t["track_id"], "playerId": "p1", "startT": t["first_t"], "endT": t["last_t"]}],
    }
    path = tmp_path / "names.json"
    path.write_text(json.dumps(export))
    names = reid.load_names(path, header)
    assert names.player_at(t["track_id"], t["first_t"]) == "p1"
    images, players = reid.named_crops(out, synthetic_video, path)
    assert len(images) == len(players) > 0 and set(players) == {"p1"}

    export["tracks"][0]["firstT"] += 5
    path.write_text(json.dumps(export))
    with pytest.raises(ValueError, match="another tracking"):
        reid.load_names(path, header)
