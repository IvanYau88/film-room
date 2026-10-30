"""Job records in SQLite (TRACKER_DATA_DIR/jobs.sqlite). The server process is the only writer."""

from __future__ import annotations

import json
import sqlite3
import threading
import time
from collections.abc import Iterator
from contextlib import contextmanager
from pathlib import Path
from typing import Any

from film_room_tracker.jobs.models import ACTIVE, InvalidTransition, Job, JobStatus, can_transition

_SCHEMA = """
CREATE TABLE IF NOT EXISTS jobs (
  id TEXT PRIMARY KEY,
  status TEXT NOT NULL,
  created_at REAL NOT NULL,
  updated_at REAL NOT NULL,
  backend TEXT NOT NULL,
  source_path TEXT NOT NULL,
  source_name TEXT NOT NULL,
  spec TEXT NOT NULL,
  film_id TEXT,
  uploaded INTEGER NOT NULL DEFAULT 0,
  started_at REAL,
  finished_at REAL,
  device TEXT,
  progress TEXT NOT NULL DEFAULT '{}',
  message TEXT,
  error TEXT,
  cancel_requested INTEGER NOT NULL DEFAULT 0,
  cost_usd REAL,
  wall_sec REAL,
  handle TEXT NOT NULL DEFAULT '{}'
);
CREATE INDEX IF NOT EXISTS jobs_status_created ON jobs (status, created_at);
"""

_JSON_FIELDS = ("spec", "progress", "handle")
_BOOL_FIELDS = ("uploaded", "cancel_requested")
_COLUMNS = (
    "id",
    "status",
    "created_at",
    "updated_at",
    "backend",
    "source_path",
    "source_name",
    "spec",
    "film_id",
    "uploaded",
    "started_at",
    "finished_at",
    "device",
    "progress",
    "message",
    "error",
    "cancel_requested",
    "cost_usd",
    "wall_sec",
    "handle",
)


class JobNotFound(KeyError):
    pass


def _to_row(values: dict[str, Any]) -> dict[str, Any]:
    row = dict(values)
    for k in _JSON_FIELDS:
        if k in row:
            row[k] = json.dumps(row[k])
    for k in _BOOL_FIELDS:
        if k in row:
            row[k] = int(bool(row[k]))
    if "status" in row:
        row["status"] = str(row["status"])
    return row


def _from_row(row: sqlite3.Row) -> Job:
    data = {k: row[k] for k in _COLUMNS}
    for k in _JSON_FIELDS:
        data[k] = json.loads(data[k])
    for k in _BOOL_FIELDS:
        data[k] = bool(data[k])
    data["status"] = JobStatus(data["status"])
    return Job(**data)


