"""Rules for what the tracker writes: chunks and header agree, ids exist, a resumed run is the whole run.

`check_result` is what the app checks on upload (src/tracking/schema.ts, semantic rules), so a result that
passes here is one the app takes. Commits named in a test are the fixes it guards; docs/tracker-invariants.md
lists what relies on each rule.
"""

from __future__ import annotations

import copy
import itertools
import json
import os
from pathlib import Path
from typing import Any

import numpy as np
import pytest

from film_room_tracker import detcache, masks, output, tiling
from film_room_tracker.detection import DetectorInfo, TileDetections
from film_room_tracker.look_stitch import link_result
from film_room_tracker.masks import MaskParams
from film_room_tracker.postprocess import RawTrack, interpolate, renumber
from film_room_tracker.retag import retag

from .conftest import SCHEMA_FIXTURES
from .properties import FPS, STEP, holds_for, make_track, moving

W, H = 1920, 1080


def check_result(folder: Path) -> tuple[dict[str, Any], list[dict[str, Any]]]:
    header = json.loads((folder / "header.json").read_text(encoding="utf-8"))
    output.validate("header", header)
    ids = [t["track_id"] for t in header["tracks"]]
    assert len(set(ids)) == len(ids)
    assert all(t["first_t"] <= t["last_t"] for t in header["tracks"])
    frames: list[dict[str, Any]] = []
    pictured: list[int] = []
    for n, item in enumerate(header["chunks"]["items"]):
        chunk = output.read_document(folder / "chunks" / f"{n:04d}.json.gz")
        output.validate("chunk", chunk)
        assert (item["index"], chunk["index"], chunk["job_id"]) == (n, n, header["job"]["id"])
        assert (item["start_t"], item["end_t"]) == (chunk["start_t"], chunk["end_t"])
        assert item["frames"] == len(chunk["frames"])
        assert item["dets"] == sum(len(f["dets"]) for f in chunk["frames"])
        assert all(chunk["start_t"] <= f["t"] < chunk["end_t"] for f in chunk["frames"])
        frames += chunk["frames"]
        pictured += [t["track_id"] for t in chunk.get("thumbs", [])]
    assert set(pictured) <= set(ids) and len(set(pictured)) == len(pictured)
    assert all(a["i"] < b["i"] and a["t"] < b["t"] for a, b in itertools.pairwise(frames))
    for f in frames:
        here = [d["track_id"] for d in f["dets"]]
        assert len(set(here)) == len(here) and set(here) <= set(ids)
        for x, y, w, h in (d["box"] for d in f["dets"]):
            assert min(x, y, w, h) >= 0 and x + w <= 1.001 and y + h <= 1.001
    for flight in header.get("disc", {}).get("flights", []):
        named = [c["track_id"] for c in flight.get("thrower_candidates", [])]
        assert len(set(named)) == len(named)
        assert not named or flight["thrower_track_id"] == named[0]
        shares = [c["p"] for c in flight.get("thrower_candidates", [])]
        assert shares == sorted(shares, reverse=True)
        for tid in [*named, flight["thrower_track_id"], flight["receiver_track_id"]]:
            assert tid is None or tid in ids
    assert output.read_document(folder / "result.json.gz")["frames"] == frames
    return header, frames


def blank_header(tracks: list[RawTrack], start_sec: float = 0.0) -> dict[str, Any]:
    header = json.loads((SCHEMA_FIXTURES / "valid" / "minimal-document.json").read_text())
    del header["frames"]
    header["pipeline"]["window"]["start_sec"] = start_sec
    header["tracks"] = output.track_summaries(tracks, {})
    return header


def people(rng: np.random.Generator, first: int, last: int, most: int = 8) -> list[RawTrack]:
    tracks = []
    for k in range(int(rng.integers(1, most))):
        x, y = rng.uniform(-20, W), rng.uniform(-20, H)
        vx, vy = rng.uniform(-8, 8, 2)
        a = int(rng.integers(first, last - 2))
        shown = [f for f in range(a, int(rng.integers(a + 1, last))) if f == a or rng.random() < 0.8]
        tracks.append(make_track(k + 1, shown, moving(x, y, vx, vy)))
    return tracks


# --------------------------------------------------------------------------------- chunks and header


