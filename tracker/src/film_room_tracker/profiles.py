"""Footage profiles: the configurable assumptions about how players look in the footage.

A profile is a TOML file (built-ins in `footage_profiles/`). Pixel sizes are given at a reference frame
height and scale with the real frame height, so one profile covers 1080p and 4K of the same framing.
"""

from __future__ import annotations

import logging
import math
import tomllib
from pathlib import Path
from typing import Any, Literal

from pydantic import BaseModel, ConfigDict, Field, model_validator

log = logging.getLogger(__name__)

BUILTIN_PROFILES_DIR = Path(__file__).resolve().parent / "footage_profiles"
# Not a file: `load_profile` looks at the film and takes the day or the night profile.
AUTO_PROFILE = "auto"
DEFAULT_PROFILE = AUTO_PROFILE
NIGHT_PROFILE = "drone-night"
DAY_PROFILE = "drone-day"
# A night film is lit for the field only, so part of the picture (sky, unlit grass) is close to black.
# Share of pixels darker than DARK_LUMA, median over the sampled frames: 0.23 on the 10-28 night practice,
# 0.95 on a clip of the 11-9 one, 0.04 on a daylight game (0.06 in its darkest frame). A night film with no
# dark part in view counts as day, the safer mistake: the night rules hide real players in daylight, the
# day ones only leave the bench showing.
DARK_LUMA = 40
NIGHT_MIN_DARK_SHARE = 0.1
SAMPLED_FRAMES = 16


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
    # Grow every box by this factor (width and height, about its centre) before matching it to tracks, as
    # in buffered IoU (C-BIoU): a small player who moves most of their width between processed frames still
    # overlaps their track. The result keeps the real boxes. 1 is off.
    match_box_scale: float = Field(default=1.0, ge=1, le=2)
    cmc: bool = True
    # Find players on every Nth processed frame only; the boxes between are filled in from the track
    # (postprocess.interpolate). The disc finder and the camera motion still read every processed frame,
    # and a frame right after a scene cut is always detected. 2 roughly halves the GPU time.
    detect_every: int = Field(default=1, ge=1, le=4)


class PostprocessSection(_Strict):
    stitch_max_gap_sec: float = Field(default=1.5, ge=0)
    stitch_max_dist_box_h: float = Field(default=1.5, ge=0)
    # Join a track that starts on top of one ending at most this long after (one player boxed twice, then
    # the old box lost; `postprocess.StitchParams.max_overlap_sec`). 0 turns it off.
    stitch_max_overlap_sec: float = Field(default=0.4, ge=0)
    interpolate_max_gap_sec: float = Field(default=1.0, ge=0)
    min_track_sec: float = Field(default=1.0, ge=0)
    # Where two players crossed and came out as each other (`crossings.py`): swap the tracks back when their
    # shirts are clearly different (needs [teams]), else cut both (needs [appearance]).
    # Off, a swapped identity carries the coach's name onto the wrong player.
    split_crossings: bool = True
    # Cut a track where its shirt switches between the two teams' colours for a second or more on each side
    # (`shirts.py`): one person does not change shirts, so it is two people. For games in team jerseys; off
    # by default, since at practice the "teams" are whatever people wear and night lights shift colours.
    split_shirt_switches: bool = False


class ScenesSection(_Strict):
    enabled: bool = True
    # A cut differs from the previous processed frame by at least cut_min_diff grey levels (thumbnail
    # mean absolute difference) and by cut_min_ratio times the recent median difference.
    # Measured on the whole 10-26 practice: 10 cuts, all real (tracker README, "Footage profiles").
    cut_min_diff: float = Field(default=6.0, gt=0)
    cut_min_ratio: float = Field(default=4.0, gt=1)
    # The differences into the frame before and the frame after a cut are at most 1 / cut_settle_ratio of
    # the jump: a cut is one frame, a fast pan or an exposure change lasts several (scenes.py).
    cut_settle_ratio: float = Field(default=3.0, ge=1)


class CameraSection(_Strict):
    """Record how the camera moved between processed frames (`camera.py`), so the app can carry a field
    mapping the coach anchored on one frame through the rest of a moving shot. Every processed frame is
    then listed in the result, boxes or not."""

    enabled: bool = True


