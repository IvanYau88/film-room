"""The tracking helper against a fake of the site's helper routes (real HTTP, fake detector and download)."""

from __future__ import annotations

import gzip
import json
import shutil
import socket
import subprocess
import threading
from collections.abc import Callable, Iterator
from dataclasses import dataclass, field, replace
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from typing import Any

import pytest

from film_room_tracker.agent import (
    MAX_PART_BYTES,
    Agent,
    AgentFailure,
    Claim,
    RequestLost,
    SiteClient,
    SiteError,
    _job_overrides,
    check_gpu,
    validate_site_url,
)
from film_room_tracker.config import ConfigError, Settings
from film_room_tracker.jobs.models import Job, JobStatus
from film_room_tracker.jobs.store import JobStore
from film_room_tracker.service import SubmitOptions, TrackerService

from .test_api import FAKE_OVERRIDES

TOKEN = "helper-token-helper-token-helper-token-0123"
FILM_ID = "22222222-2222-4222-8222-222222222222"
CLAIM = {
    "id": "req-1",
    "claim": "11111111-1111-4111-8111-111111111111",
    "filmId": FILM_ID,
    "youtubeId": "abc123DEF45",
    "hasRun": False,
}


# -- a fake of the site ---------------------------------------------------------------------------------


@dataclass
class FakeSite:
    """Records every call; `plan` decides answers (a status per path prefix, or a callable)."""

    queue: list[dict[str, Any]] = field(default_factory=list)
    calls: list[tuple[str, str, bytes]] = field(default_factory=list)
    answers: dict[str, list[int]] = field(default_factory=dict)
    claim_header: list[str] = field(default_factory=list)

    def status_for(self, method: str, path: str) -> int | None:
        for key, statuses in self.answers.items():
            if f"{method} {path}".startswith(key) and statuses:
                return statuses.pop(0) if len(statuses) > 1 else statuses[0]
        return None

    def paths(self, method: str | None = None) -> list[str]:
        return [p for m, p, _ in self.calls if method in (None, m)]

    def json_bodies(self, suffix: str) -> list[Any]:
        return [json.loads(b) for _, p, b in self.calls if p.endswith(suffix)]


@pytest.fixture
def fake_site() -> Iterator[tuple[FakeSite, str]]:
    site = FakeSite()

    class Handler(BaseHTTPRequestHandler):
        def log_message(self, *args: Any) -> None:
            pass

        def _handle(self) -> None:
            length = int(self.headers.get("Content-Length") or 0)
            body = self.rfile.read(length) if length else b""
            if self.headers.get("Authorization") != f"Bearer {TOKEN}":
                return self._send(401, {"error": "Missing or wrong helper token"})
            path = self.path
            site.calls.append((self.command, path, body))
            site.claim_header.append(self.headers.get("X-Helper-Claim") or "")
            forced = site.status_for(self.command, path)
            if forced is not None and forced >= 400:
                return self._send(forced, {"error": f"forced {forced}"})
            if path.endswith("/claim"):
                return self._send(200, {"request": site.queue.pop(0) if site.queue else None})
            if path.endswith("/upload") and self.command == "POST":
                return self._send(201, {"uploadId": "up-1", "chunks": 0})
            if self.command == "PUT":
                return self._send(204, None)
            if self.command == "DELETE":
                return self._send(204, None)
            if "/upload/" in path:
                return self._send(201, {"trackCount": 4})
            self._send(200, {"ok": True})

        def _send(self, status: int, payload: Any) -> None:
            data = b"" if payload is None else json.dumps(payload).encode()
            self.send_response(status)
            self.send_header("Content-Type", "application/json")
            self.send_header("Content-Length", str(len(data)))
            self.end_headers()
            self.wfile.write(data)

        do_GET = do_POST = do_PUT = do_DELETE = _handle  # noqa: N815

    server = ThreadingHTTPServer(("127.0.0.1", 0), Handler)
    thread = threading.Thread(target=server.serve_forever, daemon=True)
    thread.start()
    try:
        yield site, f"http://127.0.0.1:{server.server_address[1]}"
    finally:
        server.shutdown()
        server.server_close()