@holds_for(10)
def test_chunks_and_header_agree(rng: np.random.Generator, tmp_path: Path) -> None:
    """4b3f83e: whatever the window, every frame is in the chunk that covers its time, once."""
    first = int(rng.integers(0, 60 * 15))
    last = first + int(rng.integers(5, 40 * 15))
    tracks = people(rng, first, last)
    interpolate(tracks, [(k * STEP, k * STEP / FPS) for k in range(first, last)], 1.0)
    tracks = renumber(tracks)
    every_frame = rng.random() < 0.5  # camera motion lists frames with nobody in them too
    cams = {k * STEP: (k * STEP / FPS, None) for k in range(first, last)} if every_frame else None
    frames = output.build_frames(tracks, W, H, cams)
    header = blank_header(tracks, first * STEP / FPS)
    thumbs = {tr.track_id: b"jpeg" for tr in tracks if rng.random() < 0.7}
    out = tmp_path / str(rng.integers(1 << 60))
    chunk_sec = float(rng.choice([1, 7, 10, 60]))
    output.write_result(out, header, frames, first * STEP / FPS, chunk_sec, thumbs)
    _, written = check_result(out)
    assert written == frames
    assert output.read_chunks(out, json.loads((out / "header.json").read_text()))[1] == thumbs


@pytest.mark.xfail(
    strict=True,
    raises=AssertionError,
    reason="0.3 // 0.1 is 2 in floating point, so the frame at 0.3 s goes in the chunk before its own; only "
    "whole seconds divide exactly, and nothing passes another length today",
)
def test_chunks_of_a_fraction_of_a_second_hold_their_frames(tmp_path: Path) -> None:
    tracks = [make_track(1, range(60), moving(0, 0))]
    output.write_result(tmp_path / "out", blank_header(tracks), output.build_frames(tracks, W, H), 0.0, 0.1)
    check_result(tmp_path / "out")


@holds_for(2000)
def test_boxes_stay_in_the_picture(rng: np.random.Generator) -> None:
    """4b3f83e: a detector box may hang over any edge; the written one never does by more than rounding."""
    w, h = int(rng.integers(64, 4097)), int(rng.integers(64, 2305))
    x, y = np.sort(rng.uniform(-0.5 * w, 1.5 * w, 2)), np.sort(rng.uniform(-0.5 * h, 1.5 * h, 2))
    box = output.normalize_box([x[0], y[0], x[1], y[1]], w, h)
    assert min(box) >= 0 and max(box) <= 1
    assert box[0] + box[2] <= 1.0001 + 1e-9 and box[1] + box[3] <= 1.0001 + 1e-9


# ---------------------------------------------------------------------------- passes over a result


def split_people(rng: np.random.Generator) -> tuple[list[RawTrack], dict[int, int]]:
    """People whose tracks broke now and then, and who each track is."""
    tracks, who = [], {}
    for person in range(int(rng.integers(1, 5))):
        x, y = rng.uniform(50, 1500), 80 + 200 * person
        k = int(rng.integers(0, 40))
        while k < 200:
            stop = k + int(rng.integers(16, 60))
            tid = len(tracks) + 1
            tracks.append(make_track(tid, range(k, stop), moving(x, y, 1)))
            who[tid] = person
            k = stop + int(rng.integers(1, 40))
    return tracks, who


def random_flights(rng: np.random.Generator, ids: list[int]) -> list[dict[str, Any]]:
    flights = []
    for n in range(int(rng.integers(0, 5))):
        named = [int(t) for t in rng.permutation(ids)[: int(rng.integers(0, 4))]]
        shares = sorted((round(float(p), 3) for p in rng.uniform(0.02, 0.33, len(named))), reverse=True)
        t = round(float(rng.uniform(0, 10)), 3)
        flight = {
            "flight_id": n + 1,
            "first_t": t,
            "last_t": t + 0.5,
            "points": [{"t": t, "xy": [0.5, 0.5]}, {"t": t + 0.5, "xy": [0.6, 0.5]}],
            "speed": 0.2,
            "thrower_track_id": named[0] if named else None,
            "receiver_track_id": int(rng.choice(ids)) if rng.random() < 0.6 else None,
            "estimate": True,
        }
        if named:
            flight["thrower_candidates"] = [
                {"track_id": i, "p": p} for i, p in zip(named, shares, strict=True)
            ]
        flights.append(flight)
    return flights


