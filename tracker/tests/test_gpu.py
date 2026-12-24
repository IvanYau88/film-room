"""Sharing the GPU with Ollama: leases and the gate the running job checks between frames."""

import json
import threading
import time
from collections.abc import Iterator
from http.server import BaseHTTPRequestHandler, HTTPServer
from pathlib import Path

import pytest

from film_room_tracker.config import Settings
from film_room_tracker.gpu import GpuGate, LeaseFile, LeaseHeld, OllamaClient
from film_room_tracker.jobs.backend import BackendStatus
from film_room_tracker.service import TrackerService


class FakeOllama:
    """A tiny HTTP server answering /api/ps and the keep_alive=0 unload request like Ollama does."""

    def __init__(self) -> None:
        self.loaded: list[str] = []
        self.unloaded: list[str] = []
        fake = self

        class Handler(BaseHTTPRequestHandler):
            def log_message(self, *args: object) -> None:
                pass

            def _send(self, body: dict[str, object]) -> None:
                data = json.dumps(body).encode()
                self.send_response(200)
                self.send_header("Content-Type", "application/json")
                self.send_header("Content-Length", str(len(data)))
                self.end_headers()
                self.wfile.write(data)

            def do_GET(self) -> None:
                self._send({"models": [{"name": m, "model": m} for m in fake.loaded]})

            def do_POST(self) -> None:
                body = json.loads(self.rfile.read(int(self.headers["Content-Length"])))
                if self.path == "/api/generate" and body.get("keep_alive") == 0:
                    fake.unloaded.append(body["model"])
                    fake.loaded = [m for m in fake.loaded if m != body["model"]]
                self._send({"done": True})

        self.server = HTTPServer(("127.0.0.1", 0), Handler)
        self.url = f"http://127.0.0.1:{self.server.server_address[1]}"
        threading.Thread(target=self.server.serve_forever, daemon=True).start()

    def close(self) -> None:
        self.server.shutdown()


@pytest.fixture
def ollama() -> Iterator[FakeOllama]:
    fake = FakeOllama()
    yield fake
    fake.close()


def test_lease_acquire_release_and_expiry(tmp_path: Path) -> None:
    leases = LeaseFile(tmp_path / "lease.json")
    assert leases.read() is None
    lease = leases.acquire("vision-hints", ttl_sec=30)
    assert leases.read() == lease
    with pytest.raises(LeaseHeld, match="vision-hints"):
        leases.acquire("someone-else", ttl_sec=30)
    renewed = leases.acquire("vision-hints", ttl_sec=30)  # the holder can renew
    assert not leases.release(lease.lease_id)  # the old id no longer owns it
    assert leases.release(renewed.lease_id)
    assert leases.read() is None
    short = leases.acquire("x", ttl_sec=1)
    (tmp_path / "lease.json").write_text(json.dumps({**short.__dict__, "expires_at": time.time() - 1}))
    assert leases.read() is None  # expired leases are ignored


def test_ollama_client_reports_unreachable_as_none() -> None:
    assert OllamaClient("http://127.0.0.1:9", timeout_sec=0.2).loaded_models() is None


def test_an_absent_ollama_hardly_holds_tracking_up() -> None:
    """Regression: Windows refuses a local connection only after 2 s, and tracking waited for it every 5 s."""
    start = time.monotonic()
    assert OllamaClient("http://127.0.0.1:9").loaded_models() is None
    assert time.monotonic() - start < 1


def _gate(tmp_path: Path, ollama: FakeOllama | None, **kw: object) -> tuple[GpuGate, list[str]]:
    events: list[str] = []
    gate = GpuGate(
        mode=kw.pop("mode", "exclusive"),  # type: ignore[arg-type]
        lease_file=LeaseFile(tmp_path / "lease.json"),
        ollama=OllamaClient(ollama.url) if ollama else None,
        check_interval_sec=0,
        poll_sec=0.01,
        on_wait=lambda msg, lease: events.append(f"wait:{msg}:{lease}"),
        on_resume=lambda: events.append("resume"),
        **kw,  # type: ignore[arg-type]
    )
    return gate, events


def test_free_gpu_does_not_wait(tmp_path: Path, ollama: FakeOllama) -> None:
    gate, events = _gate(tmp_path, ollama)
    gate.wait()
    assert events == []


