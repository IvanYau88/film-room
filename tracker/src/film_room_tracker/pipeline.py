"""The tracking pipeline: decode, tile, detect, track, clean up, estimate teams, write schema v1."""

from __future__ import annotations

import contextlib
import dataclasses
import logging
import os
import queue
import threading
import time
from collections.abc import Callable
from concurrent.futures import ThreadPoolExecutor
from dataclasses import dataclass, field
from datetime import UTC, datetime
from pathlib import Path
from typing import Annotated, Any, Literal, Self

import cv2
import numpy as np
from pydantic import BaseModel, ConfigDict, Field, model_validator

from film_room_tracker import (
    __version__,
    appearance,
    camera,
    crossings,
    detcache,
    disc,
    disc_net,
    field_filter,
    outlines,
    output,
    postprocess,
    release,
    shirts,
    sidelines,
    teams,
    tiling,
    video,
)
from film_room_tracker.detection import RFDETR_VARIANTS, BoxFilter
from film_room_tracker.devices import (
    DeviceChoice,
    DeviceRequest,
    OpenedDetector,
    PrecisionRequest,
    open_detector,
)
from film_room_tracker.gpu import GpuGate
from film_room_tracker.profiles import FootageProfile
from film_room_tracker.scenes import SceneCutDetector
from film_room_tracker.tracking import TrackerParams, build_tracker

log = logging.getLogger(__name__)

# Torso colours are sampled from boxes at least this tall (source pixels); smaller ones are mostly blur.
MIN_COLOR_BOX_PX = 14.0


# Same as the app's z.uuid() (tracking schema v1, video.film_id).
FILM_ID_PATTERN = (
    "^([0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[1-8][0-9a-fA-F]{3}-[89abAB][0-9a-fA-F]{3}-[0-9a-fA-F]{12}"
    "|00000000-0000-0000-0000-000000000000|ffffffff-ffff-ffff-ffff-ffffffffffff)$"
)
_Unit = Annotated[float, Field(ge=0, le=1)]


class SourceOptions(BaseModel):
    """Per-job options that end up in the result header, checked against schema v1 at submit."""

    model_config = ConfigDict(extra="forbid")

    film_id: Annotated[str, Field(pattern=FILM_ID_PATTERN)] | None = None
    youtube_id: str | None = None
    youtube_offset_sec: float = 0.0
    start_sec: float = Field(default=0.0, ge=0)
    end_sec: float | None = Field(default=None, gt=0)
    roi: Annotated[list[tuple[_Unit, _Unit]], Field(min_length=3)] | None = None  # normalized polygon

    @model_validator(mode="after")
    def _window(self) -> Self:
        if self.end_sec is not None and self.end_sec <= self.start_sec:
            raise ValueError(f"end_sec ({self.end_sec}) must be after start_sec ({self.start_sec})")
        return self


class PipelineSpec(SourceOptions):
    """Everything a job needs, resolved at submit time and stored with the job (spec.json)."""

    job_id: str
    source_path: str
    backend: Literal["local", "remote"] = "local"
    rate_usd_per_hour: float = Field(default=0.0, ge=0)
    profile: FootageProfile
    detector: Literal["rfdetr", "fake"] = "rfdetr"
    variant: str = Field(default="medium", pattern="^(" + "|".join(RFDETR_VARIANTS) + ")$")
    device: DeviceRequest = "auto"
    precision: PrecisionRequest = "auto"
    models_dir: str
    chunk_sec: float = Field(default=output.DEFAULT_CHUNK_SEC, gt=0)
    # Where to save each frame's detections as they are made, so the same run started again picks up where
    # it stopped (`detcache.CheckpointDetector`); deleted once the result is written. `tracker track` sets it.
    checkpoint: str | None = None


class Cancelled(Exception):
    pass


