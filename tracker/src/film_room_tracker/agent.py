"""The tracking helper: `tracker agent --site URL`.

It runs on the coach's PC and works the "Track this film" requests of the Film Room site:

    ask the site for a request  ->  check the selected detector  ->  download the film from YouTube
    ->  track it locally  ->  upload the result  ->  delete the download

Everything goes outward: the helper polls the site over HTTPS (no port is opened on this machine) and
authenticates with its own token (`TRACKER_HELPER_TOKEN`), which opens only the site's helper routes.
The tracked file is the film's own YouTube copy, so the result's sync offset is 0 and the boxes line up with
the embed.

Rules this module keeps:
  - Only --cpu selects the lightweight detector. GPU helpers still require a working graphics card.
  - The site decides when to stop: every call about a request can answer 409 (cancelled, or taken over by
    another helper), and the helper then stops, cancels its job and deletes its files without reporting.
  - Uploading follows the browser upload: header.json, then one chunk per request (the site's request body
    limit is 4.5 MB), then a finish that checks the whole result. The film's tracking is replaced only then.
"""

from __future__ import annotations

import contextlib
import json
import logging
import re
import shutil
import subprocess
import sys
import threading
import time
import urllib.error
import urllib.request
from collections.abc import Callable, Sequence
from dataclasses import dataclass
from pathlib import Path
from typing import Any
from urllib.parse import quote, urlparse

from film_room_tracker.config import ConfigError, Settings
from film_room_tracker.jobs.models import Job, JobStatus
from film_room_tracker.service import SubmitOptions, TrackerService

log = logging.getLogger(__name__)

#: One request to the site carries at most this much (Vercel refuses function bodies over 4.5 MB).
MAX_PART_BYTES = 4 * 1024 * 1024
#: Devices that are a graphics card. `cpu` (and the fake test detector) never count.
GPU_KINDS = ("rocm", "cuda", "tensorrt", "directml", "openvino-gpu")
#: Longest failure reason the site keeps.
MAX_REASON = 500
CLAIM_HEADER = "X-Helper-Claim"
#: What this helper can work: tracking a film, and proposing field anchors for it (`venue.py`).
KINDS = ("track", "field")
JS_RUNTIMES = ("deno", "node", "bun", "qjs")


class RequestLost(Exception):
    """The site no longer wants this request worked on: cancelled, failed, or taken over (HTTP 409)."""


class SiteError(RuntimeError):
    """The site could not be reached or refused a call. `status` is the HTTP status, None when unreachable."""

    def __init__(self, message: str, status: int | None = None) -> None:
        super().__init__(message)
        self.status = status


class AgentFailure(Exception):
    """A request that cannot be done, with the reason the coach will read on the review screen."""


def clip_reason(reason: str) -> str:
    reason = re.sub(r"\s+", " ", reason).strip()
    return reason if len(reason) <= MAX_REASON else reason[: MAX_REASON - 3] + "..."


def _saved_result(result_dir: Path, has_run: bool) -> str:
    """Where an undelivered result is, and what the coach can do with it."""
    if has_run:
        return (
            f"The film's existing tracking and player names are unchanged. The new tracking finished and is "
            f"saved in {result_dir} on the helper's PC, so nothing is lost."
        )
    return f"The tracking finished and is saved in {result_dir}: upload that folder on the review screen."


# -- the site -----------------------------------------------------------------------------------------


@dataclass(frozen=True)
class Claim:
    """A request the site handed to this helper."""

    id: str
    claim: str
    film_id: str
    youtube_id: str
    has_run: bool = False
    include_throws: bool = False
    #: "track" (Track this film) or "field" (Fill in this film).
    kind: str = "track"
    #: For "field": the coach's anchors and the film's shots, in YouTube time (`FieldJob` in the app).
    field: dict[str, Any] | None = None


