from pathlib import Path

import pytest
from pydantic import ValidationError

from film_room_tracker.profiles import list_profiles, load_profile

from .conftest import DEFAULT_PLAYERS, write_synthetic_video


def test_builtin_profiles_load() -> None:
    assert {"drone-night", "drone-night-4k", "drone-day"} <= set(list_profiles())
    profile = load_profile("drone-night")
    assert profile.tracker.algo == "botsort"
    assert profile.footage.expected_players_on_field == 14


def test_tile_scale_follows_frame_height() -> None:
    profile = load_profile("drone-night")
    s1080 = profile.tile_scale(1080)
    s2160 = profile.tile_scale(2160)
    # Same framing at 4K has players twice as tall in pixels, so frames need half the resize.
    assert s1080 > 1  # 1080p players (25 to 75 px) are enlarged for the detector
    assert s2160 == pytest.approx(s1080 / 2, rel=0.01)


def test_4k_profile_matches_the_brief() -> None:
    profile = load_profile("drone-night-4k")
    assert profile.player_px_at(2160) == (40, 100)
    lo, hi = profile.box_height_range(2160)
    assert lo == 20 and hi == 300


def test_tile_scale_is_clamped() -> None:
    profile = load_profile("drone-night").with_overrides({"tiling.target_player_px": 10_000})
    assert profile.tile_scale(1080) == profile.tiling.max_scale


def test_overrides_are_validated() -> None:
    profile = load_profile("drone-night")
    assert profile.with_overrides({"tracker.algo": "bytetrack"}).tracker.algo == "bytetrack"
    with pytest.raises(ValueError, match="unknown profile setting"):
        profile.with_overrides({"tracker.nope": 1})
    with pytest.raises(ValidationError):
        profile.with_overrides({"tracker.algo": "deepsort"})
    with pytest.raises(ValidationError, match="owner_max_candidates"):
        profile.with_overrides({"disc.owner_max_candidates": 4})


def test_load_by_path_and_unknown_name(tmp_path: Path) -> None:
    custom = tmp_path / "mine.toml"
    custom.write_text(
        'name = "mine"\n[footage]\nexpected_player_px = [10, 20]\nreference_height_px = 720\n'
        "expected_players_on_field = 10\n"
    )
    assert load_profile(str(custom)).name == "mine"
    assert load_profile("mine", extra_dir=tmp_path).footage.reference_height_px == 720
    with pytest.raises(ValueError, match="unknown footage profile"):
        load_profile("nonexistent")


def test_rejects_bad_player_range(tmp_path: Path) -> None:
    bad = tmp_path / "bad.toml"
    bad.write_text(
        'name = "bad"\n[footage]\nexpected_player_px = [50, 20]\nreference_height_px = 1080\n'
        "expected_players_on_field = 14\n"
    )
    with pytest.raises(ValidationError, match="expected_player_px"):
        load_profile(str(bad))


def test_day_profile_goes_by_the_sidelines_and_not_the_light() -> None:
    day, night = load_profile("drone-day"), load_profile("drone-night")
    assert day.field.line and not day.field.ground
    assert night.field.ground and not night.field.line
    assert day.tracker == night.tracker


def test_auto_takes_the_profile_that_fits_the_film(tmp_path: Path) -> None:
    dark = write_synthetic_video(tmp_path / "dark.mp4", DEFAULT_PLAYERS)
    bright = write_synthetic_video(tmp_path / "bright.mp4", DEFAULT_PLAYERS, cut=(0.0, DEFAULT_PLAYERS))
    assert load_profile("auto", video=dark).name == "drone-night"
    assert load_profile("auto", video=bright).name == "drone-day"
    # Asked for by name, the film's light does not matter.
    assert load_profile("drone-night", video=bright).name == "drone-night"


def test_auto_judges_the_whole_film_not_one_dark_stretch(tmp_path: Path) -> None:
    film = write_synthetic_video(tmp_path / "film.mp4", DEFAULT_PLAYERS, cut=(1.0, DEFAULT_PLAYERS))
    assert load_profile("auto", video=film).name == "drone-day"


def test_auto_on_a_real_night_clip() -> None:
    clip = Path(__file__).parent / "fixtures/disc/real-1505/clip.mp4"
    assert load_profile("auto", video=clip).name == "drone-night"


def test_auto_leaves_an_unreadable_file_to_the_tracking_job(tmp_path: Path) -> None:
    broken = tmp_path / "broken.mp4"
    broken.write_bytes(b"not a video")
    assert load_profile("auto", video=broken).name == "drone-day"