@dataclass
class Hooks:
    """How the pipeline reports and is controlled. Every hook is optional."""

    on_phase: Callable[[str, str], None] = lambda phase, message: None
    on_progress: Callable[[dict[str, Any]], None] = lambda progress: None
    on_device: Callable[[OpenedDetector], None] = lambda opened: None
    on_gpu: Callable[[bool], None] = lambda active: None
    should_cancel: Callable[[], bool] = lambda: False
    gate: GpuGate | None = None
    progress_interval_sec: float = 1.0


@dataclass
class PipelineResult:
    written: output.WrittenResult
    header: dict[str, Any]
    device: str
    wall_sec: float
    stats: dict[str, int] = field(default_factory=dict)


@dataclass
class _Prepared:
    frame: video.Frame
    tiles: list[np.ndarray]
    cut: bool = False  # this frame starts a new shot


_STOP = object()


def _producer(
    path: Path,
    stride: int,
    start: float,
    end: float | None,
    grid: tiling.TileGrid,
    out: queue.Queue[Any],
    stop: threading.Event,
    cuts: SceneCutDetector | None = None,
) -> None:
    """Decode and tile in a background thread so the GPU is not left waiting on the CPU.

    With a cut detector, each frame is held back until the next one is decoded: a cut's verdict needs the
    frame after it (`scenes.py`).
    """
    try:
        held: _Prepared | None = None
        for frame in video.iter_frames(path, stride=stride, start_sec=start, end_sec=end):
            if stop.is_set():
                break
            tiles = tiling.cut_tiles(tiling.resize_frame(frame.rgb, grid), grid)
            item = _Prepared(frame, tiles)
            if cuts is None:
                out.put(item)
                continue
            verdict = cuts.push(frame.rgb)
            if held is not None:
                held.cut = bool(verdict)
                out.put(held)
            held = item
        if held is not None and cuts is not None and not stop.is_set():
            held.cut = bool(cuts.flush())
            out.put(held)
    except BaseException as e:  # surfaced to the consumer
        out.put(e)
    finally:
        out.put(_STOP)


def run_pipeline(spec: PipelineSpec, out_dir: Path, hooks: Hooks | None = None) -> PipelineResult:
    hooks = hooks or Hooks()
    try:
        return _run_pipeline(spec, out_dir, hooks)
    except BaseException:
        hooks.on_gpu(False)
        raise
    finally:
        if hooks.gate is not None:
            hooks.gate.close()


def _outline_players(
    tracks: list[postprocess.RawTrack],
    spec: PipelineSpec,
    stride: int,
    opened: OpenedDetector,
    gate: GpuGate | None,
    hooks: Hooks,
) -> dict[str, Any] | None:
    """Outline every detected box of `tracks`; returns what the header says about it, None when skipped.

    A pass of its own after tracking, because only then is it known who is on the field: at a game about half
    the people in the picture are not, and an outline costs more than everything else done for a person."""
    profile = spec.profile.outlines
    t0 = time.monotonic()
    outliner: outlines.Outliner | None = None
    try:
        hooks.on_phase("running", "loading the outline model")
        outliner = outlines.open_outliner(
            opened.detector.info.name,
            opened.choice.kind,
            profile.variant,
            Path(spec.models_dir),
            profile.on_cpu,
        )
        if outliner is None:
            return None
        boxes: dict[int, list[postprocess.Obs]] = {}
        for tr in tracks:
            for o in tr.obs:
                boxes.setdefault(o.i, []).append(o)
        hooks.on_phase("running", "outlining the players")
        frames = video.iter_frames(Path(spec.source_path), stride, spec.start_sec, spec.end_sec)
        done, last_report = 0, 0.0
        # One frame is read ahead while the model works on the one before, so reading the film again is free.
        with ThreadPoolExecutor(1) as reader:
            ahead = reader.submit(next, frames, None)
            while done < len(boxes) and (frame := ahead.result()) is not None:
                ahead = reader.submit(next, frames, None)
                if frame.index not in boxes:
                    continue
                if gate is not None:
                    gate.enter(pause=outliner.pause, should_cancel=hooks.should_cancel)
                if hooks.should_cancel():
                    raise Cancelled
                seen = boxes[frame.index]
                shapes = outliner.outline(frame.rgb, np.array([o.box for o in seen]))
                for o, shape in zip(seen, shapes, strict=True):
                    o.outline = shape
                done += 1
                now = time.monotonic()
                if now - last_report >= hooks.progress_interval_sec or done == len(boxes):
                    last_report = now
                    rate = done / max(now - t0, 1e-6)
                    hooks.on_progress(
                        {
                            "frames_done": done,
                            "frames_total": len(boxes),
                            "fps": round(rate, 2),
                            "eta_sec": round((len(boxes) - done) / rate, 1),
                            "t": round(frame.t, 2),
                        }
                    )
        wall = time.monotonic() - t0
        log.info("outlines: %.1fs", wall)
        return {**outliner.header(), "wall_sec": round(wall, 2)}
    finally:
        if outliner is not None:
            outliner.close()