def make_agent(
    tmp_path: Path,
    url: str,
    *,
    video: Path | None = None,
    service: Any = None,
    gpu: Callable[[Settings], str] | None = None,
    downloader: Callable[..., Path] | None = None,
    sleep: Callable[[float], None] = lambda s: None,
    **kw: Any,
) -> tuple[Agent, list[Path]]:
    settings = Settings(
        data_dir=tmp_path / "data", detector="fake", ollama_base_url="http://127.0.0.1:9", device="auto"
    )
    downloads: list[Path] = []

    def fake_download(
        youtube_id: str, dest: Path, on_progress: Callable[[float | None], None], cookies: Any
    ) -> Path:
        dest.mkdir(parents=True, exist_ok=True)
        downloads.append(dest)
        on_progress(0.5)
        target = dest / f"youtube-{youtube_id}.mp4"
        shutil.copy(video, target)
        return target

    agent = Agent(
        settings,
        SiteClient(url, TOKEN, sleep=sleep),
        report_sec=0.0,
        service=service or TrackerService(settings, poll_sec=0.05),
        downloader=downloader or fake_download,
        gpu_check=gpu or (lambda s: "rocm"),
        sleep=sleep,
        profile_overrides=FAKE_OVERRIDES,
        **kw,
    )
    return agent, downloads


# -- the whole path -------------------------------------------------------------------------------------


def test_works_a_request_end_to_end(
    tmp_path: Path, synthetic_video: Path, fake_site: tuple[FakeSite, str]
) -> None:
    site, url = fake_site
    site.queue.append(CLAIM)
    agent, downloads = make_agent(
        tmp_path, url, video=synthetic_video, sleep=lambda s: __import__("time").sleep(0.05)
    )
    agent.run(once=True)

    # Claimed, then progress through every stage, then a delivery: header, each chunk in order, finish.
    paths = site.paths()
    assert paths[0] == "/api/tracker-helper/claim"
    stages = [b["stage"] for b in site.json_bodies("/progress")]
    assert stages[0] == "downloading" and "tracking" in stages
    assert stages.index("downloading") < stages.index("tracking")
    base = "/api/tracker-helper/requests/req-1"
    assert f"POST {base}/upload" in [f"{m} {p}" for m, p, _ in site.calls]
    chunk_paths = [p for p in site.paths("PUT")]
    assert chunk_paths and all(p.startswith(f"{base}/upload/up-1/chunks/") for p in chunk_paths)
    assert [int(p.rsplit("/", 1)[1]) for p in chunk_paths] == sorted(
        int(p.rsplit("/", 1)[1]) for p in chunk_paths
    )
    assert site.paths("POST")[-1] == f"{base}/upload/up-1"
    assert not site.json_bodies("/fail")
    assert all(
        h == CLAIM["claim"]
        for p, h in zip(site.paths(), site.claim_header, strict=True)
        if p != "/api/tracker-helper/claim"
    )

    # The result sent is the YouTube copy's: sync offset 0, the film's youtube id, a valid header.
    header = json.loads(next(b for m, p, b in site.calls if m == "POST" and p == f"{base}/upload"))
    assert header["sync"]["youtube_offset_sec"] == 0
    assert header["video"]["youtube_id"] == "abc123DEF45"
    assert header["video"]["source_name"] == "youtube-abc123DEF45.mp4"
    chunk_files = [b for m, _, b in site.calls if m == "PUT"]
    assert len(chunk_files) == len(header["chunks"]["items"])
    assert all(gzip.decompress(b) and len(b) <= MAX_PART_BYTES for b in chunk_files)

    # The download is gone, and the job ran on the device the check found.
    assert downloads and not downloads[0].exists()
    store = JobStore(agent.settings.db_path)
    job = store.list(limit=1)[0]
    store.close()
    assert job.status == JobStatus.SUCCEEDED and job.spec["device"] == "rocm"
    assert job.spec["youtube_offset_sec"] == 0


def test_an_idle_site_means_polling_not_failing(tmp_path: Path, fake_site: tuple[FakeSite, str]) -> None:
    site, url = fake_site
    agent, _ = make_agent(tmp_path, url)
    sleeps: list[float] = []
    stop = threading.Event()

    def sleep(seconds: float) -> None:
        sleeps.append(seconds)
        if len(sleeps) == 3:
            stop.set()

    agent._sleep = sleep
    agent.run(stop)
    assert sleeps == [20.0, 20.0, 20.0]
    assert site.paths() == ["/api/tracker-helper/claim"] * 3


# -- the graphics card ----------------------------------------------------------------------------------


