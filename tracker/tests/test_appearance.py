import base64
import gzip
import json
from pathlib import Path

import cv2
import numpy as np
import pytest

from film_room_tracker import appearance
from film_room_tracker.appearance import Looks, raw_features
from film_room_tracker.output import validate
from film_room_tracker.pipeline import PipelineSpec, run_pipeline
from film_room_tracker.profiles import FootageProfile
from film_room_tracker.relook import add_looks

from .conftest import DEFAULT_PLAYERS, LIGHT, write_synthetic_video

GRASS = (150, 140, 60)  # the yellow of grass under the lights


def _person(
    shirt: tuple[int, int, int], shorts: tuple[int, int, int], h: int = 40, w: int = 24
) -> np.ndarray:
    """A frame with one person: grass all round, head, shirt, shorts and legs (box x 10..10+w/2+...)."""
    img = np.full((h + 20, w + 20, 3), GRASS, dtype=np.uint8)
    x1, x2 = 10 + w // 4, 10 + w - w // 4
    img[10 : 10 + h // 6, x1:x2] = (90, 60, 40)  # hair and face
    img[10 + h // 6 : 10 + h // 2, x1:x2] = shirt
    img[10 + h // 2 : 10 + (2 * h) // 3, x1:x2] = shorts
    img[10 + (2 * h) // 3 : 10 + h, x1 + 2 : x2 - 2] = (200, 160, 130)  # legs
    return img


def _look(
    shirt: tuple[int, int, int], shorts: tuple[int, int, int], noise: int = 0, seed: int = 0
) -> np.ndarray:
    img = _person(shirt, shorts).astype(np.int16)
    img += np.random.default_rng(seed).integers(-noise, noise + 1, img.shape, dtype=np.int16)
    raw = raw_features(np.clip(img, 0, 255).astype(np.uint8), np.array([10, 10, 34, 50]), 1.0)
    assert raw is not None
    return appearance.project(raw)


def test_people_dressed_differently_are_far_apart_and_the_same_person_is_close() -> None:
    red = _look((200, 30, 30), (20, 20, 20))
    red_again = _look((200, 30, 30), (20, 20, 20), noise=8, seed=1)
    white = _look((235, 235, 230), (20, 20, 20))
    red_white_shorts = _look((200, 30, 30), (235, 235, 235))
    assert red.shape == (appearance.lda().dims,)
    same = float(np.linalg.norm(red - red_again))
    assert same < 2.0
    assert float(np.linalg.norm(red - white)) > 2 * same + 2
    assert float(np.linalg.norm(red - red_white_shorts)) > 2 * same + 1


def test_a_box_too_small_to_read_has_no_features() -> None:
    img = _person((200, 30, 30), (20, 20, 20))
    assert raw_features(img, np.array([10, 10, 20, 10 + appearance.MIN_BOX_PX - 1]), None) is None
    raw = raw_features(img, np.array([10, 10, 34, 50]), None)
    assert raw is not None and np.isnan(raw[-2])  # no relative height without enough people
    assert np.isfinite(appearance.project(raw)).all()


def test_a_track_is_sampled_twice_a_second_and_needs_three_samples() -> None:
    img = _person((200, 30, 30), (20, 20, 20))
    box = np.array([10, 10, 34, 50])
    looks = Looks.empty()
    for k in range(
        40
    ):  # 15 frames a second for 2.6 s: every 8th frame is at least 0.5 s after the last sample
        t = k / 15
        if looks.due(t):
            looks.add(t, img, box, 1.0)
    assert looks.times == pytest.approx([0, 8 / 15, 16 / 15, 24 / 15, 32 / 15])
    assert looks.as_dict() is not None and looks.as_dict()["samples"] == 5  # type: ignore[index]
    few = Looks.empty()
    few.add(0.0, img, box, 1.0)
    few.add(0.5, img, box, 1.0)
    assert few.vector() is None and few.as_dict() is None


def test_thumbnail_strip_spreads_three_pictures_over_the_track_and_stays_small() -> None:
    looks = Looks.empty()
    box = np.array([10, 10, 34, 50])
    for k in range(200):  # 100 s, a picture every 2 s at most, thinned to at most THUMB_KEEP
        looks.add(k * 0.5, _person((200, 30, 30), (20, 20, 20)), box, 1.0)
    assert len(looks.crops) <= appearance.THUMB_KEEP
    assert looks.crops[0][0] == 0.0 and looks.crops[-1][0] > 80
    jpeg = looks.thumbnail()
    assert jpeg is not None and len(jpeg) < 16_000
    strip = cv2.imdecode(np.frombuffer(jpeg, np.uint8), cv2.IMREAD_COLOR)
    assert strip.shape[0] == appearance.THUMB_H
    # Three pictures of a box about 0.6 as wide as tall (with its margins), and the gaps between them.
    assert strip.shape[1] > 3 * appearance.THUMB_H * 0.5
    # The shirt is red: OpenCV decodes BGR.
    shirt = strip[appearance.THUMB_H // 3, strip.shape[1] // 6]
    assert shirt[2] > 150 and shirt[0] < 90


def test_stitched_tracks_keep_both_parts_looks() -> None:
    a, b = Looks.empty(), Looks.empty()
    img, box = _person((200, 30, 30), (20, 20, 20)), np.array([10, 10, 34, 50])
    for k in range(4):
        a.add(k * 0.5, img, box, 1.0)
        b.add(10 + k * 0.5, img, box, 1.0)
    a.extend(b)
    assert len(a.vectors) == 8 and a.times[-1] == 11.5
    assert [t for t, _ in a.crops] == [0.0, 10.0]


def _spec(video: Path, profile: FootageProfile, tmp_path: Path) -> PipelineSpec:
    return PipelineSpec(
        job_id="trk_looks",
        source_path=str(video),
        profile=profile,
        detector="fake",
        models_dir=str(tmp_path / "models"),
    )


def _chunks(out: Path) -> list[dict]:
    return [json.loads(gzip.decompress(p.read_bytes())) for p in sorted((out / "chunks").glob("*.json.gz"))]


def test_pipeline_writes_a_look_per_track_and_a_thumbnail_where_each_track_starts(
    synthetic_video: Path, fake_profile: FootageProfile, tmp_path: Path
) -> None:
    out = tmp_path / "out"
    result = run_pipeline(_spec(synthetic_video, fake_profile, tmp_path), out)
    header = result.header
    assert header["pipeline"]["appearance"]["method"] == appearance.METHOD
    assert header["pipeline"]["appearance"]["dims"] == appearance.lda().dims
    assert header["pipeline"]["appearance"]["wall_sec"] >= 0
    looks = {t["track_id"]: t["appearance"] for t in header["tracks"]}
    assert len(looks) == len(DEFAULT_PLAYERS) and all(looks.values())
    # The light shirts look alike, and unlike the dark ones.
    shirt = {}
    for t in header["tracks"]:
        first = next(f for f in result_frames(out) if any(d["track_id"] == t["track_id"] for d in f["dets"]))
        x = next(d for d in first["dets"] if d["track_id"] == t["track_id"])["box"][0] * 320
        player = min(DEFAULT_PLAYERS, key=lambda p: abs(p.x0 - x))
        shirt[t["track_id"]] = player.color == LIGHT
    vec = {tid: np.array(v["vector"]) for tid, v in looks.items()}  # type: ignore[index]
    light = [tid for tid, is_light in shirt.items() if is_light]
    dark = [tid for tid, is_light in shirt.items() if not is_light]
    assert np.linalg.norm(vec[light[0]] - vec[light[1]]) < np.linalg.norm(vec[light[0]] - vec[dark[0]])
    thumbs = [th for c in _chunks(out) for th in c.get("thumbs", [])]
    assert sorted(th["track_id"] for th in thumbs) == sorted(looks)
    assert all(base64.b64decode(th["jpeg"])[:2] == b"\xff\xd8" for th in thumbs)
    for c in _chunks(out):
        validate("chunk", c)


def result_frames(out: Path) -> list[dict]:
    return [f for c in _chunks(out) for f in c["frames"]]


def test_appearance_can_be_turned_off(
    synthetic_video: Path, fake_profile: FootageProfile, tmp_path: Path
) -> None:
    profile = fake_profile.with_overrides({"appearance.enabled": False})
    out = tmp_path / "out"
    header = run_pipeline(_spec(synthetic_video, profile, tmp_path), out).header
    assert "appearance" not in header["pipeline"]
    assert all("appearance" not in t for t in header["tracks"])
    assert not any("thumbs" in c for c in _chunks(out))


def test_looks_adds_appearance_to_an_older_result_without_touching_its_tracks(
    synthetic_video: Path, fake_profile: FootageProfile, tmp_path: Path
) -> None:
    out = tmp_path / "old"
    run_pipeline(
        _spec(synthetic_video, fake_profile.with_overrides({"appearance.enabled": False}), tmp_path), out
    )
    before = json.loads((out / "header.json").read_text())
    frames_before = result_frames(out)

    header = add_looks(out, synthetic_video, tmp_path / "new")
    assert header["pipeline"]["appearance"]["method"] == appearance.METHOD
    assert all(t["appearance"] for t in header["tracks"])
    assert [t["track_id"] for t in header["tracks"]] == [t["track_id"] for t in before["tracks"]]
    assert result_frames(tmp_path / "new") == frames_before
    assert len([th for c in _chunks(tmp_path / "new") for th in c.get("thumbs", [])]) == len(before["tracks"])

    # The same looks as tracking with appearance on, give or take the rounding of the stored boxes.
    fresh = run_pipeline(_spec(synthetic_video, fake_profile, tmp_path), tmp_path / "fresh").header
    for a, b in zip(header["tracks"], fresh["tracks"], strict=True):
        assert np.linalg.norm(np.array(a["appearance"]["vector"]) - np.array(b["appearance"]["vector"])) < 0.5

    # In place, and only from the very file that was tracked.
    add_looks(out, synthetic_video, out)
    assert json.loads((out / "header.json").read_text())["pipeline"]["appearance"]
    other = write_synthetic_video(tmp_path / "other.mp4", DEFAULT_PLAYERS[:2])
    with pytest.raises(ValueError, match="not the file this result was tracked from"):
        add_looks(out, other, tmp_path / "nope")


def test_a_track_also_says_how_it_looks_at_its_start_and_at_its_end() -> None:
    """The tracker swapped someone in near the end: the end look shows them, the whole one the player."""
    red, white = _person((200, 30, 30), (20, 20, 20)), _person((235, 235, 230), (20, 20, 20))
    box = np.array([10, 10, 34, 50])
    looks = Looks.empty()
    for k in range(20):  # 10 s, the last 3 s someone else
        looks.add(k * 0.5, red if k < 14 else white, box, 1.0)
    out = looks.as_dict()
    assert out is not None and set(out) == {"vector", "samples", "first", "last"}
    whole, first, last = (np.array(out[k]) for k in ("vector", "first", "last"))  # type: ignore[arg-type]
    assert np.linalg.norm(first - whole) < 0.5
    assert np.linalg.norm(last - whole) > 2
    # A single box in its first and last 3 s is too little: no first or last look.
    short = Looks.empty()
    for k in range(3):
        short.add(k * 4.0, red, box, 1.0)
    assert set(short.as_dict() or {}) == {"vector", "samples"}
