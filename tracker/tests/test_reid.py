"""reid.py without PyTorch: crops, the coach's names, and writing looks into a result with a fake network."""

import json
import os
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
        assert len(v) == reid.DIMS and abs(np.linalg.norm(v) - 1) < 0.05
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
    crops = reid.named_crops(out, synthetic_video, path)
    assert len(crops.images) == len(crops) > 0 and set(crops.players) == {"p1"}
    assert set(crops.weights) == {1.0}

    export["tracks"][0]["firstT"] += 5
    path.write_text(json.dumps(export))
    with pytest.raises(ValueError, match="another tracking"):
        reid.load_names(path, header)


def test_confirmed_names_weigh_more_and_not_them_tracks_are_kept(
    synthetic_video: Path, fake_profile: FootageProfile, tmp_path: Path
) -> None:
    out = tmp_path / "run"
    header = run_pipeline(_spec(synthetic_video, fake_profile, tmp_path), out).header
    a, b = header["tracks"][0], header["tracks"][1]
    export = {
        "tracks": [{"trackId": t["track_id"], "firstT": t["first_t"]} for t in (a, b)],
        "hidden": [],
        "labels": [{"trackId": a["track_id"], "playerId": "p1", "startT": a["first_t"], "endT": a["last_t"]}],
        "nameChecks": [{"trackId": a["track_id"], "playerId": "p1"}],
        "rejected": [{"playerId": "p1", "trackIds": [b["track_id"]]}],
    }
    path = tmp_path / "names.json"
    path.write_text(json.dumps(export))
    crops = reid.named_crops(out, synthetic_video, path, confirmed_weight=3.0)
    named = [k for k, p in enumerate(crops.players) if p == "p1"]
    not_them = [k for k, p in enumerate(crops.players) if p == ""]
    assert named and not_them
    assert all(crops.weights[k] == 3.0 for k in named)
    assert all(crops.weights[k] == 0.0 and crops.not_players[k] == {"p1"} for k in not_them)


needs_torch = pytest.mark.skipif(
    not os.environ.get("TRACKER_TEST_ML"), reason="set TRACKER_TEST_ML=1 with PyTorch installed"
)


@pytest.mark.ml
@needs_torch
def test_train_learns_from_names_and_not_them_and_records_the_films(
    synthetic_video: Path, fake_profile: FootageProfile, tmp_path: Path
) -> None:
    pytest.importorskip("torch")
    out = tmp_path / "run"
    header = run_pipeline(_spec(synthetic_video, fake_profile, tmp_path), out).header
    tracks = header["tracks"][:3]
    export = {
        "tracks": [{"trackId": t["track_id"], "firstT": t["first_t"]} for t in tracks],
        "hidden": [],
        "labels": [
            {"trackId": t["track_id"], "playerId": f"p{k}", "startT": t["first_t"], "endT": t["last_t"]}
            for k, t in enumerate(tracks[:2])
        ],
        "nameChecks": [{"trackId": tracks[0]["track_id"], "playerId": "p0"}],
        "rejected": [{"playerId": "p0", "trackIds": [tracks[2]["track_id"]]}],
    }
    names = tmp_path / "names.json"
    names.write_text(json.dumps(export))
    model = tmp_path / "reid.pt"
    report = reid.train([(out, synthetic_video, names)], model, epochs=1, batch=4)
    assert report["players"] == 2 and report["confirmed_crops"] > 0 and report["not_them_crops"] > 0
    assert reid.trained_on(model) == [header["video"]["sha256"]]


@pytest.mark.ml
@needs_torch
def test_loss_weighs_names_and_pushes_away_from_not_them() -> None:
    torch = pytest.importorskip("torch")

    logits = torch.tensor([[2.0, 0.0], [0.0, 0.0], [3.0, 0.0]], requires_grad=True)
    labels = torch.tensor([0, 1, -1])
    not_mask = torch.tensor([[False, False], [False, False], [True, False]])
    plain = reid._loss(logits, labels, torch.tensor([1.0, 1.0, 0.0]), torch.zeros(3, 2, dtype=torch.bool))
    heavy = reid._loss(logits, labels, torch.tensor([3.0, 1.0, 0.0]), torch.zeros(3, 2, dtype=torch.bool))
    # The well-classified crop weighs more, so the mean loss drops.
    assert float(heavy) < float(plain)
    pushed = reid._loss(logits, labels, torch.tensor([1.0, 1.0, 0.0]), not_mask)
    assert float(pushed) > float(plain)
    pushed.backward()
    # The unnamed crop is pushed off the player it is not.
    assert logits.grad is not None and float(logits.grad[2, 0]) > 0


def _frames_crossing() -> list[dict]:
    """Tracks 1 and 2 overlap from 4 to 5 s, apart before and after; track 3 stays away."""
    frames = []
    for k in range(0, 100):
        t = k / 10
        sep = 0.0 if 4 <= t <= 5 else 0.1
        frames.append(
            {
                "i": k,
                "t": t,
                "dets": [
                    {"track_id": 1, "box": [0.5 - sep, 0.5, 0.02, 0.06]},
                    {"track_id": 2, "box": [0.5 + sep, 0.5, 0.02, 0.06]},
                    {"track_id": 3, "box": [0.1, 0.1, 0.02, 0.06]},
                ],
            }
        )
    return frames


def test_crossings_are_pairs_that_overlapped_and_came_apart() -> None:
    assert [(a, b) for a, b, *_ in reid.crossings(_frames_crossing())] == [(1, 2)]


def test_a_crossing_is_checked_when_each_track_looks_like_the_other_before() -> None:
    red, blue = np.eye(reid.DIMS)[0], np.eye(reid.DIMS)[1]

    def samples(after_1: np.ndarray, after_2: np.ndarray) -> dict[int, list[tuple[float, np.ndarray]]]:
        before = [t / 2 for t in range(0, 8)]
        after = [t / 2 for t in range(11, 20)]
        return {
            1: [(t, red) for t in before] + [(t, after_1) for t in after],
            2: [(t, blue) for t in before] + [(t, after_2) for t in after],
        }

    spans = {1: (0.0, 9.9), 2: (0.0, 9.9), 3: (0.0, 9.9)}
    swapped = reid.swap_checks(_frames_crossing(), samples(blue, red), spans)
    assert [(c["a"], c["b"]) for c in swapped] == [(1, 2)] and swapped[0]["ratio"] < 0.1
    assert reid.swap_checks(_frames_crossing(), samples(red, blue), spans) == []
    # A track that ends at the crossing is a break, not a swap.
    assert reid.swap_checks(_frames_crossing(), samples(blue, red), {**spans, 2: (0.0, 5.0)}) == []
