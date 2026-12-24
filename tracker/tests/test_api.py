"""The HTTP job API: submit, poll, cancel, fetch, plus auth, path allow-list, uploads and GPU leases."""

import gzip
import json
import os
import subprocess
import sys
import time
from collections.abc import Iterator
from pathlib import Path
from typing import Any

import pytest
from fastapi.testclient import TestClient

from film_room_tracker.api import create_app
from film_room_tracker.config import ConfigError, Settings
from film_room_tracker.fileio import ProcessLock
from film_room_tracker.jobs.backend import kill_tree
from film_room_tracker.jobs.models import JobStatus
from film_room_tracker.output import validate
from film_room_tracker.service import TrackerService

from .test_jobs import make_job

TOKEN = "test-token"
AUTH = {"Authorization": f"Bearer {TOKEN}"}
# The fake detector and the synthetic video need the profile scaled down (see conftest.fake_profile).
FAKE_OVERRIDES = {
    "footage.expected_player_px": [20, 40],
    "footage.reference_height_px": 192,
    "tiling.target_player_px": 30,
    "tiling.overlap": 0.6,
    "tracker.cmc": False,
    "postprocess.min_track_sec": 0.5,
    "teams.min_samples": 3,
}


@pytest.fixture
def media(tmp_path: Path, synthetic_video: Path) -> Path:
    root = tmp_path / "media"
    root.mkdir()
    synthetic_video.rename(root / "game.mp4")
    return root


@pytest.fixture
def client(tmp_path: Path, media: Path) -> Iterator[TestClient]:
    settings = Settings(
        data_dir=tmp_path / "data",
        api_token=TOKEN,
        media_roots=(media,),
        detector="fake",
        ollama_base_url="http://127.0.0.1:9",
    )
    service = TrackerService(settings, poll_sec=0.05)
    with TestClient(create_app(service, run_doctor=False)) as c:
        c.service = service  # type: ignore[attr-defined]
        yield c


def _wait(client: TestClient, job_id: str, timeout: float = 60) -> dict[str, Any]:
    deadline = time.monotonic() + timeout
    while time.monotonic() < deadline:
        job = client.get(f"/v1/jobs/{job_id}", headers=AUTH).json()
        if job["status"] in ("succeeded", "failed", "cancelled"):
            return job
        time.sleep(0.1)
    raise AssertionError(f"job {job_id} did not finish")


def test_every_route_needs_the_token(client: TestClient) -> None:
    assert client.get("/v1/health").status_code == 401
    assert client.get("/v1/jobs", headers={"Authorization": "Bearer wrong"}).status_code == 401
    assert client.post("/v1/gpu/lease", json={"holder": "x"}).status_code == 401
    assert client.get("/v1/health", headers=AUTH).status_code == 200


def test_refuses_to_start_without_a_token(tmp_path: Path) -> None:
    with pytest.raises(ConfigError, match="TRACKER_API_TOKEN"):
        create_app(TrackerService(Settings(data_dir=tmp_path)), run_doctor=False)


def test_paths_outside_the_media_roots_are_refused(client: TestClient, tmp_path: Path) -> None:
    outside = tmp_path / "elsewhere.mp4"
    outside.write_bytes(b"x")
    r = client.post("/v1/jobs", json={"source_path": str(outside)}, headers=AUTH)
    assert r.status_code == 400 and "outside TRACKER_MEDIA_ROOTS" in r.json()["detail"]
    sneaky = client.post(
        "/v1/jobs", json={"source_path": str(tmp_path / "media" / ".." / "elsewhere.mp4")}, headers=AUTH
    )
    assert sneaky.status_code == 400


def test_a_job_cannot_select_the_detector(client: TestClient, media: Path) -> None:
    by_path = client.post(
        "/v1/jobs", json={"source_path": str(media / "game.mp4"), "detector": "fake"}, headers=AUTH
    )
    assert by_path.status_code == 422
    upload = client.post(
        "/v1/jobs/upload",
        params={"filename": "a.mp4", "options": json.dumps({"detector": "fake"})},
        content=b"x",
        headers=AUTH,
    )
    assert upload.status_code == 422
    assert client.get("/v1/jobs", headers=AUTH).json()["jobs"] == []


