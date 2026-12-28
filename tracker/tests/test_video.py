from pathlib import Path

import av.logging
import numpy as np
import pytest

from film_room_tracker.video import cut, iter_frames, iter_windows, probe

from .conftest import LIGHT, Player, set_mp4_rotation, write_synthetic_video


def test_decoding_switches_off_pyav_python_logging(synthetic_video: Path) -> None:
    """Regression: with PyAV's Python log callback on (AMD's torchvision for Windows turns it on), stopping
    decoding at the end of a window could deadlock. Opening a video must switch it off again."""
    av.logging.set_level(av.logging.ERROR)
    try:
        assert sum(1 for _ in iter_frames(synthetic_video, stride=2, end_sec=1.0)) == 15
        assert av.logging.get_level() is None
        av.logging.set_level(av.logging.ERROR)
        probe(synthetic_video)
        assert av.logging.get_level() is None
    finally:
        av.logging.set_level(None)


def test_probe_and_window(synthetic_video: Path) -> None:
    info = probe(synthetic_video)
    assert (info.width, info.height, info.fps, info.codec) == (320, 192, 30.0, "h264")
    frames = list(iter_frames(synthetic_video, stride=3, start_sec=1.0, end_sec=2.0))
    assert [f.index for f in frames] == list(range(30, 60, 3))
    assert all(1.0 <= f.t < 2.0 for f in frames) and frames[0].rgb.shape == (192, 320, 3)


def test_windows_are_read_by_seeking_and_keep_the_clock_of_iter_frames(synthetic_video: Path) -> None:
    every = {round(f.t, 4): f.rgb for f in iter_frames(synthetic_video, stride=1)}
    got = list(iter_windows(synthetic_video, [(1.5, 1.8), (0.2, 0.3), (1.5, 1.6)]))
    assert [n for n, _t, _rgb in got] == [0] * 10 + [1] * 4 + [2] * 4  # in the order the windows were given
    for _n, t, rgb in got:
        assert round(t, 4) in every and np.array_equal(rgb, every[round(t, 4)])
    first = [t for n, t, _ in got if n == 0]
    assert first[0] >= 1.5 and first[-1] <= 1.8
    assert list(iter_windows(synthetic_video, [])) == []


def _write_video(path: Path, container: str, fps: int, seconds: int) -> None:
    import av

    with av.open(str(path), "w", format=container) as out:
        stream = out.add_stream("libx264", rate=fps)
        stream.width, stream.height, stream.pix_fmt = 64, 32, "yuv420p"
        stream.options = {"preset": "ultrafast", "g": str(5 * fps)}
        for k in range(fps * seconds):
            img = np.zeros((32, 64, 3), np.uint8)
            img[:, k % 64] = 255
            for packet in stream.encode(av.VideoFrame.from_ndarray(img, format="rgb24")):
                out.mux(packet)
        for packet in stream.encode():
            out.mux(packet)


@pytest.mark.parametrize("container", ["mpegts", "mp4"])
def test_any_window_finds_what_a_full_read_finds(tmp_path: Path, container: str) -> None:
    """Seeking is an optimisation: for any window it must return exactly the frames a read from the start has
    there. 60 random windows per file, on a file with no seek index (MPEG-TS) and an indexed one."""
    import random

    path = tmp_path / f"film.{container}"
    _write_video(path, container, fps=30, seconds=30)
    every = [round(f.t, 4) for f in iter_frames(path, stride=1)]
    rng = random.Random(7)
    starts = [rng.uniform(0, 29.5) for _ in range(60)]
    windows = sorted((s, s + rng.uniform(0.02, 1.5)) for s in starts)
    found: dict[int, list[float]] = {}
    for n, t, _rgb in iter_windows(path, windows):
        found.setdefault(n, []).append(round(t, 4))
    for n, (start, end) in enumerate(windows):
        expected = [t for t in every if start <= t <= end]
        assert found.get(n, []) == expected, f"window {n} {start:.3f}-{end:.3f}"


