"""Runs queued jobs one at a time on a backend and keeps their records current.

One at a time on purpose: the local backend has one GPU, and tracking quality matters more than
throughput. The runner owns every status change after submit, so the store has a single writer for
the lifecycle.
"""

from __future__ import annotations

import contextlib
import json
import logging
import os
import shutil
import threading
import time
from pathlib import Path
from typing import Any

from film_room_tracker.jobs.backend import Backend, BackendHandle, BackendStatus, CostRecord
from film_room_tracker.jobs.models import TRANSITIONS, InvalidTransition, Job, JobStatus
from film_room_tracker.jobs.store import JobStore

log = logging.getLogger(__name__)

_PHASES = {
    "preparing": JobStatus.PREPARING,
    "waiting_for_gpu": JobStatus.WAITING_FOR_GPU,
    "running": JobStatus.RUNNING,
    "finalizing": JobStatus.FINALIZING,
}


def path_between(current: JobStatus, target: JobStatus) -> list[JobStatus]:
    """Shortest list of states leading from current to target (target last), via allowed transitions."""
    frontier: list[list[JobStatus]] = [[current]]
    seen = {current}
    while frontier:
        route = frontier.pop(0)
        for nxt in TRANSITIONS[route[-1]]:
            if nxt == target:
                return [*route[1:], nxt]
            if nxt not in seen and not nxt.finished:
                seen.add(nxt)
                frontier.append([*route, nxt])
    raise InvalidTransition("?", current, target)


def _runner_error(e: Exception) -> str:
    return f"tracker error: {type(e).__name__}: {e}"


class CostLog:
    """Append-only JSON lines, one per finished job: what ran where, for how long, at what cost."""

    def __init__(self, path: Path) -> None:
        self.path = path
        self._lock = threading.Lock()

    def append(
        self, job: Job, cost: CostRecord, status: JobStatus, extra: dict[str, Any] | None = None
    ) -> None:
        entry = {
            "at": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime()),
            "job_id": job.id,
            "status": str(status),
            "source_name": job.source_name,
            "backend": cost.backend,
            "device": cost.device,
            "wall_sec": cost.wall_sec,
            "compute_sec": cost.compute_sec,
            "rate_usd_per_hour": cost.rate_usd_per_hour,
            "cost_usd": cost.cost_usd,
            **(extra or {}),
        }
        self.path.parent.mkdir(parents=True, exist_ok=True)
        line = json.dumps(entry).encode() + b"\n"
        with self._lock, self.path.open("a+b") as f:
            if f.seek(0, os.SEEK_END):
                f.seek(-1, os.SEEK_END)
                if f.read(1) != b"\n":
                    line = b"\n" + line
            f.write(line)

    def read(self) -> list[dict[str, Any]]:
        if not self.path.is_file():
            return []
        entries: list[dict[str, Any]] = []
        for line in self.path.read_text(encoding="utf-8").splitlines():
            if not line.strip():
                continue
            try:
                entries.append(json.loads(line))
            except ValueError:
                log.warning("skipping a damaged line in %s", self.path)
        return entries


