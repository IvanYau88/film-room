"""HTTP job API (FastAPI). Every route needs `Authorization: Bearer $TRACKER_API_TOKEN`.

POST   /v1/jobs                       submit a file on this machine (JSON; path inside TRACKER_MEDIA_ROOTS)
POST   /v1/jobs/upload?filename=...   submit by streaming the video in the request body
GET    /v1/jobs                       recent jobs
GET    /v1/jobs/{id}                  poll: status, progress, device, cost, error
DELETE /v1/jobs/{id}                  cancel
GET    /v1/jobs/{id}/result           result.json.gz (409 until the job succeeded)
GET    /v1/jobs/{id}/result/header    header.json (everything but frames, plus the chunk list)
GET    /v1/jobs/{id}/result/chunks/{n} chunks/NNNN.json.gz
GET    /v1/jobs/{id}/log              the job process log (plain text, last lines)
GET    /v1/costs                      the per-job cost and duration log
POST   /v1/gpu/lease                  take the GPU before calling Ollama (tracking pauses)
DELETE /v1/gpu/lease/{lease_id}       give it back
GET    /v1/health                     version, device, GPU state, Ollama state
"""

from __future__ import annotations

import hmac
import re
import shutil
import threading
from contextlib import asynccontextmanager
from pathlib import Path
from typing import Annotated, Any

from fastapi import Depends, FastAPI, Header, HTTPException, Query, Request
from fastapi.responses import FileResponse, JSONResponse, PlainTextResponse
from pydantic import BaseModel, ConfigDict, Field, ValidationError

from film_room_tracker import __version__
from film_room_tracker.config import ConfigError
from film_room_tracker.gpu import MAX_LEASE_SEC, LeaseHeld
from film_room_tracker.jobs.backend import LOG_FILE
from film_room_tracker.jobs.models import JobStatus, new_job_id
from film_room_tracker.jobs.store import JobNotFound
from film_room_tracker.pipeline import SourceOptions
from film_room_tracker.service import SubmitOptions, TrackerService

_SAFE_NAME = re.compile(r"[^A-Za-z0-9._ -]+")
_UPLOAD_CHUNK = 8 << 20


class JobOptions(SourceOptions):
    profile: str | None = None
    overrides: dict[str, Any] = Field(default_factory=dict)
    detector: str | None = None
    variant: str | None = None
    device: str | None = None
    precision: str | None = None

    def to_submit(self) -> SubmitOptions:
        return SubmitOptions(**self.model_dump(include=set(JobOptions.model_fields)))


class PathSubmit(JobOptions):
    source_path: str


class LeaseRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")

    holder: str = Field(min_length=1, max_length=64)
    ttl_sec: float = Field(default=60.0, gt=0, le=MAX_LEASE_SEC)
    wait_sec: float = Field(default=10.0, ge=0, le=60)