@holds_for(10)
def test_linking_tracks_renames_them_everywhere(rng: np.random.Generator, tmp_path: Path) -> None:
    """b48cf15, 7804bce: after a join no throw or swap check may name a track that is gone, and only the
    same person's tracks are joined."""
    tracks, who = split_people(rng)
    ids = list(who)
    header = blank_header(tracks)
    header["pipeline"]["appearance"] = {
        "method": "reid-clip",
        "version": 1,
        "dims": 8,
        "min_box_h_px": 14,
        "sample_every_sec": 0.5,
        "min_samples": 3,
    }
    for t in header["tracks"]:
        look = [float(k == who[t["track_id"]]) for k in range(8)]
        t["appearance"] = {"vector": look, "samples": 5, "first": look, "last": look}
        if rng.random() < 0.3:
            t["team"] = {"label": "A", "color_rgb": [1, 2, 3], "confidence": 0.5, "estimate": True}
        if rng.random() < 0.3:
            t["jersey"] = {"votes": {"7": int(rng.integers(1, 9))}}
    flights = random_flights(rng, ids)
    header["disc"] = {"method": "motion", "version": 1, "params": {}, "candidates": 1, "flights": flights}
    pairs = [sorted(int(t) for t in rng.permutation(ids)[:2]) for _ in range(3)] if len(ids) > 1 else []
    header["swap_checks"] = [{"a": a, "b": b, "start_t": 1, "end_t": 2, "ratio": 0.5} for a, b in pairs]
    out = tmp_path / str(rng.integers(1 << 60))
    output.write_result(out / "source", header, output.build_frames(tracks, W, H))

    report = link_result(out / "source", out / "linked")
    linked, frames = check_result(out / "linked")
    to = {
        int(k): v
        for k, v in json.loads((out / "linked" / "track-id-map.json").read_text())["track_id_map"].items()
    }
    assert set(to) == set(ids) and set(to.values()) == {t["track_id"] for t in linked["tracks"]}
    assert report["joins"] == len(ids) - len(linked["tracks"])
    assert all(who[old] == who[new] for old, new in to.items())
    assert len(linked["disc"]["flights"]) == len(flights)
    for old, new in zip(flights, linked["disc"]["flights"], strict=True):
        assert new["receiver_track_id"] == to.get(old["receiver_track_id"])
        assert {c["track_id"] for c in new.get("thrower_candidates", [])} == {
            to[c["track_id"]] for c in old.get("thrower_candidates", [])
        }
    assert [(c["a"], c["b"]) for c in linked["swap_checks"]] == [
        (to[a], to[b]) for a, b in pairs if to[a] != to[b]
    ]
    for t in linked["tracks"]:
        seen = [f["t"] for f in frames for d in f["dets"] if d["track_id"] == t["track_id"]]
        assert (t["first_t"], t["last_t"], t["frames"]) == (seen[0], seen[-1], len(seen))


@holds_for(10)
def test_tagging_a_finished_result_again_changes_only_tags(rng: np.random.Generator, tmp_path: Path) -> None:
    """83fefe8: `tracker retag` keeps every box and every ground tag, and a second run changes nothing."""
    tracks = renumber(people(rng, 0, 100, most=14))
    header = blank_header(tracks)
    header["pipeline"]["footage_profile"]["name"] = "drone-night"
    ground = {t["track_id"] for t in header["tracks"] if rng.random() < 0.2}
    for t in header["tracks"]:
        if t["track_id"] in ground:
            t["off_field"] = {"reason": "ground", "outside_share": 0.9}
    frames = output.build_frames(tracks, W, H)
    out = tmp_path / str(rng.integers(1 << 60))
    output.write_result(out / "run", header, frames)
    retag(out / "run", out / "once")
    once, kept = check_result(out / "once")
    assert kept == frames and [t["track_id"] for t in once["tracks"]] == [
        t["track_id"] for t in header["tracks"]
    ]
    assert {
        t["track_id"] for t in once["tracks"] if t.get("off_field", {}).get("reason") == "ground"
    } == ground
    again = retag(out / "once", out / "twice")
    assert check_result(out / "twice")[0]["tracks"] == once["tracks"]
    assert again["newly_tagged"] == again["untagged"] == 0


# ------------------------------------------------------------------------------------- the mask pass


