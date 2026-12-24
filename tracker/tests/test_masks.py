"""`tracker masks`: a mask model re-checks a result's hard moments and fixes confident swaps (`masks.py`)."""

from __future__ import annotations

import json
from pathlib import Path
from typing import Any

import numpy as np
import pytest

from film_room_tracker import output
from film_room_tracker.masks import (
    REPORT,
    ColorPropagator,
    MaskParams,
    _frames_of,
    _rebuild_header,
    find_events,
    group_windows,
    run_masks,
)
from film_room_tracker.pipeline import Hooks, PipelineSpec, run_pipeline
from film_room_tracker.profiles import FootageProfile

from .conftest import DARK, LIGHT, Player, write_synthetic_video

# Two players pass each other 34 px apart (just over a box height, so the fake detector keeps them apart),
# crossing at x = 150 about 1.5 s in. A third player stays out of the way.
CROSSING = [
    Player(80, 50, 47, 0, 12, 30, LIGHT),
    Player(220, 84, -47, 0, 12, 30, DARK),
    Player(150, 150, 0, 0, 12, 30, (200, 60, 60)),
]
# Near enough to count the passing as a hard moment.
PARAMS = MaskParams(
    gaps_only=False,
    max_look_dist=None,
    near_heights=1.5,
    pre_sec=0.6,
    post_sec=0.5,
    crop_player_px=30,
    crop_min_player_px=10,
)


@pytest.fixture
def tracked(tmp_path: Path, fake_profile: FootageProfile) -> tuple[Path, Path]:
    video = write_synthetic_video(tmp_path / "cross.mp4", CROSSING, seconds=3.0)
    spec = PipelineSpec(
        job_id="trk_masks",
        source_path=str(video),
        profile=fake_profile.with_overrides({"field.enabled": False}),
        detector="fake",
        film_id="3c1b7a52-6f0e-4d1e-9a0e-2b9d5c7e8f10",
        youtube_offset_sec=0.0,
        models_dir=str(tmp_path / "models"),
    )
    run_pipeline(spec, tmp_path / "run", Hooks())
    return tmp_path / "run", video


def _read(result: Path) -> tuple[dict[str, Any], list[dict[str, Any]]]:
    header = json.loads((result / "header.json").read_text())
    frames, _ = output.read_chunks(result, header)
    return header, frames


def _ids_by_color(result: Path) -> dict[int, set[str]]:
    """Which painted player (top or bottom lane) each track's boxes are on: one each when ids are right."""
    header, frames = _read(result)
    h = header["video"]["height"]
    lanes: dict[int, set[str]] = {}
    for f in frames:
        for d in f["dets"]:
            y = d["box"][1] * h
            lanes.setdefault(d["track_id"], set()).add("top" if y < 67 else "bottom" if y < 120 else "still")
    return lanes


def _corrupt(result: Path, out: Path, at_t: float, relabel: dict[int, int]) -> None:
    """The result with the boxes of the tracks in `relabel` renamed from `at_t` on: a swap or a cut."""
    header, frames = _read(result)
    for f in frames:
        if f["t"] >= at_t:
            for d in f["dets"]:
                d["track_id"] = relabel.get(d["track_id"], d["track_id"])
            f["dets"].sort(key=lambda d: d["track_id"])
    new_ids = set(relabel.values()) - {t["track_id"] for t in header["tracks"]}
    template = header["tracks"][0]
    header["tracks"] += [{**template, "track_id": i, "team": None} for i in sorted(new_ids)]
    new = _rebuild_header(header, frames, [])
    base = {k: v for k, v in new.items() if k != "chunks"}
    output.write_result(out, base, frames, window_start_sec=0.0, chunk_sec=header["chunks"]["window_sec"])


def _lane_ids(result: Path) -> tuple[int, int]:
    lanes = _ids_by_color(result)
    top = next(t for t, s in lanes.items() if "top" in s)
    bottom = next(t for t, s in lanes.items() if "bottom" in s and t != top)
    return top, bottom


def test_the_tracker_got_the_synthetic_crossing_right(tracked: tuple[Path, Path]) -> None:
    lanes = _ids_by_color(tracked[0])
    assert sorted(len(s) for s in lanes.values()) == [1, 1, 1]


def test_the_passing_is_found_as_one_window(tracked: tuple[Path, Path]) -> None:
    header, raw = _read(tracked[0])
    frames = _frames_of(raw, header["video"]["width"], header["video"]["height"])
    events = find_events(frames, header["video"]["width"], header["video"]["height"], PARAMS)
    windows = group_windows(events, [], PARAMS)
    assert len(windows) == 1
    assert len(windows[0].tracks) == 2 and 1.0 < windows[0].start_t < 2.0


