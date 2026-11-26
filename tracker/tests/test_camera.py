from pathlib import Path

import cv2
import numpy as np
import pytest

from film_room_tracker import camera
from film_room_tracker.output import build_frames, read_document, validate
from film_room_tracker.pipeline import run_pipeline
from film_room_tracker.postprocess import Obs, RawTrack
from film_room_tracker.profiles import FootageProfile

from .test_pipeline import _spec


def _texture(w: int = 640, h: int = 360, seed: int = 3) -> np.ndarray:
    rng = np.random.default_rng(seed)
    grey = cv2.GaussianBlur(rng.integers(0, 255, (h, w), dtype=np.uint8), (5, 5), 0)
    return cv2.cvtColor(grey, cv2.COLOR_GRAY2RGB)


def _shift(rgb: np.ndarray, dx: float, dy: float) -> np.ndarray:
    h, w = rgb.shape[:2]
    m = np.float32([[1, 0, dx], [0, 1, dy]])
    return cv2.warpAffine(rgb, m, (w, h), borderMode=cv2.BORDER_REFLECT)


def test_normalize_turns_a_pixel_shift_into_a_share_of_the_frame() -> None:
    m = np.array([[2, 0, 128], [0, 2, -72], [0, 0, 2]], dtype=np.float64)
    assert camera.normalize(m, 640, 360) == pytest.approx([1, 0, 0.1, 0, 1, -0.1, 0, 0])


def test_recorder_follows_a_tilt_that_an_affine_cannot() -> None:
    base = _texture()
    tilt = np.array([[1, 0.02, 4], [0.01, 1, -3], [4e-5, 2e-5, 1]])
    moved = cv2.warpPerspective(base, tilt, (640, 360), borderMode=cv2.BORDER_REFLECT)
    rec = camera.MotionRecorder(640, 360)
    rec.update(base, cut=False)
    cam = rec.update(moved, cut=False)
    assert cam is not None
    want = camera.normalize(tilt, 640, 360)
    assert want is not None
    assert cam == pytest.approx(want, abs=2e-3)


def test_recorder_measures_a_drone_drift_and_starts_over_at_a_cut() -> None:
    base = _texture()
    rec = camera.MotionRecorder(640, 360)
    assert rec.update(base, cut=False) is None
    cam = rec.update(_shift(base, 12, -6), cut=False)
    assert cam is not None
    a, b, c, d, e, f, g, h = cam
    assert (a, b, d, e, g, h) == pytest.approx((1, 0, 0, 1, 0, 0), abs=0.01)
    assert c == pytest.approx(12 / 640, abs=0.003)
    assert f == pytest.approx(-6 / 360, abs=0.003)
    assert rec.update(_shift(base, 30, 0), cut=True) is None


def test_recorder_gives_up_on_a_blank_frame() -> None:
    rec = camera.MotionRecorder(64, 64)
    blank = np.zeros((64, 64, 3), dtype=np.uint8)
    rec.update(blank, cut=False)
    assert rec.update(blank, cut=False) is None


def test_frames_list_every_processed_frame_with_its_motion() -> None:
    tr = RawTrack(track_id=1)
    tr.obs.append(Obs(i=2, t=0.2, box=np.array([10, 10, 20, 40], dtype=np.float32), conf=0.9))
    cam = [1, 0, 0.01, 0, 1, 0, 0, 0]
    frames = build_frames([tr], 100, 100, {0: (0.0, None), 2: (0.2, cam)})
    assert [(f["i"], len(f["dets"]), f["cam"]) for f in frames] == [(0, 0, None), (2, 1, cam)]
    assert "cam" not in build_frames([tr], 100, 100)[0]


def test_pipeline_records_camera_motion(
    synthetic_video: Path, fake_profile: FootageProfile, tmp_path: Path
) -> None:
    result = run_pipeline(_spec(synthetic_video, fake_profile, tmp_path), tmp_path / "out")
    doc = read_document(result.written.result_path)
    validate("document", doc)
    assert doc["pipeline"]["camera_motion"]["method"] == camera.METHOD
    assert doc["frames"][0]["cam"] is None
    assert all("cam" in f for f in doc["frames"])
    assert len(doc["frames"]) == doc["stats"]["frames_processed"]

    still = fake_profile.camera.model_copy(update={"enabled": False})
    off = fake_profile.model_copy(update={"camera": still})
    result = run_pipeline(_spec(synthetic_video, off, tmp_path), tmp_path / "off")
    doc = read_document(result.written.result_path)
    assert "camera_motion" not in doc["pipeline"]
    assert all("cam" not in f for f in doc["frames"])
