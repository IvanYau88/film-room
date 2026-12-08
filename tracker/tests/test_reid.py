"""reid.py without PyTorch: crops, the coach's names, and writing looks into a result with a fake network."""

import json
import math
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


# ---- retraining: crops of two people, link numbers per model, the held-out gate ----


def test_overlap_share_is_the_most_of_a_box_another_covers() -> None:
    assert reid.overlap_share([0, 0, 1, 1], []) == 0.0
    assert reid.overlap_share([0, 0, 1, 1], [[0.5, 0, 1, 1], [0.9, 0.9, 1, 1]]) == pytest.approx(0.5)
    assert reid.overlap_share([0, 0, 1, 1], [[2, 2, 1, 1]]) == 0.0


def test_link_numbers_cross_between_the_same_and_different_player_distances() -> None:
    links = reid.fit_links([-1.0, -0.8, -0.9, -1.1], [0.2, 0.3, 0.1, 0.25, 0.15])
    assert links["look_same"]["mean"] == pytest.approx(-0.95, abs=1e-3)
    assert links["look_diff"]["mean"] == pytest.approx(0.2, abs=1e-3)
    cross = math.log(links["end_look_max_distance"])
    assert -0.95 < cross < 0.2
    assert (links["same_pairs"], links["diff_pairs"]) == (4, 5)


def _names_for(header: dict, path: Path) -> Path:
    """Every track named, by its rank across the frame where it starts within its shot: p0 is leftmost."""
    cuts = header.get("scene_cuts") or []
    shot = lambda t: sum(1 for c in cuts if c <= t["first_t"])  # noqa: E731
    labels = []
    for s in {shot(t) for t in header["tracks"]}:
        here = sorted((t for t in header["tracks"] if shot(t) == s), key=lambda t: t["first_t"])
        for k, t in enumerate(here):
            labels.append(
                {"trackId": t["track_id"], "playerId": f"p{k}", "startT": t["first_t"], "endT": t["last_t"]}
            )
    path.write_text(json.dumps({"tracks": [], "hidden": [], "labels": labels}))
    return path


def test_evaluate_scores_named_tracks_from_earlier_shots_and_fits_link_numbers(
    fake_profile: FootageProfile, tmp_path: Path
) -> None:
    from .conftest import DEFAULT_PLAYERS, write_synthetic_video

    video = write_synthetic_video(
        tmp_path / "cut.mp4", DEFAULT_PLAYERS, seconds=6.0, cut=(3.0, DEFAULT_PLAYERS)
    )
    out = tmp_path / "run"
    header = run_pipeline(_spec(video, fake_profile, tmp_path), out).header
    names = _names_for(header, tmp_path / "names.json")
    scored = reid.evaluate(_mean_colour, out, video, names)
    assert 0.0 <= scored["right_first"] <= 1.0
    assert set(scored["right_at"]) == {"50", "75", "90"}
    links = scored["links"]
    assert links["same_pairs"] > 0 and links["diff_pairs"] > 0
    assert links["end_look_max_distance"] > 0


def test_embed_writes_the_models_own_link_numbers(
    synthetic_video: Path, fake_profile: FootageProfile, tmp_path: Path
) -> None:
    out = tmp_path / "old"
    run_pipeline(_spec(synthetic_video, fake_profile, tmp_path), out)

    def model(images: np.ndarray) -> np.ndarray:
        return _mean_colour(images)

    model.links = reid.fit_links([-1.0, -0.8, -0.9], [0.2, 0.3, 0.1])  # type: ignore[attr-defined]
    header = reid.embed(out, synthetic_video, model, tmp_path / "new", model_id="abc123")
    validate("header", header)
    assert header["pipeline"]["appearance"]["links"]["same_pairs"] == 3
    # A model without them writes none, and the app uses the method's own numbers.
    plain = reid.embed(out, synthetic_video, _mean_colour, tmp_path / "plain")
    assert "links" not in plain["pipeline"]["appearance"]


@pytest.mark.ml
@needs_torch
def test_batch_hard_pushes_apart_the_closest_other_player() -> None:
    torch = pytest.importorskip("torch")
    emb = torch.tensor([[1.0, 0.0], [0.9, 0.1], [0.95, 0.05], [0.0, 1.0]])
    labels = torch.tensor([0, 0, 1, 1])
    assert float(reid._batch_hard(emb, labels, 0.3)) > 0
    apart = torch.tensor([[1.0, 0.0], [0.99, 0.01], [0.0, 1.0], [0.01, 0.99]])
    assert float(reid._batch_hard(apart, labels, 0.3)) == 0.0


