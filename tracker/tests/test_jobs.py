"""Job lifecycle: the state machine, the store, and the runner driving a scripted backend."""

import os
import sqlite3
import time
from collections.abc import Callable
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any

import pytest

from film_room_tracker.jobs.backend import BackendHandle, BackendStatus, CostRecord
from film_room_tracker.jobs.models import (
    FINISHED,
    TRANSITIONS,
    InvalidTransition,
    Job,
    JobStatus,
    can_transition,
    new_job_id,
)
from film_room_tracker.jobs.runner import CostLog, JobRunner, path_between
from film_room_tracker.jobs.store import JobNotFound, JobStore

S = JobStatus


def make_job(store: JobStore, **kw: Any) -> Job:
    now = time.time()
    job = Job(
        id=kw.pop("id", new_job_id()),
        status=S.QUEUED,
        created_at=kw.pop("created_at", now),
        updated_at=now,
        backend="local",
        source_path="/media/game.mp4",
        source_name="game.mp4",
        spec={
            "profile": {"name": "drone-night", "tracker": {"algo": "botsort"}},
            "detector": "rfdetr",
            "variant": "medium",
        },
        **kw,
    )
    return store.create(job)


@pytest.fixture
def store(tmp_path: Path) -> JobStore:
    s = JobStore(tmp_path / "jobs.sqlite")
    yield s
    s.close()


# -- state machine --------------------------------------------------------------------------------


def test_finished_states_are_terminal() -> None:
    for state in FINISHED:
        assert TRANSITIONS[state] == frozenset()


def test_every_unfinished_state_can_fail_or_be_cancelled() -> None:
    for state in set(S) - FINISHED:
        assert can_transition(state, S.FAILED) and can_transition(state, S.CANCELLED)


def test_success_only_from_finalizing() -> None:
    assert [s for s in S if can_transition(s, S.SUCCEEDED)] == [S.FINALIZING]


def test_waiting_for_gpu_can_happen_before_and_during_the_run() -> None:
    assert can_transition(S.PREPARING, S.WAITING_FOR_GPU)
    assert can_transition(S.WAITING_FOR_GPU, S.PREPARING)
    assert can_transition(S.RUNNING, S.WAITING_FOR_GPU)
    assert can_transition(S.WAITING_FOR_GPU, S.RUNNING)


def test_path_between_fills_states_polling_missed() -> None:
    assert path_between(S.QUEUED, S.SUCCEEDED) == [S.PREPARING, S.RUNNING, S.FINALIZING, S.SUCCEEDED]
    assert path_between(S.WAITING_FOR_GPU, S.FINALIZING) == [S.RUNNING, S.FINALIZING]
    with pytest.raises(InvalidTransition):
        path_between(S.SUCCEEDED, S.RUNNING)


def test_job_ids_sort_by_creation_time() -> None:
    a = new_job_id()
    time.sleep(0.002)
    b = new_job_id()
    assert a.startswith("trk_") and len(a) == 22 and a < b


# -- store ----------------------------------------------------------------------------------------


def test_store_round_trip_and_public_shape(store: JobStore) -> None:
    job = make_job(store, film_id="film-1")
    got = store.get(job.id)
    assert got.status == S.QUEUED and got.spec["variant"] == "medium"
    public = got.public()
    assert public["job_id"] == job.id and public["source_name"] == "game.mp4"
    assert "source_path" not in public  # the full local path stays on the worker
    assert public["detector"] == "rfdetr-medium" and public["tracker"] == "botsort"
    with pytest.raises(JobNotFound):
        store.get("trk_missing")


def test_store_enforces_transitions_and_stamps_times(store: JobStore) -> None:
    job = make_job(store)
    with pytest.raises(InvalidTransition):
        store.transition(job.id, S.SUCCEEDED)
    running = store.transition(job.id, S.PREPARING)
    assert running.started_at is not None
    store.transition(job.id, S.RUNNING)
    store.transition(job.id, S.RUNNING, progress={"frames_done": 3})  # repeated phase only updates fields
    done = store.transition(job.id, S.FAILED, error="boom")
    assert done.finished_at is not None and done.error == "boom"
    with pytest.raises(InvalidTransition):
        store.transition(job.id, S.FAILED)


def test_cancel_queued_is_immediate_and_active_is_flagged(store: JobStore) -> None:
    queued = make_job(store)
    cancelled, finished_now = store.request_cancel(queued.id)
    assert cancelled.status == S.CANCELLED and finished_now
    assert store.request_cancel(queued.id) == (store.get(queued.id), False)
    active = make_job(store)
    store.transition(active.id, S.PREPARING)
    flagged, finished_now = store.request_cancel(active.id)
    assert flagged.status == S.PREPARING and flagged.cancel_requested and not finished_now