class SiteClient:
    """The site's helper routes (`/api/tracker-helper/...`) over HTTP, with the helper token."""

    def __init__(
        self,
        base_url: str,
        token: str,
        sleep: Callable[[float], None] = time.sleep,
        kinds: Sequence[str] = KINDS,
    ) -> None:
        unknown = [k for k in kinds if k not in KINDS]
        if unknown or not kinds:
            got = ", ".join(kinds) or "none"
            raise ConfigError(f"job kinds must be some of {', '.join(KINDS)}; got {got}")
        self.base_url = base_url.rstrip("/")
        self.token = token
        self.kinds = list(dict.fromkeys(kinds))
        self._sleep = sleep

    def _call(
        self,
        method: str,
        path: str,
        *,
        body: Any = None,
        data: bytes | None = None,
        content_type: str | None = None,
        claim: Claim | None = None,
        timeout: float = 60.0,
        attempts: int = 1,
    ) -> Any:
        headers = {"Authorization": f"Bearer {self.token}"}
        payload = data
        if body is not None:
            payload = json.dumps(body).encode()
            content_type = "application/json"
        if content_type:
            headers["Content-Type"] = content_type
        if claim:
            headers[CLAIM_HEADER] = claim.claim
        for attempt in range(1, attempts + 1):
            req = urllib.request.Request(self.base_url + path, data=payload, method=method, headers=headers)
            try:
                with urllib.request.urlopen(req, timeout=timeout) as resp:
                    content = resp.read()
                return json.loads(content) if content else None
            except urllib.error.HTTPError as e:
                detail = _error_detail(e)
                if e.code == 409:
                    raise RequestLost(detail) from None
                if (e.code >= 500 or e.code == 429) and attempt < attempts:
                    self._pause(attempt, f"{method} {path}: HTTP {e.code}")
                    continue
                raise SiteError(_explain(e.code, method, path, detail), e.code) from None
            except (urllib.error.URLError, TimeoutError, ConnectionError, OSError) as e:
                reason = e.reason if isinstance(e, urllib.error.URLError) else e
                if attempt < attempts:
                    self._pause(attempt, f"{method} {path}: {reason}")
                    continue
                raise SiteError(f"cannot reach the site at {self.base_url}: {reason}") from None
        raise AssertionError("unreachable")

    def _pause(self, attempt: int, why: str) -> None:
        wait = min(2.0**attempt, 30.0)
        log.warning("%s; trying again in %.0fs", why, wait)
        self._sleep(wait)

    def claim_next(self) -> Claim | None:
        """Ask for work (this also shows the coach the helper is running)."""
        body = {"kinds": self.kinds}
        request = (self._call("POST", "/api/tracker-helper/claim", body=body) or {}).get("request")
        if not request:
            return None
        return Claim(
            request["id"],
            request["claim"],
            request["filmId"],
            request["youtubeId"],
            bool(request["hasRun"]),
            bool(request.get("includeThrows", False)),
            str(request.get("kind", "track")),
            request.get("field"),
        )

    def deliver_field(self, claim: Claim, result: dict[str, Any]) -> None:
        """Fill in this film's proposals, in YouTube time."""
        body = {"stretches": result["stretches"], "proposals": result["proposals"]}
        self._call(
            "POST", f"/api/tracker-helper/requests/{claim.id}/field", claim=claim, body=body, attempts=3
        )

    def report(self, claim: Claim, stage: str, progress: float | None, message: str | None = None) -> None:
        self._call(
            "POST",
            f"/api/tracker-helper/requests/{claim.id}/progress",
            claim=claim,
            body={"stage": stage, "progress": progress, "message": message},
        )

    def fail(self, claim: Claim, reason: str) -> None:
        self._call(
            "POST",
            f"/api/tracker-helper/requests/{claim.id}/fail",
            claim=claim,
            body={"reason": clip_reason(reason)},
            attempts=3,
        )

    def start_upload(self, claim: Claim, header: bytes) -> str:
        res = self._call(
            "POST",
            f"/api/tracker-helper/requests/{claim.id}/upload",
            claim=claim,
            data=header,
            content_type="application/json",
            attempts=3,
        )
        return res["uploadId"]

    def put_chunk(self, claim: Claim, upload_id: str, index: int, data: bytes) -> None:
        self._call(
            "PUT",
            f"/api/tracker-helper/requests/{claim.id}/upload/{quote(upload_id)}/chunks/{index}",
            claim=claim,
            data=data,
            content_type="application/gzip",
            attempts=5,
        )

    def finish_upload(self, claim: Claim, upload_id: str) -> None:
        # The site checks every chunk of the game before it answers.
        self._call(
            "POST",
            f"/api/tracker-helper/requests/{claim.id}/upload/{quote(upload_id)}",
            claim=claim,
            timeout=330.0,
        )

    def discard_upload(self, claim: Claim, upload_id: str) -> None:
        path = f"/api/tracker-helper/requests/{claim.id}/upload/{quote(upload_id)}"
        self._call("DELETE", path, claim=claim)