def fake_doctor(
    report: dict[str, Any] | None, stderr: str = ""
) -> Callable[..., subprocess.CompletedProcess[str]]:
    def run(cmd: list[str], **kw: Any) -> subprocess.CompletedProcess[str]:
        out = "log line\n" + json.dumps(report) if report is not None else ""
        return subprocess.CompletedProcess(cmd, 0, out, stderr)

    return run


def settings_for(device: str = "auto") -> Settings:
    return Settings(data_dir=Path("/nonexistent"), device=device)  # type: ignore[arg-type]


@pytest.mark.parametrize("kind", ["rocm", "cuda", "directml"])
def test_a_graphics_card_passes_the_check(kind: str) -> None:
    report = {"ok": True, "choice": {"kind": kind, "label": f"{kind}:0 Card"}}
    assert check_gpu(settings_for(), run=fake_doctor(report)) == kind


def test_the_check_refuses_a_cpu_however_it_came_about() -> None:
    with pytest.raises(AgentFailure, match="not a graphics card"):
        check_gpu(settings_for(), run=fake_doctor({"ok": True, "choice": {"kind": "cpu", "label": "cpu"}}))
    with pytest.raises(AgentFailure, match="not a graphics card"):
        check_gpu(settings_for(), run=fake_doctor({"ok": True, "choice": {"kind": "fake", "label": "fake"}}))
    with pytest.raises(AgentFailure, match="TRACKER_DEVICE=cpu"):
        check_gpu(settings_for("cpu"), run=fake_doctor({"ok": True, "choice": {"kind": "cpu"}}))
    with pytest.raises(AgentFailure, match="check failed: rocm: PyTorch sees no usable GPU"):
        check_gpu(
            settings_for("rocm"), run=fake_doctor({"ok": False, "error": "rocm: PyTorch sees no usable GPU"})
        )
    with pytest.raises(AgentFailure, match="printed nothing: boom"):
        check_gpu(settings_for(), run=fake_doctor(None, "boom"))


def test_the_check_asks_for_the_configured_device() -> None:
    seen: list[list[str]] = []

    def run(cmd: list[str], **kw: Any) -> subprocess.CompletedProcess[str]:
        seen.append(cmd)
        return subprocess.CompletedProcess(cmd, 0, json.dumps({"ok": True, "choice": {"kind": "cuda"}}), "")

    check_gpu(settings_for("cuda"), run=run)
    assert seen[0][-3:] == ["doctor", "--json", "--device"] or seen[0][-2:] == ["--device", "cuda"]


def test_no_graphics_card_fails_the_request_before_anything_is_downloaded(
    tmp_path: Path, synthetic_video: Path, fake_site: tuple[FakeSite, str]
) -> None:
    site, url = fake_site

    def no_gpu(settings: Settings) -> str:
        raise AgentFailure("the device check found cpu, not a graphics card: refusing to track on the CPU")

    agent, downloads = make_agent(tmp_path, url, video=synthetic_video, gpu=no_gpu)
    agent.service.start()
    try:
        agent.handle(Claim(CLAIM["id"], CLAIM["claim"], FILM_ID, "abc123DEF45"))
    finally:
        agent.service.stop()
    assert downloads == []
    assert site.json_bodies("/fail") == [
        {"reason": "the device check found cpu, not a graphics card: refusing to track on the CPU"}
    ]
    assert agent.service.runner.current is None
    assert not any(m == "PUT" for m, _, _ in site.calls)


# -- failures the coach reads ---------------------------------------------------------------------------


def handle(agent: Agent) -> None:
    agent.service.start()
    try:
        agent.handle(Claim(CLAIM["id"], CLAIM["claim"], FILM_ID, "abc123DEF45"))
    finally:
        agent.service.stop()


def test_a_failed_download_is_reported_with_its_reason(
    tmp_path: Path, fake_site: tuple[FakeSite, str]
) -> None:
    site, url = fake_site

    def broken(*args: Any) -> Path:
        raise AgentFailure("could not download the film from YouTube: Video unavailable")

    agent, _ = make_agent(tmp_path, url, downloader=broken)
    handle(agent)
    assert site.json_bodies("/fail") == [
        {"reason": "could not download the film from YouTube: Video unavailable"}
    ]
    assert not (agent.downloads_dir / CLAIM["id"]).exists()


