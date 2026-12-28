"""GPU ownership and pause handoff; usage contract: tracker/README.md, Sharing the GPU with Ollama.

The activity lock must remain held through inference and cached-memory release so a lease cannot
report readiness while detector work still owns the GPU. Coordination is scoped to one data directory.
"""

from __future__ import annotations

import json
import logging
import secrets
import socket
import time
import urllib.error
import urllib.parse
import urllib.request
from collections.abc import Callable, Iterator
from contextlib import contextmanager
from dataclasses import dataclass
from pathlib import Path
from typing import Literal

from film_room_tracker.fileio import ProcessLock, delete_file, read_json, write_json_atomic

log = logging.getLogger(__name__)

GpuSharing = Literal["exclusive", "shared"]
MAX_LEASE_SEC = 300.0
# A program on this PC accepts a connection at once, but Windows takes 2 s to refuse one nobody listens for.
# Tracking stands still meanwhile, and asks every 5 s: about 40% of the time on a PC without Ollama.
LOCAL_CONNECT_SEC = 0.1


class OllamaClient:
    def __init__(self, base_url: str, timeout_sec: float = 2.0) -> None:
        self.base_url = base_url.rstrip("/")
        self.timeout_sec = timeout_sec

    def _request(self, method: str, path: str, body: dict[str, object] | None = None) -> dict[str, object]:
        data = json.dumps(body).encode() if body is not None else None
        req = urllib.request.Request(
            self.base_url + path, data=data, method=method, headers={"Content-Type": "application/json"}
        )
        with urllib.request.urlopen(req, timeout=self.timeout_sec) as resp:
            result: dict[str, object] = json.loads(resp.read() or b"{}")
            return result

    def loaded_models(self) -> list[str] | None:
        """Names of models resident in memory, or None when Ollama cannot be reached."""
        url = urllib.parse.urlsplit(self.base_url)
        try:
            if url.hostname in ("127.0.0.1", "localhost", "::1"):
                socket.create_connection((url.hostname, url.port or 80), LOCAL_CONNECT_SEC).close()
            data = self._request("GET", "/api/ps")
        except (urllib.error.URLError, OSError, ValueError):
            return None
        models = data.get("models") or []
        return [str(m.get("name") or m.get("model")) for m in models if isinstance(m, dict)]

    def unload(self, model: str) -> None:
        """Ollama's documented way to unload a model: an empty request with keep_alive 0."""
        self._request("POST", "/api/generate", {"model": model, "keep_alive": 0})


@dataclass(frozen=True)
class Lease:
    lease_id: str
    holder: str
    expires_at: float  # epoch seconds

    def active(self, now: float | None = None) -> bool:
        return (now if now is not None else time.time()) < self.expires_at


class LeaseFile:
    """The current GPU lease, shared between the API server and job processes through one small file."""

    def __init__(self, path: Path) -> None:
        self.path = path

    def read(self) -> Lease | None:
        data = read_json(self.path, retries=10)
        try:
            lease = Lease(str(data["lease_id"]), str(data["holder"]), float(data["expires_at"]))  # type: ignore[index]
        except (KeyError, TypeError, ValueError):
            return None
        return lease if lease.active() else None

    def acquire(self, holder: str, ttl_sec: float) -> Lease:
        with self._locked():
            ttl = min(max(ttl_sec, 1.0), MAX_LEASE_SEC)
            current = self.read()
            if current is not None and current.holder != holder:
                raise LeaseHeld(current)
            lease = Lease(secrets.token_hex(8), holder, time.time() + ttl)
            self._write(lease)
            return lease

    def release(self, lease_id: str) -> bool:
        with self._locked():
            current = self.read()
            if current is None or current.lease_id != lease_id:
                return False
            delete_file(self.path)
            return True

    @contextmanager
    def _locked(self) -> Iterator[None]:
        self.path.parent.mkdir(parents=True, exist_ok=True)
        lock = ProcessLock(self.path.with_name(self.path.name + ".lock"))
        while not lock.acquire():
            time.sleep(0.01)
        try:
            yield
        finally:
            lock.release()

    def activity_lock(self) -> ProcessLock:
        self.path.parent.mkdir(parents=True, exist_ok=True)
        return ProcessLock(self.path.with_name(self.path.name + ".active"))

    def gpu_active(self) -> bool:
        lock = self.activity_lock()
        if not lock.acquire():
            return True
        lock.release()
        return False

    def _write(self, lease: Lease) -> None:
        self.path.parent.mkdir(parents=True, exist_ok=True)
        write_json_atomic(self.path, lease.__dict__)