def _error_detail(e: urllib.error.HTTPError) -> str:
    raw = e.read().decode(errors="replace")
    try:
        return str(json.loads(raw).get("error", raw))
    except (ValueError, AttributeError):
        return raw[:300]


def _explain(status: int, method: str, path: str, detail: str) -> str:
    if status == 401:
        return "the site refused the helper token: TRACKER_HELPER_TOKEN here must equal the one on the site"
    if status == 404 and path == "/api/tracker-helper/claim":
        return (
            "the site does not offer the helper: it needs TRACKING_ENABLED=true and a TRACKER_HELPER_TOKEN "
            "of 32 or more characters, and this address must be the site's own"
        )
    return f"{method} {path}: HTTP {status}: {detail}"


class Reporter:
    """Sends a request's progress to the site, at most every `interval` seconds, and raises RequestLost.

    A passing network error costs one heartbeat and is only logged; the site notices a helper that has gone
    quiet for ten minutes.
    """

    def __init__(
        self, site: SiteClient, claim: Claim, interval: float, clock: Callable[[], float] = time.monotonic
    ) -> None:
        self.site, self.claim, self.interval, self._clock = site, claim, interval, clock
        self._last = float("-inf")
        self._stage: str | None = None

    def send(
        self, stage: str, progress: float | None, message: str | None = None, force: bool = False
    ) -> None:
        now = self._clock()
        if not force and stage == self._stage and now - self._last < self.interval:
            return
        self._last, self._stage = now, stage
        try:
            self.site.report(self.claim, stage, progress, message)
        except SiteError as e:
            log.warning("could not report progress: %s", e)


# -- the graphics card ----------------------------------------------------------------------------------


def check_gpu(
    settings: Settings,
    run: Callable[..., subprocess.CompletedProcess[str]] = subprocess.run,
    timeout_sec: float = 600.0,
) -> str:
    """The kind of graphics card the detector runs on ("rocm", "cuda" or "directml"), or AgentFailure.

    The check runs in its own process (as `tracker doctor`) so this one never holds VRAM. A CPU, however it
    came about (TRACKER_DEVICE=cpu, or `auto` finding nothing else), is a failure, never a slower run.
    """
    if settings.device == "cpu":
        raise AgentFailure("TRACKER_DEVICE=cpu on the helper's PC: the helper only tracks on a graphics card")
    cmd = [sys.executable, "-m", "film_room_tracker.cli", "doctor", "--json", "--device", settings.device]
    try:
        proc = run(cmd, capture_output=True, text=True, timeout=timeout_sec, check=False)
    except subprocess.TimeoutExpired:
        raise AgentFailure("the graphics card check did not finish in time") from None
    lines = proc.stdout.strip().splitlines()
    try:
        report = json.loads(lines[-1]) if lines else {}
    except ValueError:
        report = {}
    if not report:
        raise AgentFailure(
            "the graphics card check printed nothing: " + clip_reason(proc.stderr or "no output")[-300:]
        )
    if not report.get("ok"):
        raise AgentFailure(f"the graphics card check failed: {report.get('error')}")
    choice = report.get("choice") or {}
    kind = choice.get("kind")
    if kind not in GPU_KINDS:
        raise AgentFailure(
            f"the device check found {choice.get('label') or kind}, not a graphics card: refusing to track "
            "on the CPU. Check the GPU driver and the tracker's GPU setup (`tracker doctor`)"
        )
    log.info("graphics card: %s", choice.get("label"))
    return kind


