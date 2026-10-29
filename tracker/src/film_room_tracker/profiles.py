"""Footage profiles: the configurable assumptions about how players look in the footage.

A profile is a TOML file (built-ins in `footage_profiles/`). Pixel sizes are given at a reference frame
height and scale with the real frame height, so one profile covers 1080p and 4K of the same framing.
"""

from __future__ import annotations

import math
import tomllib
from pathlib import Path
from typing import Any, Literal

from pydantic import BaseModel, ConfigDict, Field, model_validator

BUILTIN_PROFILES_DIR = Path(__file__).resolve().parent / "footage_profiles"
DEFAULT_PROFILE = "drone-night"


class _Strict(BaseModel):
    model_config = ConfigDict(extra="forbid", frozen=True)


class FootageSection(_Strict):
    expected_player_px: tuple[float, float]
    reference_height_px: int = Field(gt=0)
    expected_players_on_field: int = Field(gt=0)

    @model_validator(mode="after")
    def _ordered(self) -> FootageSection:
        lo, hi = self.expected_player_px
        if not 0 < lo <= hi:
            raise ValueError("expected_player_px must be [min, max] with 0 < min <= max")
        return self


class DetectorSection(_Strict):
    conf_threshold: float = Field(default=0.2, ge=0.01, le=0.99)


class TilingSection(_Strict):
    target_player_px: float = Field(default=64, gt=0)
    min_scale: float = Field(default=0.5, gt=0)
    max_scale: float = Field(default=2.5, gt=0)
    overlap: float = Field(default=0.25, ge=0, lt=0.9)
    merge_iou: float = Field(default=0.5, gt=0, le=1)


class FiltersSection(_Strict):
    # Kept box heights, relative to expected_player_px: [min * min_height_factor, max * max_height_factor].
    # The upper bound is generous because the drone flies lower at times; it only rejects absurd boxes.
    min_height_factor: float = Field(default=0.5, gt=0, le=1)
    max_height_factor: float = Field(default=3.0, ge=1)
    min_aspect: float = Field(default=0.6, gt=0)
    max_aspect: float = Field(default=6.0, gt=0)


class TrackerSection(_Strict):
    algo: Literal["botsort", "bytetrack"] = "botsort"
    process_fps: float = Field(default=15.0, gt=0)
    track_buffer_sec: float = Field(default=2.0, ge=0)
    track_activation_threshold: float = Field(default=0.45, gt=0, lt=1)
    high_conf_det_threshold: float = Field(default=0.45, gt=0, lt=1)
    minimum_consecutive_frames: int = Field(default=2, ge=1)
    min_match_iou: float | None = Field(default=None, gt=0, lt=1)
    cmc: bool = True


class PostprocessSection(_Strict):
    stitch_max_gap_sec: float = Field(default=1.5, ge=0)
    stitch_max_dist_box_h: float = Field(default=1.5, ge=0)
    interpolate_max_gap_sec: float = Field(default=1.0, ge=0)
    min_track_sec: float = Field(default=1.0, ge=0)


class ScenesSection(_Strict):
    enabled: bool = True
    # A cut differs from the previous processed frame by at least cut_min_diff grey levels (thumbnail
    # mean absolute difference) and by cut_min_ratio times the recent median difference.
    cut_min_diff: float = Field(default=6.0, gt=0)
    cut_min_ratio: float = Field(default=4.0, gt=1)


class TeamsSection(_Strict):
    enabled: bool = True
    min_samples: int = Field(default=5, ge=1)


class FootageProfile(_Strict):
    name: str
    description: str = ""
    footage: FootageSection
    detector: DetectorSection = DetectorSection()
    tiling: TilingSection = TilingSection()
    filters: FiltersSection = FiltersSection()
    tracker: TrackerSection = TrackerSection()
    postprocess: PostprocessSection = PostprocessSection()
    scenes: ScenesSection = ScenesSection()
    teams: TeamsSection = TeamsSection()

    def player_px_at(self, frame_height: int) -> tuple[float, float]:
        """Expected player height range in pixels for a frame of this height."""
        k = frame_height / self.footage.reference_height_px
        lo, hi = self.footage.expected_player_px
        return lo * k, hi * k

    def tile_scale(self, frame_height: int) -> float:
        """Resize factor applied to frames before tiling, so a typical player is target_player_px tall."""
        lo, hi = self.player_px_at(frame_height)
        typical = math.sqrt(lo * hi)
        scale = self.tiling.target_player_px / typical
        return round(min(self.tiling.max_scale, max(self.tiling.min_scale, scale)), 4)

    def box_height_range(self, frame_height: int) -> tuple[float, float]:
        """Box heights (source pixels) the size filter keeps."""
        lo, hi = self.player_px_at(frame_height)
        return lo * self.filters.min_height_factor, hi * self.filters.max_height_factor

    def with_overrides(self, overrides: dict[str, Any]) -> FootageProfile:
        """Return a copy with dotted-key overrides applied, e.g. {"tracker.algo": "bytetrack"}."""
        if not overrides:
            return self
        data = self.model_dump()
        for dotted, value in overrides.items():
            node = data
            *parents, leaf = dotted.split(".")
            for key in parents:
                if not isinstance(node.get(key), dict):
                    raise ValueError(f"unknown profile setting: {dotted}")
                node = node[key]
            if leaf not in node:
                raise ValueError(f"unknown profile setting: {dotted}")
            node[leaf] = value
        return FootageProfile.model_validate(data)


def profile_dirs(extra_dir: Path | None = None) -> list[Path]:
    return [d for d in (extra_dir, BUILTIN_PROFILES_DIR) if d is not None]


def list_profiles(extra_dir: Path | None = None) -> list[str]:
    names: set[str] = set()
    for d in profile_dirs(extra_dir):
        if d.is_dir():
            names.update(p.stem for p in d.glob("*.toml"))
    return sorted(names)


def load_profile(name_or_path: str, extra_dir: Path | None = None) -> FootageProfile:
    """Load a profile by name (searched in extra_dir, then the built-in folder) or by file path."""
    candidate = Path(name_or_path)
    if candidate.suffix == ".toml" and candidate.is_file():
        path = candidate
    else:
        path = next(
            (
                d / f"{name_or_path}.toml"
                for d in profile_dirs(extra_dir)
                if (d / f"{name_or_path}.toml").is_file()
            ),
            None,
        )
        if path is None:
            known = ", ".join(list_profiles(extra_dir)) or "none"
            raise ValueError(f"unknown footage profile {name_or_path!r} (known: {known})")
    with path.open("rb") as f:
        data = tomllib.load(f)
    return FootageProfile.model_validate(data)
