"""Entry point of a job's child process: `python -m film_room_tracker.worker JOB_DIR`.

Reads spec.json and runtime.json, runs the pipeline, reports through progress.json, finishes by
writing done.json, then force-exits (see jobs/backend.py for why). Exits on its own if the tracker
service that started it goes away.
"""

from __future__ import annotations

import logging
import os
import sys
import threading
import time
import traceback
from pathlib import Path
from typing import Any

from film_room_tracker.fileio import read_json, write_json_atomic
from film_room_tracker.gpu import GpuGate, LeaseFile, OllamaClient
from film_room_tracker.jobs.backend import (
    CANCEL_FILE,
    DONE_FILE,
    PARENT_PID_ENV,
    PROGRESS_FILE,
    RESULT_DIR,
    RUNTIME_FILE,
    SPEC_FILE,
)
from film_room_tracker.logs import setup_logging
from film_room_tracker.pipeline import Cancelled, Hooks, PipelineSpec, run_pipeline

log = logging.getLogger("film_room_tracker.worker")

EXIT_OK = 0
EXIT_FAILED = 1
EXIT_ORPHANED = 70


def wait_for_exit(pid: int) -> None:
    """Block until process `pid` has exited (returns at once if it is already gone)."""
    if os.name == "nt":
        import ctypes

        synchronize, infinite = 0x00100000, 0xFFFFFFFF
        kernel32 = ctypes.WinDLL("kernel32", use_last_error=True)
        handle = kernel32.OpenProcess(synchronize, False, pid)
        if not handle:
            return  # no such process any more
        try:
            kernel32.WaitForSingleObject(handle, infinite)
        finally:
            kernel32.CloseHandle(handle)
        return
    # POSIX: the service is our direct parent; when it dies we are re-parented.
    while os.getppid() == pid:
        time.sleep(1.0)


def _watch_parent(pid: int) -> None:
    wait_for_exit(pid)
    log.warning("the tracker service (process %d) went away; stopping", pid)
    logging.shutdown()
    os._exit(EXIT_ORPHANED)


class ProgressWriter:
    def __init__(self, path: Path) -> None:
        self.path = path
        self.state: dict[str, Any] = {
            "phase": "preparing",
            "message": None,
            "progress": {},
            "device": None,
            "gpu_active": False,
        }
        self._before_wait: tuple[str, str | None] | None = None

    def _flush(self) -> None:
        self.state["updated"] = time.time()
        write_json_atomic(self.path, self.state)

    def phase(self, phase: str, message: str | None = None) -> None:
        self.state.update(phase=phase, message=message, paused_for=None)
        self._flush()

    def progress(self, progress: dict[str, Any]) -> None:
        # Each report is complete for its phase (hashing, then frames), so it replaces the last one.
        self.state["progress"] = progress
        self._flush()

    def device(self, label: str) -> None:
        self.state["device"] = label
        self._flush()

    def gpu(self, active: bool) -> None:
        self.state["gpu_active"] = active
        self._flush()

    def waiting(self, message: str, lease_id: str | None) -> None:
        if self._before_wait is None:
            self._before_wait = (self.state["phase"], self.state["message"])
        self.state.update(phase="waiting_for_gpu", message=message, paused_for=lease_id)
        self._flush()

    def resumed(self) -> None:
        if self._before_wait is not None:
            phase, message = self._before_wait
            self._before_wait = None
            self.phase(phase, message)


def run(job_dir: Path) -> int:
    spec = PipelineSpec.model_validate(read_json(job_dir / SPEC_FILE))
    runtime = read_json(job_dir / RUNTIME_FILE) or {}
    writer = ProgressWriter(job_dir / PROGRESS_FILE)
    writer.phase("preparing", "starting")
    cancel_flag = job_dir / CANCEL_FILE

    gate = GpuGate(
        mode=runtime.get("gpu_sharing", "exclusive"),
        lease_file=LeaseFile(Path(runtime["lease_path"]))
        if runtime.get("lease_path")
        else LeaseFile(job_dir / "no-lease"),
        ollama=OllamaClient(runtime["ollama_base_url"]) if runtime.get("ollama_base_url") else None,
        unload_ollama=bool(runtime.get("unload_ollama", False)),
        check_interval_sec=float(runtime.get("ollama_check_sec", 5.0)),
        on_wait=writer.waiting,
        on_resume=writer.resumed,
    )

    def on_device(opened: Any) -> None:
        log.info("%s", opened.log_line(spec.backend))
        writer.device(opened.choice.label)

    hooks = Hooks(
        on_phase=writer.phase,
        on_progress=writer.progress,
        on_device=on_device,
        on_gpu=writer.gpu,
        should_cancel=cancel_flag.exists,
        gate=gate,
    )
    started = time.monotonic()
    try:
        result = run_pipeline(spec, job_dir / RESULT_DIR, hooks)
    except Cancelled:
        log.info("job %s cancelled", spec.job_id)
        write_json_atomic(
            job_dir / DONE_FILE, {"ok": False, "cancelled": True, "device": writer.state["device"]}
        )
        return EXIT_FAILED
    except Exception as e:
        log.error("job %s failed:\n%s", spec.job_id, traceback.format_exc())
        write_json_atomic(
            job_dir / DONE_FILE,
            {"ok": False, "error": f"{type(e).__name__}: {e}", "device": writer.state["device"]},
        )
        return EXIT_FAILED
    write_json_atomic(
        job_dir / DONE_FILE,
        {
            "ok": True,
            "device": result.device,
            "wall_sec": round(time.monotonic() - started, 2),
            "stats": result.stats,
            "frames": result.written.frames,
            "dets": result.written.dets,
            "tracks": len(result.header["tracks"]),
        },
    )
    return EXIT_OK


def main() -> None:
    if len(sys.argv) != 2:
        print("usage: python -m film_room_tracker.worker JOB_DIR", file=sys.stderr)
        os._exit(2)
    job_dir = Path(sys.argv[1])
    setup_logging()
    parent = os.environ.get(PARENT_PID_ENV)
    if parent and parent.isdigit():
        threading.Thread(target=_watch_parent, args=(int(parent),), name="parent-watch", daemon=True).start()
    code = EXIT_FAILED
    try:
        code = run(job_dir)
    except BaseException:
        log.error("worker crashed:\n%s", traceback.format_exc())
        if not (job_dir / DONE_FILE).exists():
            write_json_atomic(job_dir / DONE_FILE, {"ok": False, "error": "worker crashed; see worker.log"})
    finally:
        sys.stdout.flush()
        sys.stderr.flush()
        logging.shutdown()
        # Force the exit: a clean interpreter shutdown can hang with PyTorch ROCm on Windows.
        os._exit(code)


if __name__ == "__main__":
    main()