def test_next_queued_is_oldest_first(store: JobStore) -> None:
    second = make_job(store, created_at=200.0)
    first = make_job(store, created_at=100.0)
    assert store.next_queued().id == first.id  # type: ignore[union-attr]
    store.transition(first.id, S.CANCELLED)
    assert store.next_queued().id == second.id  # type: ignore[union-attr]


def test_restart_fails_jobs_that_were_running(store: JobStore, tmp_path: Path) -> None:
    job = make_job(store)
    store.transition(job.id, S.PREPARING)
    store.transition(job.id, S.RUNNING)
    waiting = make_job(store)
    store.close()
    reopened = JobStore(tmp_path / "jobs.sqlite")
    recovered = reopened.fail_active("the tracker service restarted")
    assert {j.id for j in recovered} == {job.id}
    assert reopened.get(job.id).status == S.FAILED
    assert "restarted" in (reopened.get(job.id).error or "")
    assert reopened.get(job.id).message == "failed"
    assert reopened.get(waiting.id).status == S.QUEUED
    reopened.close()


# -- runner with a scripted backend ----------------------------------------------------------------


@dataclass
class ScriptedBackend:
    """Replays a list of statuses, one per poll; the last one must be done."""

    script: list[BackendStatus]
    name: str = "scripted"
    rate_usd_per_hour: float = 0.0
    estimate: float | None = 0.0
    fail_on_start: bool = False
    elapsed_per_poll: float = 0.0
    cancelled: bool = False
    collected: bool = False
    polls: int = 0
    seen_statuses: list[JobStatus] = field(default_factory=list)

    def estimate_cost_usd(self, job: Job) -> float | None:
        return self.estimate

    def prepare(self, job: Job, job_dir: Path) -> None:
        pass

    def start(self, job: Job, job_dir: Path) -> BackendHandle:
        if self.fail_on_start:
            raise RuntimeError("no GPU today")
        return BackendHandle(job.id, job_dir, {"pid": 1234})

    def poll(self, handle: BackendHandle) -> BackendStatus:
        status = self.script[min(self.polls, len(self.script) - 1)]
        self.polls += 1
        status.elapsed_sec = self.polls * self.elapsed_per_poll
        if self.cancelled and not status.done:
            return BackendStatus(done=True, cancelled=True, elapsed_sec=status.elapsed_sec)
        return status

    def cancel(self, handle: BackendHandle) -> None:
        self.cancelled = True

    def collect(self, handle: BackendHandle) -> CostRecord:
        self.collected = True
        wall = self.polls * self.elapsed_per_poll
        return CostRecord(
            self.name, "cpu", wall, wall, self.rate_usd_per_hour, wall / 3600 * self.rate_usd_per_hour
        )

    def running_cost_usd(self, status: BackendStatus) -> float:
        return status.elapsed_sec / 3600 * self.rate_usd_per_hour


def _runner(store: JobStore, backend: ScriptedBackend, tmp_path: Path, **kw: Any) -> JobRunner:
    return JobRunner(
        store, backend, tmp_path / "jobs", CostLog(tmp_path / "costs.jsonl"), poll_sec=0.001, **kw
    )


def test_runner_happy_path_records_cost_and_device(store: JobStore, tmp_path: Path) -> None:
    backend = ScriptedBackend(
        [
            BackendStatus(phase="preparing"),
            BackendStatus(phase="running", device="cpu", progress={"frames_done": 5, "frames_total": 10}),
            # Finished before the runner saw "finalizing": the runner walks through it.
            BackendStatus(done=True, ok=True, device="cpu", progress={"frames_done": 10, "frames_total": 10}),
        ]
    )
    job = make_job(store)
    runner = _runner(store, backend, tmp_path)
    assert runner.run_next() is True
    done = store.get(job.id)
    assert done.status == S.SUCCEEDED and done.device == "cpu" and done.cost_usd == 0.0
    assert backend.collected
    entries = runner.cost_log.read()
    assert len(entries) == 1 and entries[0]["job_id"] == job.id and entries[0]["status"] == "succeeded"
    assert entries[0]["frames"] == 10
    assert runner.run_next() is False