@pytest.mark.ml
@needs_torch
def test_retrain_saves_link_numbers_and_sets_aside_a_worse_model(
    synthetic_video: Path, fake_profile: FootageProfile, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    pytest.importorskip("torch")
    from .conftest import DEFAULT_PLAYERS, write_synthetic_video

    train_run = tmp_path / "train"
    header = run_pipeline(_spec(synthetic_video, fake_profile, tmp_path), train_run).header
    names = _names_for(header, tmp_path / "names-train.json")
    held_video = write_synthetic_video(
        tmp_path / "held.mp4", DEFAULT_PLAYERS, seconds=6.0, cut=(3.0, DEFAULT_PLAYERS)
    )
    held_run = tmp_path / "held"
    held_header = run_pipeline(_spec(held_video, fake_profile, tmp_path / "m2"), held_run).header
    held = (held_run, held_video, _names_for(held_header, tmp_path / "names-held.json"))

    with pytest.raises(ValueError, match="held-out film is also a training film"):
        reid.train(
            [(train_run, synthetic_video, names)],
            tmp_path / "x.pt",
            holdout=(train_run, synthetic_video, names),
        )

    baseline = tmp_path / "current.pt"
    reid.train([(train_run, synthetic_video, names)], baseline, epochs=1, batch=8, recipe="v1")
    model = tmp_path / "new.pt"
    report = reid.train(
        [(train_run, synthetic_video, names)], model, epochs=1, batch=8, recipe="v2", holdout=held
    )
    assert report["recipe"] == "v2" and "holdout" in report
    v3 = reid.train([(train_run, synthetic_video, names)], tmp_path / "v3.pt", epochs=1, batch=8, recipe="v3")
    assert v3["recipe"] == "v3"
    cache = tmp_path / "cache"
    pairs = reid.train(
        [(train_run, synthetic_video, names)],
        tmp_path / "pairs.pt",
        epochs=1,
        batch=8,
        recipe="pairs",
        cache=cache,
        pseudo=baseline,
        holdout=held,
    )
    assert "pseudo_tracks" in pairs and len(list(cache.glob("*.npz"))) == 2
    attn = reid.train(
        [(train_run, synthetic_video, names)],
        tmp_path / "attn.pt",
        epochs=1,
        batch=8,
        recipe="v1+attn",
        cache=cache,
        holdout=held,
    )
    # Scored with the learned pooling and, on the same network, with the plain mean.
    assert attn["pool_tracks"] > 0 and "holdout_mean" in attn and "pool_changed" in attn
    embedder, _ = reid.load_embedder(model)
    assert embedder.links["same_pairs"] > 0  # type: ignore[attr-defined]

    # Clearly worse than the model in use, track by track on the held-out film (scored first, then the
    # baseline): set aside. 12 tracks the baseline had right and the new one wrong, none the other way.
    real = reid.score_samples
    per = iter([{t: False for t in range(12)}, {t: True for t in range(12)}])
    monkeypatch.setattr(reid, "score_samples", lambda *a, **k: real(*a, **k) | {"per_track": next(per)})
    worse = tmp_path / "worse.pt"
    report = reid.train(
        [(train_run, synthetic_video, names)], worse, epochs=1, batch=8, holdout=held, baseline=baseline
    )
    assert "rejected" in report and not worse.exists() and (tmp_path / "worse.rejected.pt").exists()


def test_the_gate_only_rejects_a_clear_loss() -> None:
    assert reid.sign_test(0, 0) == 1.0
    assert reid.sign_test(5, 3) > 0.3  # a few tracks either way: noise
    assert reid.sign_test(12, 0) < 0.001
    assert reid.sign_test(3, 12) > 0.9


@pytest.mark.ml
@needs_torch
def test_centroid_term_is_zero_when_each_player_sits_on_one_point() -> None:
    torch = pytest.importorskip("torch")
    labels = torch.tensor([0, 0, 1, 1, -1])
    tight = torch.tensor([[1.0, 0.0], [2.0, 0.0], [0.0, 1.0], [0.0, 3.0], [5.0, 5.0]])
    assert float(reid._centroid(tight, labels)) == pytest.approx(0.0, abs=1e-6)
    spread = torch.tensor([[1.0, 0.0], [0.0, 1.0], [0.0, 1.0], [1.0, 0.0], [5.0, 5.0]])
    assert float(reid._centroid(spread, labels)) > 1.0


def test_recipes_are_a_base_and_parts() -> None:
    assert reid.recipe_parts("v1") == frozenset()
    assert reid.recipe_parts("v1+night+pk") == {"night", "pk"}
    assert "supcon" in reid.recipe_parts("pairs")
    with pytest.raises(ValueError, match="need"):
        reid.recipe_parts("v1+centroid")
    with pytest.raises(ValueError, match="use one of"):
        reid.recipe_parts("v9")


def test_film_crops_are_cut_once_and_reused(
    synthetic_video: Path, fake_profile: FootageProfile, tmp_path: Path
) -> None:
    out = tmp_path / "run"
    header = run_pipeline(_spec(synthetic_video, fake_profile, tmp_path), out).header
    names = _names_for(header, tmp_path / "names.json")
    cache = tmp_path / "cache"
    _, _, first = reid.film_samples(out, synthetic_video, names, cache)
    assert first and len(list(cache.glob("*.npz"))) == 1
    gone = tmp_path / "gone.mp4"  # the video is not read again
    _, _, again = reid.film_samples(out, gone, names, cache)
    assert [(x.track_id, x.t) for x in again] == [(x.track_id, x.t) for x in first]
    assert np.array_equal(again[0].image, first[0].image)


def test_pseudo_labels_take_only_sure_unnamed_tracks() -> None:
    def sample(tid: int, colour: int) -> list[reid.Sample]:
        img = np.full((reid.CROP_H, reid.CROP_W, 3), colour, np.uint8)
        return [reid.Sample(tid, 0.5 * k + tid * 10, img) for k in range(4)]

    def look(images: np.ndarray) -> np.ndarray:
        out = np.zeros((len(images), reid.DIMS), np.float32)
        v = images[:, 0, 0, 0].astype(np.float32) / 255
        out[:, 0], out[:, 1] = v, 1 - v
        return out

    header = {"tracks": [{"track_id": t, "first_t": t * 10.0, "last_t": t * 10.0 + 2} for t in range(1, 6)]}
    names = reid.Names(
        {1: [(10.0, 12.0, "a")], 2: [(20.0, 22.0, "b")]},
        rejected={5: frozenset({"a"})},
    )
    # 3 looks just like a, 4 is halfway (unsure), 5 looks like a but the coach said it is not a.
    samples = sample(1, 255) + sample(2, 0) + sample(3, 250) + sample(4, 128) + sample(5, 255)
    crops, n = reid.pseudo_crops(look, header, names, samples, margin=0.4)
    assert n == 1 and set(crops.players) == {"a"} and len(crops) == 4
    assert all(w == reid.PSEUDO_WEIGHT for w in crops.weights)


@pytest.mark.ml
@needs_torch
def test_supcon_is_low_when_players_sit_apart() -> None:
    torch = pytest.importorskip("torch")
    labels = torch.tensor([0, 0, 1, 1])
    apart = torch.tensor([[1.0, 0.0], [0.99, 0.01], [0.0, 1.0], [0.01, 0.99]])
    mixed = torch.tensor([[1.0, 0.0], [0.0, 1.0], [0.99, 0.01], [0.01, 0.99]])
    assert float(reid._supcon(apart, labels, 0.07)) < float(reid._supcon(mixed, labels, 0.07))


@pytest.mark.ml
@needs_torch
@pytest.mark.parametrize("backbone", ["siglip", "dinov2"])
def test_timm_backbones_embed_crops_and_load_back_from_a_model_file(backbone: str, tmp_path: Path) -> None:
    """Built without downloading weights: 64-number looks come out, and a saved model loads as reid-clip."""
    torch = pytest.importorskip("torch")
    pytest.importorskip("timm")
    net = reid._pretrained_net(3, backbone, pretrained=False).eval()
    images = np.random.default_rng(0).integers(0, 255, (2, reid.CROP_H, reid.CROP_W, 3), dtype=np.uint8)
    with torch.no_grad():
        emb = net.embed(reid._to_tensor(images))
    assert tuple(emb.shape) == (2, reid.DIMS)
    state = {
        k: v.half() if v.is_floating_point() else v
        for k, v in net.state_dict().items()
        if not k.startswith("cls.")
    }
    path = tmp_path / "m.pt"
    doc = {"method": reid.CLIP_METHOD, "version": reid.CLIP_VERSION, "backbone": backbone, "dims": reid.DIMS}
    torch.save({**doc, "state": state}, path)
    embedder, _ = reid.load_embedder(path)
    looks = embedder(images)
    assert looks.shape == (2, reid.DIMS)
    assert np.allclose(np.linalg.norm(looks, axis=1), 1, atol=1e-3)


def test_pooled_is_the_mean_without_a_pool_and_weighs_crops_with_one() -> None:
    v = np.array([[1.0, 0.0], [0.0, 1.0], [0.0, 1.0]])
    o = np.array([0.0, 0.0, 0.9])
    assert np.allclose(reid.pooled(v, o, None), reid._unit(v.mean(0)))
    # Covered crops weigh less with a negative overlap weight: the first crop counts for more.
    assert reid.pooled(v, o, {"w": [0.0, 0.0], "overlap": -5.0})[0] > reid.pooled(v, o, None)[0]
    # A strong weight on the first direction picks the first crop.
    assert np.allclose(reid.pooled(v, o, {"w": [50.0, 0.0], "overlap": 0.0}), [1.0, 0.0], atol=1e-6)


@pytest.mark.ml
@needs_torch
def test_fit_pool_learns_to_skip_crops_that_show_someone_else(tmp_path: Path) -> None:
    """Tracks of two players whose crops are partly someone else, marked by a high overlap: the learned
    pooling weighs those crops down, and the model file carries it."""
    torch = pytest.importorskip("torch")
    net = reid._net(2)
    path = tmp_path / "m.pt"
    state = {k: v for k, v in net.state_dict().items() if not k.startswith("cls.")}
    torch.save({"method": reid.METHOD, "version": reid.VERSION, "dims": reid.DIMS, "state": state}, path)
    rng = np.random.default_rng(0)
    red = np.zeros((reid.CROP_H, reid.CROP_W, 3), np.uint8)
    red[..., 0] = 220
    blue = np.zeros_like(red)
    blue[..., 2] = 220
    sets = []
    for k in range(40):
        own, other = (red, blue) if k % 2 == 0 else (blue, red)
        images = np.stack([own] * 5 + [other] * 3) + rng.integers(0, 20, (8, *red.shape), dtype=np.uint8)
        overlaps = np.array([0.0] * 5 + [0.8] * 3, np.float32)
        sets.append(("ann" if k % 2 == 0 else "bo", images, overlaps))
    report = reid.fit_pool(path, sets)
    assert report["pool_tracks"] == 40
    assert report["pool_loss"][1] < report["pool_loss"][0]
    embedder, _ = reid.load_embedder(path)
    assert embedder.pool is not None and embedder.pool["overlap"] < 0


def _frames_steal() -> list[dict[str, object]]:
    """Track 1 walks right; track 2 walks into it and stops at 5 s (its own track ends there)."""
    frames = []
    for k in range(0, 120):
        t = k / 10
        dets = [{"track_id": 1, "box": [0.3 + 0.01 * t, 0.5, 0.02, 0.06]}]
        if t <= 5:
            dets.append({"track_id": 2, "box": [0.3 + 0.01 * t + 0.02 * (5 - t), 0.5, 0.02, 0.06]})
        frames.append({"i": k, "t": t, "dets": dets})
    return frames


def test_approaches_are_close_centres_from_each_side() -> None:
    near = reid.approaches(_frames_steal())
    assert {(a, b) for a, b, *_ in near} == {(1, 2), (2, 1)}
    # Far apart all along: none.
    far = [
        {
            "i": k,
            "t": k / 10,
            "dets": [
                {"track_id": 1, "box": [0.1, 0.5, 0.02, 0.06]},
                {"track_id": 2, "box": [0.8, 0.5, 0.02, 0.06]},
            ],
        }
        for k in range(50)
    ]
    assert reid.approaches(far) == []


def test_a_switch_check_finds_a_track_that_looks_like_someone_else_after_an_approach() -> None:
    red, blue = np.eye(reid.DIMS)[0], np.eye(reid.DIMS)[1]
    rng = np.random.default_rng(0)

    def noisy(v: np.ndarray) -> np.ndarray:
        return reid._unit(v + 0.05 * rng.standard_normal(reid.DIMS))

    times = [t / 4 for t in range(0, 48)]
    spans = {1: (0.0, 11.9), 2: (0.0, 5.0)}
    # Track 1 is red, and blue after the approach with 2 (whose track ends there): the tracker took over.
    switched = {
        1: [(t, noisy(red if t < 5 else blue)) for t in times],
        2: [(t, noisy(blue)) for t in times if t <= 5],
    }
    [check] = reid.switch_checks(_frames_steal(), switched, spans)
    assert check["track"] == 1 and check["score"] > 2 * reid.SWITCH_KEEP
    # Red all along: nothing to check.
    same = {1: [(t, noisy(red)) for t in times], 2: switched[2]}
    assert reid.switch_checks(_frames_steal(), same, spans) == []
