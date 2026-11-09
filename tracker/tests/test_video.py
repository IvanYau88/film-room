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
