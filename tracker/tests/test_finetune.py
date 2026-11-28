"""Fine-tuning the detector on checked frames (`finetune.py`), with a fake trainer and the fake detector."""

from __future__ import annotations

import json
from pathlib import Path
from typing import Any

import numpy as np
import pytest

from film_room_tracker import tiling, video
from film_room_tracker.detection import BoxFilter, FakeDetector
from film_room_tracker.finetune import (
    FinetuneError,
    LabelledFrame,
    detect_frame,
    finetune,
    format_report,
    load_labels,
    read_frames,
    score,
    split,
    tile_boxes,
)
from film_room_tracker.profiles import FootageProfile


def labels_for(path: Path, frames: list[tuple[float, np.ndarray]], size: tuple[int, int]) -> Path:
    w, h = size
    doc = {
        "format": "film-room-detector-labels",
        "version": 1,
        "youtubeId": "abc",
        "video": {"width": w, "height": h, "durationSec": None},
        "frames": [
            {
                "t": t,
                "boxes": [
                    [float(x0) / w, float(y0) / h, float(x1 - x0) / w, float(y1 - y0) / h]
                    for x0, y0, x1, y1 in boxes
                ],
            }
            for t, boxes in frames
        ],
    }
    path.write_text(json.dumps(doc))
    return path


def test_score_matches_each_person_once() -> None:
    truth = np.array([[0, 0, 10, 20], [50, 0, 60, 20]], dtype=np.float32)
    found = np.array([[0, 0, 10, 20], [1, 0, 11, 20], [200, 0, 210, 20]], dtype=np.float32)
    assert score(found, truth) == (1, 3, 2)
    assert score(np.zeros((0, 4), dtype=np.float32), truth) == (0, 0, 2)


def test_tile_boxes_keep_what_is_mostly_inside() -> None:
    grid = tiling.make_grid(200, 100, 1.0, 100, 0.0)
    boxes = np.array([[10, 10, 20, 40], [95, 10, 115, 40], [80, 10, 104, 40]], dtype=np.float32)
    left = tile_boxes(boxes, grid, grid.tiles[0])
    # The first box whole, the third cut at the edge (20 of 24 px inside); the second is mostly next door.
    assert left.tolist() == [[10, 10, 20, 40], [80, 10, 100, 40]]


def test_split_holds_out_every_fifth_frame() -> None:
    frames = [LabelledFrame(float(k), np.zeros((0, 4))) for k in range(12)]
    train, held = split(frames, 5)
    assert [f.t for f in held] == [4.0, 9.0]
    assert len(train) == 10
    assert split(frames[:1], 5) == (frames[:1], [])


def test_labels_for_another_video_size_are_refused(tmp_path: Path, synthetic_video: Path) -> None:
    info = video.probe(synthetic_video)
    path = labels_for(tmp_path / "l.json", [(1.0, np.zeros((0, 4)))], (info.width + 2, info.height))
    with pytest.raises(FinetuneError, match="use the video the film was tracked from"):
        load_labels(path, info)


def test_finetune_builds_the_dataset_trains_and_scores_both(
    tmp_path: Path, synthetic_video: Path, fake_profile: FootageProfile
) -> None:
    info = video.probe(synthetic_video)
    times = [0.5 + 0.4 * k for k in range(6)]
    images = read_frames(synthetic_video, times)
    grid = tiling.make_grid(
        info.width, info.height, fake_profile.tile_scale(info.height), 64, fake_profile.tiling.overlap
    )
    min_h, max_h = fake_profile.box_height_range(info.height)
    box_filter = BoxFilter(
        min_h, max_h, fake_profile.filters.min_aspect, fake_profile.filters.max_aspect, None
    )
    # The "checked" boxes are what the fake detector finds, so it should score perfectly against them.
    truth = [(t, detect_frame(FakeDetector(), images[t], grid, fake_profile, box_filter)) for t in times]
    assert all(len(b) for _, b in truth)
    labels = labels_for(tmp_path / "labels.json", truth, (info.width, info.height))

    trained: list[dict[str, Any]] = []

    def fake_trainer(dataset: Path, output: Path, options: dict[str, Any]) -> Path:
        coco = json.loads((dataset / "train" / "_annotations.coco.json").read_text())
        trained.append({"images": len(coco["images"]), "boxes": len(coco["annotations"]), **options})
        assert (dataset / "valid" / "_annotations.coco.json").is_file() and (dataset / "test").is_dir()
        output.mkdir(parents=True)
        (output / "checkpoint_best_total.pth").write_bytes(b"weights")
        return output / "checkpoint_best_total.pth"

    out = tmp_path / "out"
    report = finetune(
        synthetic_video,
        labels,
        out,
        fake_profile,
        "medium",
        64,
        fake_trainer,
        lambda models_dir: FakeDetector(),
        tmp_path / "models",
        holdout_every=3,
        train_options={"epochs": 2},
    )
    assert trained and trained[0]["epochs"] == 2 and trained[0]["boxes"] > 0
    assert (out / "rf-detr-medium.pth").read_bytes() == b"weights"
    meta = json.loads((out / "finetune.json").read_text())
    assert (meta["variant"], meta["num_classes"], meta["person_slot"]) == ("medium", 1, 0)
    assert report["held_out_frames"] == 2
    assert report["pretrained"]["recall"] == 1.0 and report["finetuned"]["precision"] == 1.0
    assert "keep the pretrained detector" in format_report(report)


def test_fine_tuned_weights_say_where_the_person_is(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    from film_room_tracker.config import Settings
    from film_room_tracker.detectors.rfdetr import _decode, finetune_meta, person_slot

    assert finetune_meta(tmp_path) is None and person_slot(tmp_path) == 1
    (tmp_path / "finetune.json").write_text(
        json.dumps({"variant": "medium", "num_classes": 1, "person_slot": 0})
    )
    assert person_slot(tmp_path) == 0
    # A one-class head: the person score is slot 0.
    dets = np.array([[[0.5, 0.5, 0.2, 0.4]]], dtype=np.float32)
    logits = np.array([[[4.0]]], dtype=np.float32)
    assert len(_decode(dets, logits, 100, 0.5, slot=0)[0]) == 1
    monkeypatch.setenv("TRACKER_DATA_DIR", str(tmp_path / "data"))
    monkeypatch.delenv("TRACKER_DETECTOR_DIR", raising=False)
    assert Settings.from_env().models_dir == tmp_path / "data" / "models"
    monkeypatch.setenv("TRACKER_DETECTOR_DIR", str(tmp_path))
    assert Settings.from_env().models_dir == tmp_path
