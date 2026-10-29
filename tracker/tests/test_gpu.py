"""Sharing the GPU with Ollama: leases and the gate the running job checks between frames."""

import json
import threading
import time
from collections.abc import Iterator
from http.server import BaseHTTPRequestHandler, HTTPServer
from pathlib import Path

import pytest

from film_room_tracker.gpu import GpuGate, LeaseFile, LeaseHeld, OllamaClient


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


def test_a_lease_pauses_tracking_even_in_shared_mode(tmp_path: Path) -> None:
    gate, events = _gate(tmp_path, None, mode="shared")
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