def test_runner_reports_backend_failure(store: JobStore, tmp_path: Path) -> None:
    backend = ScriptedBackend(
        [BackendStatus(phase="running"), BackendStatus(done=True, ok=False, error="decode error")]
    )
    job = make_job(store)
    _runner(store, backend, tmp_path).run_next()
    failed = store.get(job.id)
    assert failed.status == S.FAILED and failed.error == "decode error"


def test_runner_survives_a_backend_that_cannot_start(store: JobStore, tmp_path: Path) -> None:
    backend = ScriptedBackend([BackendStatus(done=True, ok=True)], fail_on_start=True)
    job = make_job(store)
    _runner(store, backend, tmp_path).run_next()
    failed = store.get(job.id)
    assert failed.status == S.FAILED and "no GPU today" in (failed.error or "")


def test_runner_cancels_a_running_job(store: JobStore, tmp_path: Path) -> None:
    job = make_job(store)
    backend = ScriptedBackend([BackendStatus(phase="running")] * 3 + [BackendStatus(phase="running")])
    runner = _runner(store, backend, tmp_path)
    original_poll = backend.poll

    def poll_and_cancel(handle: BackendHandle) -> BackendStatus:
        if backend.polls == 2:
            store.request_cancel(job.id)
        return original_poll(handle)

    backend.poll = poll_and_cancel  # type: ignore[method-assign]
    runner.run_next()
    assert backend.cancelled
    assert store.get(job.id).status == S.CANCELLED


def test_runner_maps_gpu_waits(store: JobStore, tmp_path: Path) -> None:
    job = make_job(store)
    seen: list[JobStatus] = []
    backend = ScriptedBackend(
        [
            BackendStatus(phase="preparing"),
            BackendStatus(phase="waiting_for_gpu", message="waiting for GPU: Ollama has qwen3-vl:8b loaded"),
            BackendStatus(phase="running"),
            BackendStatus(phase="waiting_for_gpu", paused_for="lease1"),
            BackendStatus(phase="running"),
            BackendStatus(phase="finalizing"),
            BackendStatus(done=True, ok=True),
        ]
    )
    original_poll = backend.poll

    def poll_and_record(handle: BackendHandle) -> BackendStatus:
        seen.append(store.get(job.id).status)
        return original_poll(handle)

    backend.poll = poll_and_record  # type: ignore[method-assign]
    _runner(store, backend, tmp_path).run_next()
    assert seen == [
        S.PREPARING,
        S.PREPARING,
        S.WAITING_FOR_GPU,
        S.RUNNING,
        S.WAITING_FOR_GPU,
        S.RUNNING,
        S.FINALIZING,
    ]
    assert store.get(job.id).status == S.SUCCEEDED


def test_cost_cap_refuses_an_expensive_job_before_it_starts(store: JobStore, tmp_path: Path) -> None:
    backend = ScriptedBackend([BackendStatus(done=True, ok=True)], estimate=12.0)
    job = make_job(store)
    _runner(store, backend, tmp_path, max_usd_per_job=5.0).run_next()
    refused = store.get(job.id)
    assert refused.status == S.FAILED and "over the per-job cap" in (refused.error or "")
    assert backend.polls == 0


def test_cost_cap_stops_a_job_that_runs_over(store: JobStore, tmp_path: Path) -> None:
    # $3600/h and 1 s per poll is $1 per poll; the cap of $2.50 is crossed on the third poll.
    backend = ScriptedBackend(
        [BackendStatus(phase="running")], rate_usd_per_hour=3600.0, estimate=None, elapsed_per_poll=1.0
    )
    job = make_job(store)
    runner = _runner(store, backend, tmp_path, max_usd_per_job=2.5)
    runner.run_next()
    stopped = store.get(job.id)
    assert backend.cancelled
    assert stopped.status == S.FAILED and "cost cap" in (stopped.error or "")
    assert runner.cost_log.read()[0]["cost_usd"] > 2.5


def test_retention_cleanup_removes_old_finished_jobs(store: JobStore, tmp_path: Path) -> None:
    old = make_job(store)
    store.transition(old.id, S.CANCELLED)
    (tmp_path / "jobs" / old.id).mkdir(parents=True)
    keep = make_job(store)
    runner = _runner(store, ScriptedBackend([BackendStatus(done=True, ok=True)]), tmp_path)
    assert runner.cleanup(time.time() + 1) == [old.id]
    assert not (tmp_path / "jobs" / old.id).exists()
    assert store.get(keep.id).status == S.QUEUED