def test_an_unexpected_error_is_reported_and_cleaned_up(
    tmp_path: Path, fake_site: tuple[FakeSite, str]
) -> None:
    site, url = fake_site

    def crash(youtube_id: str, dest: Path, *args: Any) -> Path:
        dest.mkdir(parents=True)
        (dest / "half.part").write_bytes(b"x")
        raise RuntimeError("disk on fire")

    agent, _ = make_agent(tmp_path, url, downloader=crash)
    handle(agent)
    assert "RuntimeError: disk on fire" in site.json_bodies("/fail")[0]["reason"]
    assert not (agent.downloads_dir / CLAIM["id"]).exists()


@dataclass
class ScriptedService:
    """A tracker service whose job never finishes until cancelled (or ends as scripted)."""

    final: JobStatus | None = None
    error: str | None = None
    cancelled: list[str] = field(default_factory=list)
    submitted: list[SubmitOptions] = field(default_factory=list)
    status: JobStatus = JobStatus.RUNNING

    def __post_init__(self) -> None:
        self.store = self

    def start(self) -> None:
        pass

    def stop(self) -> None:
        pass

    def submit(self, source: Path, options: SubmitOptions) -> Job:
        self.submitted.append(options)
        return self._job()

    def _job(self) -> Job:
        return Job(
            id="trk_x", status=self.status, created_at=0, updated_at=0, backend="local", source_path="x",
            source_name="x", spec={}, progress={"frames_done": 1, "frames_total": 4}, error=self.error,
        )  # fmt: skip

    def get(self, job_id: str) -> Job:
        if self.final is not None and not self.cancelled:
            self.status = self.final
        return self._job()

    def cancel(self, job_id: str) -> None:
        self.cancelled.append(job_id)
        self.status = JobStatus.CANCELLED

    def result_dir(self, job_id: str) -> Path:
        raise AssertionError("no result expected")


def test_a_failed_tracking_job_is_reported_with_its_error(
    tmp_path: Path, synthetic_video: Path, fake_site: tuple[FakeSite, str]
) -> None:
    site, url = fake_site
    service = ScriptedService(
        final=JobStatus.FAILED, error="DeviceUnavailable: rocm: PyTorch sees no usable GPU"
    )
    agent, _ = make_agent(tmp_path, url, video=synthetic_video, service=service)
    handle(agent)
    assert site.json_bodies("/fail") == [
        {"reason": "tracking failed: DeviceUnavailable: rocm: PyTorch sees no usable GPU"}
    ]
    # The job named the device the check found and the sync offset 0.
    assert service.submitted[0].device == "rocm" and service.submitted[0].youtube_offset_sec == 0.0


def test_a_cancel_from_the_site_stops_the_job_and_cleans_up_without_failing_the_request(
    tmp_path: Path, synthetic_video: Path, fake_site: tuple[FakeSite, str]
) -> None:
    site, url = fake_site
    site.answers["POST /api/tracker-helper/requests/req-1/progress"] = [200, 200, 200, 200, 200, 409]
    service = ScriptedService()
    agent, downloads = make_agent(tmp_path, url, video=synthetic_video, service=service)
    handle(agent)
    assert service.cancelled == ["trk_x"]
    assert not site.json_bodies("/fail") and not site.paths("PUT")
    assert downloads and not downloads[0].exists()


def test_a_cancel_while_downloading_stops_the_download(
    tmp_path: Path, fake_site: tuple[FakeSite, str]
) -> None:
    site, url = fake_site
    site.answers["POST /api/tracker-helper/requests/req-1/progress"] = [200, 200, 409]
    reached: list[str] = []

    def downloader(
        youtube_id: str, dest: Path, on_progress: Callable[[float | None], None], cookies: Any
    ) -> Path:
        dest.mkdir(parents=True)
        on_progress(0.1)
        reached.append("after progress")
        raise AssertionError("the download should have stopped")

    agent, _ = make_agent(tmp_path, url, downloader=downloader)
    handle(agent)
    assert not reached and not site.json_bodies("/fail")


# -- uploading ------------------------------------------------------------------------------------------


def write_result(directory: Path, chunks: int = 2, chunk_bytes: int = 10) -> Path:
    (directory / "chunks").mkdir(parents=True)
    items = [{"index": i} for i in range(chunks)]
    (directory / "header.json").write_text(json.dumps({"chunks": {"items": items}}))
    for i in range(chunks):
        (directory / "chunks" / f"{i:04d}.json.gz").write_bytes(gzip.compress(b"x" * chunk_bytes))
    return directory