def test_exclusive_waits_while_ollama_has_a_model_loaded(tmp_path: Path, ollama: FakeOllama) -> None:
    ollama.loaded = ["qwen3-vl:8b"]
    gate, events = _gate(tmp_path, ollama)
    paused: list[bool] = []
    threading.Timer(0.15, lambda: setattr(ollama, "loaded", [])).start()
    gate.wait(pause=lambda: paused.append(True))
    assert paused == [True]
    assert events[0] == "wait:waiting for GPU: Ollama has qwen3-vl:8b loaded:None"
    assert events[-1] == "resume"
    assert ollama.unloaded == []


def test_exclusive_can_unload_ollama_instead_of_waiting(tmp_path: Path, ollama: FakeOllama) -> None:
    ollama.loaded = ["qwen3-vl:8b"]
    gate, _ = _gate(tmp_path, ollama, unload_ollama=True)
    gate.wait()
    assert ollama.unloaded == ["qwen3-vl:8b"]


def test_shared_mode_runs_alongside_ollama(tmp_path: Path, ollama: FakeOllama) -> None:
    ollama.loaded = ["qwen3-vl:8b"]
    gate, events = _gate(tmp_path, ollama, mode="shared")
    gate.wait()
    assert events == []


def test_shared_mode_ignores_a_lease(tmp_path: Path) -> None:
    gate, events = _gate(tmp_path, None, mode="shared")
    LeaseFile(tmp_path / "lease.json").acquire("vision-hints", ttl_sec=30)
    gate.wait()
    assert events == []


def test_a_lease_pauses_tracking_in_exclusive_mode(tmp_path: Path) -> None:
    gate, events = _gate(tmp_path, None)
    lease = LeaseFile(tmp_path / "lease.json").acquire("vision-hints", ttl_sec=30)
    threading.Timer(0.15, lambda: LeaseFile(tmp_path / "lease.json").release(lease.lease_id)).start()
    gate.wait()
    assert events[0] == f"wait:paused: GPU lease held by vision-hints:{lease.lease_id}"
    assert events[-1] == "resume"


def test_cancel_interrupts_a_wait(tmp_path: Path, ollama: FakeOllama) -> None:
    ollama.loaded = ["qwen3-vl:8b"]
    gate, _ = _gate(tmp_path, ollama)
    started = time.monotonic()
    gate.wait(should_cancel=lambda: time.monotonic() - started > 0.1)
    assert time.monotonic() - started < 2


def test_unreachable_ollama_counts_as_free(tmp_path: Path) -> None:
    gate = GpuGate("exclusive", LeaseFile(tmp_path / "lease.json"), OllamaClient("http://127.0.0.1:9", 0.2))
    gate.wait()


