import json
from pathlib import Path
from typing import Any

import pytest

from film_room_tracker.cli import build_parser, cmd_bench
from film_room_tracker.detection import FakeDetector
from film_room_tracker.devices import DeviceChoice, DeviceUnavailable

from .test_api import FAKE_OVERRIDES


def _unavailable(kind: str) -> Any:
    def probe() -> DeviceChoice:
        raise DeviceUnavailable(f"{kind}: not here")

    return probe


def _available(kind: str) -> Any:
    return lambda: DeviceChoice(kind=kind, label=f"{kind}:0")  # type: ignore[arg-type]


def _bench(video: Path, tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> dict[str, Any]:
    """Run the documented `tracker bench --video V` form with its defaults, on the fake detector."""
    monkeypatch.setenv("TRACKER_DATA_DIR", str(tmp_path / "data"))
    monkeypatch.setattr("film_room_tracker.bench.build_detector", lambda *a, **k: FakeDetector())
    report_path = tmp_path / "report.json"
    sets = [x for k, v in FAKE_OVERRIDES.items() for x in ("--set", f"{k}={json.dumps(v)}")]
    args = build_parser().parse_args(
        ["bench", "--video", str(video), "--frames", "3", "-o", str(report_path), *sets]
    )
    assert cmd_bench(args) == 0
    return json.loads(report_path.read_text(encoding="utf-8"))


def test_default_bench_falls_through_to_the_first_working_device(
    synthetic_video: Path, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr("film_room_tracker.devices._probe_rocm", _unavailable("rocm"))
    monkeypatch.setattr("film_room_tracker.devices._probe_cuda", _unavailable("cuda"))
    monkeypatch.setattr("film_room_tracker.devices._probe_directml", _unavailable("directml"))
    monkeypatch.setattr("film_room_tracker.devices._probe_cpu", _available("cpu"))

    report = _bench(synthetic_video, tmp_path, monkeypatch)

    errors = [r for r in report["results"] if "error" in r]
    assert errors == [
        {"device": "rocm", "error": "rocm: not here"},
        {"device": "cuda", "error": "cuda: not here"},
        {"device": "directml", "error": "directml: not here"},
    ]
    configs = [r["config"] for r in report["results"] if "config" in r]
    assert configs == ["cpu/fake/fp32/b1", "cpu/fake/fp32/b24"]
    assert report["reference"] == "cpu/fake/fp32/b1"
    assert report["estimate"]["fastest_config"] in configs


def test_default_bench_stops_at_the_first_working_device(
    synthetic_video: Path, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr("film_room_tracker.devices._probe_rocm", _available("rocm"))
    monkeypatch.setattr("film_room_tracker.devices._probe_directml", _available("directml"))
    monkeypatch.setattr("film_room_tracker.devices._probe_cpu", _available("cpu"))

    report = _bench(synthetic_video, tmp_path, monkeypatch)

    assert [r["config"] for r in report["results"]] == [
        "rocm/fake/fp32/b1",
        "rocm/fake/fp32/b24",
        "rocm/fake/fp16/b1",
        "rocm/fake/fp16/b24",
    ]


@pytest.mark.parametrize("mode,device", [("exclusive", "rocm"), ("shared", "rocm"), ("exclusive", "cpu")])
def test_bench_coordinates_with_service_leases(
    mode: str, device: str, synthetic_video: Path, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    import threading
    from concurrent.futures import ThreadPoolExecutor

    from film_room_tracker.config import Settings
    from film_room_tracker.gpu import LeaseFile
    from film_room_tracker.service import TrackerService

    from .test_gpu import FakeOllama

    ollama = FakeOllama()
    ollama.loaded = ["vision"]
    settings = Settings(
        data_dir=tmp_path / "data",
        gpu_sharing=mode,
        ollama_base_url=ollama.url,
        unload_ollama=True,
        ollama_check_sec=0,
    )
    service = TrackerService(settings)
    monkeypatch.setattr(Settings, "from_env", staticmethod(lambda: settings))
    monkeypatch.setattr("film_room_tracker.bench.probe", lambda kind: DeviceChoice(kind=device, label=device))
    initial = service.leases.acquire("vision", 30)
    waiting = threading.Event()
    allocated = threading.Event()
    inference = threading.Event()
    finish_frame = threading.Event()
    paused = threading.Event()
    exclusive_gpu = mode == "exclusive" and device != "cpu"
    original_read = LeaseFile.read

    def read(self):
        lease = original_read(self)
        if lease is not None:
            waiting.set()
        return lease

    monkeypatch.setattr(LeaseFile, "read", read)

    class Detector(FakeDetector):
        def detect(self, tiles, threshold):
            inference.set()
            assert finish_frame.wait(5)
            return super().detect(tiles, threshold)

        def pause(self):
            paused.set()

    def build(*args):
        if exclusive_gpu:
            assert service.leases.read() is None
            assert ollama.loaded == []
        allocated.set()
        return Detector()

    monkeypatch.setattr("film_room_tracker.bench.build_detector", build)
    sets = [x for k, v in FAKE_OVERRIDES.items() for x in ("--set", f"{k}={json.dumps(v)}")]
    args = build_parser().parse_args(
        [
            "bench",
            "--video",
            str(synthetic_video),
            "--devices",
            device,
            "--precisions",
            "fp32",
            "--batch-sizes",
            "1",
            "--frames",
            "3",
            *sets,
        ]
    )
    try:
        with ThreadPoolExecutor(max_workers=1) as pool:
            result = pool.submit(cmd_bench, args)
            try:
                if exclusive_gpu:
                    assert waiting.wait(5)
                    assert not allocated.is_set()
                else:
                    assert allocated.wait(5)
                service.leases.release(initial.lease_id)
                assert inference.wait(5)
                _, ready, _ = service.acquire_lease("vision", 30, 0)
                assert ready is (not exclusive_gpu)
                finish_frame.set()
                _, ready, _ = service.acquire_lease("vision", 30, 5)
                assert ready
                if exclusive_gpu:
                    assert paused.is_set()
                current = service.leases.read()
                assert current is not None
                service.leases.release(current.lease_id)
                assert result.result(timeout=10) == 0
            finally:
                finish_frame.set()
                current = service.leases.read()
                if current is not None:
                    service.leases.release(current.lease_id)
        assert not service.leases.gpu_active()
        assert ollama.unloaded == (["vision"] if exclusive_gpu else [])
    finally:
        service.stop()
        ollama.close()


def test_bench_processing_times_exclude_gpu_gate_waits(
    synthetic_video: Path, tmp_path: Path, fake_profile, monkeypatch: pytest.MonkeyPatch
) -> None:
    from film_room_tracker.bench import run_bench
    from film_room_tracker.detection import BoxFilter
    from film_room_tracker.gpu import GpuGate

    clock = [0.0]
    monkeypatch.setattr("film_room_tracker.bench.time.perf_counter", lambda: clock[0])
    monkeypatch.setattr("film_room_tracker.bench._peak_vram_gib", lambda **kwargs: None)
    monkeypatch.setattr("film_room_tracker.bench.probe", lambda kind: DeviceChoice(kind="rocm", label="gpu"))
    original_filter = BoxFilter.apply

    class Detector(FakeDetector):
        def detect(self, tiles, threshold):
            clock[0] += 0.3
            return super().detect(tiles, threshold)

    def filter_boxes(self, boxes, conf):
        clock[0] += 0.1
        return original_filter(self, boxes, conf)

    monkeypatch.setattr(BoxFilter, "apply", filter_boxes)
    monkeypatch.setattr("film_room_tracker.bench.build_detector", lambda *args: Detector())

    class Gate(GpuGate):
        def __init__(self, delay: float) -> None:
            self.delay = delay
            self.entries = 0

        def enter(self, pause=None, should_cancel=None):
            self.entries += 1
            clock[0] += self.delay

        def close(self):
            pass

    reports = []
    for delay in (0.0, 60.0):
        gate = Gate(delay)
        reports.append(
            run_bench(
                synthetic_video,
                fake_profile,
                "M",
                tmp_path / "models",
                devices=["rocm"],
                precisions=["fp32"],
                batch_sizes=[1],
                frame_count=3,
                gate=gate,
            )
        )
        assert gate.entries == 5
    baseline, delayed = reports
    assert baseline["results"][0]["ms_per_frame"] == 400.0
    assert delayed["results"] == baseline["results"]
    assert delayed["estimate"] == baseline["estimate"]