class OutlinesSection(_Strict):
    """Each tracked player's outline (`outlines.py`), for the app's "Outlines" overlay: RF-DETR Seg on a crop
    around every tracked box. It needs PyTorch on a GPU; on any other device it is skipped unless on_cpu."""

    enabled: bool = True
    variant: Literal["nano", "small", "medium", "large"] = "small"
    on_cpu: bool = False


class TeamsSection(_Strict):
    enabled: bool = True
    min_samples: int = Field(default=5, ge=1)


class AppearanceSection(_Strict):
    """How each track looks (`appearance.py`, tracker README "Appearance"): a short vector per track and a
    thumbnail strip, so the app can suggest a named player again after a cut or a long gap."""

    enabled: bool = True


class CrowdSection(_Strict):
    """The crowd rule of `[field]`: small, sitting or far from the other people (`field_filter.py`).

    A track is tagged when its median box height over the crowd's (everyone tracked in the same frames) is
    at most `max_height_ratio` (0.6, wherever the track is), or when its median distance from the crowd's
    core is at least `far_heights` (6) player heights and the height ratio is at most `far_max_height_ratio`
    (1.2). A player who looks small (the far side of an oblique drone shot) or bends down for much of the
    track can be tagged by the first part even in the middle of the play; the coach restores it in one click.
    Fitted on the 10-26 practice
    (633 tracks, 211 of them off the field by eye): 203 of those 211 and 4 of 419 players, and on a split
    (fit on half the flights, test on the rest) 107 of 111 with 5 of 225 players and 96 of 100 with 2 of 194.
    One venue and one night, so its tags are suggestions the coach can undo.
    """

    enabled: bool = True
    max_height_ratio: float = Field(default=0.6, gt=0, le=1)
    far_heights: float = Field(default=6.0, gt=0)
    far_max_height_ratio: float = Field(default=1.2, gt=0)
    # A small track whose median distance from the core is under this many player heights is not tagged:
    # in the middle of a stack a player is often half hidden, so their box is short (0 turns this off).
    core_heights: float = Field(default=1.0, ge=0)


class FieldSection(_Strict):
    """Tag tracks of people off the field (`field_filter.py`, tracker README "Off-field people").

    Nothing is removed: a tagged track stays in the result with its reason, and the app hides it like a
    "Not a player" mark that the coach can undo.

    Ground rule: a person is on the field in a frame when the ground at their feet is at least
    `min_ground_ratio` as bright as the median person's in that frame: the practice is lit for the field, so
    the bench, the bags and the car park stand on much darker ground. Measured on the 10-26 practice (1080p):
    a player's ground was below 0.6 of the median in a quarter of their frames or fewer, except two who
    started on the sideline (37% at most), and every bench or far-off track that could be judged was
    below 0.6 in at least 99.5% of its frames. Turn it off (`ground = false`) for daylight footage, where all
    grass is lit and a shadow would tag real players; the stray and crowd rules only read boxes and stay.

    Line rule (`line`): a person beyond a painted sideline is off the field (`sidelines.py`).
    Measured on 2 minutes of one sunny game with white sidelines (README). Its limits are constants there.

    The ground rule cannot judge a track that lasts about a second, and a false person far down the lit
    field, or on a second lit field behind the practice, is on lit ground. The stray rule tags those: a
    track is a stray when its boxes are much smaller than the players' in the same frames and it stays far
    from every other player. On the first 10 s of the 10-26 practice (medians) the two strays were 0.19 and
    0.22 of the others' height and 3.0 or more player heights from the nearest one; the 14 players were at
    least 0.74 of the others' height and within 0.8 player heights of the nearest one. Without a duration
    limit it tagged 59 of the 211 off-field tracks of the whole practice and no player.
    """

    enabled: bool = False
    ground: bool = True
    min_ground_ratio: float = Field(default=0.6, gt=0, lt=1)
    line: bool = False
    # A track is tagged when it is off the field in at least this share of the frames it was judged in,
    # so a player who steps out of the light for a moment keeps their track.
    max_outside_share: float = Field(default=0.8, gt=0, le=1)
    # Frames with fewer people than this are not judged (the median would be a guess), and neither are
    # tracks judged in fewer frames than min_judged_obs.
    min_reference_tracks: int = Field(default=5, ge=2)
    min_judged_obs: int = Field(default=8, ge=1)
    # Strays: tracks whose median box height is at most stray_max_height_ratio of the other people's in
    # the same frames, and whose median distance to the nearest other person is at least
    # stray_min_gap_heights player heights. stray_max_sec limits it to tracks that lasted at most that long
    # (0: no limit).
    stray_enabled: bool = True
    stray_max_sec: float = Field(default=0.0, ge=0)
    stray_max_height_ratio: float = Field(default=0.5, gt=0, le=1)
    stray_min_gap_heights: float = Field(default=2.0, gt=0)
    crowd: CrowdSection = CrowdSection()


