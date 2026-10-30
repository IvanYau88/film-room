from pathlib import Path

import numpy as np

from film_room_tracker.output import read_document
from film_room_tracker.pipeline import PipelineSpec, run_pipeline
from film_room_tracker.postprocess import StitchParams, stitch
from film_room_tracker.profiles import FootageProfile
from film_room_tracker.scenes import SceneCutDetector

from .conftest import DARK, DEFAULT_PLAYERS, LIGHT, Player, write_synthetic_video
from .test_postprocess import track


def _frame(level: int, shift: int = 0) -> np.ndarray:
    img = np.full((108, 192, 3), level, dtype=np.uint8)
    img[40:60, 50 + shift : 70 + shift] = 255  # a moving bright patch, like a player crossing
    return img


def test_detects_a_jump_but_not_steady_motion() -> None:
    det = SceneCutDetector(min_diff=6.0, min_ratio=4.0)
    assert not det.is_cut(_frame(40))
    assert not any(det.is_cut(_frame(40, shift)) for shift in range(1, 30))
    assert det.is_cut(_frame(110))
    assert not det.is_cut(_frame(110, 1))


def test_a_slow_change_is_not_a_cut() -> None:
    det = SceneCutDetector(min_diff=6.0, min_ratio=4.0)
    assert not any(det.is_cut(_frame(40 + k)) for k in range(0, 60, 2))


def test_stitch_never_joins_across_a_cut() -> None:
    a = track(1, 0, 2, 0, 20)
    b = track(2, 2.6, 4, 52, 20)
    assert stitch([a, b], StitchParams(max_gap_sec=1.5, max_dist_box_h=1.5, scene_cuts=(2.3,)))[1] == 0


def test_tracking_starts_over_at_a_cut(tmp_path: Path, fake_profile: FootageProfile) -> None:
    # After the cut, players stand where others stood before it: without a reset their IDs would carry over.
    after = [
        Player(p.box_at(2.0)[0] + 2, p.box_at(2.0)[1], 0, 0, p.w, p.h, LIGHT if p.color == DARK else DARK)
        for p in DEFAULT_PLAYERS
    ]
    video = write_synthetic_video(
        tmp_path / "two-flights.mp4", DEFAULT_PLAYERS, seconds=4.0, cut=(2.0, after)
    )
    spec = PipelineSpec(
        job_id="trk_cut",
        source_path=str(video),
        profile=fake_profile,
        detector="fake",
        models_dir=str(tmp_path),
    )
    doc = read_document(run_pipeline(spec, tmp_path / "out").written.result_path)
    assert doc["scene_cuts"] == [2.0]
    before_ids = {d["track_id"] for f in doc["frames"] if f["t"] < 2.0 for d in f["dets"]}
    after_ids = {d["track_id"] for f in doc["frames"] if f["t"] >= 2.0 for d in f["dets"]}
    assert len(before_ids) == 4 and len(after_ids) == 4
    assert before_ids.isdisjoint(after_ids)
