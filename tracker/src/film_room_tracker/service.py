"""The tracker service: job submission, the runner, GPU leases and health, independent of HTTP."""

from __future__ import annotations

import json
import logging
import subprocess
import sys
import time
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any

from film_room_tracker import __version__
from film_room_tracker.config import ConfigError, Settings
from film_room_tracker.fileio import ProcessLock
from film_room_tracker.gpu import Lease, LeaseFile, OllamaClient
from film_room_tracker.jobs.backend import RESULT_DIR, Backend, LocalBackend
from film_room_tracker.jobs.models import Job, JobStatus, new_job_id
from film_room_tracker.jobs.runner import CostLog, JobRunner
from film_room_tracker.jobs.store import JobStore
from film_room_tracker.pipeline import PipelineSpec
from film_room_tracker.profiles import load_profile

log = logging.getLogger(__name__)


@dataclass
class SubmitOptions:
    film_id: str | None = None
    youtube_id: str | None = None
    youtube_offset_sec: float = 0.0
    profile: str | None = None
    overrides: dict[str, Any] = field(default_factory=dict)  # dotted profile keys, e.g. "tracker.algo"
    variant: str | None = None
    device: str | None = None
    precision: str | None = None
    start_sec: float = 0.0
    end_sec: float | None = None
    roi: list[tuple[float, float]] | None = None