def shots(rng: np.random.Generator) -> tuple[list[dict[str, Any]], list[float], list[RawTrack]]:
    """A result of several shots, everybody's track ending at each cut."""
    ends = [int(e) for e in np.cumsum(rng.integers(15, 60, int(rng.integers(1, 5))))]
    tracks: list[RawTrack] = []
    first = 0
    for end in ends:
        for _ in range(int(rng.integers(1, 7))):
            a = int(rng.integers(first, end - 2))
            b = end if rng.random() < 0.5 else int(rng.integers(a + 1, end + 1))
            x, y = rng.uniform(600, 900), rng.uniform(400, 600)
            vx = rng.uniform(-4, 4)
            tracks.append(make_track(len(tracks) + 1, range(a, b), moving(x, y, vx)))
        first = end
    return output.build_frames(tracks, W, H), [round(e * STEP / FPS, 3) for e in ends[:-1]], tracks


@holds_for(150)
def test_no_mask_window_reaches_across_a_cut(rng: np.random.Generator) -> None:
    """6068ae0: every track ends at a cut, so a break there says nothing, and masks cannot follow anybody
    from one drone flight into the next."""
    raw, cuts, _ = shots(rng)
    p = MaskParams(gaps_only=bool(rng.random() < 0.5), crop_min_player_px=1)
    frames = masks._frames_of(raw, W, H)
    events = masks.find_events(frames, W, H, p, cuts)
    windows = masks.group_windows(events, cuts, p)
    assert {t for e in events for t in e.tracks} == {t for w in windows for t in w.tracks}
    time_of = {f.i: f.t for f in frames}
    for e in events:
        assert not any(e.start_t < c <= e.end_t for c in cuts)
    for w in windows:
        assert not any(w.start_t < c <= w.end_t for c in cuts)
        masks.plan_window(w, frames, W, H, cuts, p)
        if w.outcome == "pending":
            assert w.seed_i is not None and w.end_i is not None and w.seeds
            assert w.end_t - w.start_t <= p.max_window_sec
            assert not any(time_of[w.seed_i] < c <= time_of[w.end_i] for c in cuts)


@holds_for(300)
def test_mask_windows_are_not_joined_across_a_cut(rng: np.random.Generator) -> None:
    """6068ae0: even for a track that goes on after a cut, as in a result from another tracker."""
    cuts = sorted(float(c) for c in rng.uniform(5, 55, int(rng.integers(1, 4))))
    edges = [0.0, *cuts, 60.0]
    events = []
    for _ in range(int(rng.integers(2, 12))):
        shot = int(rng.integers(0, len(edges) - 1))
        a, b = np.sort(rng.uniform(edges[shot], edges[shot + 1], 2))
        tracks = frozenset(int(t) for t in rng.integers(1, 5, 2))
        events.append(masks.Event("near", tracks, float(a), float(b)))
    for w in masks.group_windows(events, cuts, MaskParams()):
        assert not any(w.start_t < c <= w.end_t for c in cuts)


