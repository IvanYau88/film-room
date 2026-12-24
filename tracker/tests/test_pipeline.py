from dataclasses import replace
from pathlib import Path

import numpy as np
import pytest

from film_room_tracker import camera, pipeline, sidelines, video
from film_room_tracker.detection import FakeDetector
from film_room_tracker.devices import DeviceChoice, OpenedDetector
from film_room_tracker.output import read_document, validate
from film_room_tracker.pipeline import Cancelled, Hooks, PipelineSpec, run_pipeline
from film_room_tracker.profiles import FootageProfile

from .conftest import (
    DARK,
    DEFAULT_PLAYERS,
    LIGHT,
    Player,
    set_mp4_rotation,
    write_synthetic_video,
)


def _spec(video: Path, profile: FootageProfile, tmp_path: Path, **kw: object) -> PipelineSpec:
    return PipelineSpec(
        job_id="trk_test",
        source_path=str(video),
        profile=profile,
        detector="fake",
        film_id="3c1b7a52-6f0e-4d1e-9a0e-2b9d5c7e8f10",
        youtube_offset_sec=2.5,
        models_dir=str(tmp_path / "models"),
        **kw,  # type: ignore[arg-type]
    )


def test_tracks_every_player_with_a_stable_id(
    synthetic_video: Path, fake_profile: FootageProfile, tmp_path: Path
) -> None:
    phases: list[str] = []
    result = run_pipeline(
        _spec(synthetic_video, fake_profile, tmp_path),
        tmp_path / "out",
        Hooks(on_phase=lambda phase, _msg: phases.append(phase)),
    )
    doc = read_document(result.written.result_path)
    validate("document", doc)
    assert phases[0] == "preparing" and "running" in phases and phases[-1] == "finalizing"

    assert doc["sync"]["youtube_offset_sec"] == 2.5
    assert doc["video"]["width"] == 320 and doc["video"]["fps"] == 30
    assert doc["pipeline"]["frame_stride"] == 2 and doc["pipeline"]["process_fps"] == 15
    assert len(doc["tracks"]) == len(DEFAULT_PLAYERS)
    # Each processed frame (after the tracker confirms tracks) shows all four players.
    full = [f for f in doc["frames"] if len(f["dets"]) == 4]
    assert len(full) >= len(doc["frames"]) - 2
    # IDs are persistent: every track spans (almost) the whole 3 s video.
    assert all(t["last_t"] - t["first_t"] > 2.5 for t in doc["tracks"])
    # Timestamps are in seconds and strictly increasing.
    ts = [f["t"] for f in doc["frames"]]
    assert ts == sorted(ts) and ts[-1] < 3.0


def test_team_estimate_follows_shirt_colour(
    synthetic_video: Path, fake_profile: FootageProfile, tmp_path: Path
) -> None:
    result = run_pipeline(_spec(synthetic_video, fake_profile, tmp_path), tmp_path / "out")
    doc = read_document(result.written.result_path)
    by_start_x = {}
    for track in doc["tracks"]:
        first = next(f for f in doc["frames"] if any(d["track_id"] == track["track_id"] for d in f["dets"]))
        det = next(d for d in first["dets"] if d["track_id"] == track["track_id"])
        by_start_x[round(det["box"][0] * 320)] = track["team"]["label"]
    expected = {p.x0: ("A" if p.color == LIGHT else "B") for p in DEFAULT_PLAYERS}
    assert DARK != LIGHT
    for x0, label in expected.items():
        nearest = min(by_start_x, key=lambda x: abs(x - x0))
        assert by_start_x[nearest] == label


def test_window_limits_processing(
    synthetic_video: Path, fake_profile: FootageProfile, tmp_path: Path
) -> None:
    result = run_pipeline(
        _spec(synthetic_video, fake_profile, tmp_path, start_sec=1.0, end_sec=2.0), tmp_path / "out"
    )
    doc = read_document(result.written.result_path)
    assert doc["pipeline"]["window"] == {"start_sec": 1.0, "end_sec": 2.0}
    assert all(1.0 <= f["t"] < 2.0 for f in doc["frames"])


def test_a_start_past_the_end_fails_instead_of_succeeding_empty(
    synthetic_video: Path, fake_profile: FootageProfile, tmp_path: Path
) -> None:
    with pytest.raises(ValueError, match="no frames"):
        run_pipeline(_spec(synthetic_video, fake_profile, tmp_path, start_sec=9999.0), tmp_path / "out")
    assert not (tmp_path / "out" / "result.json.gz").exists()