class TrackerService:
    def __init__(self, settings: Settings, backend: Backend | None = None, poll_sec: float = 0.5) -> None:
        self.settings = settings
        settings.data_dir.mkdir(parents=True, exist_ok=True)
        self.lock = ProcessLock(settings.service_lock_path)
        self.store = JobStore(settings.db_path)
        self.leases = LeaseFile(settings.lease_path)
        self.ollama = OllamaClient(settings.ollama_base_url)
        self.backend = backend or LocalBackend(
            runtime={
                "gpu_sharing": settings.gpu_sharing,
                "unload_ollama": settings.unload_ollama,
                "ollama_base_url": settings.ollama_base_url,
                "ollama_check_sec": settings.ollama_check_sec,
                "lease_path": str(settings.lease_path),
            },
            exit_grace_sec=settings.child_exit_grace_sec,
        )
        self.runner = JobRunner(
            self.store,
            self.backend,
            settings.jobs_dir,
            CostLog(settings.cost_log_path),
            max_usd_per_job=settings.max_usd_per_job,
            poll_sec=poll_sec,
            retention_days=settings.retention_days,
        )
        self.device_report: dict[str, Any] | None = None

    # -- lifecycle ------------------------------------------------------------------------------

    def start(self, check_device: bool = False) -> None:
        if not self.lock.acquire():
            raise ConfigError(
                f"another tracker service is already using {self.settings.data_dir}; stop it first"
            )
        if check_device:
            try:
                report = self.run_doctor()
                if report.get("ok"):
                    log.info("%s", report.get("log_line"))
                else:
                    log.error("device check failed: %s", report.get("error"))
            except BaseException:
                self.lock.release()
                raise
        for job in self.runner.recover_after_restart():
            log.warning("job %s was active when the service stopped; marked failed", job.id)
        self.runner.start()

    def stop(self) -> None:
        self.runner.stop()
        self.store.close()
        self.lock.release()

    def run_doctor(self, timeout_sec: float = 600.0) -> dict[str, Any]:
        """Check the device in a separate process, so this server never imports PyTorch or holds VRAM."""
        cmd = [sys.executable, "-m", "film_room_tracker.cli", "doctor", "--json"]
        try:
            proc = subprocess.run(cmd, capture_output=True, text=True, timeout=timeout_sec, check=False)
            report: dict[str, Any] = (
                json.loads(proc.stdout.strip().splitlines()[-1]) if proc.stdout.strip() else {}
            )
            if not report:
                report = {"ok": False, "error": (proc.stderr or "doctor printed nothing").strip()[-2000:]}
        except (subprocess.TimeoutExpired, ValueError) as e:
            report = {"ok": False, "error": f"doctor did not finish: {e}"}
        self.device_report = report
        return report

    # -- jobs -----------------------------------------------------------------------------------

    def submit(self, source: Path, options: SubmitOptions, job_id: str | None = None) -> Job:
        s = self.settings
        profile = load_profile(options.profile or s.profile, s.profiles_dir, source).with_overrides(
            options.overrides
        )
        job_id = job_id or new_job_id()
        spec = PipelineSpec(
            job_id=job_id,
            source_path=str(source),
            backend="local",
            rate_usd_per_hour=self.backend.rate_usd_per_hour,
            film_id=options.film_id,
            youtube_id=options.youtube_id,
            youtube_offset_sec=options.youtube_offset_sec,
            profile=profile,
            detector=s.detector,  # type: ignore[arg-type]
            variant=options.variant or s.variant,
            device=options.device or s.device,  # type: ignore[arg-type]
            precision=options.precision or s.precision,  # type: ignore[arg-type]
            start_sec=options.start_sec,
            end_sec=options.end_sec,
            roi=options.roi,
            models_dir=str(s.models_dir),
        )
        now = time.time()
        job = Job(
            id=job_id,
            status=JobStatus.QUEUED,
            created_at=now,
            updated_at=now,
            backend=self.backend.name,
            source_path=str(source),
            source_name=source.name,
            spec=spec.model_dump(mode="json"),
            film_id=options.film_id,
            message="queued",
        )
        self.store.create(job)
        self.runner.notify()
        log.info("job %s queued for %s (profile %s)", job_id, source.name, profile.name)
        return job

    def cancel(self, job_id: str) -> Job:
        return self.runner.cancel(job_id)

    def result_dir(self, job_id: str) -> Path:
        return self.settings.jobs_dir / job_id / RESULT_DIR

    def upload_dir(self, job_id: str) -> Path:
        return self.runner.job_dir(job_id) / "upload"

    # -- GPU sharing ----------------------------------------------------------------------------

    def gpu_job(self) -> tuple[str, Any] | None:
        """The job using the GPU right now, if any: (job_id, its last backend status)."""
        job_id, status = self.runner.current, self.runner.current_status
        if job_id is None or status is None or not status.gpu_active:
            return None
        return job_id, status

    def acquire_lease(self, holder: str, ttl_sec: float, wait_sec: float) -> tuple[Lease, bool, str | None]:
        """Take the GPU lease, then wait up to wait_sec for a running GPU job to pause.

        Returns (lease, ready, job_id of the paused job or None). With shared GPU use nothing pauses.
        """
        lease = self.leases.acquire(holder, ttl_sec)

        def readiness(job_id: str | None) -> tuple[Lease, bool, str | None]:
            current = self.leases.read()
            return lease, current == lease and lease.active(), job_id

        if self.settings.gpu_sharing == "shared":
            log.info("GPU lease for %s: sharing the GPU, tracking keeps running", holder)
            return readiness(None)
        now = time.monotonic()
        deadline = now + wait_sec
        # The runner's view of a job is up to one poll old, so a job that claimed the GPU just before
        # this lease appeared may not show yet.
        settled_at = now + 2 * self.runner.poll_sec
        while True:
            if self.leases.gpu_active():
                if time.monotonic() >= deadline:
                    return lease, False, self.runner.current
                time.sleep(0.01)
                continue
            active = self.gpu_job()
            if active is None:
                if self.runner.current is None or time.monotonic() >= settled_at:
                    return readiness(None)
                time.sleep(0.01)
                continue
            job_id, status = active
            if status.paused_for == lease.lease_id:
                return readiness(job_id)
            if time.monotonic() >= deadline:
                return lease, False, job_id
            time.sleep(0.1)

    def health(self) -> dict[str, Any]:
        active = self.gpu_job()
        current = self.runner.current
        status = self.runner.current_status
        lease = self.leases.read()
        loaded = self.ollama.loaded_models()
        return {
            "ok": True,
            "version": __version__,
            "backends": [self.backend.name],
            "device": self.device_report,
            "gpu_sharing": self.settings.gpu_sharing,
            "gpu_busy": self.leases.gpu_active()
            or (active is not None and active[1].phase != "waiting_for_gpu"),
            "current_job": (
                {
                    "job_id": current,
                    "phase": status.phase if status else None,
                    "progress": status.progress if status else {},
                }
                if current
                else None
            ),
            "queued_jobs": len(self.store.list(limit=1000, statuses={JobStatus.QUEUED})),
            "gpu_lease": {"holder": lease.holder, "expires_at": lease.expires_at} if lease else None,
            "ollama": {
                "base_url": self.settings.ollama_base_url,
                "reachable": loaded is not None,
                "loaded_models": loaded,
            },
        }
