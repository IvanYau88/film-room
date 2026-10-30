"""Compute backends behind one interface. Only `local` exists today; a rented-GPU backend can be added
later by implementing the same protocol (see the tracker README, "Adding a remote backend").

The local backend runs every job in its own child process (`python -m film_room_tracker.worker`).
The child writes progress.json while it runs and done.json when it finishes, then force-exits.
AMD's PyTorch build on Windows can leave a finished Python process hanging instead of exiting, so the
parent never waits on a clean exit: once done.json exists it gives the child a short grace period,
then ends it. Ending a job always ends its whole process tree (on Windows the venv launcher sits
between this process and the worker, and the GPU runtime starts helper processes of its own).

The child gets no stdin. A pipe there would be inherited by every process the GPU runtime starts,
and on Windows a pending read on a shared pipe blocks those processes as they start up. Instead the
child watches this process (PARENT_PID_ENV) and exits if it goes away.
"""

from __future__ import annotations

import contextlib
import logging
import os
import subprocess
import sys
import time
from dataclasses import dataclass, field
from pathlib import Path
from typing import IO, Any, Protocol

from film_room_tracker.fileio import read_json, write_json_atomic
from film_room_tracker.jobs.models import Job

log = logging.getLogger(__name__)

SPEC_FILE = "spec.json"
RUNTIME_FILE = "runtime.json"
PROGRESS_FILE = "progress.json"
DONE_FILE = "done.json"
CANCEL_FILE = "cancel"
LOG_FILE = "worker.log"
RESULT_DIR = "result"
PARENT_PID_ENV = "FILM_ROOM_TRACKER_PARENT_PID"


@dataclass
class BackendHandle:
    job_id: str
    job_dir: Path
    data: dict[str, Any] = field(default_factory=dict)


@dataclass
class BackendStatus:
    phase: str | None = None  # preparing | waiting_for_gpu | running | finalizing
    message: str | None = None
    progress: dict[str, Any] = field(default_factory=dict)
    device: str | None = None
    paused_for: str | None = None  # lease id while paused for a GPU lease
    gpu_active: bool = False  # the job holds the GPU, from loading the detector until closing it
    done: bool = False
    ok: bool = False
    cancelled: bool = False
    error: str | None = None
    elapsed_sec: float = 0.0


@dataclass(frozen=True)
class CostRecord:
    backend: str
    device: str | None
    wall_sec: float
    compute_sec: float
    rate_usd_per_hour: float
    cost_usd: float


class Backend(Protocol):
    name: str
    rate_usd_per_hour: float

    def estimate_cost_usd(self, job: Job) -> float | None:
        """Expected cost before starting, or None when it cannot be estimated."""
        ...

    def prepare(self, job: Job, job_dir: Path) -> None:
        """Anything needed before start (a remote backend uploads the video here)."""
        ...

    def start(self, job: Job, job_dir: Path) -> BackendHandle: ...

    def poll(self, handle: BackendHandle) -> BackendStatus: ...

    def cancel(self, handle: BackendHandle) -> None:
        """Ask the job to stop; poll() reports it done once it has."""
        ...

    def collect(self, handle: BackendHandle) -> CostRecord:
        """Release everything the job holds and report its cost. Called once, after poll() says done."""
        ...

    def running_cost_usd(self, status: BackendStatus) -> float:
        """Cost so far, checked against the per-job cap while the job runs."""
        ...


def _log_tail(path: Path, lines: int = 15) -> str:
    try:
        text = path.read_text(encoding="utf-8", errors="replace")
    except FileNotFoundError:
        return ""
    return "\n".join(text.splitlines()[-lines:])


@dataclass
class _Child:
    proc: subprocess.Popen[bytes]
    log: IO[bytes]
    started: float
    done_seen_at: float | None = None
    cancel_at: float | None = None
    killed_after_done: bool = False


