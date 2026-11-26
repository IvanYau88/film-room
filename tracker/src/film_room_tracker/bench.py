"""`tracker bench`: detector throughput and agreement on real frames, per device, precision and batch size.

Runs the tiled detection step of the pipeline (resize, tile, detect, merge, filter) on frames sampled
from a video. The first configuration that runs at FP32 is the reference; every other configuration
reports how closely it reproduces the reference's boxes (that is how FP16 was checked against FP32).
"""

from __future__ import annotations

import logging
import time
from pathlib import Path
from typing import Any

import numpy as np

from film_room_tracker import tiling, video
from film_room_tracker.detection import BoxFilter, Detector
from film_room_tracker.devices import (
    AUTO_ORDER,
    DeviceChoice,
    DeviceRequest,
    DeviceUnavailable,
    build_detector,
    probe,
    warm_up,
)
from film_room_tracker.evaluate import detection_agreement
from film_room_tracker.gpu import GpuGate
from film_room_tracker.profiles import FootageProfile

log = logging.getLogger(__name__)


def sample_frames(path: Path, count: int, start_sec: float, end_sec: float | None) -> list[video.Frame]:
    info = video.probe(path)
    end = min(end_sec, info.duration_sec) if end_sec else info.duration_sec
    total = max(1, int((end - start_sec) * info.fps))
    stride = max(1, total // count)
    frames = []
    for frame in video.iter_frames(path, stride=stride, start_sec=start_sec, end_sec=end):
        frames.append(frame)
        if len(frames) >= count:
            break
    return frames


def _peak_vram_gib(reset: bool = False) -> float | None:
    try:
        import torch
    except ImportError:
        return None
    if not torch.cuda.is_available():
        return None
    if reset:
        torch.cuda.reset_peak_memory_stats()
        return None
    return round(torch.cuda.max_memory_allocated() / 2**30, 2)


def _run_config(
    det: Detector,
    batch_size: int,
    frames: list[video.Frame],
    profile: FootageProfile,
    gate: GpuGate | None = None,
) -> tuple[dict[str, Any], list[tuple[np.ndarray, np.ndarray]]]:
    h, w = frames[0].rgb.shape[:2]
    scale = profile.tile_scale(h)
    grid = tiling.make_grid(w, h, scale, det.info.input_px, profile.tiling.overlap)
    min_h, max_h = profile.box_height_range(h)
    box_filter = BoxFilter(min_h, max_h, profile.filters.min_aspect, profile.filters.max_aspect)
    if hasattr(det, "batch_size"):
        det.batch_size = batch_size
    prepared = [tiling.cut_tiles(tiling.resize_frame(f.rgb, grid), grid) for f in frames]
    if gate is not None:
        gate.enter(pause=det.pause)
    det.detect(prepared[0], profile.detector.conf_threshold)  # warm the batch shape
    _peak_vram_gib(reset=True)
    detections: list[tuple[np.ndarray, np.ndarray]] = []
    detect_sec = 0.0
    total_sec = 0.0
    for tiles in prepared:
        if gate is not None:
            gate.enter(pause=det.pause)
        t0 = time.perf_counter()
        per_tile = det.detect(tiles, profile.detector.conf_threshold)
        detect_sec += time.perf_counter() - t0
        boxes, conf = tiling.merge_tile_detections(
            grid, [(d.xyxy, d.conf) for d in per_tile], profile.tiling.merge_iou
        )
        detections.append(box_filter.apply(boxes, conf))
        total_sec += time.perf_counter() - t0
    n_tiles = len(prepared) * len(grid.tiles)
    return (
        {
            "tiles_per_frame": len(grid.tiles),
            "scale": scale,
            "ms_per_tile": round(detect_sec / n_tiles * 1000, 2),
            "ms_per_frame": round(total_sec / len(prepared) * 1000, 1),
            "boxes_per_frame": round(sum(len(c) for _, c in detections) / len(detections), 2),
            "peak_vram_gib": _peak_vram_gib(),
        },
        detections,
    )


def _probe_requested(devices: list[DeviceRequest]) -> tuple[list[DeviceChoice], list[dict[str, Any]]]:
    """Probe each request; `auto` takes the first of AUTO_ORDER that works and reports the ones before it."""
    choices: list[DeviceChoice] = []
    unavailable: list[dict[str, Any]] = []
    for device in devices:
        for kind in AUTO_ORDER if device == "auto" else (device,):
            try:
                choices.append(probe(kind))
                break
            except DeviceUnavailable as e:
                unavailable.append({"device": kind, "error": str(e)})
    return choices, unavailable


def run_bench(
    source: Path,
    profile: FootageProfile,
    variant: str,
    models_dir: Path,
    devices: list[DeviceRequest],
    precisions: list[str],
    batch_sizes: list[int],
    frame_count: int = 30,
    start_sec: float = 0.0,
    end_sec: float | None = None,
    gate: GpuGate | None = None,
) -> dict[str, Any]:
    info = video.probe(source)
    frames = sample_frames(source, frame_count, start_sec, end_sec)
    choices, results = _probe_requested(devices)
    reference: list[tuple[np.ndarray, np.ndarray]] | None = None
    reference_name: str | None = None
    for choice in choices:
        fp16_ok = choice.is_torch_gpu or choice.kind in ("tensorrt", "openvino-gpu")
        for precision in precisions:
            if precision == "fp16" and not fp16_ok:
                continue
            gpu_gate = gate if choice.is_gpu else None
            try:
                if gpu_gate is not None:
                    gpu_gate.enter()
                det = build_detector(choice, "rfdetr", variant, precision, models_dir)  # type: ignore[arg-type]
            except Exception as e:
                if gpu_gate is not None:
                    gpu_gate.close()
                results.append(
                    {"device": choice.label, "precision": precision, "error": f"{type(e).__name__}: {e}"}
                )
                continue
            try:
                single_ms = warm_up(det)
                for batch in batch_sizes:
                    stats, dets = _run_config(det, batch, frames, profile, gpu_gate)
                    name = f"{choice.kind}/{det.info.runtime.split()[0]}/{precision}/b{batch}"
                    row: dict[str, Any] = {
                        "config": name,
                        "device": choice.label,
                        "runtime": det.info.runtime,
                        "precision": precision,
                        "batch_size": batch,
                        "single_tile_warm_ms": round(single_ms, 2),
                        **stats,
                    }
                    if reference is None and precision == "fp32":
                        reference, reference_name = dets, name
                        row["agreement"] = "reference"
                    elif reference is not None:
                        row["agreement"] = detection_agreement(reference, dets)
                    results.append(row)
                    log.info("bench %s: %s", name, {k: v for k, v in row.items() if k != "agreement"})
            finally:
                try:
                    det.close()
                finally:
                    if gpu_gate is not None:
                        gpu_gate.close()
    fps = info.fps
    return {
        "video": {"name": source.name, "width": info.width, "height": info.height, "fps": fps},
        "profile": profile.name,
        "variant": variant,
        "frames_sampled": len(frames),
        "reference": reference_name,
        "results": results,
        "estimate": _game_estimate(results, fps, profile.tracker.process_fps),
    }


def _game_estimate(results: list[dict[str, Any]], fps: float, process_fps: float) -> dict[str, Any] | None:
    timed = [r for r in results if "ms_per_frame" in r]
    if not timed:
        return None
    best = min(timed, key=lambda r: r["ms_per_frame"])
    stride = max(1, round(fps / process_fps))
    frames_per_hour = 3600 * fps / stride
    return {
        "fastest_config": best["config"],
        "process_hz": round(fps / stride, 3),
        "detection_hours_per_game_hour": round(frames_per_hour * best["ms_per_frame"] / 1000 / 3600, 2),
    }


def format_table(report: dict[str, Any]) -> str:
    lines = [
        f"bench on {report['video']['name']} ({report['video']['width']}x{report['video']['height']}), "
        f"profile {report['profile']}, rf-detr-{report['variant']}, {report['frames_sampled']} frames",
        f"{'config':34} {'tiles':>5} {'ms/tile':>8} {'ms/frame':>9} {'boxes':>6} {'VRAM GiB':>8}"
        "  agreement vs reference",
    ]
    for r in report["results"]:
        if "error" in r:
            lines.append(f"{r.get('device', '?')!s:34} {r.get('precision', '')} unavailable: {r['error']}")
            continue
        agree = r.get("agreement")
        if isinstance(agree, dict):
            agree = (
                f"recall {agree['recall_vs_reference']:.3f} "
                f"(conf>={agree['strong_conf']}: {agree['strong_recall_vs_reference']:.3f}, "
                f"best missed {agree['missed_max_conf']}), "
                f"precision {agree['precision_vs_reference']:.3f}, "
                f"IoU {agree['mean_iou']}, |dconf| {agree['mean_abs_conf_delta']}"
            )
        lines.append(
            f"{r['config']:34} {r['tiles_per_frame']:>5} {r['ms_per_tile']:>8} {r['ms_per_frame']:>9} "
            f"{r['boxes_per_frame']:>6} {r['peak_vram_gib']!s:>8}  {agree}"
        )
    est = report.get("estimate")
    if est:
        lines.append(
            f"fastest: {est['fastest_config']}; at {est['process_hz']} Hz one hour of footage needs about "
            f"{est['detection_hours_per_game_hour']} h of detection (decode and tracking overlap with it)"
        )
    return "\n".join(lines)