class DiscSection(_Strict):
    """The experimental disc-in-flight finder (`disc.py`, tracker README "Disc tracking"), off by default.

    Pixel sizes and speeds are at the profile's reference height and scale with the real frame height.
    Brightness values are grey levels (0 to 255). Defaults come from the 10-26 practice video as
    uploaded to YouTube (1080p): a flying disc there is a white blur of roughly 10 to 60 pixels.
    """

    enabled: bool = False
    # Which finder proposes the disc: "motion" (newly bright blobs, `disc.py`), "net" (a network trained on
    # `tracker disc-label` files with `tracker disc-train`, `disc_net.py`) or "both" (their candidates
    # together). "net" and "both" need PyTorch and `net_model`; score them with `tracker disc-score`.
    method: Literal["motion", "net", "both"] = "motion"
    net_model: str | None = None
    # Peak height that counts as a disc; unset uses the one the model chose on its held-back frames.
    net_threshold: float | None = Field(default=None, gt=0, lt=1)
    # Drop the network's candidates inside player boxes (grown by `box_margin`), as the motion finder does:
    # white shoes and shirts. Off lets it find the disc leaving the hand, at the risk of more false ones.
    net_skip_boxes: bool = True
    # How often the disc is looked for (capped at the video's frame rate), in its own pass over the video
    # when that is more often than players are tracked. 15 a second gave a short pass 4 or 5 sightings,
    # too few to keep (`min_points`); 30 doubles them. Each frame is compared with the one `compare_sec`
    # before it, not the one just before, so the disc moves as far between the two as the thresholds
    # below were tuned for at 15 a second (and a slow disc does not cancel itself out).
    fps: float = Field(default=30.0, gt=0)
    compare_sec: float = Field(default=1 / 15, gt=0)
    # Look at the full frame. Otherwise frames are shrunk until a typical player is 48 px tall, which on
    # 4K drone footage halves a far disc's few pixels.
    full_resolution: bool = True
    # A pixel must also be this many grey levels brighter than the ground around it (a 31 px average), on
    # top of `min_luma`. Off (0) by default: for sunlit grass, where a fixed `min_luma` either lets the
    # whole field through or keeps the disc out. Score values with `tracker disc-score` before relying on one.
    min_contrast: float = Field(default=0, ge=0, lt=255)
    # Warp the previous frame onto this one before comparing them, so a drifting drone does not make
    # the whole field look as if it moved.
    cmc: bool = True
    # A pixel is newly bright when it rose by min_rise since the previous processed frame and is now at
    # least min_luma; a blob of such pixels counts when its mean is at least min_blob_luma.
    min_rise: float = Field(default=20, gt=0, lt=255)
    min_luma: float = Field(default=115, ge=0, lt=255)
    min_blob_luma: float = Field(default=135, ge=0, lt=255)
    # Misalignment the comparison tolerates: each pixel is compared with the brightest pixel this close
    # to it in the previous frame.
    align_slack_px: float = Field(default=2, ge=0)
    min_area_px: float = Field(default=3, gt=0)
    max_area_px: float = Field(default=120, gt=0)
    max_side_px: float = Field(default=32, gt=0)
    # Player boxes are grown by this share of their height before blobs inside them are dropped: detector
    # boxes often clip feet, and white shoes on a running player look like a disc.
    box_margin: float = Field(default=0.15, ge=0)
    # Changed pixels allowed around a blob, beyond its own new and old position.
    isolation_radius_px: float = Field(default=36, gt=0)
    isolation_max_px: float = Field(default=60, ge=0)
    # More candidates than this in one frame means the frame is noise, usually a failed motion estimate.
    max_candidates_per_frame: int = Field(default=40, ge=1)
    # Linking candidates into flights. Cars on a far road move at about 70 to 90 px/s in 1080p.
    min_speed_px_s: float = Field(default=150, gt=0)
    max_speed_px_s: float = Field(default=1200, gt=0)
    gate_px: float = Field(default=24, gt=0)
    max_gap_sec: float = Field(default=0.25, gt=0)
    stitch_max_gap_sec: float = Field(default=0.6, ge=0)
    min_points: int = Field(default=5, ge=2)
    # 5 sightings at 15 Hz span 0.27 s, so 0.3 asked for a sixth: the 11-9 practice lost a clean 5-sighting
    # throw (0:47.8) to it. At 0.25, two stretches of that practice (42 s) gained it and no false flight.
    min_flight_sec: float = Field(default=0.25, ge=0)
    min_straightness: float = Field(default=0.9, gt=0, le=1)
    min_coverage: float = Field(default=0.5, gt=0, le=1)
    # Flight-level checks, from every flight on the full 10-26 practice checked by eye (tracker README):
    # a flight's median blob is at least min_flight_area_px (smaller ones were lights and reflections at the
    # frame edge during pans), and while the camera moves at least moving_shift_px per processed frame it
    # must be at least moving_min_luma bright or moving_min_area_px big (blurred grass is faint and small).
    min_flight_area_px: float = Field(default=5, ge=0)
    moving_shift_px: float = Field(default=1.0, gt=0)
    moving_min_luma: float = Field(default=165, ge=0, lt=255)
    moving_min_area_px: float = Field(default=25, ge=0)
    # A flight that overlaps this many others is dropped with them: a burst of simultaneous "flights" is
    # the background during a camera move. Raise it for drills with several discs in the air.
    max_concurrent_flights: int = Field(default=3, ge=1)
    # The size limits above are for the profile's typical player height; near the drone (players taller
    # than that) they grow with the height of the players at the blob's row, up to this many times. On the
    # 11-9 practice, players 2.5 times the night profile's typical height carried a disc streak 32 to 39 px
    # long and 150 px in area, over the 32 and 120 allowed. 1 turns growth off.
    max_size_growth: float = Field(default=4.0, ge=1)
    # A flight that rides along with a player is legs or shoes while the drone follows the play, not a disc:
    # dropped when one track's box is there for at least `rider_min_share` of its sightings, never more than
    # `rider_max_dist_box_h` box heights from it, and the flight moves less than `rider_max_drift_box_h` box
    # heights relative to that box from first to last. A real disc passes players (11-9 practice: the false
    # flight drifted 0.06 box heights against its rider; the real one had no track that near).
    rider_max_dist_box_h: float = Field(default=1.0, ge=0)
    rider_max_drift_box_h: float = Field(default=0.5, ge=0)
    rider_min_share: float = Field(default=0.8, gt=0, le=1)
    # Thrower and receiver: the closest player box within this many box heights of each end of a flight,
    # looking this far before the start and after the end.
    owner_max_dist_box_h: float = Field(default=0.75, ge=0)
    owner_window_sec: float = Field(default=0.5, ge=0)
    # The finder only sees the disc once it clears every player box, so a flight starts past the marker and
    # the marker gets named as the thrower. With `release_search` on, a second, short look at the pixels
    # before each flight follows the disc back toward the release: newly bright blobs (no player-box mask,
    # lower thresholds) nearest the straight-line prediction within `release_gate_px`, heading the same way
    # (cosine of at least `release_min_cos`) at no less than `release_min_speed_ratio` of the flight's
    # speed, for at most `release_max_sec`, stopping after `release_max_misses` frames in a row without one.
    release_search: bool = True
    release_min_rise: float = Field(default=12, gt=0, lt=255)
    release_min_luma: float = Field(default=100, ge=0, lt=255)
    release_min_area_px: float = Field(default=2, gt=0)
    release_max_area_px: float = Field(default=150, gt=0)
    release_gate_px: float = Field(default=10, gt=0)
    release_max_sec: float = Field(default=0.8, gt=0)
    release_max_misses: int = Field(default=2, ge=1)
    release_min_cos: float = Field(default=0.8, gt=0, le=1)
    release_min_speed_ratio: float = Field(default=0.5, gt=0, le=1)
    # The same careful look, also forward from a flight's last point toward the catch (for at most
    # `extend_max_sec`) and inside the flight where frames have no point (behind or past a player): blobs
    # with the release thresholds and no player-box mask, within `release_gate_px` of where the flight puts
    # the disc. Without it a flight ends where the disc first nears a player.
    extend_search: bool = True
    extend_max_sec: float = Field(default=0.8, gt=0)
    # Thrower candidates are scored by how far each track's box is from the release (or, when the search
    # found nothing, from the traced-back path): a Gaussian of `owner_reach_sigma_box_h` box heights against
    # a phantom "nobody" track `owner_none_box_h` away. The previous flight's receiver, if that flight ended
    # under `owner_chain_max_sec` earlier, counts `owner_chain_gain` times as likely: it just caught the disc.
    # The best `owner_max_candidates` with their share of the likelihood go in the result as
    # `thrower_candidates`, which tracking v1 caps at 3.
    owner_reach_sigma_box_h: float = Field(default=0.5, gt=0)
    owner_none_box_h: float = Field(default=1.0, gt=0)
    owner_chain_gain: float = Field(default=2.0, ge=1)
    owner_chain_max_sec: float = Field(default=8.0, ge=0)
    owner_max_candidates: int = Field(default=3, ge=1, le=3)
    # Apply the job's field polygon (--roi) to the disc too. A high throw can leave it in the image.
    use_roi: bool = True

    @model_validator(mode="after")
    def _ranges(self) -> DiscSection:
        if self.min_area_px > self.max_area_px:
            raise ValueError("disc.min_area_px must not exceed disc.max_area_px")
        if self.min_speed_px_s >= self.max_speed_px_s:
            raise ValueError("disc.min_speed_px_s must be below disc.max_speed_px_s")
        if self.release_min_area_px > self.release_max_area_px:
            raise ValueError("disc.release_min_area_px must not exceed disc.release_max_area_px")
        return self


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
    appearance: AppearanceSection = AppearanceSection()
    field: FieldSection = FieldSection()
    camera: CameraSection = CameraSection()
    disc: DiscSection = DiscSection()
    outlines: OutlinesSection = OutlinesSection()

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