class JobStore:
    def __init__(self, path: Path) -> None:
        path.parent.mkdir(parents=True, exist_ok=True)
        self._lock = threading.RLock()
        self._db = sqlite3.connect(str(path), check_same_thread=False, isolation_level=None)
        self._db.row_factory = sqlite3.Row
        self._db.execute("PRAGMA journal_mode=WAL")
        self._db.execute("PRAGMA busy_timeout=5000")
        self._db.executescript(_SCHEMA)

    def close(self) -> None:
        with self._lock:
            self._db.close()

    @contextmanager
    def _tx(self) -> Iterator[sqlite3.Connection]:
        with self._lock:
            self._db.execute("BEGIN IMMEDIATE")
            try:
                yield self._db
            except BaseException:
                self._db.execute("ROLLBACK")
                raise
            self._db.execute("COMMIT")

    def create(self, job: Job) -> Job:
        row = _to_row(job.__dict__)
        cols = ", ".join(_COLUMNS)
        marks = ", ".join(f":{c}" for c in _COLUMNS)
        with self._tx() as db:
            db.execute(f"INSERT INTO jobs ({cols}) VALUES ({marks})", row)
        return job

    def get(self, job_id: str) -> Job:
        with self._lock:
            row = self._db.execute("SELECT * FROM jobs WHERE id = ?", (job_id,)).fetchone()
        if row is None:
            raise JobNotFound(job_id)
        return _from_row(row)

    def exists(self, job_id: str) -> bool:
        with self._lock:
            return self._db.execute("SELECT 1 FROM jobs WHERE id = ?", (job_id,)).fetchone() is not None

    def list(self, limit: int = 50, statuses: set[JobStatus] | None = None) -> list[Job]:
        query = "SELECT * FROM jobs"
        params: list[Any] = []
        if statuses:
            query += f" WHERE status IN ({', '.join('?' for _ in statuses)})"
            params += [str(s) for s in statuses]
        query += " ORDER BY created_at DESC, id DESC LIMIT ?"
        params.append(limit)
        with self._lock:
            rows = self._db.execute(query, params).fetchall()
        return [_from_row(r) for r in rows]

    def next_queued(self) -> Job | None:
        with self._lock:
            row = self._db.execute(
                "SELECT * FROM jobs WHERE status = ? AND cancel_requested = 0 "
                "ORDER BY created_at, id LIMIT 1",
                (str(JobStatus.QUEUED),),
            ).fetchone()
        return _from_row(row) if row else None

    def update(self, job_id: str, **fields: Any) -> Job:
        """Update fields other than status."""
        if "status" in fields:
            raise ValueError("use transition() to change status")
        fields["updated_at"] = time.time()
        row = _to_row(fields)
        sets = ", ".join(f"{k} = :{k}" for k in row)
        with self._tx() as db:
            cur = db.execute(f"UPDATE jobs SET {sets} WHERE id = :id", {**row, "id": job_id})
            if cur.rowcount == 0:
                raise JobNotFound(job_id)
        return self.get(job_id)

    def transition(self, job_id: str, target: JobStatus, **fields: Any) -> Job:
        """Move a job to `target` if the state machine allows it, setting other fields in the same write."""
        with self._tx() as db:
            self._transition(db, job_id, target, fields)
        return self.get(job_id)

    @staticmethod
    def _transition(db: sqlite3.Connection, job_id: str, target: JobStatus, fields: dict[str, Any]) -> None:
        row = db.execute("SELECT status, started_at FROM jobs WHERE id = ?", (job_id,)).fetchone()
        if row is None:
            raise JobNotFound(job_id)
        current = JobStatus(row["status"])
        if current == target and not target.finished:
            pass  # repeated progress phase; only the other fields change
        elif not can_transition(current, target):
            raise InvalidTransition(job_id, current, target)
        now = time.time()
        fields["status"] = target
        fields["updated_at"] = now
        if target in ACTIVE and row["started_at"] is None:
            fields["started_at"] = now
        if target.finished:
            fields["finished_at"] = now
        values = _to_row(fields)
        sets = ", ".join(f"{k} = :{k}" for k in values)
        db.execute(f"UPDATE jobs SET {sets} WHERE id = :id", {**values, "id": job_id})

    def request_cancel(self, job_id: str) -> tuple[Job, bool]:
        """Queued jobs are cancelled at once; active ones are flagged and stopped by the runner.

        Returns the job and whether this call is the one that finished it.
        """
        finished_now = False
        with self._tx() as db:
            row = db.execute("SELECT status FROM jobs WHERE id = ?", (job_id,)).fetchone()
            if row is None:
                raise JobNotFound(job_id)
            current = JobStatus(row["status"])
            if current == JobStatus.QUEUED:
                fields = {
                    "cancel_requested": True,
                    "message": "cancelled before start",
                    "cost_usd": 0.0,
                    "wall_sec": 0.0,
                }
                self._transition(db, job_id, JobStatus.CANCELLED, fields)
                finished_now = True
            elif not current.finished:
                db.execute(
                    "UPDATE jobs SET cancel_requested = 1, updated_at = ? WHERE id = ?",
                    (time.time(), job_id),
                )
        return self.get(job_id), finished_now

    def recover_after_restart(self) -> list[Job]:
        """Fail jobs that were active when the server stopped; their process is gone or orphaned.

        The runner updates an active job every poll, so its wall time ends at its last update.
        """
        recovered = []
        for job in self.list(limit=10_000, statuses=set(ACTIVE)):
            recovered.append(
                self.transition(
                    job.id,
                    JobStatus.FAILED,
                    error="the tracker service restarted while this job was running",
                    message="failed",
                    wall_sec=round(job.updated_at - (job.started_at or job.updated_at), 2),
                )
            )
        return recovered

    def delete_finished_before(self, cutoff: float) -> list[str]:
        with self._tx() as db:
            rows = db.execute(
                "SELECT id FROM jobs WHERE finished_at IS NOT NULL AND finished_at < ?", (cutoff,)
            ).fetchall()
            ids = [r["id"] for r in rows]
            db.executemany("DELETE FROM jobs WHERE id = ?", [(i,) for i in ids])
        return ids