def upload(agent: Agent, result: Path, has_run: bool = False) -> None:
    claim = Claim(CLAIM["id"], CLAIM["claim"], FILM_ID, "abc123DEF45", has_run)
    from film_room_tracker.agent import Reporter

    agent._upload(claim, result, Reporter(agent.site, claim, 0.0))


def test_chunks_are_sent_one_per_request_and_retried(tmp_path: Path, fake_site: tuple[FakeSite, str]) -> None:
    site, url = fake_site
    site.answers["PUT /api/tracker-helper/requests/req-1/upload/up-1/chunks/1"] = [503, 503, 204]
    agent, _ = make_agent(tmp_path, url)
    upload(agent, write_result(tmp_path / "result", chunks=3))
    assert site.paths("PUT") == [
        f"/api/tracker-helper/requests/req-1/upload/up-1/chunks/{i}" for i in (0, 1, 1, 1, 2)
    ]


def test_a_result_the_site_refuses_fails_the_request_with_the_site_reason(
    tmp_path: Path, fake_site: tuple[FakeSite, str]
) -> None:
    site, url = fake_site
    site.answers["POST /api/tracker-helper/requests/req-1/upload/up-1"] = [422]
    agent, _ = make_agent(tmp_path, url)
    with pytest.raises(AgentFailure, match="the site refused the result"):
        upload(agent, write_result(tmp_path / "result"))
    assert site.paths("DELETE") == ["/api/tracker-helper/requests/req-1/upload/up-1"]


def test_a_lost_connection_while_uploading_points_at_the_saved_result(
    tmp_path: Path, fake_site: tuple[FakeSite, str]
) -> None:
    site, url = fake_site
    site.answers["PUT /api/tracker-helper/requests/req-1/upload/up-1/chunks/0"] = [503]
    agent, _ = make_agent(tmp_path, url)
    result = write_result(tmp_path / "result")
    with pytest.raises(AgentFailure) as e:
        upload(agent, result)
    assert str(result) in str(e.value) and "upload that folder" in str(e.value)


@pytest.mark.parametrize("finish", [None, 502])
def test_an_undelivered_track_again_keeps_the_existing_run_and_points_at_the_saved_result(
    tmp_path: Path, fake_site: tuple[FakeSite, str], finish: int | None
) -> None:
    site, url = fake_site
    if finish is None:
        site.answers["PUT /api/tracker-helper/requests/req-1/upload/up-1/chunks/0"] = [503]
    else:
        site.answers["POST /api/tracker-helper/requests/req-1/upload/up-1"] = [finish]
    agent, _ = make_agent(tmp_path, url)
    result = write_result(tmp_path / "result")
    with pytest.raises(AgentFailure) as e:
        upload(agent, result, has_run=True)
    reason = str(e.value)
    assert str(result) in reason and "existing tracking and player names are unchanged" in reason
    assert "upload that folder" not in reason


def test_an_uncertain_finish_does_not_claim_success_or_failure(
    tmp_path: Path, fake_site: tuple[FakeSite, str]
) -> None:
    site, url = fake_site
    site.answers["POST /api/tracker-helper/requests/req-1/upload/up-1"] = [502]
    agent, _ = make_agent(tmp_path, url)
    with pytest.raises(AgentFailure, match="may or may not have been saved"):
        upload(agent, write_result(tmp_path / "result"))


def test_an_oversized_part_is_refused_before_anything_is_sent(
    tmp_path: Path, fake_site: tuple[FakeSite, str]
) -> None:
    site, url = fake_site
    agent, _ = make_agent(tmp_path, url)
    result = write_result(tmp_path / "result")
    (result / "chunks" / "0001.json.gz").write_bytes(b"\x1f\x8b" + b"0" * MAX_PART_BYTES)
    with pytest.raises(AgentFailure, match=r"0001\.json\.gz is .* MB, over"):
        upload(agent, result)
    assert site.calls == []


def test_a_result_missing_a_listed_chunk_is_refused(tmp_path: Path, fake_site: tuple[FakeSite, str]) -> None:
    site, url = fake_site
    agent, _ = make_agent(tmp_path, url)
    result = write_result(tmp_path / "result")
    (result / "chunks" / "0000.json.gz").unlink()
    with pytest.raises(AgentFailure, match=r"missing 0000\.json\.gz"):
        upload(agent, result)
    assert site.calls == []


# -- talking to the site --------------------------------------------------------------------------------