def test_windows_are_found_in_a_file_with_no_seek_index(tmp_path: Path) -> None:
    """YouTube's downloads can be MPEG-TS (named .mp4), where a seek lands seconds after its target."""
    import av

    path = tmp_path / "youtube.mp4"
    fps, seconds = 30, 40
    with av.open(str(path), "w", format="mpegts") as out:
        stream = out.add_stream("libx264", rate=fps)
        stream.width, stream.height, stream.pix_fmt = 64, 32, "yuv420p"
        stream.options = {"preset": "ultrafast", "g": str(5 * fps)}
        for k in range(fps * seconds):
            img = np.zeros((32, 64, 3), np.uint8)
            img[:, k % 64] = 255
            for packet in stream.encode(av.VideoFrame.from_ndarray(img, format="rgb24")):
                out.mux(packet)
        for packet in stream.encode():
            out.mux(packet)
    every = {round(f.t, 3) for f in iter_frames(path, stride=1)}
    for start in [0.0, 3.0, 12.2, 30.4, 39.8]:
        got = [t for _n, t, _rgb in iter_windows(path, [(start, start + 0.1)])]
        assert got, f"nothing found at {start} s"
        assert all(start <= t <= start + 0.1 and round(t, 3) in every for t in got)


def test_cut_copies_a_segment(synthetic_video: Path, tmp_path: Path) -> None:
    start = cut(synthetic_video, tmp_path / "part.mp4", start_sec=1.0, duration_sec=1.0)
    assert start == 1.0  # the synthetic video has a keyframe every second
    assert abs(probe(tmp_path / "part.mp4").duration_sec - 1.0) < 0.1


@pytest.mark.parametrize(
    ("clockwise", "size", "box"),
    [(90, (64, 96), (48, 8, 8, 16)), (180, (96, 64), (72, 48, 16, 8)), (270, (64, 96), (8, 72, 8, 16))],
)
def test_rotated_files_decode_upright(
    tmp_path: Path, clockwise: int, size: tuple[int, int], box: tuple[int, int, int, int]
) -> None:
    path = write_synthetic_video(
        tmp_path / "rotated.mp4", [Player(8, 8, 0, 0, 16, 8, LIGHT)], seconds=0.5, size=(96, 64)
    )
    set_mp4_rotation(path, clockwise, (96, 64))

    info = probe(path)
    assert (info.width, info.height) == size

    frame = next(iter_frames(path))
    assert frame.rgb.shape == (size[1], size[0], 3)
    ys, xs = np.nonzero(frame.rgb.max(axis=2) >= 96)
    found = (xs.min(), ys.min(), xs.max() + 1 - xs.min(), ys.max() + 1 - ys.min())
    assert found == pytest.approx(box, abs=2)


def test_a_frame_stamped_before_the_one_before_it_keeps_its_place(tmp_path: Path) -> None:
    """Regression: YouTube's segmented downloads stamp one frame of every segment with the segment's start,
    so time ran backwards there and the disc finder divided by zero."""
    path = tmp_path / "segments.mp4"
    with av.open(str(path), "w") as out:
        stream = out.add_stream("libx264", rate=30)
        stream.width, stream.height, stream.pix_fmt = 64, 64, "yuv420p"
        stream.options = {"preset": "ultrafast", "g": "30"}
        packets = []
        for k in range(60):
            packets += stream.encode(
                av.VideoFrame.from_ndarray(np.full((64, 64, 3), k * 4, np.uint8), "rgb24")
            )
        for k, packet in enumerate(packets + stream.encode()):
            packet.dts = packet.pts - 10 * int(1 / 30 / packet.time_base)
            if k % 30 == 4:
                packet.pts -= 4 * int(1 / 30 / packet.time_base)
            out.mux(packet)
    want = [k / 30 for k in range(60)]
    assert [f.t for f in iter_frames(path)] == pytest.approx(want, abs=1e-3)
    assert [t for _n, t, _rgb in iter_windows(path, [(0.95, 1.31)])] == pytest.approx(want[29:40], abs=1e-3)