def test_submit_poll_and_fetch_the_result(client: TestClient, media: Path) -> None:
    r = client.post(
        "/v1/jobs",
        json={
            "source_path": str(media / "game.mp4"),
            "film_id": "3c1b7a52-6f0e-4d1e-9a0e-2b9d5c7e8f10",
            "youtube_offset_sec": 1.5,
            "overrides": FAKE_OVERRIDES,
        },
        headers=AUTH,
    )
    assert r.status_code == 202
    submitted = r.json()
    assert submitted["status"] == "queued" and submitted["source_name"] == "game.mp4"
    job = _wait(client, submitted["job_id"])
    assert job["status"] == "succeeded", job
    assert job["device"] == "cpu (fake detector)" and job["cost_usd"] == 0 and job["wall_sec"] > 0
    assert job["progress"]["frames_done"] == job["progress"]["frames_total"]

    result = client.get(f"/v1/jobs/{job['job_id']}/result", headers=AUTH)
    assert result.status_code == 200 and result.headers["content-type"] == "application/gzip"
    doc = json.loads(gzip.decompress(result.content))
    validate("document", doc)
    assert doc["job"]["id"] == job["job_id"] and doc["sync"]["youtube_offset_sec"] == 1.5
    assert len(doc["tracks"]) == 4

    header = client.get(f"/v1/jobs/{job['job_id']}/result/header", headers=AUTH).json()
    validate("header", header)
    chunk = client.get(f"/v1/jobs/{job['job_id']}/result/chunks/0", headers=AUTH)
    validate("chunk", json.loads(gzip.decompress(chunk.content)))
    assert client.get(f"/v1/jobs/{job['job_id']}/result/chunks/99", headers=AUTH).status_code == 404

    assert "tracking game.mp4" in client.get(f"/v1/jobs/{job['job_id']}/log", headers=AUTH).text
    costs = client.get("/v1/costs", headers=AUTH).json()["entries"]
    assert costs[-1]["job_id"] == job["job_id"] and costs[-1]["status"] == "succeeded"
    assert [j["job_id"] for j in client.get("/v1/jobs", headers=AUTH).json()["jobs"]] == [job["job_id"]]


def test_result_is_409_until_the_job_succeeded(client: TestClient) -> None:
    store = client.service.store  # type: ignore[attr-defined]
    job = make_job(store)
    store.transition(job.id, JobStatus.FAILED, error="x")
    assert client.get(f"/v1/jobs/{job.id}/result", headers=AUTH).status_code == 409
    assert client.get("/v1/jobs/trk_nope", headers=AUTH).status_code == 404


def test_upload_runs_and_sanitizes_the_name(client: TestClient, media: Path) -> None:
    body = (media / "game.mp4").read_bytes()
    options = json.dumps({"overrides": FAKE_OVERRIDES})
    r = client.post(
        "/v1/jobs/upload",
        params={"filename": "../../evil name?.mp4", "options": options},
        content=body,
        headers=AUTH,
    )
    assert r.status_code == 202, r.text
    assert r.json()["source_name"] == "evil name_.mp4"
    assert _wait(client, r.json()["job_id"])["status"] == "succeeded"
    assert (
        client.post("/v1/jobs/upload", params={"filename": "a.mp4"}, content=b"", headers=AUTH).status_code
        == 400
    )


@pytest.mark.parametrize("name", ["..", ".", "...", " . "])
def test_an_upload_named_like_a_folder_gets_a_plain_name(client: TestClient, media: Path, name: str) -> None:
    """`..` used to open the folder above for writing: a 500, and the coach's upload was lost."""
    body = (media / "game.mp4").read_bytes()
    r = client.post("/v1/jobs/upload", params={"filename": name}, content=body, headers=AUTH)
    assert r.status_code == 202, r.text
    assert r.json()["source_name"] == "upload.mp4"