def test_a_claim_says_whether_the_film_already_has_a_run(fake_site: tuple[FakeSite, str]) -> None:
    site, url = fake_site
    site.queue = [CLAIM, {**CLAIM, "hasRun": True}]
    client = SiteClient(url, TOKEN)
    assert client.claim_next() == Claim(CLAIM["id"], CLAIM["claim"], FILM_ID, "abc123DEF45", False)
    assert client.claim_next() == Claim(CLAIM["id"], CLAIM["claim"], FILM_ID, "abc123DEF45", True)


def test_a_claim_says_whether_throws_are_included(fake_site: tuple[FakeSite, str]) -> None:
    site, url = fake_site
    site.queue = [CLAIM, {**CLAIM, "includeThrows": True}]
    client = SiteClient(url, TOKEN)
    assert client.claim_next().include_throws is False  # type: ignore[union-attr]
    assert client.claim_next().include_throws is True  # type: ignore[union-attr]


def test_include_throws_turns_disc_tracking_on_for_that_job_only() -> None:
    base = {"detector.conf": 0.3}
    plain = Claim("r", "c", FILM_ID, "abc123DEF45")
    with_throws = Claim("r", "c", FILM_ID, "abc123DEF45", include_throws=True)
    assert _job_overrides(base, plain) == base
    assert _job_overrides(base, with_throws) == {**base, "disc.enabled": True}
    assert base == {"detector.conf": 0.3}


def test_a_request_with_throws_submits_the_job_with_disc_tracking_on(
    tmp_path: Path, synthetic_video: Path, fake_site: tuple[FakeSite, str]
) -> None:
    site, url = fake_site
    site.queue.append({**CLAIM, "includeThrows": True})
    agent, _ = make_agent(tmp_path, url, video=synthetic_video)
    submitted: list[dict[str, Any]] = []
    real_submit = agent.service.submit

    def spy(source: Path, options: SubmitOptions, job_id: str | None = None) -> Any:
        submitted.append(dict(options.overrides))
        return real_submit(source, options, job_id)

    agent.service.submit = spy  # type: ignore[method-assign]
    agent.service.start()
    try:
        claim = agent.site.claim_next()
        assert claim is not None
        agent.handle(claim)
    finally:
        agent.service.stop()
    assert submitted and submitted[0]["disc.enabled"] is True
    assert site.json_bodies("/fail") == []


def test_explicit_cpu_job_skips_the_gpu_and_removes_the_video(
    tmp_path: Path, synthetic_video: Path, fake_site: tuple[FakeSite, str], monkeypatch: pytest.MonkeyPatch
) -> None:
    from film_room_tracker.detectors import yolox

    site, url = fake_site
    site.queue.append({**CLAIM, "includeThrows": True})
    agent, downloads = make_agent(
        tmp_path, url, video=synthetic_video, gpu=lambda _: pytest.fail("GPU was probed")
    )
    agent.settings = replace(agent.settings, detector="yolox", device="cpu")
    devices = []

    def track(claim: Claim, video: Path, device: str, reporter: Any) -> Path:
        assert video.is_file() and claim.include_throws
        devices.append(device)
        raise AgentFailure("stop after dispatch")

    monkeypatch.setattr(yolox, "checked_weights", lambda _: tmp_path)
    monkeypatch.setattr(agent, "_track", track)
    claim = agent.site.claim_next()
    assert claim is not None
    agent.handle(claim)
    assert devices == ["cpu"]
    assert downloads and not downloads[0].exists()


def test_the_site_client_explains_its_refusals(fake_site: tuple[FakeSite, str]) -> None:
    site, url = fake_site
    assert SiteClient(url, TOKEN).claim_next() is None
    with pytest.raises(SiteError, match="refused the helper token") as e:
        SiteClient(url, "wrong-token").claim_next()
    assert e.value.status == 401
    site.answers["POST /api/tracker-helper/claim"] = [404]
    with pytest.raises(SiteError, match="does not offer the helper"):
        SiteClient(url, TOKEN).claim_next()
    claim = Claim("req-1", CLAIM["claim"], "f", "y")
    site.answers["POST /api/tracker-helper/requests/req-1/progress"] = [409]
    with pytest.raises(RequestLost):
        SiteClient(url, TOKEN).report(claim, "tracking", 0.5)


def test_an_unreachable_site_is_a_site_error() -> None:
    with socket.socket() as s:  # a port nothing listens on
        s.bind(("127.0.0.1", 0))
        port = s.getsockname()[1]
    with pytest.raises(SiteError, match="cannot reach the site"):
        SiteClient(f"http://127.0.0.1:{port}", TOKEN).claim_next()


