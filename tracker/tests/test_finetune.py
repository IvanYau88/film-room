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
    DEFAULT_TRAIN_OPTIONS,
    FinetuneError,
    LabelledFrame,
    Scored,
    bootstrap_recall_gain,
    detect_frame,
    finetune,
    format_report,
    hold_out_shots,
    load_coco_export,
    load_labels,
    read_frames,
    score,
    summary,
    threshold_for_fp,
    tile_boxes,
)
from film_room_tracker.profiles import FootageProfile


def labels_for(
    path: Path, frames: list[tuple[float, np.ndarray]], size: tuple[int, int], shots: list[int] | None = None
) -> Path:
    w, h = size
    doc = {
        "format": "film-room-detector-labels",
        "version": 1,
        "youtubeId": "abc",
        "video": {"width": w, "height": h, "durationSec": None},
        "frames": [
            {
                "t": t,
                "shot": (shots or [0] * len(frames))[k],
                "boxes": [
                    [float(x0) / w, float(y0) / h, float(x1 - x0) / w, float(y1 - y0) / h]
                    for x0, y0, x1, y1 in boxes
                ],
            }
            for k, (t, boxes) in enumerate(frames)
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


def test_whole_shots_are_held_out() -> None:
    frames = [LabelledFrame(float(k), np.zeros((0, 4)), shot=k // 3) for k in range(18)]  # 6 shots of 3
    kept, held = hold_out_shots(frames, 3)
    assert sorted({f.shot for f in held}) == [2, 5]
    assert not {f.shot for f in kept} & {f.shot for f in held}
    # One shot: the last stretch of it.
    one = [LabelledFrame(float(k), np.zeros((0, 4))) for k in range(10)]
    kept, held = hold_out_shots(one, 5)
    assert [f.t for f in held] == [8.0, 9.0]


def test_the_new_detector_is_compared_at_the_old_ones_false_boxes() -> None:
    truth = np.array([[0, 0, 10, 40], [50, 0, 60, 40]], dtype=np.float32)
    false = np.array([[200, 0, 210, 40]], dtype=np.float32)
    # Old: one person at 0.5 and a false box at 0.6. New: both people at 0.3 and a false box at 0.25.
    old = [Scored((0, k), np.concatenate([truth[:1], false]), np.array([0.5, 0.6]), truth) for k in range(4)]
    new = [
        Scored((0, k), np.concatenate([truth, false]), np.array([0.3, 0.3, 0.25]), truth) for k in range(4)
    ]
    assert summary(old, 0.2)["false_per_frame"] == 1.0
    th = threshold_for_fp(new, 1.0)
    assert th == 0.25 and summary(new, th)["recall"] == 1.0
    assert summary(old, 0.2)["recall_by_height_px"] == {"<32": None, "32-48": 0.5, "48-64": None, ">64": None}
    lo, hi = bootstrap_recall_gain(old, 0.2, new, th, rounds=200)
    assert lo == hi == 0.5


def test_labels_for_another_video_size_are_refused(tmp_path: Path, synthetic_video: Path) -> None:
    info = video.probe(synthetic_video)
    path = labels_for(tmp_path / "l.json", [(1.0, np.zeros((0, 4)))], (info.width + 2, info.height))
    with pytest.raises(FinetuneError, match="use the video the film was tracked from"):
        load_labels(path, info)


def test_finetune_tests_on_a_night_it_never_trained_on(
    tmp_path: Path, synthetic_video: Path, fake_profile: FootageProfile
) -> None:
    info = video.probe(synthetic_video)
    times = [0.3 + 0.2 * k for k in range(12)]
    images = read_frames(synthetic_video, times)
    grid = tiling.make_grid(
        info.width, info.height, fake_profile.tile_scale(info.height), 64, fake_profile.tiling.overlap
    )
    min_h, max_h = fake_profile.box_height_range(info.height)
    box_filter = BoxFilter(
        min_h, max_h, fake_profile.filters.min_aspect, fake_profile.filters.max_aspect, None
    )
    # The "checked" boxes are what the fake detector finds, so it should score perfectly against them.
    truth = [(t, detect_frame(FakeDetector(), images[t], grid, fake_profile, box_filter)[0]) for t in times]
    assert all(len(b) for _, b in truth)
    shots = [k // 2 for k in range(12)]  # six shots
    night1 = labels_for(tmp_path / "night1.json", truth, (info.width, info.height), shots)
    night2 = labels_for(tmp_path / "night2.json", truth[:6], (info.width, info.height), shots[:6])

    trained: list[dict[str, Any]] = []

    def fake_trainer(dataset: Path, output: Path, options: dict[str, Any]) -> Path:
        coco = json.loads((dataset / "train" / "_annotations.coco.json").read_text())
        valid = json.loads((dataset / "valid" / "_annotations.coco.json").read_text())
        trained.append({"train": coco, "valid": valid, **options})
        assert (dataset / "test").is_dir()
        output.mkdir(parents=True)
        (output / "checkpoint_best_total.pth").write_bytes(b"weights")
        return output / "checkpoint_best_total.pth"

    out = tmp_path / "out"
    report = finetune(
        [(synthetic_video, night1)],
        (synthetic_video, night2),
        out,
        fake_profile,
        "medium",
        64,
        fake_trainer,
        lambda models_dir: FakeDetector(),
        tmp_path / "models",
        train_options={"epochs": 2},
    )
    [run] = trained
    # The recipe, with the coach's override on top; checkpoints are picked on whole held-out shots.
    assert run["epochs"] == 2 and run["lr"] == DEFAULT_TRAIN_OPTIONS["lr"] and run["early_stopping"] is True
    assert run["train"]["annotations"] and run["valid"]["annotations"]
    train_files = {i["file_name"] for i in run["train"]["images"]}
    valid_files = {i["file_name"] for i in run["valid"]["images"]}
    assert not train_files & valid_files
    # Empty tiles are thinned: fewer images than frames times tiles.
    assert len(train_files) < 10 * len(grid.tiles)
    assert (out / "rf-detr-medium.pth").read_bytes() == b"weights"
    meta = json.loads((out / "finetune.json").read_text())
    assert (meta["variant"], meta["num_classes"], meta["person_slot"], meta["test_kind"]) == (
        "medium",
        1,
        0,
        "night",
    )
    assert meta["suggested_conf_threshold"] > 0
    assert report["test_kind"] == "night" and report["test_frames"] == 6 and report["test_shots"] == 3
    assert report["pretrained"]["recall"] == 1.0 and report["finetuned_at_same_false_boxes"]["recall"] == 1.0
    assert "keep the pretrained detector" in format_report(report)


def coco_export(folder: Path, aspect: float = 0.4) -> Path:
    """A Roboflow-style COCO download: a train folder with two pictures, players, a disc and a cone."""
    import cv2

    split = folder / "train"
    split.mkdir(parents=True)
    images, anns = [], []
    for k in range(2):
        cv2.imwrite(str(split / f"img{k}.jpg"), np.full((200, 300, 3), 60 + 40 * k, dtype=np.uint8))
        images.append({"id": k, "file_name": f"img{k}.jpg", "width": 300, "height": 200})
        for cat, (x, y) in ((1, (20, 30)), (1, (150, 90)), (2, (100, 100)), (3, (250, 150))):
            anns.append({"id": len(anns), "image_id": k, "category_id": cat, "bbox": [x, y, 40 * aspect, 40]})
    images.append({"id": 9, "file_name": "nobody.jpg", "width": 300, "height": 200})
    cats = [{"id": 1, "name": "Players"}, {"id": 2, "name": "frisbee"}, {"id": 3, "name": "Field Marker"}]
    (split / "_annotations.coco.json").write_text(
        json.dumps({"images": images, "annotations": anns, "categories": cats})
    )
    return folder


def test_outside_people_come_from_a_coco_export(tmp_path: Path) -> None:
    found = load_coco_export(coco_export(tmp_path / "rf"))
    # Only people: the disc and the cone are not, and a picture with nobody boxed is left out.
    assert [len(x.boxes) for x in found] == [2, 2]
    assert found[0].boxes[0].tolist() == [20, 30, 36, 70]
    with pytest.raises(FinetuneError, match="frisbee"):
        load_coco_export(tmp_path / "rf", classes=frozenset({"referee"}))
    with pytest.raises(FinetuneError, match="COCO format"):
        (tmp_path / "empty").mkdir()
        load_coco_export(tmp_path / "empty")


def test_outside_people_are_trained_on_but_never_scored(
    tmp_path: Path, synthetic_video: Path, fake_profile: FootageProfile, caplog: pytest.LogCaptureFixture
) -> None:
    info = video.probe(synthetic_video)
    times = [0.3 + 0.2 * k for k in range(12)]
    images = read_frames(synthetic_video, times)
    grid = tiling.make_grid(
        info.width, info.height, fake_profile.tile_scale(info.height), 64, fake_profile.tiling.overlap
    )
    min_h, max_h = fake_profile.box_height_range(info.height)
    box_filter = BoxFilter(
        min_h, max_h, fake_profile.filters.min_aspect, fake_profile.filters.max_aspect, None
    )
    truth = [(t, detect_frame(FakeDetector(), images[t], grid, fake_profile, box_filter)[0]) for t in times]
    shots = [k // 2 for k in range(12)]
    night1 = labels_for(tmp_path / "night1.json", truth, (info.width, info.height), shots)
    night2 = labels_for(tmp_path / "night2.json", truth[:6], (info.width, info.height), shots[:6])
    seen: dict[str, Any] = {}

    def fake_trainer(dataset: Path, output: Path, options: dict[str, Any]) -> Path:
        for split in ("train", "valid"):
            seen[split] = json.loads((dataset / split / "_annotations.coco.json").read_text())
        output.mkdir(parents=True)
        (output / "checkpoint_best_total.pth").write_bytes(b"weights")
        return output / "checkpoint_best_total.pth"

    report = finetune(
        [(synthetic_video, night1)],
        (synthetic_video, night2),
        tmp_path / "out",
        fake_profile,
        "medium",
        64,
        fake_trainer,
        lambda models_dir: FakeDetector(),
        tmp_path / "models",
        extra=[coco_export(tmp_path / "rf", aspect=1.5)],
    )
    outside = [i for i in seen["train"]["images"] if i["file_name"].startswith("x")]
    assert outside and all(i["width"] == 64 for i in outside)
    ids = {i["id"] for i in outside}
    boxes = [a["bbox"] for a in seen["train"]["annotations"] if a["image_id"] in ids]
    # Drawn at the profile's player size on the tiles, whatever size the export had them.
    target = fake_profile.tiling.target_player_px
    assert boxes and abs(max(h for *_, h in boxes) - target) < 1.5
    assert not any(i["file_name"].startswith("x") for i in seen["valid"]["images"])
    assert report["extra"]["rf"]["images"] == 2 and report["test_frames"] == 6
    assert "outside images from rf" in format_report(report)
    assert "stretched" in caplog.text


def test_one_night_tests_on_held_out_shots_and_says_so(tmp_path: Path) -> None:
    from film_room_tracker.finetune import Film, plan_splits

    frames = [LabelledFrame(float(k), np.zeros((0, 4)), shot=k // 2) for k in range(24)]
    film = Film(Path("v"), Path("l"), None, frames, {})  # type: ignore[arg-type]
    plan = plan_splits([film], None)
    assert plan.test_kind == "shots"
    shots = [{f.shot for f in part} for part in (plan.train, plan.valid, plan.test)]
    assert not shots[0] & shots[1] and not shots[0] & shots[2] and not shots[1] & shots[2]
    with pytest.raises(FinetuneError, match="too few"):
        plan_splits([Film(Path("v"), Path("l"), None, frames[:1], {})], None)  # type: ignore[arg-type]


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


def test_unsure_boxes_are_neither_finds_nor_false_boxes(tmp_path: Path) -> None:
    from film_room_tracker.finetune import write_split

    truth = np.array([[0, 0, 10, 40]], dtype=np.float32)
    unsure = np.array([[100, 0, 110, 40]], dtype=np.float32)
    found = np.array([[0, 0, 10, 40], [101, 1, 109, 39]], dtype=np.float32)
    s = Scored((0, 0), found, np.array([0.9, 0.9]), truth, unsure)
    # The box on the unsure speck is not a false box.
    assert summary([s], 0.5)["false_per_frame"] == 0.0
    assert summary([Scored((0, 0), found, np.array([0.9, 0.9]), truth)], 0.5)["false_per_frame"] == 1.0

    # The tile holding the unsure box is left out of training.
    grid = tiling.make_grid(200, 100, 1.0, 100, 0.0)
    frame = LabelledFrame(1.0, truth, unsure=unsure)
    image = np.zeros((100, 200, 3), dtype=np.uint8)
    stats = write_split(tmp_path / "train", [frame], {(0, 1.0): image}, {0: grid}, keep_empty_every=1)
    assert stats == {"frames": 1, "tiles": 1, "boxes": 1}


def test_labels_carry_unsure_boxes(tmp_path: Path, synthetic_video: Path) -> None:
    info = video.probe(synthetic_video)
    path = tmp_path / "l.json"
    doc = {
        "format": "film-room-detector-labels",
        "version": 1,
        "video": {"width": info.width, "height": info.height},
        "frames": [{"t": 1.0, "shot": 0, "boxes": [], "unsure": [[0.5, 0.5, 0.1, 0.2]]}],
    }
    path.write_text(json.dumps(doc))
    [f] = load_labels(path, info)
    assert f.unsure.shape == (1, 4) and f.boxes.shape == (0, 4)


def test_people_too_short_to_track_are_not_scored() -> None:
    from film_room_tracker.finetune import scored_truth

    f = LabelledFrame(
        1.0, np.array([[0, 0, 10, 40], [50, 0, 55, 8]], dtype=np.float32), unsure=np.zeros((0, 4), np.float32)
    )
    truth, ignored = scored_truth(f, BoxFilter(12.0, 300.0, 0.6, 6.0, None))
    assert truth.tolist() == [[0, 0, 10, 40]]
    assert ignored.tolist() == [[50, 0, 55, 8]]


def test_detscore_scores_variants_and_draws_the_misses(
    tmp_path: Path, synthetic_video: Path, fake_profile: FootageProfile
) -> None:
    from film_room_tracker.finetune import detscore, format_detscore

    info = video.probe(synthetic_video)
    times = [0.5, 1.0, 1.5]
    images = read_frames(synthetic_video, times)
    grid = tiling.make_grid(
        info.width, info.height, fake_profile.tile_scale(info.height), 64, fake_profile.tiling.overlap
    )
    min_h, max_h = fake_profile.box_height_range(info.height)
    box_filter = BoxFilter(
        min_h, max_h, fake_profile.filters.min_aspect, fake_profile.filters.max_aspect, None
    )
    found = [(t, detect_frame(FakeDetector(), images[t], grid, fake_profile, box_filter)[0]) for t in times]
    # One extra person nobody can find, so there is a miss to draw.
    extra = np.array([[2, 2, 2 + min_h, 2 + 3 * min_h]], dtype=np.float32)
    truth = [(t, np.concatenate([b, extra])) for t, b in found]
    labels = labels_for(tmp_path / "l.json", truth, (info.width, info.height))
    report = detscore(
        [(synthetic_video, labels)],
        fake_profile,
        [("current", {}), ("bigger", {"tiling.target_player_px": 48})],
        64,
        FakeDetector,
        tmp_path / "out",
    )
    current = report["variants"]["current"]
    assert current["people"] == sum(len(b) for _, b in truth)
    assert current["recall"] < 1.0
    assert sum(current["missed_by_height"].values()) == 3
    assert (tmp_path / "out" / "missed-current.jpg").is_file()
    assert (tmp_path / "out" / "missed-bigger.jpg").is_file()
    assert "current" in format_detscore(report) and "bigger" in format_detscore(report)


def test_small_people_match_with_a_little_overlap_or_a_centred_box() -> None:
    from film_room_tracker.finetune import match

    small = np.array([[100, 100, 108, 120]], dtype=np.float32)  # 20 px tall
    shifted = np.array(
        [[103, 104, 111, 124]], dtype=np.float32
    )  # IoU about 0.4: a small person still matches
    assert match(shifted, small).tolist() == [True]
    big = np.array([[100, 100, 130, 180]], dtype=np.float32)  # 80 px tall
    big_shifted = np.array([[112, 116, 142, 196]], dtype=np.float32)  # IoU about 0.4: a big one does not
    assert match(big_shifted, big).tolist() == [False]
    # Centred on the person at a similar height, with little overlap (a loose box).
    loose = np.array([[96, 98, 112, 126]], dtype=np.float32)
    assert match(loose, small).tolist() == [True]
    # Centred but far too big: not the same person.
    huge = np.array([[80, 80, 128, 150]], dtype=np.float32)
    assert match(huge, small).tolist() == [False]
    # One box, two small people: only one is matched.
    two = np.array([[100, 100, 108, 120], [101, 101, 109, 121]], dtype=np.float32)
    assert match(small, two).sum() == 1