class LocalBackend:
    name = "local"

    def __init__(
        self,
        runtime: dict[str, Any],
        rate_usd_per_hour: float = 0.0,
        exit_grace_sec: float = 10.0,
        command: list[str] | None = None,
    ) -> None:
        self.runtime = runtime  # GPU-sharing settings handed to each job process
        self.rate_usd_per_hour = rate_usd_per_hour
        self.exit_grace_sec = exit_grace_sec
        # The job directory is appended to this command.
        self.command = command or [sys.executable, "-m", "film_room_tracker.worker"]
        self._children: dict[str, _Child] = {}

    def estimate_cost_usd(self, job: Job) -> float | None:
        return 0.0 if self.rate_usd_per_hour == 0 else None

    def prepare(self, job: Job, job_dir: Path) -> None:
        if not Path(job.source_path).is_file():
            raise FileNotFoundError(f"source video not found: {job.source_name}")

    def start(self, job: Job, job_dir: Path) -> BackendHandle:
        job_dir.mkdir(parents=True, exist_ok=True)
        for stale in (PROGRESS_FILE, DONE_FILE, CANCEL_FILE):
            (job_dir / stale).unlink(missing_ok=True)
        write_json_atomic(job_dir / SPEC_FILE, job.spec)
        write_json_atomic(job_dir / RUNTIME_FILE, self.runtime)
        log_file = (job_dir / LOG_FILE).open("ab")
        env = {
            **os.environ,
            "PYTHONUNBUFFERED": "1",
            "PYTHONIOENCODING": "utf-8",
            PARENT_PID_ENV: str(os.getpid()),
        }
        proc = subprocess.Popen(
            [*self.command, str(job_dir)],
            stdin=subprocess.DEVNULL,
            stdout=log_file,
            stderr=subprocess.STDOUT,
            env=env,
            # Its own process group on POSIX, so the whole tree can be ended together.
            start_new_session=os.name != "nt",
        )
        self._children[job.id] = _Child(proc=proc, log=log_file, started=time.monotonic())
        log.info("job %s: started worker process %d", job.id, proc.pid)
        return BackendHandle(job.id, job_dir, {"pid": proc.pid})

    def poll(self, handle: BackendHandle) -> BackendStatus:
        child = self._children[handle.job_id]
        now = time.monotonic()
        progress = read_json(handle.job_dir / PROGRESS_FILE, retries=10) or {}
        status = BackendStatus(
            phase=progress.get("phase"),
            message=progress.get("message"),
            progress=progress.get("progress") or {},
            device=progress.get("device"),
            paused_for=progress.get("paused_for"),
            gpu_active=bool(progress.get("gpu_active")),
            elapsed_sec=now - child.started,
        )
        rc = child.proc.poll()
        done = read_json(handle.job_dir / DONE_FILE, retries=10)
        if done is not None:
            if rc is None:
                child.done_seen_at = child.done_seen_at or now
                if now - child.done_seen_at < self.exit_grace_sec:
                    return status
                log.warning(
                    "job %s: worker %d finished but did not exit after %.0fs; ending it "
                    "(known exit hang of PyTorch ROCm on Windows)",
                    handle.job_id,
                    child.proc.pid,
                    self.exit_grace_sec,
                )
                self._kill(child)
                child.killed_after_done = True
            status.done = True
            status.ok = bool(done.get("ok"))
            status.cancelled = bool(done.get("cancelled"))
            status.error = done.get("error")
            status.device = done.get("device") or status.device
            return status
        if rc is not None:
            status.done = True
            if child.cancel_at is not None:
                status.cancelled = True
            else:
                tail = _log_tail(handle.job_dir / LOG_FILE)
                status.error = f"worker process exited with code {rc} before finishing" + (
                    f"; last log lines:\n{tail}" if tail else ""
                )
            return status
        if child.cancel_at is not None and now - child.cancel_at > self.exit_grace_sec:
            log.warning(
                "job %s: worker did not stop within %.0fs of cancel; ending it",
                handle.job_id,
                self.exit_grace_sec,
            )
            self._kill(child)
            status.done = True
            status.cancelled = True
        return status

    def cancel(self, handle: BackendHandle) -> None:
        child = self._children.get(handle.job_id)
        if child is None or child.cancel_at is not None:
            return
        (handle.job_dir / CANCEL_FILE).write_text("cancel requested\n", encoding="utf-8")
        child.cancel_at = time.monotonic()

    def collect(self, handle: BackendHandle) -> CostRecord:
        child = self._children.pop(handle.job_id)
        if child.proc.poll() is None:
            self._kill(child)
        child.log.close()
        wall = time.monotonic() - child.started
        done = read_json(handle.job_dir / DONE_FILE, retries=10) or {}
        cost = round(wall / 3600 * self.rate_usd_per_hour, 4)
        return CostRecord(
            self.name, done.get("device"), round(wall, 2), round(wall, 2), self.rate_usd_per_hour, cost
        )

    def running_cost_usd(self, status: BackendStatus) -> float:
        return status.elapsed_sec / 3600 * self.rate_usd_per_hour

    @staticmethod
    def _kill(child: _Child) -> None:
        kill_tree(child.proc)


def kill_tree(proc: subprocess.Popen[bytes]) -> None:
    """End a process and everything it started."""
    if os.name == "nt":
        subprocess.run(
            ["taskkill", "/F", "/T", "/PID", str(proc.pid)],
            stdout=subprocess.DEVNULL,
            stderr=subprocess.DEVNULL,
            check=False,
        )
    else:
        import signal

        with contextlib.suppress(ProcessLookupError):
            os.killpg(proc.pid, signal.SIGKILL)
    if proc.poll() is None:
        proc.kill()
    try:
        proc.wait(timeout=10)
    except subprocess.TimeoutExpired:
        log.error("worker process %d did not die after kill", proc.pid)