def test_a_clean_crossing_is_left_alone(tracked: tuple[Path, Path], tmp_path: Path) -> None:
    result, video = tracked
    report = run_masks(result, video, tmp_path / "out", ColorPropagator, PARAMS, relook=False)
    assert report["outcomes"] == {"clean": 1} and report["applied"] == 0
    assert _read(tmp_path / "out")[1] == _read(result)[1]
    assert (tmp_path / "out" / REPORT).is_file()


def test_swap_checks_follow_the_masks(tracked: tuple[Path, Path]) -> None:
    header, frames = _read(tracked[0])
    a, b, c = (t["track_id"] for t in header["tracks"])
    check = {"a": b, "b": c, "start_t": 1.4, "end_t": 1.6, "ratio": 0.5}
    header["swap_checks"] = [check]

    def checks(claims: dict[int, int], since: float) -> list[dict[str, Any]]:
        renamed = [
            {**f, "dets": [{**d, "track_id": claims.get(d["track_id"], d["track_id"])} for d in f["dets"]]}
            if f["t"] >= since
            else f
            for f in frames
        ]
        return _rebuild_header(header, renamed, [(dict.fromkeys(claims, since), claims)])["swap_checks"]

    whole = {b: a, a: 99}  # b is a from its first box, and no track is called b any more
    assert checks(whole, 0.0) == [{**check, "a": a}]
    assert checks({b: 99}, 2.5) == [check]  # renamed long after the crossing
    assert checks({b: c, c: b}, 1.5) == []  # the masks swapped these two back: nothing left to ask
    assert checks({c: 99}, 0.0) == []  # a side whose track is gone


def test_a_swap_is_renamed_back(tracked: tuple[Path, Path], tmp_path: Path) -> None:
    result, video = tracked
    top, bottom = _lane_ids(result)
    _corrupt(result, tmp_path / "swapped", 1.6, {top: bottom, bottom: top})
    assert sorted(len(s) for s in _ids_by_color(tmp_path / "swapped").values()) == [1, 2, 2]

    report = run_masks(tmp_path / "swapped", video, tmp_path / "out", ColorPropagator, PARAMS, relook=False)
    assert report["outcomes"] == {"swap": 1} and report["applied"] == 1
    lanes = _ids_by_color(tmp_path / "out")
    assert sorted(len(s) for s in lanes.values()) == [1, 1, 1]
    # Each id keeps the player it started on.
    assert lanes[top] == {"top"} and lanes[bottom] == {"bottom"}
    header = json.loads((tmp_path / "out" / "header.json").read_text())
    output.validate("header", header)


def test_tails_cut_at_a_crossing_are_joined_back_to_their_heads(
    tracked: tuple[Path, Path], tmp_path: Path
) -> None:
    result, video = tracked
    top, bottom = _lane_ids(result)
    # The tracker swapped the two, then a crossing check cut both: four tracks, the tails on the wrong heads'
    # sides of the cut.
    _corrupt(result, tmp_path / "cut", 1.6, {top: 41, bottom: 40})
    report = run_masks(tmp_path / "cut", video, tmp_path / "out", ColorPropagator, PARAMS, relook=False)
    assert report["applied"] == 1
    assert report["tracks_before"] == 5 and report["tracks_after"] == 3
    lanes = _ids_by_color(tmp_path / "out")
    assert lanes[top] == {"top"} and lanes[bottom] == {"bottom"}


def test_unsure_masks_change_nothing(tracked: tuple[Path, Path], tmp_path: Path) -> None:
    result, video = tracked
    top, bottom = _lane_ids(result)
    _corrupt(result, tmp_path / "swapped", 1.6, {top: bottom, bottom: top})

    class Blank(ColorPropagator):
        def propagate(self, frames: list[np.ndarray], seeds: dict[int, np.ndarray]) -> list[dict[int, Any]]:
            return [{o: np.zeros(frames[0].shape[:2], bool) for o in seeds} for _ in frames]

    report = run_masks(tmp_path / "swapped", video, tmp_path / "out", Blank, PARAMS, relook=False)
    assert report["applied"] == 0 and report["outcomes"] == {"unsure": 1}
    assert _read(tmp_path / "out")[1] == _read(tmp_path / "swapped")[1]


def test_the_model_is_not_loaded_when_there_is_nothing_to_check(
    tracked: tuple[Path, Path], tmp_path: Path
) -> None:
    result, video = tracked

    def refuse() -> ColorPropagator:
        raise AssertionError("loaded the model for no window")

    report = run_masks(result, video, tmp_path / "out", refuse, MaskParams(gaps_only=True), relook=False)
    assert report["windows"] == 0 and report["propagator"] is None