# -- YouTube --------------------------------------------------------------------------------------------


def _clean_yt_dlp_message(message: str) -> str:
    message = re.sub(r"\x1b\[[0-9;]*m", "", message)
    return re.sub(r"^ERROR:\s*(\[[^\]]+\]\s*[\w-]+:\s*)?", "", message.strip())


def download_video(
    youtube_id: str,
    dest: Path,
    on_progress: Callable[[float | None], None],
    cookies_file: Path | None = None,
) -> Path:
    """Download the film's best video up to 1080p into `dest`, and return the file.

    Video only: the tracker needs no sound, and skipping the audio stream means no ffmpeg merge. Among the
    1080p (or highest lower) streams, H.264 is preferred, for fast and sure decoding. `on_progress` gets the
    fraction done and may raise to stop the download (the site cancelled the request).
    """
    import yt_dlp
    from yt_dlp.utils import DownloadCancelled, DownloadError

    dest.mkdir(parents=True, exist_ok=True)
    stopped: list[BaseException] = []

    def hook(d: dict[str, Any]) -> None:
        if d.get("status") != "downloading":
            return
        total = d.get("total_bytes") or d.get("total_bytes_estimate")
        done = d.get("downloaded_bytes")
        try:
            on_progress(min(1.0, done / total) if total and done else None)
        except BaseException as e:  # RequestLost, KeyboardInterrupt: end the download, then re-raise it
            stopped.append(e)
            raise DownloadCancelled(str(e)) from None

    options: dict[str, Any] = {
        "format": "bv*[height<=1080]/b[height<=1080]",
        "format_sort": ["res:1080", "vcodec:h264", "fps", "br"],
        "outtmpl": str(dest / "youtube-%(id)s.%(ext)s"),
        "noplaylist": True,
        "quiet": True,
        "no_warnings": True,
        "noprogress": True,
        "progress_hooks": [hook],
        # YouTube needs a JavaScript runtime for its player code; use whichever one is installed.
        "js_runtimes": {"deno": {}, "node": {}, "bun": {}, "quickjs": {}},
        "retries": 5,
        "fragment_retries": 5,
        "socket_timeout": 60,
    }
    if cookies_file:
        options["cookiefile"] = str(cookies_file)
    try:
        with yt_dlp.YoutubeDL(options) as ydl:
            info = ydl.extract_info(f"https://www.youtube.com/watch?v={quote(youtube_id)}", download=True)
    except (DownloadCancelled, DownloadError) as e:
        if stopped:
            raise stopped[0] from None
        why = _clean_yt_dlp_message(str(e))
        raise AgentFailure(f"could not download the film from YouTube: {why}") from None
    paths = [Path(d["filepath"]) for d in info.get("requested_downloads") or [] if d.get("filepath")]
    found = [p for p in paths if p.is_file()] or sorted(dest.glob(f"youtube-{youtube_id}.*"))
    found = [p for p in found if p.suffix not in (".part", ".ytdl")]
    if not found:
        raise AgentFailure("YouTube gave no video file to download")
    return found[0]


# -- the agent ------------------------------------------------------------------------------------------