def test_cancel_a_queued_job(client: TestClient) -> None:
    service = client.service  # type: ignore[attr-defined]
    service.runner.stop()  # keep the job queued
    job = make_job(service.store)
    r = client.delete(f"/v1/jobs/{job.id}", headers=AUTH)
    assert r.status_code == 200
    assert r.json()["status"] == "cancelled" and r.json()["cancel_requested"] is True
    assert client.delete("/v1/jobs/trk_nope", headers=AUTH).status_code == 404
    assert client.delete(f"/v1/jobs/{job.id}", headers=AUTH).status_code == 200
    [entry] = client.get("/v1/costs", headers=AUTH).json()["entries"]
    assert entry["job_id"] == job.id and entry["status"] == "cancelled" and entry["cost_usd"] == 0


def test_a_restart_fails_the_running_job_and_logs_its_cost(tmp_path: Path) -> None:
    settings = Settings(data_dir=tmp_path / "data", api_token=TOKEN, ollama_base_url="http://127.0.0.1:9")
    before = TrackerService(settings)
    job = make_job(before.store)
    before.store.transition(job.id, JobStatus.PREPARING)
    before.store.close()
    with TestClient(create_app(TrackerService(settings, poll_sec=0.05), run_doctor=False)) as c:
        assert c.get(f"/v1/jobs/{job.id}", headers=AUTH).json()["status"] == "failed"
        [entry] = c.get("/v1/costs", headers=AUTH).json()["entries"]
    assert entry["job_id"] == job.id and entry["status"] == "failed"


def test_a_second_service_on_the_same_data_leaves_the_first_alone(client: TestClient) -> None:
    service = client.service  # type: ignore[attr-defined]
    service.runner.stop()  # keep the queued job queued
    running = make_job(service.store)
    service.store.transition(running.id, JobStatus.PREPARING)
    queued = make_job(service.store)
    second = TrackerService(service.settings, poll_sec=0.05)
    with pytest.raises(ConfigError, match="already using"), TestClient(create_app(second, run_doctor=False)):
        pass
    second.store.close()
    assert service.store.get(running.id).status == JobStatus.PREPARING
    assert service.store.get(queued.id).status == JobStatus.QUEUED
    assert client.get("/v1/costs", headers=AUTH).json()["entries"] == []


def test_a_stopped_service_lets_the_next_one_start(tmp_path: Path) -> None:
    settings = Settings(data_dir=tmp_path / "data", ollama_base_url="http://127.0.0.1:9")
    for _ in range(2):
        service = TrackerService(settings, poll_sec=0.05)
        service.start()
        service.stop()


def test_the_lock_ends_with_the_process_that_held_it(tmp_path: Path) -> None:
    path = tmp_path / "service.lock"
    holder_code = (
        "import pathlib, sys, time\n"
        "from film_room_tracker.fileio import ProcessLock\n"
        "lock = ProcessLock(pathlib.Path(sys.argv[1]))\n"
        "print(lock.acquire(), flush=True)\n"
        "time.sleep(60)\n"
    )
    holder = subprocess.Popen(
        [sys.executable, "-c", holder_code, str(path)],
        stdout=subprocess.PIPE,
        text=True,
        start_new_session=os.name != "nt",
    )
    try:
        assert holder.stdout.readline().strip() == "True"  # type: ignore[union-attr]
        assert not ProcessLock(path).acquire()
    finally:
        kill_tree(holder)  # type: ignore[arg-type]
        holder.communicate()
    lock = ProcessLock(path)
    assert lock.acquire()
    lock.release()