def test_a_different_video_is_refused(tracked: tuple[Path, Path], tmp_path: Path) -> None:
    result, _ = tracked
    other = write_synthetic_video(tmp_path / "other.mp4", CROSSING[:1], seconds=1.0)
    with pytest.raises(ValueError, match="SHA-256"):
        run_masks(result, other, tmp_path / "out", ColorPropagator, PARAMS)


def test_windows_on_real_drone_boxes_stay_short_and_never_span_a_cut() -> None:
    import gzip

    from .conftest import SCHEMA_FIXTURES

    header = json.loads((SCHEMA_FIXTURES / "real-run" / "header.json").read_text())
    raw: list[dict[str, Any]] = []
    for path in sorted((SCHEMA_FIXTURES / "real-run").glob("*.json.gz")):
        with gzip.open(path, "rt") as f:
            raw += json.load(f)["frames"]
    w, h = header["video"]["width"], header["video"]["height"]
    frames = _frames_of(raw, w, h)
    p = MaskParams(max_window_sec=4.0)
    events = find_events(frames, w, h, p)
    assert events
    windows = group_windows(events, [5.0], p)
    assert windows
    for win in windows:
        # A window is one event (which can be long, or straddle a cut the tracker never saw), or several that
        # together stay short and on one side of the cut.
        single = any(e.start_t == win.start_t and e.end_t == win.end_t for e in events)
        assert single or win.end_t - win.start_t <= p.max_window_sec
        assert single or not (win.start_t < 5.0 <= win.end_t)


def test_the_command_writes_the_result_and_the_report(tracked: tuple[Path, Path], tmp_path: Path) -> None:
    from film_room_tracker.cli import build_parser, cmd_masks

    result, video = tracked
    args = build_parser().parse_args(
        ["masks", str(result), "--video", str(video), "-o", str(tmp_path / "out"), "--model", "color"]
    )
    assert cmd_masks(args) == 0
    report = json.loads((tmp_path / "out" / REPORT).read_text())
    assert report["propagator"] in (None, {"name": "color", "package": "film-room-tracker"})
    output.validate("header", json.loads((tmp_path / "out" / "header.json").read_text()))


def test_a_break_at_a_scene_cut_opens_no_window() -> None:
    from film_room_tracker.masks import _Det, _Frame

    # Track 1 stands still until the cut at 2.0 s; track 2 starts on the same spot right after it (the next
    # drone flight). On real film every track ends at a cut, so this happens to most players.
    box = np.array([100.0, 100.0, 112.0, 130.0])
    frames = [_Frame(i, i / 15, [_Det(1 if i < 30 else 2, box, False)]) for i in range(60)]
    p = MaskParams()
    assert find_events(frames, 640, 360, p, [2.0]) == []
    assert [e.kind for e in find_events(frames, 640, 360, p, [])] == ["gap"]


def test_a_window_that_would_reach_across_a_cut_is_left_alone() -> None:
    from film_room_tracker.masks import Window, _Det, _Frame, plan_window

    box1 = np.array([100.0, 100.0, 112.0, 130.0])
    box2 = np.array([140.0, 100.0, 152.0, 130.0])
    frames = [_Frame(i, i / 15, [_Det(1, box1, False), _Det(2, box2, False)]) for i in range(60)]
    w = Window(1.0, 2.5, {1, 2}, {"near"})
    plan_window(w, frames, 640, 360, [2.0], MaskParams(crop_min_player_px=1))
    assert w.outcome == "spans-cut"


def test_a_join_needs_looks_that_agree(tracked: tuple[Path, Path], tmp_path: Path) -> None:
    from dataclasses import replace

    result, video = tracked
    top, bottom = _lane_ids(result)
    _corrupt(result, tmp_path / "swapped", 1.6, {top: bottom, bottom: top})
    header = json.loads((tmp_path / "swapped" / "header.json").read_text())
    if header["pipeline"].get("appearance") is not None:
        for t in header["tracks"]:
            t.pop("appearance", None)
        header["pipeline"].pop("appearance")
        (tmp_path / "swapped" / "header.json").write_text(json.dumps(header))
    # Without looks to agree, the masks alone do not rename anything.
    gated = replace(PARAMS, max_look_dist=4.0)
    report = run_masks(tmp_path / "swapped", video, tmp_path / "out", ColorPropagator, gated, relook=False)
    assert report["applied"] == 0 and report["outcomes"] == {"looks-differ": 1}
    assert _read(tmp_path / "out")[1] == _read(tmp_path / "swapped")[1]
