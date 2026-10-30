"""The local backend's child processes, run for real."""

import os
import subprocess
import sys
import time
from pathlib import Path

import pytest

from film_room_tracker.jobs.backend import (
    DONE_FILE,
    LOG_FILE,
    PARENT_PID_ENV,
    PROGRESS_FILE,
    BackendStatus,
    LocalBackend,
)
from film_room_tracker.jobs.models import Job, JobStatus
from film_room_tracker.pipeline import PipelineSpec
from film_room_tracker.profiles import FootageProfile
from film_room_tracker.worker import ProgressWriter


def _job(video: Path, profile: FootageProfile, tmp_path: Path) -> Job:
    spec = PipelineSpec(
        job_id="trk_local",
        source_path=str(video),
        profile=profile,
        detector="fake",
        models_dir=str(tmp_path / "m"),
    )
    return Job(
        id="trk_local",
        status=JobStatus.QUEUED,
        created_at=0,
        updated_at=0,
        backend="local",
        source_path=str(video),
        source_name=video.name,
        spec=spec.model_dump(mode="json"),
    )


def _runtime(tmp_path: Path) -> dict[str, object]:
    return {"gpu_sharing": "exclusive", "lease_path": str(tmp_path / "lease.json"), "ollama_base_url": None}


def _wait_done(backend: LocalBackend, handle, timeout: float = 60) -> BackendStatus:  # type: ignore[no-untyped-def]
    deadline = time.monotonic() + timeout
    while time.monotonic() < deadline:
        status = backend.poll(handle)
        if status.done:
            return status
        time.sleep(0.05)
    raise AssertionError("job did not finish")


def test_runs_a_real_job_in_a_child_process(
    synthetic_video: Path, fake_profile: FootageProfile, tmp_path: Path
) -> None:
    backend = LocalBackend(_runtime(tmp_path))
    handle = backend.start(_job(synthetic_video, fake_profile, tmp_path), tmp_path / "job")
    status = _wait_done(backend, handle)
    assert status.ok and status.device == "cpu (fake detector)"
    assert (tmp_path / "job" / "result" / "result.json.gz").is_file()
    cost = backend.collect(handle)
    assert cost.cost_usd == 0 and cost.wall_sec > 0
    assert "tracking synthetic.mp4" in (tmp_path / "job" / LOG_FILE).read_text()


FAKE_WORKER = """
import json, sys, time, pathlib
job_dir = pathlib.Path(sys.argv[1])
mode = (job_dir / "spec.json").read_text()
if "hang" in mode:
    (job_dir / "done.json").write_text(json.dumps({"ok": True, "device": "rocm:0 test"}))
    time.sleep(120)  # like PyTorch ROCm on Windows: finished, but the process never exits
elif "finish" in mode:
    while not (job_dir / "go").exists():
        time.sleep(0.01)
    (job_dir / "done.json").write_text(json.dumps({"ok": True, "device": "rocm:0 test"}))
elif "crash" in mode:
    print("Traceback: something broke", flush=True)
    sys.exit(3)
else:  # run until cancelled
    while not (job_dir / "cancel").exists():
        time.sleep(0.02)
    time.sleep(120)  # ignores the cancel flag, so the parent must end it
"""


def _fake_backend(tmp_path: Path, mode: str) -> tuple[LocalBackend, Job]:
    script = tmp_path / "fake_worker.py"
    script.write_text(FAKE_WORKER)
    backend = LocalBackend(_runtime(tmp_path), exit_grace_sec=0.5, command=[sys.executable, str(script)])
    job = Job(
        id=f"trk_{mode}",
        status=JobStatus.QUEUED,
        created_at=0,
        updated_at=0,
        backend="local",
        source_path="x",
        source_name="x",
        spec={"mode": mode},
    )
    return backend, job


def test_a_child_that_hangs_after_finishing_is_ended(tmp_path: Path) -> None:
    backend, job = _fake_backend(tmp_path, "hang")
    handle = backend.start(job, tmp_path / "job")
    started = time.monotonic()
    status = _wait_done(backend, handle, timeout=20)
    assert status.ok and status.device == "rocm:0 test"
    assert time.monotonic() - started < 10
    child = backend._children[job.id]
    assert child.killed_after_done and child.proc.poll() is not None
    backend.collect(handle)


def test_a_worker_that_finishes_during_a_poll_counts_as_finished(tmp_path: Path) -> None:
    backend, job = _fake_backend(tmp_path, "finish")
    handle = backend.start(job, tmp_path / "job")
    proc = backend._children[job.id].proc
    real_poll = proc.poll

    def finish_then_poll() -> int | None:
        (tmp_path / "job" / "go").touch()
        proc.wait(timeout=20)
        return real_poll()

    proc.poll = finish_then_poll  # type: ignore[method-assign]
    status = backend.poll(handle)
    assert status.done and status.ok and status.device == "rocm:0 test"
    backend.collect(handle)