def test_retention_removes_only_old_directories_with_no_job(store: JobStore, tmp_path: Path) -> None:
    jobs_dir = tmp_path / "jobs"
    known = make_job(store)
    long_ago = time.time() - 40 * 86400
    interrupted = jobs_dir / "trk_interrupted" / "upload"
    interrupted.mkdir(parents=True)
    (interrupted / "game.mp4").write_bytes(b"partial")
    os.utime(interrupted.parent, (long_ago, long_ago))
    (jobs_dir / known.id).mkdir()
    os.utime(jobs_dir / known.id, (long_ago, long_ago))
    (jobs_dir / "trk_uploading").mkdir()
    runner = _runner(store, ScriptedBackend([BackendStatus(done=True, ok=True)]), tmp_path)
    assert runner.cleanup(time.time() - 30 * 86400) == []
    assert sorted(p.name for p in jobs_dir.iterdir()) == sorted([known.id, "trk_uploading"])


def test_a_runner_error_still_cleans_up_the_job(store: JobStore, tmp_path: Path) -> None:
    backend = ScriptedBackend([BackendStatus(phase="running")])
    original_poll = backend.poll

    def poll_then_break(handle: BackendHandle) -> BackendStatus:
        if backend.polls == 2:
            raise PermissionError("file briefly locked")
        return original_poll(handle)

    backend.poll = poll_then_break  # type: ignore[method-assign]
    job = make_job(store)
    _runner(store, backend, tmp_path).run_next()
    assert backend.collected  # the job's processes were ended
    failed = store.get(job.id)
    assert failed.status == S.FAILED and "PermissionError" in (failed.error or "")


def test_cost_cap_refusal_is_in_the_cost_log(store: JobStore, tmp_path: Path) -> None:
    backend = ScriptedBackend([BackendStatus(done=True, ok=True)], estimate=12.0)
    job = make_job(store)
    runner = _runner(store, backend, tmp_path, max_usd_per_job=5.0)
    runner.run_next()
    [entry] = runner.cost_log.read()
    assert entry["job_id"] == job.id and entry["status"] == "failed" and entry["cost_usd"] == 0.0


def test_a_job_that_cannot_start_is_in_the_cost_log(store: JobStore, tmp_path: Path) -> None:
    backend = ScriptedBackend([BackendStatus(done=True, ok=True)], fail_on_start=True)
    job = make_job(store)
    runner = _runner(store, backend, tmp_path)
    runner.run_next()
    [entry] = runner.cost_log.read()
    assert entry["job_id"] == job.id and entry["status"] == "failed" and entry["wall_sec"] == 0.0


def test_a_runner_error_records_the_collected_cost(store: JobStore, tmp_path: Path) -> None:
    backend = ScriptedBackend(
        [BackendStatus(phase="running")], rate_usd_per_hour=3600.0, estimate=None, elapsed_per_poll=1.0
    )
    original_poll = backend.poll

    def poll_then_break(handle: BackendHandle) -> BackendStatus:
        if backend.polls == 2:
            raise PermissionError("file briefly locked")
        return original_poll(handle)

    backend.poll = poll_then_break  # type: ignore[method-assign]
    job = make_job(store)
    runner = _runner(store, backend, tmp_path)
    runner.run_next()
    [entry] = runner.cost_log.read()
    assert entry["job_id"] == job.id and entry["status"] == "failed" and entry["wall_sec"] == 2.0
    assert store.get(job.id).cost_usd == entry["cost_usd"] == 2.0


def test_cancel_while_preparing_is_finished_by_the_runner(store: JobStore, tmp_path: Path) -> None:
    job = make_job(store)
    backend = ScriptedBackend([BackendStatus(phase="preparing")])
    original_start = backend.start

    def cancel_then_start(job_arg: Job, job_dir: Path) -> BackendHandle:
        flagged, _ = store.request_cancel(job.id)
        assert flagged.status == S.PREPARING and flagged.cancel_requested
        return original_start(job_arg, job_dir)

    backend.start = cancel_then_start  # type: ignore[method-assign]
    runner = _runner(store, backend, tmp_path)
    runner.run_next()
    assert backend.cancelled and store.get(job.id).status == S.CANCELLED
    [entry] = runner.cost_log.read()
    assert entry["status"] == "cancelled"


def test_cancelling_a_queued_job_logs_one_zero_cost_line(store: JobStore, tmp_path: Path) -> None:
    job = make_job(store)
    runner = _runner(store, ScriptedBackend([BackendStatus(done=True, ok=True)]), tmp_path)
    assert runner.cancel(job.id).status == S.CANCELLED
    runner.cancel(job.id)
    [entry] = runner.cost_log.read()
    assert entry["job_id"] == job.id and entry["status"] == "cancelled" and entry["wall_sec"] == 0.0
    assert store.get(job.id).cost_usd == 0.0