def create_app(service: TrackerService, run_doctor: bool = True) -> FastAPI:
    token = service.settings.api_token
    if not token:
        raise ConfigError("TRACKER_API_TOKEN is not set; the job API refuses to start without it")

    @asynccontextmanager
    async def lifespan(_app: FastAPI):  # type: ignore[no-untyped-def]
        service.start()
        if run_doctor:
            threading.Thread(target=_doctor, name="doctor", daemon=True).start()
        yield
        service.stop()

    def _doctor() -> None:
        import logging

        report = service.run_doctor()
        logger = logging.getLogger("film_room_tracker.doctor")
        if report.get("ok"):
            logger.info("%s", report.get("log_line"))
        else:
            logger.error("device check failed: %s", report.get("error"))

    app = FastAPI(title="Film Room tracker", version=__version__, lifespan=lifespan)

    def require_token(authorization: Annotated[str | None, Header()] = None) -> None:
        scheme, _, value = (authorization or "").partition(" ")
        if scheme.lower() != "bearer" or not hmac.compare_digest(value.encode(), token.encode()):
            raise HTTPException(status_code=401, detail="missing or wrong bearer token")

    auth = [Depends(require_token)]

    def get_job_or_404(job_id: str) -> Any:
        try:
            return service.store.get(job_id)
        except JobNotFound:
            raise HTTPException(status_code=404, detail=f"no job {job_id}") from None

    def result_file(job_id: str, *parts: str) -> Path:
        job = get_job_or_404(job_id)
        if job.status != JobStatus.SUCCEEDED:
            raise HTTPException(
                status_code=409, detail=f"job {job_id} is {job.status}; results exist once it succeeded"
            )
        path = service.result_dir(job_id).joinpath(*parts)
        if not path.is_file():
            raise HTTPException(status_code=404, detail="result file not found (expired or removed)")
        return path

    @app.exception_handler(ConfigError)
    async def _config_error(_request: Request, exc: ConfigError) -> JSONResponse:
        return JSONResponse(status_code=400, content={"detail": str(exc)})

    @app.post("/v1/jobs", status_code=202, dependencies=auth)
    def submit_path(body: PathSubmit) -> dict[str, Any]:
        source = service.settings.check_media_path(Path(body.source_path))
        try:
            job = service.submit(source, body.to_submit())
        except ValueError as e:
            raise HTTPException(status_code=400, detail=str(e)) from e
        return job.public()

    @app.post("/v1/jobs/upload", status_code=202, dependencies=auth)
    async def submit_upload(
        request: Request,
        filename: Annotated[str, Query(min_length=1, max_length=200)],
        options: Annotated[str | None, Query(description="JobOptions as JSON")] = None,
    ) -> dict[str, Any]:
        try:
            opts = JobOptions.model_validate_json(options) if options else JobOptions()
        except ValidationError as e:
            raise HTTPException(
                status_code=422, detail=e.errors(include_url=False, include_context=False)
            ) from e
        safe = _SAFE_NAME.sub("_", Path(filename).name).strip() or "upload.mp4"
        job_id = new_job_id()
        dest_dir = service.upload_dir(job_id)
        dest_dir.mkdir(parents=True, exist_ok=True)
        dest = dest_dir / safe
        limit = int(service.settings.max_upload_gb * (1 << 30))
        written = 0
        try:
            with dest.open("wb") as f:
                buffer = bytearray()
                async for part in request.stream():
                    written += len(part)
                    if written > limit:
                        raise HTTPException(
                            status_code=413, detail=f"upload is over {service.settings.max_upload_gb} GB"
                        )
                    buffer += part
                    if len(buffer) >= _UPLOAD_CHUNK:
                        f.write(buffer)
                        buffer.clear()
                f.write(buffer)
            if written == 0:
                raise HTTPException(status_code=400, detail="empty upload")
            job = service.submit(dest, opts.to_submit(), uploaded=True, job_id=job_id)
        except ValueError as e:
            shutil.rmtree(service.runner.job_dir(job_id), ignore_errors=True)
            raise HTTPException(status_code=400, detail=str(e)) from e
        except BaseException:
            shutil.rmtree(service.runner.job_dir(job_id), ignore_errors=True)
            raise
        return job.public()

    @app.get("/v1/jobs", dependencies=auth)
    def list_jobs(limit: Annotated[int, Query(ge=1, le=500)] = 50) -> dict[str, Any]:
        return {"jobs": [j.public() for j in service.store.list(limit=limit)]}

    @app.get("/v1/jobs/{job_id}", dependencies=auth)
    def get_job(job_id: str) -> dict[str, Any]:
        public: dict[str, Any] = get_job_or_404(job_id).public()
        return public

    @app.delete("/v1/jobs/{job_id}", dependencies=auth)
    def cancel_job(job_id: str) -> dict[str, Any]:
        get_job_or_404(job_id)
        return service.cancel(job_id).public()

    @app.get("/v1/jobs/{job_id}/result", dependencies=auth)
    def get_result(job_id: str) -> FileResponse:
        path = result_file(job_id, "result.json.gz")
        return FileResponse(path, media_type="application/gzip", filename=f"{job_id}.json.gz")

    @app.get("/v1/jobs/{job_id}/result/header", dependencies=auth)
    def get_header(job_id: str) -> FileResponse:
        return FileResponse(result_file(job_id, "header.json"), media_type="application/json")

    @app.get("/v1/jobs/{job_id}/result/chunks/{index}", dependencies=auth)
    def get_chunk(job_id: str, index: int) -> FileResponse:
        if index < 0:
            raise HTTPException(status_code=404, detail="no such chunk")
        path = result_file(job_id, "chunks", f"{index:04d}.json.gz")
        return FileResponse(path, media_type="application/gzip")

    @app.get("/v1/jobs/{job_id}/log", dependencies=auth)
    def get_log(job_id: str, lines: Annotated[int, Query(ge=1, le=5000)] = 200) -> PlainTextResponse:
        get_job_or_404(job_id)
        path = service.settings.jobs_dir / job_id / LOG_FILE
        text = path.read_text(encoding="utf-8", errors="replace") if path.is_file() else ""
        return PlainTextResponse("\n".join(text.splitlines()[-lines:]) + "\n")

    @app.get("/v1/costs", dependencies=auth)
    def get_costs() -> dict[str, Any]:
        return {"entries": service.runner.cost_log.read()}

    @app.post("/v1/gpu/lease", dependencies=auth)
    def take_lease(body: LeaseRequest) -> dict[str, Any]:
        try:
            lease, ready, job_id = service.acquire_lease(body.holder, body.ttl_sec, body.wait_sec)
        except LeaseHeld as e:
            raise HTTPException(status_code=409, detail=str(e)) from e
        return {
            "lease_id": lease.lease_id,
            "expires_at": lease.expires_at,
            "ready": ready,
            "paused_job_id": job_id,
        }

    @app.delete("/v1/gpu/lease/{lease_id}", dependencies=auth)
    def release_lease(lease_id: str) -> dict[str, Any]:
        return {"released": service.leases.release(lease_id)}

    @app.get("/v1/health", dependencies=auth)
    def health() -> dict[str, Any]:
        return service.health()

    return app
