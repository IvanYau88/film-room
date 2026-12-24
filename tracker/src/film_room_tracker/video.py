"""Video access through PyAV (bundled FFmpeg, no system install).

Timestamps come from each frame's presentation timestamp, measured from the first frame, so they stay
right on variable-frame-rate files and line up with playback time of the same file. Frames and sizes
are upright: a file's rotation metadata is already applied, so boxes need no further correction.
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
    width: int  # upright, after rotation metadata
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
    rgb: np.ndarray  # H x W x 3 uint8, upright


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


def _quarter_turns(frame: av.VideoFrame) -> int:
    """Counter-clockwise quarter turns that bring a decoded frame upright, from its display matrix."""
    turns, rest = divmod(round(frame.rotation), 90)
    if rest:
        raise UnsupportedVideo(f"a {frame.rotation} degree rotation flag is not a quarter turn")
    return turns % 4


def _first_frame_turns(container: av.container.InputContainer, stream: av.video.stream.VideoStream) -> int:
    for frame in container.decode(stream):
        return _quarter_turns(frame)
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
        if _first_frame_turns(container, s) % 2:
            w, h = h, w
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


def _in_order(t: float, last: float | None, fps: float) -> float:
    """A frame's time, or one frame after the last one when the file says it comes before it.

    YouTube's segmented downloads stamp one frame of every 6 s segment with the segment's start; the frames
    around it are right and leave its place free.
    """
    return t if last is None or t > last else last + 1 / fps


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
        fps = float(s.average_rate or 30)
        first_pts: int | None = None
        last: float | None = None
        index = -1
        for frame in container.decode(s):
            index += 1
            pts = frame.pts if frame.pts is not None else frame.dts
            if first_pts is None:
                first_pts = pts if pts is not None else 0
            t = float((pts - first_pts) * tb) if pts is not None else index / fps
            last = t = _in_order(t, last, fps)
            if end_sec is not None and t >= end_sec:
                break
            if t < start_sec or index % stride:
                continue
            rgb = frame.to_ndarray(format="rgb24")
            turns = _quarter_turns(frame)
            if turns:
                rgb = np.rot90(rgb, turns).copy()
            yield Frame(index=index, t=t, rgb=rgb)


#: First step back when a seek lands after its target (it doubles each try).
SEEK_BACK_SEC = 2.0


def iter_windows(path: Path, windows: list[tuple[float, float]]) -> Iterator[tuple[int, float, np.ndarray]]:
    """Every decoded frame inside each (start_sec, end_sec) window, as (window index, t, upright RGB).

    Times are on the same clock as `iter_frames` (seconds from the first frame). Each window is reached by
    seeking to the keyframe before it, so a few short windows in a long file cost a few short decodes.
    Windows are visited in the order given and a frame inside two windows is yielded for each.
    """
    if not windows:
        return
    with _open(path) as first:  # the clock starts at the first frame; a seek loses sight of it
        s0 = first.streams.video[0]
        first_pts: int | None = None
        for frame in first.decode(s0):
            first_pts = frame.pts if frame.pts is not None else frame.dts
            break
    base = first_pts or 0
    with _open(path) as container:
        s = container.streams.video[0]
        s.thread_type = "AUTO"
        tb = s.time_base
        fps = float(s.average_rate or 30)

        def first_time() -> float | None:
            for frame in container.decode(s):
                pts = frame.pts if frame.pts is not None else frame.dts
                if pts is not None:
                    return float((pts - base) * tb)
            return None

        for n, (start, end) in enumerate(windows):
            # A file with no seek index (YouTube's MPEG-TS downloads) lands after the target: aim earlier
            # until the first frame is at or before the window, or start from the beginning.
            back = 0.0
            while True:
                target = max(0.0, start - back)
                if target <= 0.0:
                    container.seek(0)  # the file's start (a stream seek to the first frame can miss it too)
                    break
                container.seek(base + int(target / tb), stream=s, backward=True, any_frame=False)
                first = first_time()
                if first is not None and first <= start:
                    container.seek(base + int(target / tb), stream=s, backward=True, any_frame=False)
                    break
                back = SEEK_BACK_SEC if back == 0.0 else back * 2
            last: float | None = None
            for frame in container.decode(s):
                pts = frame.pts if frame.pts is not None else frame.dts
                if pts is None:
                    continue
                last = t = _in_order(float((pts - base) * tb), last, fps)
                if t > end:
                    break
                if t < start:
                    continue
                rgb = frame.to_ndarray(format="rgb24")
                turns = _quarter_turns(frame)
                if turns:
                    rgb = np.rot90(rgb, turns).copy()
                yield n, t, rgb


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
