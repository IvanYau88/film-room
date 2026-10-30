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
    monkeypatch.setattr("film_room_tracker.devices._probe_directml", _unavailable("directml"))
    monkeypatch.setattr("film_room_tracker.devices._probe_cpu", _available("cpu"))

    report = _bench(synthetic_video, tmp_path, monkeypatch)

    errors = [r for r in report["results"] if "error" in r]
    assert errors == [
        {"device": "rocm", "error": "rocm: not here"},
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