def test_gpu_lease_round_trip(client: TestClient) -> None:
    r = client.post(
        "/v1/gpu/lease", json={"holder": "vision-hints", "ttl_sec": 30, "wait_sec": 0}, headers=AUTH
    )
    assert r.status_code == 200
    lease = r.json()
    assert lease["ready"] is True and lease["paused_job_id"] is None
    assert client.get("/v1/health", headers=AUTH).json()["gpu_lease"]["holder"] == "vision-hints"
    other = client.post("/v1/gpu/lease", json={"holder": "someone-else"}, headers=AUTH)
    assert other.status_code == 409
    assert client.delete(f"/v1/gpu/lease/{lease['lease_id']}", headers=AUTH).json() == {"released": True}
    assert (
        client.post("/v1/gpu/lease", json={"holder": "x", "ttl_sec": 9999}, headers=AUTH).status_code == 422
    )


def test_health_reports_gpu_and_ollama_state(client: TestClient) -> None:
    health = client.get("/v1/health", headers=AUTH).json()
    assert health["ok"] and health["backends"] == ["local"] and health["gpu_sharing"] == "exclusive"
    assert health["gpu_busy"] is False and health["current_job"] is None
    assert health["ollama"]["reachable"] is False


@pytest.mark.parametrize(
    "options",
    [
        {"film_id": "10-26-practice"},
        {"roi": [[0, 0], [1920, 0], [1920, 1080]]},
        {"start_sec": 60, "end_sec": 30},
    ],
)
def test_bad_options_are_refused_at_submit(client: TestClient, media: Path, options: dict[str, Any]) -> None:
    by_path = client.post("/v1/jobs", json={"source_path": str(media / "game.mp4"), **options}, headers=AUTH)
    assert by_path.status_code == 422
    upload = client.post(
        "/v1/jobs/upload",
        params={"filename": "game.mp4", "options": json.dumps(options)},
        content=(media / "game.mp4").read_bytes(),
        headers=AUTH,
    )
    assert upload.status_code == 422
    assert client.get("/v1/jobs", headers=AUTH).json()["jobs"] == []
    jobs_dir: Path = client.service.settings.jobs_dir  # type: ignore[attr-defined]
    assert list(jobs_dir.glob("*")) == []


def test_retention_removes_the_uploaded_video(client: TestClient, media: Path) -> None:
    service = client.service  # type: ignore[attr-defined]
    r = client.post(
        "/v1/jobs/upload",
        params={"filename": "game.mp4", "options": json.dumps({"overrides": FAKE_OVERRIDES})},
        content=(media / "game.mp4").read_bytes(),
        headers=AUTH,
    )
    job_id = r.json()["job_id"]
    assert _wait(client, job_id)["status"] == "succeeded"
    uploaded = Path(service.store.get(job_id).source_path)
    assert uploaded.is_file()
    assert service.runner.cleanup(time.time() + 1) == [job_id]
    assert not uploaded.exists()


def test_startup_finishes_doctor_before_admitting_jobs_or_leases(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    import threading
    from concurrent.futures import ThreadPoolExecutor

    service = TrackerService(Settings(data_dir=tmp_path / "data", api_token=TOKEN))
    checking = threading.Event()
    finish = threading.Event()
    admitted = threading.Event()
    runner_started = threading.Event()
    real_start = service.runner.start

    def doctor():
        checking.set()
        assert finish.wait(5)
        return {"ok": True, "log_line": "checked"}

    def start_runner():
        runner_started.set()
        real_start()

    monkeypatch.setattr(service, "run_doctor", doctor)
    monkeypatch.setattr(service.runner, "start", start_runner)

    def serve():
        with TestClient(create_app(service)) as client:
            admitted.set()
            response = client.post("/v1/gpu/lease", headers=AUTH, json={"holder": "vision"})
            assert response.status_code == 200
            assert response.json()["ready"]

    with ThreadPoolExecutor(max_workers=1) as pool:
        future = pool.submit(serve)
        try:
            assert checking.wait(5)
            assert not runner_started.is_set()
            assert not admitted.is_set()
        finally:
            finish.set()
        future.result(timeout=10)
    assert runner_started.is_set() and admitted.is_set()