def test_release_survives_a_brief_windows_lock(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    leases = LeaseFile(tmp_path / "lease.json")
    lease = leases.acquire("vision-hints", ttl_sec=30)
    real_unlink = Path.unlink
    calls: list[Path] = []

    def flaky_unlink(self: Path, missing_ok: bool = False) -> None:
        calls.append(self)
        if len(calls) < 3:
            raise PermissionError("in use by another process")
        real_unlink(self, missing_ok=missing_ok)

    monkeypatch.setattr(Path, "unlink", flaky_unlink)
    assert leases.release(lease.lease_id)
    assert len(calls) == 3 and leases.read() is None


@pytest.fixture
def service(tmp_path: Path) -> Iterator[TrackerService]:
    svc = _service(tmp_path, "exclusive")
    yield svc
    svc.stop()


def _service(tmp_path: Path, mode: str) -> TrackerService:
    settings = Settings(data_dir=tmp_path / "data", gpu_sharing=mode, ollama_base_url="http://127.0.0.1:9")  # type: ignore[arg-type]
    return TrackerService(settings, poll_sec=0.02)


def _job_with_status(svc: TrackerService, status: BackendStatus) -> None:
    svc.runner.current = "trk_gpu"
    svc.runner.current_status = status


def test_shared_mode_lease_is_ready_at_once_while_tracking_runs(tmp_path: Path) -> None:
    svc = _service(tmp_path, "shared")
    _job_with_status(svc, BackendStatus(phase="running", gpu_active=True))
    started = time.monotonic()
    _, ready, paused = svc.acquire_lease("vision-hints", ttl_sec=30, wait_sec=30)
    assert ready and paused is None and time.monotonic() - started < 5
    svc.stop()


def test_lease_is_not_ready_while_the_detector_loads(service: TrackerService) -> None:
    _job_with_status(service, BackendStatus(phase="preparing", gpu_active=True))
    assert service.health()["gpu_busy"] is True
    _, ready, job_id = service.acquire_lease("vision-hints", ttl_sec=30, wait_sec=0)
    assert not ready and job_id == "trk_gpu"


def test_lease_is_ready_once_the_job_has_paused(service: TrackerService) -> None:
    status = BackendStatus(phase="running", gpu_active=True)
    _job_with_status(service, status)

    def pause() -> None:
        status.paused_for = service.leases.read().lease_id  # type: ignore[union-attr]
        status.phase = "waiting_for_gpu"

    threading.Timer(0.1, pause).start()
    _, ready, job_id = service.acquire_lease("vision-hints", ttl_sec=30, wait_sec=10)
    assert ready and job_id == "trk_gpu"
    assert service.health()["gpu_busy"] is False


def test_lease_is_ready_at_once_while_a_job_finalizes(service: TrackerService) -> None:
    _job_with_status(service, BackendStatus(phase="finalizing", gpu_active=False))
    assert service.health()["gpu_busy"] is False
    _, ready, job_id = service.acquire_lease("vision-hints", ttl_sec=30, wait_sec=10)
    assert ready and job_id is None


def test_lease_notices_a_job_that_claimed_the_gpu_just_before_it(service: TrackerService) -> None:
    status = BackendStatus(phase="preparing", gpu_active=False)
    _job_with_status(service, status)
    threading.Timer(0.01, lambda: setattr(status, "gpu_active", True)).start()
    _, ready, job_id = service.acquire_lease("vision-hints", ttl_sec=30, wait_sec=0)
    assert not ready and job_id == "trk_gpu"


def test_concurrent_lease_acquisition_has_one_owner(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    from concurrent.futures import ThreadPoolExecutor

    path = tmp_path / "lease.json"
    original = LeaseFile.read
    start = threading.Barrier(8)

    def slow_read(self: LeaseFile):
        value = original(self)
        time.sleep(0.03)
        return value

    monkeypatch.setattr(LeaseFile, "read", slow_read)

    def acquire(n: int):
        start.wait(timeout=5)
        try:
            return LeaseFile(path).acquire(str(n), 30)
        except LeaseHeld:
            return None

    with ThreadPoolExecutor(max_workers=8) as pool:
        winners = [lease for lease in pool.map(acquire, range(8)) if lease is not None]
    assert len(winners) == 1
    assert LeaseFile(path).read() == winners[0]


def test_release_cannot_delete_a_concurrent_renewal(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    from concurrent.futures import ThreadPoolExecutor

    path = tmp_path / "lease.json"
    leases = LeaseFile(path)
    old = leases.acquire("vision", 30)
    read_started = threading.Event()
    renew_started = threading.Event()
    original = leases.read

    def slow_read():
        current = original()
        read_started.set()
        assert renew_started.wait(5)
        time.sleep(0.05)
        return current

    monkeypatch.setattr(leases, "read", slow_read)

    def renew():
        assert read_started.wait(5)
        renew_started.set()
        return LeaseFile(path).acquire("vision", 30)

    with ThreadPoolExecutor(max_workers=2) as pool:
        release = pool.submit(leases.release, old.lease_id)
        renewal = pool.submit(renew)
        assert release.result(timeout=5)
        new = renewal.result(timeout=5)
    assert LeaseFile(path).read() == new


@pytest.mark.parametrize("change", ["expire", "renew", "release"])
def test_lease_must_remain_current_while_waiting_for_gpu(
    service: TrackerService, monkeypatch: pytest.MonkeyPatch, change: str
) -> None:
    from concurrent.futures import ThreadPoolExecutor

    now = [time.time()]
    monkeypatch.setattr("film_room_tracker.gpu.time.time", lambda: now[0])
    activity = service.leases.activity_lock()
    assert activity.acquire()
    waiting = threading.Event()
    original_active = service.leases.gpu_active

    def gpu_active() -> bool:
        active = original_active()
        if active:
            waiting.set()
        return active

    monkeypatch.setattr(service.leases, "gpu_active", gpu_active)
    with ThreadPoolExecutor(max_workers=1) as pool:
        result = pool.submit(service.acquire_lease, "vision", 1, 5)
        try:
            assert waiting.wait(5)
            current = service.leases.read()
            assert current is not None
            if change == "expire":
                now[0] += 2
            elif change == "renew":
                service.leases.acquire("vision", 30)
            else:
                assert service.leases.release(current.lease_id)
        finally:
            activity.release()
        lease, ready, job_id = result.result(timeout=5)
    assert lease == current
    assert not ready
    assert job_id is None
