"""Job records and the lifecycle state machine.

    queued -> preparing -> [waiting_for_gpu <-> running] -> finalizing -> succeeded
    any state that is not finished -> failed | cancelled

`waiting_for_gpu` can happen before the first frame or in the middle (another GPU user took priority).
"""

from __future__ import annotations

import secrets
import time
from dataclasses import dataclass, field
from enum import StrEnum
from typing import Any


class JobStatus(StrEnum):
    QUEUED = "queued"
    PREPARING = "preparing"
    WAITING_FOR_GPU = "waiting_for_gpu"
    RUNNING = "running"
    FINALIZING = "finalizing"
    SUCCEEDED = "succeeded"
    FAILED = "failed"
    CANCELLED = "cancelled"

    @property
    def finished(self) -> bool:
        return self in FINISHED


FINISHED = frozenset({JobStatus.SUCCEEDED, JobStatus.FAILED, JobStatus.CANCELLED})
ACTIVE = frozenset({JobStatus.PREPARING, JobStatus.WAITING_FOR_GPU, JobStatus.RUNNING, JobStatus.FINALIZING})

_ENDINGS = {JobStatus.FAILED, JobStatus.CANCELLED}
TRANSITIONS: dict[JobStatus, frozenset[JobStatus]] = {
    JobStatus.QUEUED: frozenset({JobStatus.PREPARING} | _ENDINGS),
    JobStatus.PREPARING: frozenset({JobStatus.WAITING_FOR_GPU, JobStatus.RUNNING} | _ENDINGS),
    JobStatus.WAITING_FOR_GPU: frozenset({JobStatus.PREPARING, JobStatus.RUNNING} | _ENDINGS),
    JobStatus.RUNNING: frozenset({JobStatus.WAITING_FOR_GPU, JobStatus.FINALIZING} | _ENDINGS),
    JobStatus.FINALIZING: frozenset({JobStatus.SUCCEEDED} | _ENDINGS),
    JobStatus.SUCCEEDED: frozenset(),
    JobStatus.FAILED: frozenset(),
    JobStatus.CANCELLED: frozenset(),
}


class InvalidTransition(ValueError):
    def __init__(self, job_id: str, current: JobStatus, target: JobStatus) -> None:
        super().__init__(f"job {job_id}: cannot go from {current} to {target}")
        self.current = current
        self.target = target


def can_transition(current: JobStatus, target: JobStatus) -> bool:
    return target in TRANSITIONS[current]


_CROCKFORD = "0123456789abcdefghjkmnpqrstvwxyz"


def new_job_id() -> str:
    """Sortable, URL-safe ID: 'trk_' + 10 chars of millisecond time + 8 random chars (Crockford base32)."""
    ms = int(time.time() * 1000)
    stamp = "".join(_CROCKFORD[(ms >> (5 * k)) & 31] for k in reversed(range(10)))
    rand = "".join(secrets.choice(_CROCKFORD) for _ in range(8))
    return f"trk_{stamp}{rand}"


@dataclass
class Job:
    id: str
    status: JobStatus
    created_at: float
    updated_at: float
    backend: str
    source_path: str
    source_name: str
    spec: dict[str, Any]
    film_id: str | None = None
    uploaded: bool = False
    started_at: float | None = None
    finished_at: float | None = None
    device: str | None = None
    progress: dict[str, Any] = field(default_factory=dict)
    message: str | None = None
    error: str | None = None
    cancel_requested: bool = False
    cost_usd: float | None = None
    wall_sec: float | None = None
    handle: dict[str, Any] = field(default_factory=dict)  # backend-specific (pid for local)

    def public(self) -> dict[str, Any]:
        """The shape the job API returns. The full source path is kept off it (file name only)."""
        return {
            "job_id": self.id,
            "status": str(self.status),
            "message": self.message,
            "backend": self.backend,
            "device": self.device,
            "source_name": self.source_name,
            "film_id": self.film_id,
            "progress": self.progress,
            "error": self.error,
            "cancel_requested": self.cancel_requested,
            "cost_usd": self.cost_usd,
            "wall_sec": self.wall_sec,
            "created_at": _iso(self.created_at),
            "started_at": _iso(self.started_at),
            "finished_at": _iso(self.finished_at),
            "updated_at": _iso(self.updated_at),
            "profile": self.spec.get("profile", {}).get("name"),
            "detector": f"{self.spec.get('detector')}-{self.spec.get('variant')}",
            "tracker": self.spec.get("profile", {}).get("tracker", {}).get("algo"),
        }


def _iso(ts: float | None) -> str | None:
    if ts is None:
        return None
    return time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime(ts))