@holds_for(100)
def test_renaming_boxes_never_puts_a_track_in_two_places(rng: np.random.Generator) -> None:
    """6068ae0: a claim is applied whole or not at all, and throws and swap checks follow the boxes to their
    new names."""
    raw, _, tracks = shots(rng)
    times = [f["t"] for f in raw]
    ids = [tr.track_id for tr in tracks]
    start = {tr.track_id: round(tr.first_t, 3) for tr in tracks}
    header = blank_header(tracks)
    flights = random_flights(rng, ids)
    header["disc"] = {"method": "motion", "version": 1, "params": {}, "candidates": 1, "flights": flights}
    header["swap_checks"] = [
        {"a": a, "b": b, "start_t": f["t"], "end_t": f["t"] + 0.4, "ratio": n}
        for n, (f, later) in enumerate(zip(raw, raw[11:], strict=False))
        for a, b in itertools.combinations([d["track_id"] for d in f["dets"]], 2)
        if {a, b} <= {d["track_id"] for d in later["dets"]}
    ]
    frames, history = copy.deepcopy(raw), []
    for _ in range(int(rng.integers(1, 5))):
        some = [int(t) for t in rng.permutation(ids)[: int(rng.integers(1, 4))]]
        claims = dict(
            zip(some, (int(t) for t in rng.permutation([*some, int(rng.choice(ids))])), strict=False)
        )
        since = {a: float(rng.choice([start[a], rng.choice(times)])) for a in claims}
        renamed = masks._relabel(frames, claims, since)
        if renamed is not None:
            frames = renamed
            history.append((since, claims))
    for before, after in zip(raw, frames, strict=True):
        now = [d["track_id"] for d in after["dets"]]
        assert len(set(now)) == len(now)
        moved = {masks._id_at(history, d["track_id"], before["t"]): d["box"] for d in before["dets"]}
        assert {d["track_id"]: d["box"] for d in after["dets"]} == moved
    rebuilt = masks._rebuild_header(header, frames, history)
    left = {d["track_id"] for f in frames for d in f["dets"]}
    assert {t["track_id"] for t in rebuilt["tracks"]} == left
    for f in rebuilt["disc"]["flights"]:
        named = [c["track_id"] for c in f.get("thrower_candidates", [])]
        assert len(set(named)) == len(named) and (not named or f["thrower_track_id"] == named[0])
        assert {*named, f["thrower_track_id"], f["receiver_track_id"]} - {None} <= left
    # A check stays, under the new names, exactly when neither player changes id from the crossing until
    # their looks were read again.
    expected = []
    for c in header["swap_checks"]:
        names: dict[int, set[int]] = {c["a"]: set(), c["b"]: set()}
        for before, after in zip(raw, frames, strict=True):
            if before["t"] == c["start_t"] or 0 <= c["end_t"] + 0.3 - before["t"] < STEP / FPS - 0.002:
                now = {tuple(d["box"]): d["track_id"] for d in after["dets"]}
                for d in before["dets"]:
                    if d["track_id"] in names:
                        names[d["track_id"]].add(now[tuple(d["box"])])
        if all(len(n) == 1 for n in names.values()):
            expected.append({**c, "a": min(names[c["a"]]), "b": min(names[c["b"]])})
    assert rebuilt["swap_checks"] == expected
    assert all(c["a"] != c["b"] for c in expected)


# ------------------------------------------------------------------------- saved detections and resume


class CountingDetector:
    """Different boxes for every frame, so an answer from the wrong frame shows."""

    info = DetectorInfo("fake", "medium", "fake", "0", None, "none", 8, "fp32", "fake", "cpu")

    def __init__(self) -> None:
        self.calls = 0

    def detect(self, tiles: list[np.ndarray], threshold: float) -> list[TileDetections]:
        self.calls += 1
        out = []
        for tile in tiles:
            value = float(tile[0, 0, 0])
            out.append(TileDetections(np.full((2, 4), value, np.float32), np.array([0.3, 0.9], np.float32)))
        return out

    def pause(self) -> None:
        pass

    def close(self) -> None:
        pass


def tiles_of(frame: int) -> list[np.ndarray]:
    return [np.full((8, 8, 3), frame, np.uint8)]


def answers(found: list[TileDetections]) -> list[tuple[list[Any], list[Any]]]:
    return [(d.xyxy.tolist(), d.conf.tolist()) for d in found]


