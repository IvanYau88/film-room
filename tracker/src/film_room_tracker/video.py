"""Video access through PyAV (bundled FFmpeg, no system install).

Timestamps come from each frame's presentation timestamp, measured from the first frame, so they stay
right on variable-frame-rate files and line up with playback time of the same file.
"""

from __future__ import annotations

import hashlib
from collections.abc import Callable, Iterator
from dataclasses import dataclass
from fractions import Fraction
from pathlib import Path

import av
import av.logging
import numpy as np


@dataclass(frozen=True)
class VideoInfo:
    path: Path
    width: int
    height: int
    fps: float
    time_base: str
    frame_count: int  # container estimate until the whole file is decoded
    duration_sec: float
    codec: str


@dataclass
class Frame:
    index: int  # source frame index (0-based, counting every decoded frame)
    t: float  # seconds from the first frame
    rgb: np.ndarray  # H x W x 3 uint8


class UnsupportedVideo(ValueError):
    pass


def _open(path: Path, mode: str = "r") -> av.container.Container:
    """Open a container with PyAV's Python log callback switched off.

    With the callback on, FFmpeg's decoder threads call into Python to log while closing a decoder early
    (the end of a window) waits on those threads with the GIL held: a deadlock. AMD's torchvision build
    for Windows switches the callback on when it is imported, so it is switched off again before every
    open; FFmpeg's own messages are not needed.
    """
    if av.logging.get_level() is not None:
        av.logging.set_level(None)
    return av.open(str(path), mode)


def _first_frame_rotation(container: av.container.InputContainer, stream: av.video.stream.VideoStream) -> int:
    for frame in container.decode(stream):
        return round(frame.rotation) % 360
    return 0


def probe(path: Path) -> VideoInfo:
    with _open(path) as container:
        if not container.streams.video:
            raise ValueError(f"{path.name} has no video stream")
        s = container.streams.video[0]
        rate = s.average_rate or s.guessed_rate or Fraction(30)
        fps = float(rate)
        if s.duration is not None and s.time_base is not None:
            duration = float(s.duration * s.time_base)
        elif container.duration is not None:
            duration = container.duration / av.time_base
        else:
            duration = 0.0
        frames = s.frames or round(duration * fps)
        w, h = s.codec_context.width, s.codec_context.height
        codec = s.codec_context.name
        time_base = str(s.time_base)
        rotation = _first_frame_rotation(container, s)
        if rotation:
            # Drone files are stored upright. Rather than guess the display-matrix sign convention,
            # refuse rotated files clearly; re-export them upright first.
            raise UnsupportedVideo(
                f"{path.name} carries a {rotation} degree rotation flag; rotated videos are not supported"
            )
        return VideoInfo(
            path=path,
            width=w,
            height=h,
            fps=round(fps, 6),
            time_base=time_base,
            frame_count=int(frames),
            duration_sec=round(duration, 3),
            codec=codec,
        )


def iter_frames(
    path: Path,
    stride: int = 1,
    start_sec: float = 0.0,
    end_sec: float | None = None,
) -> Iterator[Frame]:
    """Every `stride`-th decoded frame (by source index) with start_sec <= t < end_sec."""
    if stride < 1:
        raise ValueError("stride must be >= 1")
    with _open(path) as container:
        s = container.streams.video[0]
        s.thread_type = "AUTO"
        tb = s.time_base
        first_pts: int | None = None
        index = -1
        for frame in container.decode(s):
            index += 1
            pts = frame.pts if frame.pts is not None else frame.dts
            if first_pts is None:
                first_pts = pts if pts is not None else 0
            t = float((pts - first_pts) * tb) if pts is not None else index / float(s.average_rate or 30)
            if end_sec is not None and t >= end_sec:
                break
            if t < start_sec or index % stride:
                continue
            yield Frame(index=index, t=t, rgb=frame.to_ndarray(format="rgb24"))


def sha256_file(path: Path, on_progress: Callable[[int, int], None] | None = None) -> str:
    total = path.stat().st_size
    h = hashlib.sha256()
    done = 0
    with path.open("rb") as f:
        for block in iter(lambda: f.read(8 << 20), b""):
            h.update(block)
            done += len(block)
            if on_progress:
                on_progress(done, total)
    return h.hexdigest()


def cut(src: Path, dest: Path, start_sec: float, duration_sec: float) -> float:
    """Copy a segment without re-encoding, starting at the keyframe at or before start_sec.

    Returns the actual start time in the source (the keyframe), so callers can map times back.
    """
    with _open(src) as inp, _open(dest, "w") as out:
        vin = inp.streams.video[0]
        vout = out.add_stream_from_template(vin)
        ain = inp.streams.audio[0] if inp.streams.audio else None
        aout = out.add_stream_from_template(ain) if ain is not None else None
        inp.seek(int(start_sec / vin.time_base), stream=vin, backward=True, any_frame=False)
        actual_start: float | None = None
        offsets: dict[int, int] = {}
        streams = [vin] + ([ain] if ain is not None else [])
        for packet in inp.demux(*streams):
            if packet.dts is None or packet.pts is None:
                continue
            is_video = packet.stream.index == vin.index
            t = float(packet.pts * packet.time_base)
            if is_video and actual_start is None:
                if not packet.is_keyframe:
                    continue
                actual_start = t
            if actual_start is None:
                continue
            if t >= actual_start + duration_sec:
                if is_video:
                    break
                continue
            if t < actual_start:
                continue
            base = offsets.setdefault(packet.stream.index, packet.dts)
            packet.pts -= base
            packet.dts -= base
            packet.stream = vout if is_video else aout
            out.mux(packet)
        if actual_start is None:
            raise ValueError(f"no keyframe found after {start_sec}s in {src.name}")
        return actual_start