def test_a_job_lost_to_a_restart_logs_the_time_it_ran(store: JobStore, tmp_path: Path) -> None:
    job = make_job(store)
    store.transition(job.id, S.PREPARING)
    store.transition(job.id, S.RUNNING, device="rocm:0 test")
    # It last ran 2 days ago, after one hour of work; the time the service was down is not billed.
    now = time.time()
    store._db.execute(
        "UPDATE jobs SET started_at = ?, updated_at = ? WHERE id = ?",
        (now - 2 * 86400 - 3600, now - 2 * 86400, job.id),
    )
    backend = ScriptedBackend([BackendStatus(done=True)], rate_usd_per_hour=2.0)
    runner = _runner(store, backend, tmp_path)
    assert [j.id for j in runner.recover_after_restart()] == [job.id]
    [entry] = runner.cost_log.read()
    assert entry["status"] == "failed" and entry["device"] == "rocm:0 test"
    assert entry["wall_sec"] == pytest.approx(3600, abs=1)
    assert entry["cost_usd"] == pytest.approx(2.0, abs=0.01)
    recovered = store.get(job.id)
    assert recovered.status == S.FAILED and recovered.cost_usd == entry["cost_usd"]
    assert "restarted" in (recovered.error or "")
    assert recovered.wall_sec == entry["wall_sec"]


def _wait_for(condition: Callable[[], bool], timeout: float = 20) -> None:
    deadline = time.monotonic() + timeout
    while not condition():
        assert time.monotonic() < deadline, "timed out"
        time.sleep(0.01)


def test_the_runner_thread_survives_a_store_error_between_jobs(
    store: JobStore, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    real_next_queued = store.next_queued
    errors = [sqlite3.OperationalError("database or disk is full")]

    def flaky_next_queued() -> Job | None:
        if errors:
            raise errors.pop()
        return real_next_queued()

    monkeypatch.setattr(store, "next_queued", flaky_next_queued)
    job = make_job(store)
    runner = _runner(store, ScriptedBackend([BackendStatus(done=True, ok=True)]), tmp_path)
    runner.start()
    try:
        _wait_for(lambda: store.get(job.id).status == S.SUCCEEDED)
    finally:
        runner.stop()
    assert not errors


def test_a_job_the_store_could_not_finish_fails_once_the_store_recovers(
    store: JobStore, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    disk_full = sqlite3.OperationalError("database or disk is full")
    real_update, real_transition = store.update, store.transition
    update_errors, failed_errors = [disk_full], [disk_full, disk_full]

    def flaky_update(job_id: str, **fields: Any) -> Job:
        if update_errors:
            raise update_errors.pop()
        return real_update(job_id, **fields)

    def flaky_transition(job_id: str, target: JobStatus, **fields: Any) -> Job:
        if target == S.FAILED and failed_errors:
            raise failed_errors.pop()
        return real_transition(job_id, target, **fields)

    monkeypatch.setattr(store, "update", flaky_update)
    monkeypatch.setattr(store, "transition", flaky_transition)
    stuck = make_job(store, created_at=100.0)
    later = make_job(store, created_at=200.0)
    runner = _runner(store, ScriptedBackend([BackendStatus(done=True, ok=True)]), tmp_path)
    runner.start()
    try:
        _wait_for(lambda: store.get(later.id).status == S.SUCCEEDED)
    finally:
        runner.stop()
    failed = store.get(stuck.id)
    assert failed.status == S.FAILED and "interrupted" in (failed.error or "")
    assert {e["job_id"]: e["status"] for e in runner.cost_log.read()} == {
        stuck.id: "failed",
        later.id: "succeeded",
    }


def test_a_torn_cost_line_does_not_lose_the_log(store: JobStore, tmp_path: Path) -> None:
    costs = CostLog(tmp_path / "costs.jsonl")
    cost = CostRecord("fake", "cpu", 1.0, 1.0, 0.0, 0.0)
    first, second, third = (make_job(store) for _ in range(3))
    costs.append(first, cost, S.SUCCEEDED)
    with costs.path.open("a", encoding="utf-8") as f:
        f.write('{"job_id": "torn", "wall')
    costs.append(second, cost, S.SUCCEEDED)
    costs.append(third, cost, S.SUCCEEDED)
    assert [e["job_id"] for e in costs.read()] == [first.id, second.id, third.id]