class Agent:
    """Claims requests from the site and works them, one at a time."""

    def __init__(
        self,
        settings: Settings,
        site: SiteClient,
        *,
        poll_sec: float = 20.0,
        report_sec: float = 8.0,
        cookies_file: Path | None = None,
        profile_overrides: dict[str, Any] | None = None,
        service: TrackerService | None = None,
        downloader: Callable[..., Path] = download_video,
        gpu_check: Callable[[Settings], str] = check_gpu,
        sleep: Callable[[float], None] = time.sleep,
    ) -> None:
        self.settings = settings
        self.site = site
        self.poll_sec = poll_sec
        self.report_sec = report_sec
        self.cookies_file = cookies_file
        self.profile_overrides = profile_overrides or {}
        self.service = service or TrackerService(settings)
        self._download = downloader
        self._check_gpu = gpu_check
        self._sleep = sleep

    @property
    def downloads_dir(self) -> Path:
        return self.settings.data_dir / "downloads"

    # -- one request ----------------------------------------------------------------------------------

    def handle(self, claim: Claim) -> None:
        """Work one request to the end, and say how it went. Never raises for a request-level problem."""
        log.info(
            "request %s: film %s on YouTube as %s (%s)", claim.id, claim.film_id, claim.youtube_id, claim.kind
        )
        work = self.downloads_dir / claim.id
        reporter = Reporter(self.site, claim, self.report_sec)
        try:
            if claim.kind == "field":
                self._fill(claim, work, reporter)
                return
            if claim.kind != "track":
                raise AgentFailure(f"this helper does not know {claim.kind!r} requests: update it")
            if self.settings.detector == "yolox":
                from film_room_tracker.detectors.yolox import checked_weights

                reporter.send("downloading", None, "checking the CPU detector", force=True)
                checked_weights(self.settings.models_dir)
                device = "cpu"
            else:
                reporter.send("downloading", None, "checking the graphics card", force=True)
                device = self._check_gpu(self.settings)
            reporter.send("downloading", 0.0, force=True)
            video = self._download(
                claim.youtube_id,
                work,
                lambda fraction: reporter.send("downloading", fraction),
                self.cookies_file,
            )
            log.info("request %s: downloaded %s (%.0f MB)", claim.id, video.name, video.stat().st_size / 1e6)
            reporter.send("tracking", 0.0, force=True)
            result_dir = self._track(claim, video, device, reporter)
            shutil.rmtree(work, ignore_errors=True)
            self._upload(claim, result_dir, reporter)
            log.info("request %s: delivered", claim.id)
        except RequestLost as e:
            log.info("request %s: stopped (%s)", claim.id, e)
        except AgentFailure as e:
            self._give_up(claim, str(e))
        except KeyboardInterrupt:
            self._give_up(claim, "the tracking helper was stopped before it finished")
            raise
        except Exception as e:
            log.exception("request %s: unexpected error", claim.id)
            self._give_up(claim, f"the helper hit an unexpected error: {type(e).__name__}: {e}")
        finally:
            # The video is only needed while tracking; no path out of here leaves it behind.
            shutil.rmtree(work, ignore_errors=True)

    def _fill(self, claim: Claim, work: Path, reporter: Reporter) -> None:
        """Fill in this film: match every stretch of flight to the coach's anchors (CPU; no GPU needed)."""
        from film_room_tracker import venue

        job = claim.field or {}
        anchors = job.get("anchors") or []
        if not anchors:
            raise AgentFailure("the film has no accepted anchors to match the rest of it to")
        reporter.send("downloading", 0.0, force=True)
        video = self._download(
            claim.youtube_id,
            work,
            lambda fraction: reporter.send("downloading", fraction),
            self.cookies_file,
        )
        reporter.send("tracking", 0.0, "reading your anchors' frames", force=True)
        venues = venue.venues_from_anchors(video, anchors)
        if not venues:
            raise AgentFailure("none of the anchors' frames had enough detail on the field to match to")
        reporter.send("tracking", 0.0, f"matching flights to {len(venues)} anchor(s)", force=True)
        result = venue.match_span(
            video,
            venues,
            float(job.get("start", 0.0)),
            float(job.get("end", 0.0)),
            [float(c) for c in job.get("sceneCuts", [])],
            on_progress=lambda done, total: reporter.send("tracking", done / max(1, total)),
        )
        reporter.send("uploading", None, force=True)
        self.site.deliver_field(claim, result)
        log.info(
            "request %s: %d of %d stretches matched", claim.id, len(result["proposals"]), result["stretches"]
        )

    def _give_up(self, claim: Claim, reason: str) -> None:
        log.error("request %s: failed: %s", claim.id, reason)
        try:
            self.site.fail(claim, reason)
        except RequestLost:
            pass  # the coach already cancelled it, or it was delivered after all
        except SiteError as e:
            log.error("request %s: could not tell the site: %s", claim.id, e)

    def _track(self, claim: Claim, video: Path, device: str, reporter: Reporter) -> Path:
        # The device is named, so the job fails rather than run on another one. The sync offset is 0:
        # the tracked file is the YouTube copy itself.
        job = self.service.submit(
            video,
            SubmitOptions(
                film_id=claim.film_id,
                youtube_id=claim.youtube_id,
                youtube_offset_sec=0.0,
                device=device,
                overrides=_job_overrides(self.profile_overrides, claim),
            ),
        )
        try:
            while True:
                job = self.service.store.get(job.id)
                if job.status.finished:
                    break
                waiting = job.status == JobStatus.WAITING_FOR_GPU
                reporter.send("tracking", _fraction(job), job.message if waiting else None)
                self._sleep(2.0)
        except BaseException:
            self._stop_job(job.id)
            raise
        if job.status == JobStatus.SUCCEEDED:
            return self.service.result_dir(job.id)
        if job.status == JobStatus.CANCELLED:
            raise AgentFailure("tracking was cancelled on the helper's PC")
        raise AgentFailure(f"tracking failed: {job.error or 'no reason given'}")

    def _stop_job(self, job_id: str) -> None:
        """Cancel the tracking job and wait (briefly) for its worker to end, so the GPU is free."""
        try:
            self.service.cancel(job_id)
            deadline = time.monotonic() + 60
            while time.monotonic() < deadline and not self.service.store.get(job_id).status.finished:
                self._sleep(0.5)
        except Exception:
            log.exception("could not cancel job %s", job_id)

    def _upload(self, claim: Claim, result_dir: Path, reporter: Reporter) -> None:
        """Deliver the result like the browser upload does: header.json, each chunk, then the finish."""
        try:
            header_path = result_dir / "header.json"
            header = header_path.read_bytes()
            indexes = [int(i["index"]) for i in json.loads(header)["chunks"]["items"]]
        except (OSError, ValueError, KeyError, TypeError) as e:
            raise AgentFailure(f"the tracking result is unreadable: {e}") from None
        files = [(i, result_dir / "chunks" / f"{i:04d}.json.gz") for i in indexes]
        for name, path in [("header.json", header_path), *[(p.name, p) for _, p in files]]:
            if not path.is_file():
                raise AgentFailure(f"the tracking result is missing {name}")
            if path.stat().st_size > MAX_PART_BYTES:
                raise AgentFailure(
                    f"{name} is {path.stat().st_size / 1e6:.1f} MB, over the {MAX_PART_BYTES / 1e6:.1f} MB "
                    f"one upload request can carry (the result is in {result_dir})"
                )
        saved = _saved_result(result_dir, claim.has_run)
        upload_id: str | None = None
        delivered = uncertain = False
        try:
            try:
                upload_id = self.site.start_upload(claim, header)
                for n, (index, path) in enumerate(files, 1):
                    self.site.put_chunk(claim, upload_id, index, path.read_bytes())
                    reporter.send("uploading", n / len(files))
                try:
                    self.site.finish_upload(claim, upload_id)
                    delivered = True
                except SiteError as e:
                    if e.status is not None and e.status < 500:
                        raise
                    # The answer was lost or the site fell over: the run may or may not have been saved.
                    # If it was, the site refuses the failure report that follows (409) and shows Ready.
                    uncertain = True
                    raise AgentFailure(
                        f"lost the connection while finishing the upload ({e}), so the result may or may "
                        f"not have been saved. {saved}"
                    ) from None
            except SiteError as e:
                if e.status is not None and 400 <= e.status < 500 and e.status != 429:
                    raise AgentFailure(f"the site refused the result: {e}") from None
                raise AgentFailure(f"could not upload the result: {e}. {saved}") from None
        finally:
            # A delivery that did not complete is discarded, except one whose outcome is unknown.
            if upload_id is not None and not delivered and not uncertain:
                with contextlib.suppress(SiteError, RequestLost):
                    self.site.discard_upload(claim, upload_id)

    # -- the loop -------------------------------------------------------------------------------------

    def run(self, stop: threading.Event | None = None, once: bool = False) -> None:
        """Work requests until stopped (or, with `once`, until one has been worked)."""
        stop = stop or threading.Event()
        if not any(shutil.which(r) for r in JS_RUNTIMES):
            log.warning(
                "no JavaScript runtime (deno, node, bun or quickjs) found: YouTube downloads may fail or "
                "miss 1080p. Install one, for example `winget install DenoLand.Deno`"
            )
        self.service.start()
        try:
            if "track" in self.site.kinds:
                if self.settings.detector == "yolox":
                    from film_room_tracker.devices import open_detector

                    opened = open_detector("cpu", "yolox", "tiny", "fp32", self.settings.models_dir)
                    log.info("%s", opened.log_line())
                    opened.detector.close()
                else:
                    self._announce_gpu()
            log.info(
                "helper ready for %s requests; waiting for them from %s",
                " and ".join(self.site.kinds),
                self.site.base_url,
            )
            failures = 0
            last_problem = ""
            while not stop.is_set():
                try:
                    claim = self.site.claim_next()
                    if last_problem:
                        log.info("the site answers again")
                        last_problem = ""
                    failures = 0
                except SiteError as e:
                    if str(e) != last_problem:
                        log.warning("%s", e)
                        last_problem = str(e)
                    failures += 1
                    self._sleep(min(self.poll_sec * 2 ** min(failures, 4), 300.0))
                    continue
                if claim is None:
                    self._sleep(self.poll_sec)
                    continue
                self.handle(claim)
                if once:
                    return
        finally:
            self.service.stop()

    def _announce_gpu(self) -> None:
        """Say at startup whether the graphics card works, so a problem shows before the first request."""
        try:
            self._check_gpu(self.settings)
        except AgentFailure as e:
            log.warning("%s. Requests will fail with this reason until it is fixed.", e)