class LeaseHeld(RuntimeError):
    def __init__(self, lease: Lease) -> None:
        until = time.strftime("%H:%M:%S", time.localtime(lease.expires_at))
        super().__init__(f"GPU lease held by {lease.holder} until {until}")
        self.lease = lease


class GpuGate:
    """Called before a GPU job starts and between frames; blocks while another GPU user has priority."""

    def __init__(
        self,
        mode: GpuSharing,
        lease_file: LeaseFile,
        ollama: OllamaClient | None,
        unload_ollama: bool = False,
        check_interval_sec: float = 5.0,
        poll_sec: float = 0.25,
        on_wait: Callable[[str, str | None], None] | None = None,
        on_resume: Callable[[], None] | None = None,
        sleep: Callable[[float], None] = time.sleep,
        clock: Callable[[], float] = time.monotonic,
    ) -> None:
        self.mode = mode
        self.lease_file = lease_file
        self.ollama = ollama
        self.unload_ollama = unload_ollama
        self.check_interval_sec = check_interval_sec
        self.poll_sec = poll_sec
        self.on_wait = on_wait
        self.on_resume = on_resume
        self._sleep = sleep
        self._clock = clock
        self._last_ollama_check = -float("inf")
        self._activity: ProcessLock | None = None
        self._warned_shared = False
        self._warned_unreachable = False

    def close(self) -> None:
        if self._activity is not None:
            self._activity.release()
            self._activity = None

    def enter(
        self, pause: Callable[[], None] | None = None, should_cancel: Callable[[], bool] | None = None
    ) -> None:
        def paused() -> None:
            if pause is not None:
                pause()
            self.close()

        while True:
            self.wait(pause=paused, should_cancel=should_cancel)
            if self.mode == "shared" or (should_cancel is not None and should_cancel()):
                return
            if self._activity is None:
                activity = self.lease_file.activity_lock()
                if not activity.acquire():
                    self._sleep(self.poll_sec)
                    continue
                self._activity = activity
            if self.lease_file.read() is None:
                return
            paused()

    def _ollama_busy(self, force: bool) -> list[str]:
        if self.ollama is None:
            return []
        now = self._clock()
        if not force and now - self._last_ollama_check < self.check_interval_sec:
            return []
        self._last_ollama_check = now
        models = self.ollama.loaded_models()
        if models is None:
            if not self._warned_unreachable:
                log.info("Ollama at %s is not reachable; treating the GPU as free", self.ollama.base_url)
                self._warned_unreachable = True
            return []
        return models

    def _blocker(self, force_ollama_check: bool) -> tuple[str, str | None] | None:
        """(message, lease_id) describing why tracking must wait, or None when the GPU is free."""
        if self.mode == "shared":
            models = self._ollama_busy(force_ollama_check)
            if models and not self._warned_shared:
                log.warning(
                    "sharing the GPU with Ollama (loaded: %s); expect both to slow down", ", ".join(models)
                )
                self._warned_shared = True
            return None
        lease = self.lease_file.read()
        if lease is not None:
            return f"paused: GPU lease held by {lease.holder}", lease.lease_id
        models = self._ollama_busy(force_ollama_check)
        if not models:
            return None
        if self.unload_ollama:
            for model in models:
                log.info("asking Ollama to unload %s so tracking can use the GPU", model)
                try:
                    self.ollama.unload(model)  # type: ignore[union-attr]
                except (urllib.error.URLError, OSError, ValueError) as e:
                    log.warning("could not unload %s from Ollama: %s", model, e)
        return f"waiting for GPU: Ollama has {', '.join(models)} loaded", None

    def wait(
        self, pause: Callable[[], None] | None = None, should_cancel: Callable[[], bool] | None = None
    ) -> None:
        """Return when the GPU is free. `pause` runs once before waiting (to free cached memory)."""
        first = self._blocker(force_ollama_check=False)
        if first is None:
            return
        if pause is not None:
            pause()
        blocker: tuple[str, str | None] | None = first
        while blocker is not None:
            if self.on_wait is not None:
                self.on_wait(*blocker)
            if should_cancel is not None and should_cancel():
                return
            self._sleep(self.poll_sec)
            # A lease is re-read every poll; Ollama is re-asked every poll while it is the reason to wait.
            blocker = self._blocker(force_ollama_check=blocker[1] is None)
        if self.on_resume is not None:
            self.on_resume()
