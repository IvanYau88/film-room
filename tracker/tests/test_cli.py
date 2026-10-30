import json
import subprocess
import sys
from pathlib import Path

import pytest

from film_room_tracker.cli import (
    CliError,
    _parse_overrides,
    _parse_roi,
    _server_path,
    build_parser,
    cmd_quality,
    cmd_track,
)
from film_room_tracker.config import Settings
from film_room_tracker.output import read_document, validate

from .test_api import FAKE_OVERRIDES


def test_overrides_and_roi_parsing() -> None:
    assert _parse_overrides(["tracker.algo=bytetrack", "tracker.process_fps=30", "teams.enabled=false"]) == {
        "tracker.algo": "bytetrack",
        "tracker.process_fps": 30,
        "teams.enabled": False,
    }
    with pytest.raises(CliError):
        _parse_overrides(["oops"])
    assert _parse_roi("0,0.3;1,0.3;1,1") == [(0, 0.3), (1, 0.3), (1, 1)]
    with pytest.raises(CliError):
        _parse_roi("0,0;1,1")


def test_server_path_keeps_paths_meant_for_another_machine(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    (tmp_path / "game.mp4").write_bytes(b"x")
    monkeypatch.chdir(tmp_path)
    assert _server_path("game.mp4") == str(tmp_path / "game.mp4")
    windows = r"C:\Users\coach\Videos\game 1.mp4"
    assert _server_path(windows) == windows


def test_track_and_quality_commands(
    synthetic_video: Path, tmp_path: Path, monkeypatch: pytest.MonkeyPatch, capsys: pytest.CaptureFixture[str]
) -> None:
    settings = Settings(data_dir=tmp_path / "data", detector="fake")
    monkeypatch.setattr(Settings, "from_env", staticmethod(lambda: settings))
    sets = [f"{k}={json.dumps(v)}" for k, v in FAKE_OVERRIDES.items()]
    args = build_parser().parse_args(
        [
            "track",
            str(synthetic_video),
            "-o",
            str(tmp_path / "out"),
            "--job-id",
            "trk_cli",
            *[x for s in sets for x in ("--set", s)],
        ]
    )
    assert cmd_track(args) == 0
    summary = json.loads(capsys.readouterr().out.strip().splitlines()[-1])
    assert summary["tracks"] == 4 and summary["device"] == "cpu (fake detector)"
    doc = read_document(tmp_path / "out" / "result.json.gz")
    validate("document", doc)
    assert doc["job"]["id"] == "trk_cli"

    assert cmd_quality(build_parser().parse_args(["quality", str(tmp_path / "out")])) == 0
    quality = json.loads(capsys.readouterr().out)
    assert quality["tracks"] == 4 and quality["mid_field_starts"] == 0


@pytest.mark.parametrize("argv", [["track", "game.mp4", "-o", "out"], ["submit", "game.mp4"]])
def test_the_fake_detector_cannot_be_chosen_on_the_command_line(
    argv: list[str], capsys: pytest.CaptureFixture[str]
) -> None:
    with pytest.raises(SystemExit):
        build_parser().parse_args([*argv, "--detector", "fake"])
    assert "--detector" in capsys.readouterr().err


def test_an_unexpected_error_is_reported_before_the_forced_exit(tmp_path: Path) -> None:
    damaged = tmp_path / "result.json.gz"
    damaged.write_bytes(b"not gzip")
    proc = subprocess.run(
        [sys.executable, "-m", "film_room_tracker.cli", "quality", str(damaged)],
        capture_output=True,
        text=True,
        timeout=60,
        check=False,
    )
    assert proc.returncode == 1
    assert "tracker: BadGzipFile:" in proc.stderr
    assert "Traceback" in proc.stderr


@pytest.mark.parametrize("mode,device", [("exclusive", "rocm"), ("shared", "rocm"), ("exclusive", "cpu")])
def test_direct_track_coordinates_gpu_use(
    mode: str, device: str, synthetic_video: Path, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    from film_room_tracker.detection import FakeDetector
    from film_room_tracker.devices import DeviceChoice, OpenedDetector

    from .test_gpu import FakeOllama

    ollama = FakeOllama()
    ollama.loaded = ["vision"]
    exclusive_gpu = mode == "exclusive" and device == "rocm"
    settings = Settings(
        data_dir=tmp_path / "data",
        gpu_sharing=mode,
        device=device,
        ollama_base_url=ollama.url,
        unload_ollama=True,
        ollama_check_sec=0,
    )
    monkeypatch.setattr(Settings, "from_env", staticmethod(lambda: settings))
    calls = []

    class Detector(FakeDetector):
        def detect(self, tiles, threshold):
            if exclusive_gpu:
                assert ollama.loaded == []
            calls.append(True)
            if len(calls) == 1:
                ollama.loaded = ["vision"]
            return super().detect(tiles, threshold)

    def open_detector(*args):
        if exclusive_gpu:
            assert ollama.unloaded == ["vision"]
        return OpenedDetector(DeviceChoice(kind=device, label=device), Detector(), 0)

    monkeypatch.setattr("film_room_tracker.pipeline.open_detector", open_detector)
    sets = [f"{k}={json.dumps(v)}" for k, v in FAKE_OVERRIDES.items()]
    args = build_parser().parse_args(
        [
            "track",
            str(synthetic_video),
            "-o",
            str(tmp_path / "out"),
            *[x for s in sets for x in ("--set", s)],
        ]
    )
    try:
        assert cmd_track(args) == 0
        assert len(calls) > 1
        assert ollama.unloaded == (["vision", "vision"] if exclusive_gpu else [])
    finally:
        ollama.close()


def test_direct_inference_must_pause_before_service_lease_is_ready(
    synthetic_video: Path, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    import threading
    from concurrent.futures import ThreadPoolExecutor

    from film_room_tracker.detection import FakeDetector
    from film_room_tracker.devices import DeviceChoice, OpenedDetector
    from film_room_tracker.service import TrackerService

    settings = Settings(data_dir=tmp_path / "data", device="rocm", ollama_base_url="http://127.0.0.1:9")
    service = TrackerService(settings)
    monkeypatch.setattr(Settings, "from_env", staticmethod(lambda: settings))
    inference = threading.Event()
    finish_frame = threading.Event()
    paused = threading.Event()

    class Detector(FakeDetector):
        def detect(self, tiles, threshold):
            inference.set()
            assert finish_frame.wait(5)
            return super().detect(tiles, threshold)

        def pause(self):
            paused.set()

    monkeypatch.setattr(
        "film_room_tracker.pipeline.open_detector",
        lambda *args: OpenedDetector(DeviceChoice(kind="rocm", label="rocm"), Detector(), 0),
    )
    args = build_parser().parse_args(["track", str(synthetic_video), "-o", str(tmp_path / "out")])
    with ThreadPoolExecutor(max_workers=1) as pool:
        future = pool.submit(cmd_track, args)
        try:
            assert inference.wait(5)
            lease, ready, _ = service.acquire_lease("vision", 30, 0)
            assert not ready
            assert service.health()["gpu_busy"]
            service.leases.release(lease.lease_id)
            finish_frame.set()
            lease, ready, _ = service.acquire_lease("vision", 30, 5)
            assert ready
            assert paused.is_set() or future.done()
            service.leases.release(lease.lease_id)
            assert future.result(timeout=20) == 0
        finally:
            finish_frame.set()
            current = service.leases.read()
            if current:
                service.leases.release(current.lease_id)
            service.stop()


@pytest.mark.parametrize("mode,device", [("exclusive", "rocm"), ("shared", "rocm"), ("exclusive", "cpu")])
def test_startup_doctor_respects_persisted_lease_and_ollama(
    mode: str, device: str, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    import threading
    from concurrent.futures import ThreadPoolExecutor

    from film_room_tracker.cli import cmd_doctor
    from film_room_tracker.detection import FakeDetector
    from film_room_tracker.devices import DeviceChoice, OpenedDetector
    from film_room_tracker.service import TrackerService

    from .test_gpu import FakeOllama

    ollama = FakeOllama()
    ollama.loaded = ["vision"]
    settings = Settings(
        data_dir=tmp_path / "data",
        device=device,
        gpu_sharing=mode,
        ollama_base_url=ollama.url,
        unload_ollama=True,
    )
    service = TrackerService(settings)
    lease = service.leases.acquire("vision", 30)
    allocated = threading.Event()
    waiting = threading.Event()
    monkeypatch.setattr(Settings, "from_env", staticmethod(lambda: settings))
    original_read = service.leases.__class__.read

    def read(self):
        current = original_read(self)
        if current is not None:
            waiting.set()
        return current

    monkeypatch.setattr(service.leases.__class__, "read", read)

    def open_detector(*args):
        if mode == "exclusive" and device != "cpu":
            assert service.leases.read() is None
            assert ollama.loaded == []
        allocated.set()
        return OpenedDetector(DeviceChoice(kind=device, label=device), FakeDetector(), 0)

    monkeypatch.setattr("film_room_tracker.devices.open_detector", open_detector)

    def doctor():
        assert cmd_doctor(build_parser().parse_args(["doctor", "--json"])) == 0
        return {"ok": True}

    monkeypatch.setattr(service, "run_doctor", doctor)
    try:
        with ThreadPoolExecutor(max_workers=1) as pool:
            future = pool.submit(service.start, check_device=True)
            try:
                if mode == "exclusive" and device != "cpu":
                    assert waiting.wait(5)
                    assert not allocated.is_set()
                else:
                    assert allocated.wait(5)
            finally:
                service.leases.release(lease.lease_id)
            future.result(timeout=10)
        assert allocated.is_set()
        assert ollama.unloaded == (["vision"] if mode == "exclusive" and device != "cpu" else [])
    finally:
        service.stop()
        ollama.close()