def test_a_locked_done_file_does_not_fail_a_finished_job(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    backend, job = _fake_backend(tmp_path, "finish")
    handle = backend.start(job, tmp_path / "job")
    (tmp_path / "job" / "go").touch()
    backend._children[job.id].proc.wait(timeout=20)
    real_read = Path.read_text
    locks = [PermissionError("in use"), PermissionError("in use")]

    def flaky_read(self: Path, *args: object, **kwargs: object) -> str:
        if self.name == DONE_FILE and locks:
            raise locks.pop()
        return real_read(self, *args, **kwargs)  # type: ignore[arg-type]

    monkeypatch.setattr(Path, "read_text", flaky_read)
    status = backend.poll(handle)
    assert status.done and status.ok and not locks
    backend.collect(handle)


def test_poll_reports_when_the_worker_holds_the_gpu(tmp_path: Path) -> None:
    backend, job = _fake_backend(tmp_path, "cancel")
    handle = backend.start(job, tmp_path / "job")
    assert not backend.poll(handle).gpu_active
    writer = ProgressWriter(tmp_path / "job" / PROGRESS_FILE)
    writer.gpu(True)
    assert backend.poll(handle).gpu_active
    writer.gpu(False)
    assert not backend.poll(handle).gpu_active
    backend.cancel(handle)
    _wait_done(backend, handle, timeout=20)
    backend.collect(handle)


def test_a_child_that_crashes_reports_its_log(tmp_path: Path) -> None:
    backend, job = _fake_backend(tmp_path, "crash")
    handle = backend.start(job, tmp_path / "job")
    status = _wait_done(backend, handle, timeout=20)
    assert not status.ok and "exited with code 3" in (status.error or "")
    assert "something broke" in (status.error or "")
    assert not (tmp_path / "job" / DONE_FILE).exists()
    backend.collect(handle)


def test_cancel_ends_a_child_that_ignores_it(tmp_path: Path) -> None:
    backend, job = _fake_backend(tmp_path, "cancel")
    handle = backend.start(job, tmp_path / "job")
    assert not backend.poll(handle).done
    backend.cancel(handle)
    status = _wait_done(backend, handle, timeout=20)
    assert status.cancelled and not status.ok
    backend.collect(handle)


@pytest.mark.skipif(os.name == "nt", reason="checks process liveness through /proc")
def test_worker_exits_when_the_service_goes_away(tmp_path: Path) -> None:
    """A stand-in service starts a job process, then dies; the job process must stop by itself."""
    child_code = (
        "import os, threading, time\n"
        "from film_room_tracker.worker import _watch_parent\n"
        f"pid = int(os.environ['{PARENT_PID_ENV}'])\n"
        "threading.Thread(target=_watch_parent, args=(pid,), daemon=True).start()\n"
        "time.sleep(60)\n"
    )
    service_code = (
        "import os, subprocess, sys, time\n"
        f"env = {{**os.environ, '{PARENT_PID_ENV}': str(os.getpid())}}\n"
        f"p = subprocess.Popen([sys.executable, '-c', {child_code!r}], env=env, stdin=subprocess.DEVNULL)\n"
        "print(p.pid, flush=True)\n"
        "time.sleep(1.0)\n"
        "os._exit(0)\n"
    )
    service = subprocess.run(
        [sys.executable, "-c", service_code], capture_output=True, text=True, timeout=30, check=True
    )
    child_pid = int(service.stdout.strip())
    deadline = time.monotonic() + 10
    while time.monotonic() < deadline and _alive(child_pid):
        time.sleep(0.1)
    assert not _alive(child_pid)


def _alive(pid: int) -> bool:
    try:
        state = Path(f"/proc/{pid}/stat").read_text().split(")")[-1].split()[0]
    except (FileNotFoundError, ProcessLookupError):  # reading a dying process's stat can raise either
        return False
    return state != "Z"


def test_job_process_has_no_stdin_pipe(tmp_path: Path) -> None:
    script = tmp_path / "probe.py"
    script.write_text(
        "import json, os, sys, pathlib\n"
        "job = pathlib.Path(sys.argv[1])\n"
        "data = sys.stdin.read()\n"  # DEVNULL: returns '' at once instead of blocking
        f"done = {{'ok': data == '', 'device': os.environ['{PARENT_PID_ENV}']}}\n"
        "(job / 'done.json').write_text(json.dumps(done))\n"
    )
    backend = LocalBackend(_runtime(tmp_path), command=[sys.executable, str(script)])
    job = Job(
        id="trk_stdin",
        status=JobStatus.QUEUED,
        created_at=0,
        updated_at=0,
        backend="local",
        source_path="x",
        source_name="x",
        spec={},
    )
    handle = backend.start(job, tmp_path / "job")
    status = _wait_done(backend, handle, timeout=20)
    assert status.ok and status.device == str(os.getpid())
    backend.collect(handle)


def test_progress_files_tolerate_a_brief_lock(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    from pathlib import Path as _Path

    from film_room_tracker import fileio as backend_mod

    target = tmp_path / "progress.json"
    calls = {"n": 0}
    real_replace = _Path.replace

    def flaky_replace(self: _Path, dest: _Path) -> _Path:
        calls["n"] += 1
        if calls["n"] < 3:
            raise PermissionError("in use by another process")
        return real_replace(self, dest)

    monkeypatch.setattr(_Path, "replace", flaky_replace)
    backend_mod.write_json_atomic(target, {"phase": "running"})
    assert backend_mod.read_json(target) == {"phase": "running"} and calls["n"] == 3
    monkeypatch.setattr(
        _Path, "read_text", lambda self, encoding=None: (_ for _ in ()).throw(PermissionError())
    )
    assert backend_mod.read_json(target) is None