class JobRunner:
    def __init__(
        self,
        store: JobStore,
        backend: Backend,
        jobs_dir: Path,
        cost_log: CostLog,
        max_usd_per_job: float | None = None,
        poll_sec: float = 0.5,
        retention_days: float | None = None,
    ) -> None:
        self.store = store
        self.backend = backend
        self.jobs_dir = jobs_dir
        self.cost_log = cost_log
        self.max_usd_per_job = max_usd_per_job
        self.poll_sec = poll_sec
        self.retention_days = retention_days
        self._wake = threading.Event()
        self._stop = threading.Event()
        self._thread: threading.Thread | None = None
        self._last_cleanup = 0.0
        self.current: str | None = None
        self.current_status: BackendStatus | None = None

    def job_dir(self, job_id: str) -> Path:
        return self.jobs_dir / job_id

    # -- thread control -------------------------------------------------------------------------

    def start(self) -> None:
        self._thread = threading.Thread(target=self._loop, name="job-runner", daemon=True)
        self._thread.start()

    def stop(self, timeout: float = 30.0) -> None:
        self._stop.set()
        self._wake.set()
        if self._thread is not None:
            self._thread.join(timeout)

    def notify(self) -> None:
        """Called after a submit or cancel so the runner reacts without waiting for its next poll."""
        self._wake.set()

    def _loop(self) -> None:
        interrupted = False
        while not self._stop.is_set():
            try:
                if interrupted:
                    self._fail_active("a tracker error interrupted this job; see the service log")
                    interrupted = False
                self._maybe_cleanup()
                idle = not self.run_next()
            except Exception:
                log.exception("job runner error; trying again")
                interrupted = True
                idle = True
            if idle:
                self._wake.wait(timeout=2.0)
                self._wake.clear()

    # -- job execution --------------------------------------------------------------------------

    def run_next(self) -> bool:
        """Run the oldest queued job to the end. Returns False when nothing was queued."""
        job = self.store.next_queued()
        if job is None:
            return False
        self.current = job.id
        try:
            self._run(job)
        except Exception as e:
            log.exception("job %s: runner error", job.id)
            self._finish_failed(job.id, _runner_error(e))
        finally:
            self.current = None
            self.current_status = None
        return True

    def cancel(self, job_id: str) -> Job:
        job, finished_now = self.store.request_cancel(job_id)
        if finished_now:
            self.cost_log.append(job, self._no_cost(), JobStatus.CANCELLED)
        self.notify()
        return job

    def recover_after_restart(self) -> list[Job]:
        """Fail jobs the last service run left active and log the time they used."""
        return self._fail_active("the tracker service restarted while this job was running")

    def _fail_active(self, error: str) -> list[Job]:
        recovered = self.store.fail_active(error)
        rate = self.backend.rate_usd_per_hour
        for job in recovered:
            wall = job.wall_sec or 0.0
            cost = CostRecord(self.backend.name, job.device, wall, wall, rate, round(wall / 3600 * rate, 4))
            self.store.update(job.id, cost_usd=cost.cost_usd)
            self.cost_log.append(job, cost, JobStatus.FAILED)
        return recovered

    def _no_cost(self) -> CostRecord:
        return CostRecord(self.backend.name, None, 0.0, 0.0, self.backend.rate_usd_per_hour, 0.0)

    def _advance(self, job_id: str, target: JobStatus, **fields: Any) -> Job:
        """Move to target, passing through any states that polling was too slow to see."""
        job = self.store.get(job_id)
        if job.status.finished:
            return job
        if job.status == target:
            return self.store.update(job_id, **fields) if fields else job
        steps = path_between(job.status, target)
        for step in steps[:-1]:
            self.store.transition(job_id, step)
        return self.store.transition(job_id, target, **fields)

    def _finish_failed(
        self, job_id: str, error: str, cost: CostRecord | None = None, message: str = "failed"
    ) -> None:
        if self.store.get(job_id).status.finished:
            return
        cost = cost or self._no_cost()
        job = self.store.transition(
            job_id,
            JobStatus.FAILED,
            error=error,
            message=message,
            cost_usd=cost.cost_usd,
            wall_sec=cost.wall_sec,
        )
        self.cost_log.append(job, cost, JobStatus.FAILED)

    def _run(self, job: Job) -> None:
        estimate = self.backend.estimate_cost_usd(job)
        if self.max_usd_per_job is not None and estimate is not None and estimate > self.max_usd_per_job:
            self._finish_failed(
                job.id,
                f"estimated cost ${estimate:.2f} is over the per-job cap (${self.max_usd_per_job:.2f})",
                message="refused: over the cost cap",
            )
            return
        job_dir = self.job_dir(job.id)
        self.store.transition(job.id, JobStatus.PREPARING, message="starting", backend=self.backend.name)
        self.backend.prepare(job, job_dir)
        handle = self.backend.start(job, job_dir)
        try:
            self.store.update(job.id, handle={**handle.data, "job_dir": str(job_dir)})
            status = self._watch(job.id, handle)
        except Exception as e:
            log.exception("job %s: runner error", job.id)
            self._finish_failed(job.id, _runner_error(e), self._collect_after_error(job.id, handle))
            return
        except BaseException:
            self._collect_after_error(job.id, handle)
            raise
        cost = self.backend.collect(handle)
        self._complete(job.id, status, cost)

    def _collect_after_error(self, job_id: str, handle: BackendHandle) -> CostRecord | None:
        """Never leave a job process running after the runner gives up on it."""
        try:
            return self.backend.collect(handle)
        except Exception:
            log.exception("job %s: could not clean up after a runner error", job_id)
            return None

    def _watch(self, job_id: str, handle: BackendHandle) -> BackendStatus:
        cancel_sent = False
        cap_error: str | None = None
        while True:
            status = self.backend.poll(handle)
            self.current_status = status
            job = self.store.get(job_id)
            if status.done:
                if cap_error and not status.ok:
                    status.cancelled = False
                    status.error = cap_error
                return status
            target = _PHASES.get(status.phase or "")
            fields: dict[str, Any] = {"progress": status.progress, "message": status.message}
            if status.device:
                fields["device"] = status.device
            if target is not None and target != job.status and not job.status.finished:
                self._advance(job_id, target, **fields)
            else:
                self.store.update(job_id, **fields)
            if not cancel_sent and self.max_usd_per_job is not None:
                spent = self.backend.running_cost_usd(status)
                if spent > self.max_usd_per_job:
                    cap_error = (
                        f"stopped: cost cap of ${self.max_usd_per_job:.2f} reached (${spent:.2f} so far)"
                    )
                    log.warning("job %s: %s", job_id, cap_error)
                    self.backend.cancel(handle)
                    cancel_sent = True
            if job.cancel_requested and not cancel_sent:
                log.info("job %s: cancelling", job_id)
                self.backend.cancel(handle)
                cancel_sent = True
            if self._stop.is_set() and not cancel_sent:
                self.backend.cancel(handle)
                cancel_sent = True
            self._wake.wait(timeout=self.poll_sec)
            self._wake.clear()

    def _complete(self, job_id: str, status: BackendStatus, cost: CostRecord) -> None:
        job = self.store.get(job_id)
        common = {"cost_usd": cost.cost_usd, "wall_sec": cost.wall_sec, "progress": status.progress}
        if cost.device or status.device:
            common["device"] = cost.device or status.device
        if status.ok:
            final = JobStatus.SUCCEEDED
            self._advance(job_id, JobStatus.FINALIZING)
            self.store.transition(job_id, final, message="done", **common)
        elif status.cancelled and job.cancel_requested:
            final = JobStatus.CANCELLED
            self.store.transition(job_id, final, message="cancelled", **common)
        else:
            final = JobStatus.FAILED
            error = status.error or (
                "stopped" if status.cancelled else "the job failed without an error message"
            )
            self.store.transition(job_id, final, message="failed", error=error, **common)
        self.cost_log.append(
            self.store.get(job_id), cost, final, {"frames": status.progress.get("frames_done")}
        )
        log.info(
            "job %s: %s in %.1fs on %s ($%.4f)",
            job_id,
            final,
            cost.wall_sec,
            common.get("device"),
            cost.cost_usd,
        )

    # -- retention ------------------------------------------------------------------------------

    def _maybe_cleanup(self) -> None:
        if self.retention_days is None or time.time() - self._last_cleanup < 3600:
            return
        self._last_cleanup = time.time()
        self.cleanup(time.time() - self.retention_days * 86400)

    def cleanup(self, cutoff: float) -> list[str]:
        removed = self.store.delete_finished_before(cutoff)
        for job_id in removed:
            shutil.rmtree(self.job_dir(job_id), ignore_errors=True)
        if removed:
            log.info("removed %d jobs older than the retention period", len(removed))
        self._remove_orphans(cutoff)
        return removed

    def _remove_orphans(self, cutoff: float) -> None:
        """Remove directories with no job record: uploads cut off by a crash before their job existed."""
        for path in self.jobs_dir.glob("*"):
            with contextlib.suppress(FileNotFoundError):
                if path.is_dir() and path.stat().st_mtime < cutoff and not self.store.exists(path.name):
                    log.info("removing %s: it has no job record", path.name)
                    shutil.rmtree(path, ignore_errors=True)
