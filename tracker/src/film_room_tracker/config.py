"""Worker settings, read from TRACKER_* environment variables (and OLLAMA_BASE_URL).

Secrets (the API token) only ever come from the environment of the tracker process.
"""

from __future__ import annotations

import math
import os
from dataclasses import dataclass
from pathlib import Path
from typing import get_args

from film_room_tracker.devices import DeviceRequest, PrecisionRequest
from film_room_tracker.gpu import GpuSharing
from film_room_tracker.profiles import DEFAULT_PROFILE


class ConfigError(ValueError):
    pass


def _default_data_dir() -> Path:
    if os.name == "nt" and os.environ.get("LOCALAPPDATA"):
        return Path(os.environ["LOCALAPPDATA"]) / "film-room-tracker" / "data"
    return Path.home() / ".local" / "share" / "film-room-tracker"


def _bool(name: str, default: bool) -> bool:
    raw = os.environ.get(name)
    if raw is None or raw == "":
        return default
    if raw.lower() in ("1", "true", "yes", "on"):
        return True
    if raw.lower() in ("0", "false", "no", "off"):
        return False
    raise ConfigError(f"{name} must be true or false, got {raw!r}")


def _float(name: str, default: float | None) -> float | None:
    raw = os.environ.get(name)
    if raw is None or raw == "":
        return default
    try:
        value = float(raw)
    except ValueError as e:
        raise ConfigError(f"{name} must be a number, got {raw!r}") from e
    # Nothing is ever over a limit of nan, so a typo there would switch the limit off without a word.
    if not math.isfinite(value) or value < 0:
        raise ConfigError(f"{name} must be a number that is not negative, got {raw!r}")
    return value


def _choice(name: str, default: str, allowed: tuple[str, ...]) -> str:
    raw = os.environ.get(name) or default
    if raw not in allowed:
        raise ConfigError(f"{name} must be one of {', '.join(allowed)}, got {raw!r}")
    return raw


@dataclass(frozen=True)
class Settings:
    data_dir: Path
    host: str = "127.0.0.1"
    port: int = 8765
    api_token: str | None = None
    media_roots: tuple[Path, ...] = ()
    profile: str = DEFAULT_PROFILE
    profiles_dir: Path | None = None
    detector: str = "rfdetr"
    variant: str = "medium"
    device: DeviceRequest = "auto"
    precision: PrecisionRequest = "auto"
    gpu_sharing: GpuSharing = "exclusive"
    unload_ollama: bool = False
    ollama_base_url: str = "http://127.0.0.1:11434"
    ollama_check_sec: float = 5.0
    retention_days: float = 30.0
    max_upload_gb: float = 200.0
    max_usd_per_job: float | None = None
    # Fine-tuned detector weights (`tracker finetune -o DIR`) to track with instead of the pretrained ones.
    detector_dir: Path | None = None
    child_exit_grace_sec: float = 10.0

    @property
    def jobs_dir(self) -> Path:
        return self.data_dir / "jobs"

    @property
    def models_dir(self) -> Path:
        return self.detector_dir or self.data_dir / "models"

    @property
    def db_path(self) -> Path:
        return self.data_dir / "jobs.sqlite"

    @property
    def cost_log_path(self) -> Path:
        return self.data_dir / "costs.jsonl"

    @property
    def service_lock_path(self) -> Path:
        return self.data_dir / "service.lock"

    @property
    def lease_path(self) -> Path:
        return self.data_dir / "gpu-lease.json"

    @staticmethod
    def from_env() -> Settings:
        env = os.environ
        roots = tuple(
            Path(p).expanduser() for p in env.get("TRACKER_MEDIA_ROOTS", "").split(os.pathsep) if p.strip()
        )
        port_raw = env.get("TRACKER_PORT") or "8765"
        if not port_raw.isdigit():
            raise ConfigError(f"TRACKER_PORT must be a port number, got {port_raw!r}")
        return Settings(
            data_dir=Path(env.get("TRACKER_DATA_DIR") or _default_data_dir()).expanduser(),
            host=env.get("TRACKER_HOST") or "127.0.0.1",
            port=int(port_raw),
            api_token=env.get("TRACKER_API_TOKEN") or None,
            media_roots=roots,
            profile=env.get("TRACKER_PROFILE") or DEFAULT_PROFILE,
            profiles_dir=Path(env["TRACKER_PROFILES_DIR"]) if env.get("TRACKER_PROFILES_DIR") else None,
            variant=_choice("TRACKER_DETECTOR_VARIANT", "medium", ("nano", "small", "medium", "large")),
            device=_choice("TRACKER_DEVICE", "auto", get_args(DeviceRequest)),  # type: ignore[arg-type]
            precision=_choice("TRACKER_PRECISION", "auto", get_args(PrecisionRequest)),  # type: ignore[arg-type]
            gpu_sharing=_choice("TRACKER_GPU_SHARING", "exclusive", get_args(GpuSharing)),  # type: ignore[arg-type]
            unload_ollama=_bool("TRACKER_UNLOAD_OLLAMA", False),
            ollama_base_url=env.get("OLLAMA_BASE_URL") or "http://127.0.0.1:11434",
            ollama_check_sec=_float("TRACKER_OLLAMA_CHECK_SEC", 5.0) or 5.0,
            retention_days=_float("TRACKER_RETENTION_DAYS", 30.0) or 30.0,
            max_upload_gb=_float("TRACKER_MAX_UPLOAD_GB", 200.0) or 200.0,
            max_usd_per_job=_float("TRACKER_MAX_USD_PER_JOB", None),
            detector_dir=Path(env["TRACKER_DETECTOR_DIR"]).expanduser()
            if env.get("TRACKER_DETECTOR_DIR")
            else None,
        )

    def check_media_path(self, path: Path) -> Path:
        """Resolve a submitted path and refuse anything outside TRACKER_MEDIA_ROOTS."""
        if not self.media_roots:
            raise ConfigError(
                "submitting by path is off: set TRACKER_MEDIA_ROOTS to the folders that hold game video"
            )
        resolved = path.expanduser().resolve()
        for root in self.media_roots:
            if resolved.is_relative_to(root.expanduser().resolve()):
                if not resolved.is_file():
                    raise ConfigError(f"no such file: {path}")
                return resolved
        raise ConfigError(f"{path} is outside TRACKER_MEDIA_ROOTS")