def test_the_site_address_must_be_https_unless_it_is_this_machine() -> None:
    assert validate_site_url("https://film-room.example.com/") == "https://film-room.example.com"
    assert validate_site_url("http://localhost:3000") == "http://localhost:3000"
    assert validate_site_url(" http://127.0.0.1:3000/x ") == "http://127.0.0.1:3000"
    for bad in ["http://film-room.example.com", "film-room.example.com", "ftp://x.example.com", ""]:
        with pytest.raises(ConfigError):
            validate_site_url(bad)


# -- Fill in this film ----------------------------------------------------------------------------------


def test_a_helper_says_what_it_can_work(fake_site: tuple[FakeSite, str]) -> None:
    site, url = fake_site
    SiteClient(url, TOKEN).claim_next()
    assert site.json_bodies("/claim") == [{"kinds": ["track", "field"]}]


def test_a_cpu_only_helper_asks_for_fill_in_work_alone(fake_site: tuple[FakeSite, str]) -> None:
    site, url = fake_site
    SiteClient(url, TOKEN, kinds=["field"]).claim_next()
    assert site.json_bodies("/claim") == [{"kinds": ["field"]}]
    for bad in [[], ["gpu"], ["field", "throws"]]:
        with pytest.raises(ConfigError):
            SiteClient(url, TOKEN, kinds=bad)


def test_fill_in_this_film_matches_the_other_flights_on_the_cpu(
    tmp_path: Path, fake_site: tuple[FakeSite, str]
) -> None:
    from .test_venue import LENGTH, WIDTH, _write_flight

    site, url = fake_site
    clip = tmp_path / "flight.mp4"
    truths = _write_flight(clip)
    anchor = {
        "id": "a1",
        "t": 0.0,
        "field": "wfdf",
        "size": None,
        "length": LENGTH,
        "width": WIDTH,
        "homography": truths[0].ravel().tolist(),
    }
    job = {"anchors": [anchor], "start": 0.0, "end": 4.0, "sceneCuts": []}
    site.queue.append({**CLAIM, "kind": "field", "field": job})

    def no_gpu(settings: Settings) -> str:
        raise AssertionError("filling in the field never needs the graphics card")

    agent, downloads = make_agent(tmp_path, url, video=clip, gpu=no_gpu)
    claim = agent.site.claim_next()
    assert claim is not None and claim.kind == "field"
    agent.handle(claim)
    [delivered] = site.json_bodies("/field")
    assert delivered["stretches"] == 1 and len(delivered["proposals"]) == 1
    assert delivered["proposals"][0]["field"] == "wfdf"
    stages = [b["stage"] for b in site.json_bodies("/progress")]
    assert stages[0] == "downloading" and "tracking" in stages
    assert not any(d.exists() for d in downloads)  # the download is deleted


def test_fill_in_with_no_usable_anchor_fails_with_the_reason(
    tmp_path: Path, synthetic_video: Path, fake_site: tuple[FakeSite, str]
) -> None:
    site, url = fake_site
    empty = {"anchors": [], "start": 0, "end": 4, "sceneCuts": []}
    site.queue.append({**CLAIM, "kind": "field", "field": empty})
    agent, _ = make_agent(tmp_path, url, video=synthetic_video)
    agent.run(once=True)
    [failed] = site.json_bodies("/fail")
    assert "no accepted anchors" in failed["reason"]


def test_a_fill_in_only_helper_skips_the_graphics_card_check(
    tmp_path: Path, fake_site: tuple[FakeSite, str]
) -> None:
    site, url = fake_site
    checks: list[str] = []
    stop = threading.Event()

    def no_gpu(settings: Settings) -> str:
        checks.append("checked")
        raise AgentFailure("no graphics card")

    settings = Settings(
        data_dir=tmp_path / "data", detector="fake", ollama_base_url="http://127.0.0.1:9", device="cpu"
    )
    agent = Agent(
        settings,
        SiteClient(url, TOKEN, kinds=["field"]),
        service=TrackerService(settings, poll_sec=0.05),
        gpu_check=no_gpu,
        sleep=lambda _s: stop.set(),  # one ask for work, then stop
    )
    agent.run(stop=stop)
    assert checks == []
    assert site.json_bodies("/claim") == [{"kinds": ["field"]}]
