import os
from pathlib import Path

import pytest

from film_room_tracker.config import ConfigError, Settings


def test_defaults_without_environment(monkeypatch: pytest.MonkeyPatch) -> None:
    for key in list(os.environ):
        if key.startswith("TRACKER_") or key == "OLLAMA_BASE_URL":
            monkeypatch.delenv(key)
    s = Settings.from_env()
    assert (s.host, s.port, s.device, s.precision) == ("127.0.0.1", 8765, "auto", "auto")
    assert (s.gpu_sharing, s.unload_ollama, s.variant, s.detector) == ("exclusive", False, "medium", "rfdetr")
    assert s.api_token is None and s.media_roots == () and s.max_usd_per_job is None


def test_reads_environment(monkeypatch: pytest.MonkeyPatch, tmp_path: Path) -> None:
    monkeypatch.setenv("TRACKER_DATA_DIR", str(tmp_path))
    monkeypatch.setenv("TRACKER_MEDIA_ROOTS", os.pathsep.join([str(tmp_path / "a"), str(tmp_path / "b")]))
    monkeypatch.setenv("TRACKER_GPU_SHARING", "shared")
    monkeypatch.setenv("TRACKER_UNLOAD_OLLAMA", "yes")
    monkeypatch.setenv("TRACKER_MAX_USD_PER_JOB", "2.5")
    monkeypatch.setenv("TRACKER_DEVICE", "directml")
    s = Settings.from_env()
    assert s.data_dir == tmp_path and s.models_dir == tmp_path / "models"
    assert s.media_roots == (tmp_path / "a", tmp_path / "b")
    assert (s.gpu_sharing, s.unload_ollama, s.max_usd_per_job, s.device) == ("shared", True, 2.5, "directml")


@pytest.mark.parametrize(
    ("key", "value"),
    [
        ("TRACKER_DEVICE", "tpu"),
        ("TRACKER_PORT", "http"),
        ("TRACKER_UNLOAD_OLLAMA", "maybe"),
        ("TRACKER_MAX_USD_PER_JOB", "five"),
        ("TRACKER_DETECTOR_VARIANT", "xlarge"),
    ],
)
def test_rejects_bad_values(monkeypatch: pytest.MonkeyPatch, key: str, value: str) -> None:
    monkeypatch.setenv(key, value)
    with pytest.raises(ConfigError, match=key):
        Settings.from_env()


@pytest.mark.parametrize("value", ["nan", "inf", "-inf", "-1", "1e999"])
@pytest.mark.parametrize(
    "key",
    [
        "TRACKER_MAX_USD_PER_JOB",
        "TRACKER_MAX_UPLOAD_GB",
        "TRACKER_RETENTION_DAYS",
        "TRACKER_OLLAMA_CHECK_SEC",
    ],
)
def test_limits_that_would_not_limit_are_refused(
    monkeypatch: pytest.MonkeyPatch, key: str, value: str
) -> None:
    """No cost is ever over `nan`, and a negative retention deletes the jobs that just finished."""
    monkeypatch.setenv(key, value)
    with pytest.raises(ConfigError, match=key):
        Settings.from_env()


def test_the_environment_cannot_select_the_fake_detector(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv("TRACKER_DETECTOR", "fake")
    assert Settings.from_env().detector == "rfdetr"


def test_media_path_check(tmp_path: Path) -> None:
    root = tmp_path / "media"
    root.mkdir()
    video = root / "game.mp4"
    video.write_bytes(b"x")
    s = Settings(data_dir=tmp_path, media_roots=(root,))
    assert s.check_media_path(video) == video.resolve()
    with pytest.raises(ConfigError, match="no such file"):
        s.check_media_path(root / "missing.mp4")
    with pytest.raises(ConfigError, match="outside"):
        s.check_media_path(root / ".." / "media2" / "x.mp4")
    with pytest.raises(ConfigError, match="TRACKER_MEDIA_ROOTS"):
        Settings(data_dir=tmp_path).check_media_path(video)