def _run_pipeline(spec: PipelineSpec, out_dir: Path, hooks: Hooks) -> PipelineResult:
    t_start = time.monotonic()
    path = Path(spec.source_path)
    profile = spec.profile

    hooks.on_phase("preparing", f"reading {path.name}")
    info = video.probe(path)
    hooks.on_phase("preparing", f"hashing {path.name}")
    sha = video.sha256_file(
        path, lambda done, total: hooks.on_progress({"hashed_bytes": done, "total_bytes": total})
    )
    if hooks.should_cancel():
        raise Cancelled

    stride = max(1, round(info.fps / profile.tracker.process_fps))
    process_fps = info.fps / stride
    window_end = (
        info.duration_sec if spec.end_sec is None else min(spec.end_sec, info.duration_sec or spec.end_sec)
    )
    frames_total = max(1, int((window_end - spec.start_sec) * info.fps) // stride)

    if spec.device != "cpu" and spec.detector != "fake":
        hooks.on_gpu(True)
        if hooks.gate is not None:
            hooks.gate.enter(should_cancel=hooks.should_cancel)
    if hooks.should_cancel():
        raise Cancelled
    hooks.on_phase("preparing", "loading the detector")
    replay = os.environ.get(detcache.REPLAY_ENV)
    if replay:
        det = detcache.ReplayDetector(Path(replay))
        opened = OpenedDetector(
            DeviceChoice(kind="cpu", label=f"cpu (replayed detections: {Path(replay).name})"), det, 0.0
        )
    else:
        opened = open_detector(
            spec.device, spec.detector, spec.variant, spec.precision, Path(spec.models_dir)
        )
        record = os.environ.get(detcache.RECORD_ENV)
        if record:
            recorder = detcache.RecordingDetector(opened.detector, Path(record))
            recorder.meta = {"stride": stride, "detect_every": profile.tracker.detect_every}
            opened = dataclasses.replace(opened, detector=recorder)
        if spec.checkpoint:
            fingerprint = {
                "video_sha256": sha,
                "start_sec": spec.start_sec,
                "end_sec": window_end,
                "stride": stride,
                "detector": dataclasses.asdict(opened.detector.info),
                "tiling": profile.tiling.model_dump(),
                "detect_every": profile.tracker.detect_every,
                "roi": spec.roi,
            }
            try:
                checkpoint = detcache.CheckpointDetector(opened.detector, Path(spec.checkpoint), fingerprint)
            except detcache.CheckpointMismatch:
                opened.detector.close()
                raise
            if checkpoint.resumed_calls:
                log.info(
                    "resuming: %d frames already detected in %s", checkpoint.resumed_calls, spec.checkpoint
                )
            opened = dataclasses.replace(opened, detector=checkpoint)
    hooks.on_device(opened)
    hooks.on_gpu(opened.choice.is_gpu)
    detector = opened.detector
    gate = hooks.gate if opened.choice.is_gpu else None
    if not opened.choice.is_gpu and hooks.gate is not None:
        hooks.gate.close()

    try:
        scale = profile.tile_scale(info.height)
        grid = tiling.make_grid(
            info.width, info.height, scale, detector.info.input_px, profile.tiling.overlap
        )
        min_h, max_h = profile.box_height_range(info.height)
        roi_px = (
            np.array([[x * info.width, y * info.height] for x, y in spec.roi], dtype=np.float32)
            if spec.roi
            else None
        )
        box_filter = BoxFilter(min_h, max_h, profile.filters.min_aspect, profile.filters.max_aspect, roi_px)
        lo_px, hi_px = profile.player_px_at(info.height)
        disc_finder = (
            disc.DiscFinder(
                profile.disc,
                info.width,
                info.height,
                profile.footage.reference_height_px,
                (lo_px * hi_px) ** 0.5,
                roi_px,
            )
            if profile.disc.enabled
            else None
        )
        # The disc gets its own pass at its own rate when that is more often than players are tracked;
        # then the loop below only records each tracked frame's boxes for it.
        disc_step = disc.disc_stride(info.fps, profile.disc)
        disc_pass = disc_finder is not None and disc_step < stride
        disc_boxes: dict[int, np.ndarray] = {}
        # The disc network (`disc.method` "net" or "both"), fed the same frames as the motion finder.
        disc_net_finder = (
            disc_net.finder_for(
                profile.disc, info.width, info.height, info.fps / (disc_step if disc_pass else stride), roi_px
            )
            if disc_finder is not None
            else None
        )
        motion = camera.MotionRecorder(info.width, info.height) if profile.camera.enabled else None
        cams: dict[int, tuple[float, list[float] | None]] = {}
        field_params = field_filter.params_of(profile.field) if profile.field.enabled else None
        ground = (
            field_filter.GroundSampler(info.width, info.height)
            if field_params is not None and field_params.ground
            else None
        )
        # Lines are followed by the camera motion, so without it the rule has nothing to go by.
        if field_params is not None and motion is None:
            field_params = dataclasses.replace(field_params, line=False)
        lines = (
            sidelines.LineRecorder(info.width, info.height)
            if field_params is not None and field_params.line
            else None
        )
        tparams = TrackerParams(
            algo=profile.tracker.algo,
            # The tracker only sees the frames players are detected on.
            process_fps=process_fps / profile.tracker.detect_every,
            track_buffer_sec=profile.tracker.track_buffer_sec,
            track_activation_threshold=profile.tracker.track_activation_threshold,
            high_conf_det_threshold=profile.tracker.high_conf_det_threshold,
            minimum_consecutive_frames=profile.tracker.minimum_consecutive_frames,
            min_match_iou=profile.tracker.min_match_iou,
            match_box_scale=profile.tracker.match_box_scale,
            cmc=profile.tracker.cmc,
        )
        tracker = build_tracker(tparams)
        log.info(
            "tracking %s: %dx%d @ %.3f fps, stride %d (%.3f Hz), scale %.3f, %d tiles/frame, tracker %s",
            path.name,
            info.width,
            info.height,
            info.fps,
            stride,
            process_fps,
            scale,
            len(grid.tiles),
            tparams.algo,
        )

        hooks.on_phase("running", f"tracking on {opened.choice.label}")
        raw: dict[int, postprocess.RawTrack] = {}
        processed: list[tuple[int, float]] = []
        cuts = (
            SceneCutDetector(
                profile.scenes.cut_min_diff, profile.scenes.cut_min_ratio, profile.scenes.cut_settle_ratio
            )
            if profile.scenes.enabled
            else None
        )
        scene_cuts: list[float] = []
        # Tracker IDs restart with each shot; keys stay unique across shots.
        id_base = 0
        detections_total = 0
        q: queue.Queue[Any] = queue.Queue(maxsize=8)
        stop = threading.Event()
        producer = threading.Thread(
            target=_producer,
            args=(path, stride, spec.start_sec, spec.end_sec, grid, q, stop, cuts),
            daemon=True,
        )
        producer.start()
        last_report = 0.0
        loop_start = time.monotonic()
        detect_every = profile.tracker.detect_every
        since_detect = detect_every  # the first frame is always detected
        if isinstance(detector, detcache.ReplayDetector):
            detector.check_settings(stride, detect_every)
        at_frame = getattr(detector, "at_frame", None)
        last_xyxy = np.zeros((0, 4), dtype=np.float32)
        looks_on = profile.appearance.enabled
        looks_sec = 0.0
        try:
            while True:
                item = q.get()
                if item is _STOP:
                    break
                if isinstance(item, BaseException):
                    raise item
                frame: video.Frame = item.frame
                if hooks.should_cancel():
                    raise Cancelled
                if gate is not None:
                    gate.enter(pause=detector.pause, should_cancel=hooks.should_cancel)
                    if hooks.should_cancel():
                        raise Cancelled

                detect = item.cut or since_detect >= detect_every
                since_detect = 1 if detect else since_detect + 1
                if detect:
                    if at_frame is not None:
                        at_frame(frame.index)
                    per_tile = detector.detect(item.tiles, profile.detector.conf_threshold)
                    xyxy, conf = tiling.merge_tile_detections(
                        grid, [(d.xyxy, d.conf) for d in per_tile], profile.tiling.merge_iou
                    )
                    xyxy, conf = box_filter.apply(xyxy, conf)
                    detections_total += len(conf)
                    last_xyxy = xyxy
                if item.cut:
                    log.info("scene cut at t=%.2fs: tracking starts over", frame.t)
                    scene_cuts.append(frame.t)
                    tracker = build_tracker(tparams)
                    id_base = max(raw, default=0) + 1
                    if disc_finder is not None:
                        disc_finder.reset()
                    if disc_net_finder is not None and not disc_pass:
                        disc_net_finder.reset()
                if motion is not None:
                    cam = motion.update(frame.rgb, item.cut)
                    cams[frame.index] = (frame.t, cam)
                    if lines is not None:
                        lines.update(frame.index, frame.t, frame.rgb, cam, detect)
                if disc_pass:
                    disc_boxes[frame.index] = np.asarray(last_xyxy, dtype=np.float32).reshape(-1, 4)
                elif disc_finder is not None:
                    # Between detections the players' last boxes stand in (they move a few px a frame).
                    if profile.disc.method != "net":
                        disc_finder.update(frame.rgb, frame.index, frame.t, last_xyxy)
                    if disc_net_finder is not None:
                        disc_net_finder.update(frame.rgb, frame.index, frame.t, last_xyxy)
                processed.append((frame.index, frame.t))
                if detect:
                    bgr = cv2.cvtColor(frame.rgb, cv2.COLOR_RGB2BGR) if profile.tracker.cmc else None
                    ids = tracker.update(xyxy, conf, bgr, frame.t)
                    ground_luma = (
                        ground.sample(ground.prepare(frame.rgb), xyxy) if ground is not None else None
                    )
                    rel_heights = appearance.relative_heights(xyxy) if looks_on else None
                    for k, (box, c, tid) in enumerate(zip(xyxy, conf, ids, strict=True)):
                        if tid < 0:
                            continue
                        key = id_base + int(tid)
                        tr = raw.setdefault(key, postprocess.RawTrack(track_id=key))
                        tr.obs.append(
                            postprocess.Obs(
                                i=frame.index,
                                t=frame.t,
                                box=box.copy(),
                                conf=float(c),
                                ground=None if ground_luma is None else float(ground_luma[k]),
                            )
                        )
                        if profile.teams.enabled and box[3] - box[1] >= MIN_COLOR_BOX_PX:
                            lab = teams.torso_lab(frame.rgb, box)
                            if lab is not None:
                                tr.colors.append(lab)
                                tr.color_t.append(frame.t)
                        if looks_on and tr.looks.due(frame.t):
                            looks_t0 = time.perf_counter()
                            tr.looks.add(
                                frame.t,
                                frame.rgb,
                                box,
                                None if rel_heights is None else float(rel_heights[k]),
                            )
                            looks_sec += time.perf_counter() - looks_t0

                now = time.monotonic()
                if now - last_report >= hooks.progress_interval_sec:
                    last_report = now
                    done = len(processed)
                    rate = done / max(now - loop_start, 1e-6)
                    hooks.on_progress(
                        {
                            "frames_done": done,
                            "frames_total": max(frames_total, done),
                            "fps": round(rate, 2),
                            "eta_sec": round(max(frames_total - done, 0) / rate, 1) if rate > 0 else None,
                            "t": round(frame.t, 2),
                        }
                    )
        finally:
            stop.set()
            while producer.is_alive():
                with contextlib.suppress(queue.Empty):
                    q.get(timeout=0.1)
            producer.join()
        if not processed:
            raise ValueError(f"{path.name} has no frames to process from {spec.start_sec}s")
        hooks.on_progress(
            {"frames_done": len(processed), "frames_total": len(processed), "fps": None, "eta_sec": 0}
        )
    finally:
        detector.close()

    pp = profile.postprocess
    tracks = list(raw.values())
    raw_count = len(tracks)
    if pp.split_crossings and profile.teams.enabled:
        tracks, swaps_undone = crossings.undo_swaps(tracks)
        log.info("crossings: %d where two different shirts changed places, swapped back", swaps_undone)
    tracks, joins = postprocess.stitch(
        tracks,
        postprocess.StitchParams(
            max_gap_sec=pp.stitch_max_gap_sec,
            max_dist_box_h=pp.stitch_max_dist_box_h,
            max_overlap_sec=pp.stitch_max_overlap_sec,
            scene_cuts=tuple(scene_cuts),
        ),
    )
    swap_cuts = 0
    if pp.split_crossings and profile.appearance.enabled:
        tracks, swap_cuts = crossings.split_swaps(tracks)
        log.info("crossings: %d where two players looked swapped, both tracks cut", swap_cuts)
    shirt_cuts = 0
    if pp.split_shirt_switches and profile.teams.enabled:
        tracks, shirt_cuts = shirts.split_shirt_switches(tracks, profile.teams.min_samples)
        log.info("shirts: %d place(s) where a track's shirt switched between the two teams, cut", shirt_cuts)
    tracks, dropped = postprocess.drop_short(tracks, pp.min_track_sec)
    field_doc: dict[str, Any] | None = None
    if field_params is not None:
        field_filter.tag_off_field(tracks, field_params, lines)
        field_doc = field_filter.to_document(field_params, (tr.off_field for tr in tracks))
        log.info("field: tagged %s as off the field", field_doc["tagged"])
    outline_doc: dict[str, Any] | None = None
    if profile.outlines.enabled and not replay:
        outline_doc = _outline_players(
            [tr for tr in tracks if tr.off_field is None], spec, stride, opened, gate, hooks
        )
    hooks.on_gpu(False)
    hooks.on_phase("finalizing", "cleaning up tracks and writing the result")
    interpolated = postprocess.interpolate(tracks, processed, pp.interpolate_max_gap_sec)
    tracks = postprocess.renumber(tracks)
    # Tagged tracks stay in the result, but the rest of the pipeline reads the people on the field only: the
    # two shirt colours are found among them (tagged tracks get the nearer one), and the disc is handed
    # to them.
    on_field = [tr for tr in tracks if tr.off_field is None]
    team_estimates = (
        teams.estimate_teams(tracks, profile.teams.min_samples, centers_from=on_field)
        if profile.teams.enabled
        else {}
    )
    if profile.teams.enabled and profile.appearance.enabled:
        filled = teams.fill_from_looks(tracks, team_estimates)
        if filled:
            log.info("teams: %d track(s) without a shirt-colour team given one from how they look", filled)

    disc_doc: dict[str, Any] | None = None
    if disc_finder is not None:
        if disc_pass:
            hooks.on_phase("finalizing", "looking for the disc in every frame")
            disc_times = disc.scan_video(
                path,
                disc_finder,
                disc_step,
                spec.start_sec,
                spec.end_sec,
                disc_boxes,
                scene_cuts,
                net=disc_net_finder,
            )
            disc_fps = info.fps / disc_step
        else:
            disc_times, disc_fps = [t for _, t in processed], process_fps
            if disc_net_finder is not None:
                disc_net_finder.finish()
        disc_candidates = disc_net.candidates_of(
            profile.disc, disc_finder.candidates, disc_net_finder, info.height
        )
        flights = disc.link_flights(
            disc_candidates, disc_times, disc_finder.link_params(disc_fps, tuple(scene_cuts))
        )
        found = len(flights)
        flights = disc.drop_riders(flights, on_field, profile.disc)
        if found > len(flights):
            log.info("disc: %d flight(s) moving with a player dropped", found - len(flights))
        hooks.on_phase("finalizing", "following the disc back to the release")
        release.find_releases(flights, path, disc_finder, disc_times, disc_fps, scene_cuts)
        disc.assign_owners(flights, on_field, profile.disc)
        disc_doc = disc.to_document(
            flights,
            len(disc_candidates),
            disc_finder.header_params(round(disc_fps, 6))
            | (disc_net_finder.header_params() if disc_net_finder else {}),
            info.width,
            info.height,
        )
        log.info(
            "disc: %d candidates (%d noisy and %d repeated frames skipped), %d flights, "
            "%d followed back to a release",
            len(disc_candidates),
            disc_finder.noisy_frames,
            disc_finder.repeated_frames,
            len(flights),
            sum(1 for f in flights if f.release),
        )

    frames = output.build_frames(tracks, info.width, info.height, cams if profile.camera.enabled else None)
    thumbs: dict[int, bytes] = {}
    if profile.appearance.enabled:
        t_thumbs = time.perf_counter()
        for tr in tracks:
            jpeg = tr.looks.thumbnail()
            if jpeg is not None:
                thumbs[tr.track_id] = jpeg
        looks_sec += time.perf_counter() - t_thumbs
        log.info(
            "appearance: %d of %d tracks have a look, %d thumbnails, %.1fs",
            sum(1 for tr in tracks if tr.looks.vector() is not None),
            len(tracks),
            len(thumbs),
            looks_sec,
        )
    stats = {
        "frames_processed": len(processed),
        "detections": detections_total,
        "raw_tracks": raw_count,
        "stitched_joins": joins,
        "crossing_splits": swap_cuts,
        "dropped_short_tracks": dropped,
        "interpolated_boxes": interpolated,
    }
    wall = time.monotonic() - t_start
    header = {
        "schema": output.SCHEMA,
        "schema_version": output.SCHEMA_VERSION,
        "generated_at": datetime.now(UTC).isoformat(timespec="seconds"),
        "job": {
            "id": spec.job_id,
            "backend": spec.backend,
            "device": opened.choice.label,
            "worker_version": __version__,
            "wall_sec": round(wall, 2),
            "cost_usd": round(wall / 3600 * spec.rate_usd_per_hour, 4),
        },
        "video": {
            "source_name": path.name,
            "sha256": sha,
            "film_id": spec.film_id,
            "youtube_id": spec.youtube_id,
            "width": info.width,
            "height": info.height,
            "fps": info.fps,
            "time_base": info.time_base,
            "frame_count": info.frame_count or processed[-1][0] + 1,
            "duration_sec": info.duration_sec or processed[-1][1],
        },
        "sync": {"youtube_offset_sec": spec.youtube_offset_sec},
        "pipeline": {
            "footage_profile": {
                "name": profile.name,
                "expected_player_px": list(profile.footage.expected_player_px),
                "reference_height_px": profile.footage.reference_height_px,
                "expected_players_on_field": profile.footage.expected_players_on_field,
            },
            "detector": {
                "name": detector.info.name,
                "variant": detector.info.variant,
                "package": detector.info.package,
                "package_version": detector.info.package_version,
                "weights_sha256": detector.info.weights_sha256,
                "license": detector.info.license,
                "classes": list(detector.info.classes),
                "conf_threshold": profile.detector.conf_threshold,
                "input_px": detector.info.input_px,
                "precision": detector.info.precision,
                "runtime": detector.info.runtime,
            },
            "tiling": {
                "tile_px": grid.tile_px,
                "overlap": profile.tiling.overlap,
                "scale": scale,
                "tiles_per_frame": len(grid.tiles),
                "merge": "whole-first-nms",
                "merge_iou": profile.tiling.merge_iou,
                "roi": [list(p) for p in spec.roi] if spec.roi else None,
            },
            "filters": {
                "min_box_h_px": round(min_h, 2),
                "max_box_h_px": round(max_h, 2),
                "min_aspect": profile.filters.min_aspect,
                "max_aspect": profile.filters.max_aspect,
            },
            "tracker": {
                "name": tracker.info.name,
                "package": tracker.info.package,
                "package_version": tracker.info.package_version,
                "params": tracker.info.params,
            },
            "postprocess": {
                "stitch_max_gap_sec": pp.stitch_max_gap_sec,
                "stitch_max_dist_box_h": pp.stitch_max_dist_box_h,
                "stitch_max_overlap_sec": pp.stitch_max_overlap_sec,
                "interpolate_max_gap_sec": pp.interpolate_max_gap_sec,
                "min_track_sec": pp.min_track_sec,
            },
            "team_clustering": (
                {
                    "method": teams.METHOD,
                    "k": teams.K,
                    "version": teams.VERSION,
                    "min_samples": profile.teams.min_samples,
                }
                if profile.teams.enabled
                else None
            ),
            "process_fps": round(process_fps, 6),
            "frame_stride": stride,
            "window": {"start_sec": spec.start_sec, "end_sec": spec.end_sec},
        },
        "stats": stats,
        "scene_cuts": [round(t, 3) for t in scene_cuts],
        "tracks": output.track_summaries(tracks, team_estimates, looks=profile.appearance.enabled),
    }
    if profile.appearance.enabled:
        header["pipeline"]["appearance"] = {**appearance.header_params(), "wall_sec": round(looks_sec, 2)}
    if field_doc is not None:
        header["pipeline"]["field_filter"] = field_doc
    if profile.camera.enabled:
        header["pipeline"]["camera_motion"] = camera.header_params()
    if outline_doc is not None:
        header["pipeline"]["outlines"] = outline_doc
    if disc_doc is not None:
        header["disc"] = disc_doc
    written = output.write_result(
        out_dir, header, frames, window_start_sec=spec.start_sec, chunk_sec=spec.chunk_sec, thumbs=thumbs
    )
    log.info(
        "wrote %d tracks, %d frames, %d boxes in %.1fs (%s)",
        len(tracks),
        written.frames,
        written.dets,
        wall,
        ", ".join(f"{k}={v}" for k, v in stats.items()),
    )
    if isinstance(opened.detector, detcache.CheckpointDetector):
        opened.detector.finish()
    return PipelineResult(
        written=written, header=header, device=opened.choice.label, wall_sec=wall, stats=stats
    )
