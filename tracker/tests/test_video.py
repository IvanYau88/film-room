from pathlib import Path

import av.logging

from film_room_tracker.video import cut, iter_frames, probe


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


def test_cut_copies_a_segment(synthetic_video: Path, tmp_path: Path) -> None:
    start = cut(synthetic_video, tmp_path / "part.mp4", start_sec=1.0, duration_sec=1.0)
    assert start == 1.0  # the synthetic video has a keyframe every second
    assert abs(probe(tmp_path / "part.mp4").duration_sec - 1.0) < 0.1
