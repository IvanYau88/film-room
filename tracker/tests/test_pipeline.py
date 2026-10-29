from pathlib import Path

import pytest

from film_room_tracker.output import read_document, validate
from film_room_tracker.pipeline import Cancelled, Hooks, PipelineSpec, run_pipeline
from film_room_tracker.profiles import FootageProfile

from .conftest import DARK, DEFAULT_PLAYERS, LIGHT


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
