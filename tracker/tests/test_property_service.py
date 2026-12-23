"""Rules for running jobs: states, the GPU, money, uploads and where files may come from.

Commits named in a test are the fixes it guards; docs/tracker-invariants.md lists what relies on each rule.
"""

from __future__ import annotations

import itertools
import json
import os
import time
from pathlib import Path

import numpy as np
import pytest
from fastapi.testclient import TestClient

from film_room_tracker import gpu
from film_room_tracker.agent import KINDS, SiteClient, validate_site_url
from film_room_tracker.api import create_app
from film_room_tracker.config import ConfigError, Settings
from film_room_tracker.fileio import ProcessLock
from film_room_tracker.gpu import GpuGate, LeaseFile, LeaseHeld
from film_room_tracker.jobs.backend import BackendStatus, CostRecord
from film_room_tracker.jobs.models import FINISHED, InvalidTransition, Job, JobStatus, can_transition
from film_room_tracker.jobs.runner import CostLog, JobRunner, path_between
from film_room_tracker.jobs.store import JobStore
from film_room_tracker.service import TrackerService

from .properties import holds_for
from .test_jobs import ScriptedBackend, make_job

S = JobStatus

# ------------------------------------------------------------------------------------------ job states


def test_every_state_a_poll_can_report_is_reached_by_allowed_steps() -> None:
    """4b3f83e: polling misses states in between, so the runner walks there; all 64 pairs of states."""
    for current, target in itertools.product(S, S):
        # Reachable without passing through an end state, found by plain closure, not by the same search.
        reach = {current}
        for _ in S:
            reach |= {b for a in reach if a == current or not a.finished for b in S if can_transition(a, b)}
        possible = any(can_transition(a, target) for a in reach if a == current or not a.finished)
        if not possible:
            with pytest.raises(InvalidTransition):
                path_between(current, target)
            continue
        steps = path_between(current, target)
        assert steps[-1] == target and not any(s.finished for s in steps[:-1])
        assert all(can_transition(a, b) for a, b in itertools.pairwise([current, *steps]))
        assert current not in FINISHED


@pytest.fixture
def store(tmp_path: Path) -> JobStore:
    s = JobStore(tmp_path / "jobs.sqlite")
    yield s
    s.close()


@holds_for(15)
def test_a_job_always_ends_once_cleaned_up_and_paid_for(
    rng: np.random.Generator, store: JobStore, tmp_path: Path
) -> None:
    """4b3f83e: whatever the child reports, in whatever order, and wherever the cost cap falls."""
    phases = ["preparing", "waiting_for_gpu", "running", "finalizing", None]
    script = [BackendStatus(done=False, phase=phases[int(k)]) for k in rng.integers(0, 5, rng.integers(0, 6))]
    ok = bool(rng.random() < 0.6)
    script.append(BackendStatus(done=True, ok=ok, error=None if ok else "boom"))
    cap = float(rng.uniform(0, 8)) if rng.random() < 0.7 else None
    backend = ScriptedBackend(
        script,
        rate_usd_per_hour=3600.0,  # a dollar a poll
        elapsed_per_poll=1.0,
        estimate=float(rng.uniform(0, 4)),
        fail_on_start=bool(rng.random() < 0.1),
    )
    log = CostLog(tmp_path / "costs.jsonl")
    runner = JobRunner(store, backend, tmp_path / "jobs", log, max_usd_per_job=cap, poll_sec=0.0001)
    job = make_job(store)
    assert runner.run_next()
    done = store.get(job.id)
    assert done.status in FINISHED and done.finished_at is not None
    assert [e["status"] for e in log.read() if e["job_id"] == job.id] == [str(done.status)]
    assert backend.collected == (backend.polls > 0)  # a child that started is never left behind
    if cap is not None:
        if backend.estimate is not None and backend.estimate > cap:
            assert backend.polls == 0 and done.status == S.FAILED
        # The poll that sees the cap passed stops the job, and the next one finds it stopped.
        assert backend.polls <= int(cap) + 2


# ----------------------------------------------------------------------------------------------- money


def test_the_cost_log_survives_being_cut_at_any_byte(tmp_path: Path) -> None:
    """4b3f83e, at every byte of a line: whole lines stay readable, and the next one starts on its own."""
    now = time.time()
    job = Job("trk_a", S.QUEUED, now, now, "local", "/g.mp4", "g.mp4", {})
    log = CostLog(tmp_path / "costs.jsonl")
    for n in range(2):
        log.append(job, CostRecord("local", "cpu", n, n, 0.0, float(n)), S.SUCCEEDED)
    data = log.path.read_bytes()
    ends = [k for k, byte in enumerate(data) if byte == ord("\n")]
    for size in range(ends[0] + 1, len(data) + 1):
        log.path.write_bytes(data[:size])
        log.append(job, CostRecord("local", "cpu", 9, 9, 0.0, 9.0), S.FAILED)
        assert [e["cost_usd"] for e in log.read()] == [0.0] + [1.0] * (size >= ends[1]) + [9.0]