def test_a_run_stopped_at_any_byte_carries_on_to_the_same_detections(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """f04c72a, checked at every length the file can be cut to: what is whole is used, the rest is done
    again, and the answers are those of a run that never stopped."""
    monkeypatch.setattr(os, "fsync", lambda fd: None)  # thousands of runs; nothing here pulls the plug
    n, path = 2, tmp_path / "run.detections"

    def run() -> tuple[list[Any], int]:
        detector = CountingDetector()
        saved = detcache.CheckpointDetector(detector, path, {"video": "a", "stride": 2})
        got = [answers(saved.detect(tiles_of(k + 1), 0.2)) for k in range(n)]
        assert detector.calls == n - saved.resumed_calls
        saved.close()
        return got, saved.resumed_calls

    whole, resumed = run()
    assert resumed == 0
    data = path.read_bytes()
    kept = []
    for size in range(len(data) + 1):
        # A power cut can also leave the space after the last write as zeros.
        path.write_bytes(data[:size] + b"\0" * (size % 3 * 40))
        got, resumed = run()
        assert got == whole and path.read_bytes() == data
        kept.append(resumed)
    assert kept == sorted(kept) and set(kept) == set(range(n + 1))


@holds_for(15)
def test_a_checkpoint_from_another_run_is_refused(rng: np.random.Generator, tmp_path: Path) -> None:
    """f04c72a: a different video, window or model must stop the run, not mix with it."""
    path = tmp_path / f"{rng.integers(1 << 60)}.detections"
    ours = {"video": "a", "start": 0.0, "end": 10.0, "stride": 2}
    first = detcache.CheckpointDetector(CountingDetector(), path, ours)
    first.detect(tiles_of(1), 0.2)
    first.close()
    before = path.read_bytes()
    theirs = {**ours, str(rng.choice(list(ours))): float(rng.uniform(11, 99))}
    with pytest.raises(detcache.CheckpointMismatch):
        detcache.CheckpointDetector(CountingDetector(), path, theirs)
    assert path.read_bytes() == before


@holds_for(30)
def test_a_recording_answers_for_the_frame_it_is_asked_about(
    rng: np.random.Generator, tmp_path: Path
) -> None:
    """27844ac, 2d5c7cb: any part of the recorded window, detecting every frame or every few."""
    path = tmp_path / f"{rng.integers(1 << 60)}.gz"
    stride, first = int(rng.integers(1, 5)), int(rng.integers(0, 50))
    indices = [(first + k) * stride for k in range(20)]
    recorder = detcache.RecordingDetector(CountingDetector(), path)
    recorder.meta = {"stride": stride, "detect_every": 1}
    for i in indices:
        recorder.at_frame(i)
        recorder.detect(tiles_of(i % 250), 0.2)
    recorder.close()
    replay = detcache.ReplayDetector(path)
    every, start = int(rng.integers(1, 5)), int(rng.integers(0, 15))
    replay.check_settings(stride, every)
    threshold = float(rng.choice([0.2, 0.5]))
    for i in indices[start::every]:
        replay.at_frame(i)
        found = replay.detect(tiles_of(i % 250), threshold)[0]
        assert (found.xyxy == i % 250).all() and (found.conf >= threshold).all()
        assert len(found.conf) == (2 if threshold < 0.3 else 1)
    with pytest.raises(RuntimeError):
        replay.at_frame(indices[-1] + stride)
    with pytest.raises(RuntimeError):
        replay.check_settings(stride + 1, every)


# --------------------------------------------------------------------------------------------- tiling


def test_tiles_cover_every_frame_size_with_the_overlap_asked_for() -> None:
    """Every side from 1 to 6,144 px, each detector's tile size, each overlap a profile uses: no pixel is
    left out, and anybody smaller than the overlap is whole in some tile (starts at most a stride apart)."""
    for tile_px in (64, 384, 512, 576, 640, 704):
        for overlap in (0.0, 0.2, 0.25, 0.3, 0.6):
            stride = max(1, round(tile_px * (1 - overlap)))
            for length in range(1, 6145):
                starts = tiling._starts(length, tile_px, stride)
                assert starts[0] == 0
                assert starts[-1] + tile_px == length or (starts == [0] and length <= tile_px)
                assert all(0 < b - a <= stride for a, b in itertools.pairwise(starts))


@holds_for(60)
def test_a_person_seen_in_several_tiles_is_one_box(rng: np.random.Generator) -> None:
    """4b3f83e: a tile's edge cuts people in two; the piece must not come out as another person."""
    scale = float(rng.uniform(0.5, 2))
    w, h = int(rng.integers(300, 1200) / scale), int(rng.integers(300, 900) / scale)
    grid = tiling.make_grid(w, h, scale, 256, 0.25)
    spots = [(x, y) for x in range(0, grid.width - 60, 90) for y in range(0, grid.height - 70, 90)]
    chosen = [spots[int(k)] for k in rng.permutation(len(spots))[:20]]
    size = rng.uniform([12, 24], [30, 56], (len(chosen), 2))
    truth = np.array([[x, y, x + a, y + b] for (x, y), (a, b) in zip(chosen, size, strict=True)])
    per_tile = []
    for tile in grid.tiles:
        seen = (truth - [tile.x, tile.y, tile.x, tile.y]).clip(0, grid.tile_px)
        there = (seen[:, 2] - seen[:, 0] >= 3) & (seen[:, 3] - seen[:, 1] >= 3)
        per_tile.append(
            (seen[there].astype(np.float32), rng.uniform(0.3, 0.9, int(there.sum())).astype(np.float32))
        )
    boxes, scores = tiling.merge_tile_detections(grid, per_tile, 0.5)
    assert len(boxes) == len(scores) == len(truth)
    assert np.allclose(sorted(boxes.tolist()), sorted((truth / scale).tolist()), atol=0.05)