# Roughly two overlapping tiles at 1080p, four observations per second.
# Motion and camera processing still see the intervening frames.
CPU_PROFILE = {
    "tiling.target_player_px": 16,
    "tiling.min_scale": 0.1,
    "tiling.overlap": 0.15,
    "tracker.process_fps": 15,
    "tracker.detect_every": 4,
    "tracker.track_activation_threshold": 0.3,
    "tracker.high_conf_det_threshold": 0.3,
    "disc.fps": 15,
    "disc.min_points": 4,
    "disc.owner_max_dist_box_h": 1.25,
    "disc.moving_min_area_px": 12,
    "disc.max_concurrent_flights": 1,
}


def _job_overrides(base: dict[str, Any], claim: Claim) -> dict[str, Any]:
    """A request's profile overrides: "Include throws" turns disc tracking on (release search stays on)."""
    return {**base, "disc.enabled": True} if claim.include_throws else dict(base)


def _fraction(job: Job) -> float | None:
    done, total = job.progress.get("frames_done"), job.progress.get("frames_total")
    if done is None or not total:
        return None
    return max(0.0, min(1.0, done / total))


def validate_site_url(raw: str) -> str:
    """The site's address: https unless it is this machine, so the token never travels in the clear."""
    url = urlparse(raw.strip())
    if url.scheme not in ("http", "https") or not url.hostname:
        raise ConfigError(f"--site expects the site's address, https://..., got {raw!r}")
    local = url.hostname in ("localhost", "127.0.0.1", "::1")
    if url.scheme == "http" and not local:
        raise ConfigError("--site must be an https:// address: the helper token must not cross plain http")
    return f"{url.scheme}://{url.netloc}"