# ------------------------------------------------------------------------------------------------- GPU


def test_a_lease_has_one_holder_in_every_reachable_state(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """4b3f83e: two holders taking, renewing, releasing and running out of time, until nothing new turns up.

    What the lease does next depends only on the file and the clock, so visiting every combination of who
    holds it, for how long, and which of the ids handed out is in the file covers every sequence of these
    steps. A lease that ran out stays on disk, as when its holder died, and the next steps start from it.
    """
    clock = [1000.0]
    monkeypatch.setattr(gpu.time, "time", lambda: clock[0])
    leases = LeaseFile(tmp_path / "lease.json")
    start = (None, 0.0, {"a": "none", "b": "none"})
    seen: set[tuple[object, ...]] = set()
    waiting: list[tuple[tuple[str | None, float, dict[str, str]], bytes | None]] = [(start, None)]
    while waiting:
        (holder, left, ids), saved = waiting.pop()
        in_file = leases_id(saved)
        key = (saved is not None, holder, left, ids["a"] == in_file, ids["b"] == in_file)
        if key in seen:
            continue
        seen.add(key)
        for step in ("take a", "take b", "release a", "release b", "wait"):
            clock[0] = 1000.0
            if saved is None:
                leases.path.unlink(missing_ok=True)
            else:
                leases.path.write_bytes(shift(saved, clock[0] + left))
            who, after = step[-1], (holder, left, dict(ids))
            if step.startswith("take"):
                if left > 0 and holder != who:
                    with pytest.raises(LeaseHeld):
                        leases.acquire(who, 10)
                else:
                    after = (who, 10.0, {**ids, who: leases.acquire(who, 10).lease_id})
            elif step.startswith("release"):
                freed = leases.release(ids[who])
                assert freed == (left > 0 and ids[who] == in_file)
                if freed:
                    after = (None, 0.0, dict(ids))
            else:
                clock[0] += 5
                after = (holder, max(left - 5, -5.0), dict(ids))
            now = leases.read()
            assert (now.holder if now else None) == (after[0] if after[1] > 0 else None)
            waiting.append((after, leases.path.read_bytes() if leases.path.exists() else None))
    # Both holders' leases were met live, just run out and long gone, each with its file still there.
    assert {k[1:3] for k in seen if k[0]} == set(itertools.product("ab", (10.0, 5.0, 0.0, -5.0)))


def leases_id(saved: bytes | None) -> str | None:
    return None if saved is None else json.loads(saved)["lease_id"]


def shift(saved: bytes, expires_at: float) -> bytes:
    return json.dumps({**json.loads(saved), "expires_at": expires_at}).encode()


@holds_for(20)
def test_a_lease_never_outlasts_five_minutes(rng: np.random.Generator, tmp_path: Path) -> None:
    """4b3f83e: a program that dies holding the GPU must not hold it for good."""
    before = time.time()
    lease = LeaseFile(tmp_path / "lease.json").acquire(
        "x", float(rng.choice([rng.uniform(-10, 400), 1e9, 0]))
    )
    assert before < lease.expires_at <= time.time() + gpu.MAX_LEASE_SEC


class Ollama(gpu.OllamaClient):
    def __init__(self) -> None:
        super().__init__("http://ollama")
        self.models: list[str] | None = []

    def loaded_models(self) -> list[str] | None:
        return self.models


@holds_for(25)
def test_the_detector_only_runs_while_nobody_else_has_the_gpu(
    rng: np.random.Generator, tmp_path: Path
) -> None:
    """4b3f83e: past the gate the lease is free, Ollama is empty and the activity lock is ours; while it
    waits the lock is not, or whoever holds the lease would wait for us."""

    class Contested(LeaseFile):
        """Somebody may take the lease just as the tracker reaches for the lock."""

        def activity_lock(self) -> ProcessLock:
            if rng.random() < 0.5:
                held.append(self.acquire("ollama", 60).lease_id)
            return super().activity_lock()

    path = tmp_path / f"{rng.integers(1 << 60)}.json"
    leases = LeaseFile(path)
    ollama = Ollama()
    held: list[str] = []
    waited: list[bool] = []

    def something_happens(_sec: float = 0) -> None:
        what = str(rng.choice(["lease", "free", "load", "unload", "nothing"]))
        if what == "lease":
            held.append(leases.acquire("ollama", 60).lease_id)
        elif what == "free" and held:
            leases.release(held[-1])
        elif what in ("load", "unload"):
            ollama.models = ["llama"] if what == "load" else [None, []][int(rng.integers(0, 2))]

    gate = GpuGate(
        "exclusive",
        Contested(path),
        ollama,
        check_interval_sec=0,
        on_wait=lambda _message, _lease: waited.append(leases.gpu_active()),
        sleep=something_happens,
    )
    for _frame in range(4):
        something_happens()
        gate.enter()
        assert leases.read() is None and not ollama.models and leases.gpu_active()
    gate.close()
    assert not leases.gpu_active() and not any(waited)


# ------------------------------------------------------------------------------------- files and sites


@holds_for(200)
def test_only_files_inside_the_media_folders_can_be_tracked(rng: np.random.Generator, tmp_path: Path) -> None:
    """4b3f83e: no mix of parts, `..` included, names a file outside; a folder whose name only starts like
    a media folder is outside."""
    root = tmp_path / "media"
    if not root.exists():
        for folder in (root, root / "a", tmp_path / "media2", tmp_path / "a"):
            folder.mkdir()
            (folder / "game.mp4").write_bytes(b"x")
    parts = [str(p) for p in rng.choice(["..", ".", "a", "media", "media2"], int(rng.integers(0, 6)))]
    path = root.joinpath(*parts, "game.mp4")
    settings = Settings(data_dir=tmp_path, media_roots=(root,))
    # Resolved first: Linux calls "missing/../game.mp4" absent, though it names a real file.
    real = Path(os.path.realpath(path))
    if str(real).startswith(os.path.realpath(root) + os.sep) and real.is_file():
        assert settings.check_media_path(path) == real
    else:
        with pytest.raises(ConfigError):
            settings.check_media_path(path)


LIMIT = 1000


@pytest.fixture
def service(tmp_path: Path) -> TrackerService:
    s = TrackerService(
        Settings(data_dir=tmp_path / "data", api_token="t", detector="fake", max_upload_gb=LIMIT / (1 << 30))
    )
    yield s
    s.store.close()


@holds_for(30)
def test_an_upload_is_kept_whole_in_its_own_folder_or_not_at_all(
    rng: np.random.Generator, service: TrackerService
) -> None:
    """4b3f83e: any name the browser sends, any size around the limit; a refused one leaves nothing."""
    pieces = ["..", ".", "/", "\\", "game", ".mp4", " ", "C:", "\u00e9", "%2e", "\n", "a" * 60]
    name = "".join(str(p) for p in rng.choice(pieces, int(rng.integers(1, 5))))[:200]
    size = int(rng.choice([0, 1, LIMIT - 1, LIMIT, LIMIT + 1, LIMIT * 3]))
    body = rng.bytes(size)
    jobs = service.settings.jobs_dir
    before = {p.name for p in jobs.glob("*")}
    client = TestClient(create_app(service, run_doctor=False), raise_server_exceptions=False)
    r = client.post(
        "/v1/jobs/upload", params={"filename": name}, content=body, headers={"Authorization": "Bearer t"}
    )
    new = {p.name for p in jobs.glob("*")} - before
    if 0 < size <= LIMIT:
        assert r.status_code == 202, r.text
        job = service.store.get(r.json()["job_id"])
        saved = Path(job.source_path)
        assert new == {job.id} and saved.resolve().parent == service.upload_dir(job.id).resolve()
        assert saved.read_bytes() == body
    else:
        assert r.status_code == (400 if size == 0 else 413) and new == set()


@holds_for(200)
def test_the_helper_token_never_crosses_plain_http(rng: np.random.Generator) -> None:
    local = ["localhost", "127.0.0.1", "[::1]"]
    away = [
        "film.example",
        "localhost.film.example",
        "127.0.0.1.film.example",
        "10.0.0.2",
        "localhost@film.example",
    ]
    scheme, host = str(rng.choice(["http", "https"])), str(rng.choice(local + away))
    url = f"{scheme}://{host}{rng.choice(['', ':3000'])}"
    raw = f"{rng.choice(['', ' '])}{url}{rng.choice(['', '/', '/api?x=1'])}"
    if scheme == "http" and host in away:
        with pytest.raises(ConfigError):
            validate_site_url(raw)
    else:
        assert validate_site_url(raw) == url


def test_a_helper_asks_only_for_kinds_the_site_knows() -> None:
    """38d772f: every list of up to three kinds, known or not."""
    for n in range(4):
        for kinds in itertools.product([*KINDS, "", "tracks"], repeat=n):
            if kinds and set(kinds) <= set(KINDS):
                got = SiteClient("https://x", "t", kinds=kinds).kinds
                assert len(set(got)) == len(got) and set(got) == set(kinds)
            else:
                with pytest.raises(ConfigError):
                    SiteClient("https://x", "t", kinds=kinds)