def test_a_file_with_no_reported_duration_is_still_tracked(
    synthetic_video: Path, fake_profile: FootageProfile, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    real_probe = video.probe
    monkeypatch.setattr(
        pipeline.video, "probe", lambda path: replace(real_probe(path), duration_sec=0.0, frame_count=0)
    )
    result = run_pipeline(_spec(synthetic_video, fake_profile, tmp_path), tmp_path / "out")
    doc = read_document(result.written.result_path)
    assert doc["frames"] and doc["tracks"]
    assert doc["video"]["duration_sec"] == pytest.approx(doc["frames"][-1]["t"], abs=0.5)
    assert doc["video"]["frame_count"] > 0
    validate("document", doc)


def test_boxes_are_normalized_after_rotation_metadata(fake_profile: FootageProfile, tmp_path: Path) -> None:
    # Upright, the film is 320 x 192 and shows these two players; the file stores it turned on its side.
    upright = [Player(40, 30, 30, 10, 12, 30, LIGHT), Player(220, 110, -20, 5, 12, 30, DARK)]
    stored = [Player(p.y0, 320 - p.x0 - p.w, p.vy, -p.vx, p.h, p.w, p.color) for p in upright]
    path = write_synthetic_video(tmp_path / "rotated.mp4", stored, size=(192, 320))
    set_mp4_rotation(path, 90, (192, 320))

    result = run_pipeline(_spec(path, fake_profile, tmp_path), tmp_path / "out")
    doc = read_document(result.written.result_path)
    validate("document", doc)

    assert (doc["video"]["width"], doc["video"]["height"]) == (320, 192)
    assert len(doc["tracks"]) == 2
    checked = 0
    for frame in doc["frames"]:
        for det in frame["dets"]:
            expected = [
                (x0 / 320, y0 / 192, w / 320, h / 192)
                for x0, y0, w, h in (
                    (p.x0 + p.vx * frame["t"], p.y0 + p.vy * frame["t"], p.w, p.h) for p in upright
                )
            ]
            nearest = min(expected, key=lambda e: abs(e[0] - det["box"][0]) + abs(e[1] - det["box"][1]))
            assert det["box"] == pytest.approx(nearest, abs=0.03)
            checked += 1
    assert checked > 50


def test_gpu_is_reported_held_from_before_loading_until_the_detector_closes(
    synthetic_video: Path, fake_profile: FootageProfile, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    events: list[object] = []

    def open_on_gpu(*args: object) -> OpenedDetector:
        events.append("open_detector")
        return OpenedDetector(DeviceChoice(kind="rocm", label="rocm:0 test"), FakeDetector(), 1.0)

    monkeypatch.setattr(pipeline, "open_detector", open_on_gpu)
    hooks = Hooks(
        on_phase=lambda phase, message: events.append(phase) if phase == "finalizing" else None,
        on_gpu=events.append,
    )
    run_pipeline(
        _spec(synthetic_video, fake_profile, tmp_path).model_copy(update={"detector": "rfdetr"}),
        tmp_path / "out",
        hooks,
    )
    assert events == [True, "open_detector", True, False, "finalizing"]


def test_a_failed_auto_gpu_load_that_lands_on_cpu_releases_the_gpu(
    synthetic_video: Path, fake_profile: FootageProfile, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    events: list[bool] = []
    monkeypatch.setattr(
        pipeline,
        "open_detector",
        lambda *args: OpenedDetector(DeviceChoice(kind="cpu", label="cpu"), FakeDetector(), 1.0),
    )
    run_pipeline(
        _spec(synthetic_video, fake_profile, tmp_path).model_copy(update={"detector": "rfdetr"}),
        tmp_path / "out",
        Hooks(on_gpu=events.append),
    )
    assert events == [True, False, False]


def test_bytetrack_is_selectable(synthetic_video: Path, fake_profile: FootageProfile, tmp_path: Path) -> None:
    profile = fake_profile.with_overrides({"tracker.algo": "bytetrack"})
    result = run_pipeline(_spec(synthetic_video, profile, tmp_path), tmp_path / "out")
    doc = read_document(result.written.result_path)
    assert doc["pipeline"]["tracker"]["name"] == "bytetrack"
    assert len(doc["tracks"]) == len(DEFAULT_PLAYERS)


def test_cancel_stops_the_run(synthetic_video: Path, fake_profile: FootageProfile, tmp_path: Path) -> None:
    calls = {"n": 0}

    def should_cancel() -> bool:
        calls["n"] += 1
        return calls["n"] > 5

    with pytest.raises(Cancelled):
        run_pipeline(
            _spec(synthetic_video, fake_profile, tmp_path),
            tmp_path / "out",
            Hooks(should_cancel=should_cancel),
        )
    assert not (tmp_path / "out" / "result.json.gz").exists()


def test_header_cost_uses_the_backend_rate(
    synthetic_video: Path, fake_profile: FootageProfile, tmp_path: Path
) -> None:
    # $3600/h is $1 per second of wall time.
    spec = _spec(synthetic_video, fake_profile, tmp_path, rate_usd_per_hour=3600.0)
    job = run_pipeline(spec, tmp_path / "out").header["job"]
    assert job["cost_usd"] > 0
    assert job["cost_usd"] == pytest.approx(job["wall_sec"], abs=0.006)


@pytest.mark.parametrize(
    ("options", "problem"),
    [
        ({"film_id": "10-26-practice"}, "film_id"),
        ({"roi": [(0, 0), (1920, 0), (1920, 1080)]}, "roi"),
        ({"roi": [(0, 0), (1, 1)]}, "roi"),
        ({"start_sec": 30.0, "end_sec": 30.0}, "end_sec"),
    ],
)
def test_spec_refuses_values_the_result_header_would_reject(
    synthetic_video: Path, fake_profile: FootageProfile, tmp_path: Path, options: dict, problem: str
) -> None:
    with pytest.raises(ValueError, match=problem):
        PipelineSpec(
            job_id="trk_test",
            source_path=str(synthetic_video),
            profile=fake_profile,
            models_dir=str(tmp_path / "models"),
            **options,
        )


# Four players run about on the lit field; a fifth stands still on the dark ground beside it, like the bench.
_LIT_PLAYERS = [
    Player(20, 40, 30, 0, 12, 30, LIGHT),
    Player(120, 60, -20, 10, 12, 30, DARK),
    Player(60, 120, 15, -5, 12, 30, LIGHT),
    Player(150, 130, -10, -10, 12, 30, DARK),
]
_BENCH = Player(270, 50, 0, 0, 12, 30, LIGHT)


def _off_field_video(tmp_path: Path) -> Path:
    return write_synthetic_video(tmp_path / "bench.mp4", [*_LIT_PLAYERS, _BENCH], dark_from_x=230)


def test_a_person_standing_on_dark_ground_is_tagged_not_removed(
    fake_profile: FootageProfile, tmp_path: Path
) -> None:
    profile = fake_profile.with_overrides({"field.min_reference_tracks": 4})
    result = run_pipeline(_spec(_off_field_video(tmp_path), profile, tmp_path), tmp_path / "out")
    doc = read_document(result.written.result_path)
    validate("document", doc)

    # Five tracks, the bench person among them with every box and an off_field reason.
    assert sorted(t["track_id"] for t in doc["tracks"]) == [1, 2, 3, 4, 5]
    tagged = [t for t in doc["tracks"] if "off_field" in t]
    assert len(tagged) == 1
    assert tagged[0]["off_field"] == {"reason": "ground", "outside_share": 1.0}
    # Outlines are for the players only.
    seen = [d for f in doc["frames"] for d in f["dets"] if not d.get("interp")]
    assert all(("outline" in d) == (d["track_id"] != tagged[0]["track_id"]) for d in seen)
    bench_boxes = [d for f in doc["frames"] for d in f["dets"] if d["track_id"] == tagged[0]["track_id"]]
    assert bench_boxes and all(d["box"][0] * 320 >= 230 for d in bench_boxes)
    assert tagged[0]["last_t"] > 2.5
    record = doc["pipeline"]["field_filter"]
    assert record["method"] == "ground-luma" and record["min_ground_ratio"] == 0.6
    assert record["tagged"] == {"ground": 1, "line": 0, "stray": 0, "crowd": 0}
    assert record["excluded"] == []


def test_the_ground_rule_can_be_turned_off_for_daylight(fake_profile: FootageProfile, tmp_path: Path) -> None:
    profile = fake_profile.with_overrides(
        {"field.min_reference_tracks": 4, "field.ground": False, "field.crowd.enabled": False}
    )
    result = run_pipeline(_spec(_off_field_video(tmp_path), profile, tmp_path), tmp_path / "out")
    doc = read_document(result.written.result_path)
    validate("document", doc)
    assert not any("off_field" in t for t in doc["tracks"])
    assert doc["pipeline"]["field_filter"]["ground"] is False


def test_a_person_beyond_a_sideline_is_tagged_in_daylight(
    fake_profile: FootageProfile, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    # The drawn field is too plain to measure motion on, and the fake detector would take a painted line for
    # people, so both are stood in for: the drone hovers, and a sideline runs down the picture at x = 230.
    x = 230 * sidelines.WORK_WIDTH / 320
    line = (np.array([x, 0.0]), np.array([x, 576.0]))
    monkeypatch.setattr(sidelines, "find_lines", lambda rgb: [line])
    monkeypatch.setattr(sidelines, "SAMPLE_SEC", 0.1)
    monkeypatch.setattr(camera.MotionRecorder, "update", lambda self, rgb, cut: [1, 0, 0, 0, 1, 0, 0, 0])
    settings = {"field.min_reference_tracks": 4, "field.ground": False, "field.crowd.enabled": False}
    profile = fake_profile.with_overrides({**settings, "field.line": True})
    result = run_pipeline(_spec(_off_field_video(tmp_path), profile, tmp_path), tmp_path / "out")
    doc = read_document(result.written.result_path)
    validate("document", doc)
    tagged = [t["off_field"] for t in doc["tracks"] if "off_field" in t]
    assert tagged == [{"reason": "line", "outside_share": 1.0}]
    assert doc["pipeline"]["field_filter"]["line"] is True

    # Without the camera's motion a line cannot be followed, so the rule does not run.
    still = profile.with_overrides({"camera.enabled": False})
    result = run_pipeline(_spec(_off_field_video(tmp_path), still, tmp_path), tmp_path / "still")
    doc = read_document(result.written.result_path)
    assert not any("off_field" in t for t in doc["tracks"])
    assert doc["pipeline"]["field_filter"]["line"] is False


def test_the_off_field_filter_can_be_turned_off(fake_profile: FootageProfile, tmp_path: Path) -> None:
    profile = fake_profile.with_overrides({"field.min_reference_tracks": 4, "field.enabled": False})
    result = run_pipeline(_spec(_off_field_video(tmp_path), profile, tmp_path), tmp_path / "out")
    doc = read_document(result.written.result_path)
    validate("document", doc)
    assert len(doc["tracks"]) == len(_LIT_PLAYERS) + 1
    assert "field_filter" not in doc["pipeline"]


def test_recorded_detections_replay_to_the_same_tracks(
    synthetic_video: Path, fake_profile: FootageProfile, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    from film_room_tracker import detcache

    rec = tmp_path / "dets.pkl.gz"
    monkeypatch.setenv(detcache.RECORD_ENV, str(rec))
    first = run_pipeline(_spec(synthetic_video, fake_profile, tmp_path), tmp_path / "a")
    monkeypatch.delenv(detcache.RECORD_ENV)
    assert rec.stat().st_size > 0
    monkeypatch.setenv(detcache.REPLAY_ENV, str(rec))
    again = run_pipeline(_spec(synthetic_video, fake_profile, tmp_path), tmp_path / "b")
    assert "replayed" in again.device
    strip = lambda h: [{k: v for k, v in t.items() if k != "appearance"} for t in h["tracks"]]  # noqa: E731
    assert strip(again.header) == strip(first.header)

    # A replay with other tiles stops rather than guess.
    other = fake_profile.with_overrides({"tiling.overlap": 0.3})
    with pytest.raises(RuntimeError, match="tiles differ"):
        run_pipeline(_spec(synthetic_video, other, tmp_path), tmp_path / "c")


def test_a_recording_of_every_frame_replays_with_detect_every(
    synthetic_video: Path, fake_profile: FootageProfile, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """One recording serves several detect_every settings: frames not detected pass over their answer."""
    from film_room_tracker import detcache

    rec = tmp_path / "dets.pkl.gz"
    every2 = fake_profile.with_overrides({"tracker.detect_every": 2})
    direct = run_pipeline(_spec(synthetic_video, every2, tmp_path), tmp_path / "direct")
    monkeypatch.setenv(detcache.RECORD_ENV, str(rec))
    run_pipeline(_spec(synthetic_video, fake_profile, tmp_path), tmp_path / "a")
    monkeypatch.delenv(detcache.RECORD_ENV)
    monkeypatch.setenv(detcache.REPLAY_ENV, str(rec))
    again = run_pipeline(_spec(synthetic_video, every2, tmp_path), tmp_path / "b")
    strip = lambda h: [{k: v for k, v in t.items() if k != "appearance"} for t in h["tracks"]]  # noqa: E731
    assert strip(again.header) == strip(direct.header)

    # Any stretch of the recorded window replays from it.
    window = run_pipeline(_spec(synthetic_video, fake_profile, tmp_path, start_sec=1.0), tmp_path / "w")
    monkeypatch.delenv(detcache.REPLAY_ENV)
    direct_spec = _spec(synthetic_video, fake_profile, tmp_path, start_sec=1.0)
    window_direct = run_pipeline(direct_spec, tmp_path / "wd")
    assert window.header["tracks"] and strip(window.header) == strip(window_direct.header)
    monkeypatch.setenv(detcache.REPLAY_ENV, str(rec))

    # Another frame rate cannot be replayed from it.
    slower = fake_profile.with_overrides({"tracker.process_fps": fake_profile.tracker.process_fps / 2})
    with pytest.raises(RuntimeError, match="stride"):
        run_pipeline(_spec(synthetic_video, slower, tmp_path), tmp_path / "c")


def test_a_stopped_run_carries_on_from_its_saved_detections(
    synthetic_video: Path, fake_profile: FootageProfile, tmp_path: Path
) -> None:
    """A CPU run of a practice takes days: one stopped part way must not start over, and must end the same."""
    from film_room_tracker import detcache

    whole = run_pipeline(_spec(synthetic_video, fake_profile, tmp_path), tmp_path / "whole")

    ckpt = tmp_path / "run.detections"
    checks = {"n": 0}

    def stop_part_way() -> bool:
        checks["n"] += 1
        return checks["n"] > 25

    with pytest.raises(Cancelled):
        run_pipeline(
            _spec(synthetic_video, fake_profile, tmp_path, checkpoint=str(ckpt)),
            tmp_path / "run",
            Hooks(should_cancel=stop_part_way),
        )
    saved = ckpt.stat().st_size
    assert saved > 0
    # A record cut short by the stop (a crash mid-write) is dropped, not read as garbage.
    with ckpt.open("ab") as f:
        f.write((10**9).to_bytes(8, "little") + b"half a record")

    calls = {"detected": 0}
    real_detect = detcache.CheckpointDetector.detect

    def counting(self: detcache.CheckpointDetector, tiles, threshold):  # type: ignore[no-untyped-def]
        if self.k >= len(self.cached):
            calls["detected"] += 1
        return real_detect(self, tiles, threshold)

    mp = pytest.MonkeyPatch()
    mp.setattr(detcache.CheckpointDetector, "detect", counting)
    try:
        again = run_pipeline(
            _spec(synthetic_video, fake_profile, tmp_path, checkpoint=str(ckpt)), tmp_path / "run"
        )
    finally:
        mp.undo()
    frames = again.stats["frames_processed"]
    assert 0 < calls["detected"] < frames  # only the frames the stopped run had not reached
    assert again.header["tracks"] == whole.header["tracks"]
    assert not ckpt.exists()  # gone once the result is written

    # A checkpoint from other settings stops the run rather than mix two runs.
    with pytest.raises(Cancelled):
        run_pipeline(
            _spec(synthetic_video, fake_profile, tmp_path, checkpoint=str(ckpt)),
            tmp_path / "run2",
            Hooks(should_cancel=lambda: ckpt.exists() and ckpt.stat().st_size > 0),
        )
    other = fake_profile.with_overrides({"tiling.overlap": 0.3})
    with pytest.raises(detcache.CheckpointMismatch, match="--fresh"):
        run_pipeline(_spec(synthetic_video, other, tmp_path, checkpoint=str(ckpt)), tmp_path / "run3")


def test_detecting_every_second_frame_halves_detector_calls_and_keeps_every_frame_boxed(
    synthetic_video: Path, fake_profile: FootageProfile, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    calls = {"n": 0}
    real = FakeDetector.detect

    def counting(self: FakeDetector, tiles, threshold):  # type: ignore[no-untyped-def]
        calls["n"] += 1
        return real(self, tiles, threshold)

    monkeypatch.setattr(FakeDetector, "detect", counting)
    every = run_pipeline(_spec(synthetic_video, fake_profile, tmp_path), tmp_path / "a")
    full_calls = calls["n"]
    calls["n"] = 0
    profile = fake_profile.with_overrides({"tracker.detect_every": 2})
    half = run_pipeline(_spec(synthetic_video, profile, tmp_path), tmp_path / "b")
    warm_up = 3  # open_detector's dummy passes, in both runs
    assert calls["n"] - warm_up == (full_calls - warm_up + 1) // 2

    doc = read_document(half.written.result_path)
    validate("document", doc)
    assert len(doc["tracks"]) == len(DEFAULT_PLAYERS)
    assert all(t["last_t"] - t["first_t"] > 2.5 for t in doc["tracks"])
    # Frames between detections still carry every player, filled in from the tracks.
    full = [f for f in doc["frames"] if len(f["dets"]) == 4]
    assert len(full) >= len(doc["frames"]) - 3
    assert len(doc["frames"]) == len(read_document(every.written.result_path)["frames"])