def day_or_night(video: Path) -> str:
    """The profile that fits the film's light, from frames spread over the whole film."""
    import av
    import numpy as np

    from film_room_tracker.video import iter_windows, probe

    try:
        info = probe(video)
        starts = [info.duration_sec * (k + 0.5) / SAMPLED_FRAMES for k in range(SAMPLED_FRAMES)]
        shares = [
            float((rgb[::4, ::4].mean(axis=2) < DARK_LUMA).mean())
            for _, _, rgb in iter_windows(video, [(t, t + 1 / info.fps) for t in starts])
        ]
    except (av.error.FFmpegError, ValueError) as e:
        # Tracking opens the same file next and reports what is wrong with it.
        log.warning("could not look at %s to tell day from night: %s", video.name, e)
        shares = []
    dark = float(np.median(shares)) if shares else 0.0
    name = NIGHT_PROFILE if dark >= NIGHT_MIN_DARK_SHARE else DAY_PROFILE
    log.info("%s: %.0f%% of the picture is dark, using the %s profile", video.name, dark * 100, name)
    return name


def load_profile(
    name_or_path: str, extra_dir: Path | None = None, video: Path | None = None
) -> FootageProfile:
    """Load a profile by name (searched in extra_dir, then the built-in folder) or by file path.

    "auto" picks the day or the night profile from `video`; with no one film to look at (training on
    several) it is the night one. The two differ only in the off-field rules, which only tracking uses.
    """
    if name_or_path == AUTO_PROFILE:
        name_or_path = day_or_night(video) if video else NIGHT_PROFILE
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
