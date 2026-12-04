"""The disc network (`disc_net.py`): its plain-numpy parts always, training and finding with PyTorch only when
TRACKER_TEST_ML is set (they train a tiny network on the CPU for a few seconds)."""

from __future__ import annotations

import math
import os
from fractions import Fraction
from pathlib import Path

import av
import numpy as np
import pytest

from film_room_tracker import disc, disc_net
from film_room_tracker.disc import DiscCandidate
from film_room_tracker.disc_eval import Label, LabelFile, save_labels
from film_room_tracker.profiles import DiscSection

FPS = 30
SIZE = (320, 192)


def disc_at(t: float) -> tuple[float, float] | None:
    """A white disc flying left to right between 0.5 s and 2.5 s, every second throw of a 3 s cycle."""
    s = t % 3.0
    if not 0.5 <= s < 2.5:
        return None
    return 30 + (s - 0.5) * 120, 60 + 30 * math.sin((s - 0.5) * 1.5)


def write_disc_video(path: Path, seconds: float = 6.0) -> Path:
    width, height = SIZE
    with av.open(str(path), "w") as out:
        stream = out.add_stream("libx264", rate=Fraction(FPS))
        stream.width, stream.height, stream.pix_fmt = width, height, "yuv420p"
        stream.options = {"crf": "10", "preset": "ultrafast", "g": str(FPS)}
        for k in range(round(seconds * FPS)):
            t = k / FPS
            img = np.full((height, width, 3), (40, 90, 40), dtype=np.uint8)
            img[150:180, 200:212] = (230, 230, 230)  # a standing white shirt: bright, but never moves
            xy = disc_at(t)
            if xy is not None:
                import cv2

                cv2.circle(img, (round(xy[0]), round(xy[1])), 3, (250, 250, 250), -1)
            for packet in stream.encode(av.VideoFrame.from_ndarray(img, format="rgb24")):
                out.mux(packet)
        for packet in stream.encode():
            out.mux(packet)
    return path


def label_video(path: Path, seconds: float = 6.0) -> LabelFile:
    from film_room_tracker import video

    labels = []
    for k in range(round(seconds * FPS)):
        t = k / FPS
        xy = disc_at(t)
        labels.append(Label(i=k, t=t, state="flight" if xy else "none", xy=xy))
    return LabelFile(
        video={
            "name": path.name,
            "sha256": video.sha256_file(path),
            "width": SIZE[0],
            "height": SIZE[1],
            "fps": FPS,
        },
        labels=labels,
    )


# ---------------------------------------------------------------------------------------- plain numpy


def test_the_target_peaks_at_the_disc_and_is_empty_without_one() -> None:
    t = disc_net.heatmap_target(40, 60, (20.0, 10.0))
    assert t[10, 20] == pytest.approx(1.0)
    assert t[10, 30] < 0.01
    assert disc_net.heatmap_target(40, 60, None).max() == 0.0
    # A disc at the edge of a crop still gets the part of its peak that is inside.
    assert disc_net.heatmap_target(40, 60, (0.0, 0.0))[0, 0] == pytest.approx(1.0)


def test_a_held_disc_is_left_out_of_the_loss() -> None:
    m = disc_net.ignore_mask(40, 60, (20.0, 10.0))
    assert m[10, 20] == 0.0
    assert m[35, 55] == 1.0
    assert disc_net.ignore_mask(40, 60, None).min() == 1.0


def test_peaks_are_the_blobs_above_the_threshold_strongest_first() -> None:
    heat = disc_net.heatmap_target(50, 80, (20.0, 15.0)) * 0.6 + disc_net.heatmap_target(50, 80, (60.0, 30.0))
    found = disc_net.peaks(heat, 0.5)
    assert [(round(p.x), round(p.y)) for p in found] == [(60, 30), (20, 15)]
    assert found[0].score == pytest.approx(1.0)
    assert [round(p.x) for p in disc_net.peaks(heat, 0.7)] == [60]
    assert disc_net.peaks(np.zeros((5, 5), np.float32), 0.5) == []


def test_the_input_holds_three_frames_and_which_way_the_brightness_changed() -> None:
    dark = np.zeros((4, 4, 3), np.uint8)
    lit = dark.copy()
    lit[1, 1] = 255
    x = disc_net.net_input(dark, lit, dark)
    assert x.shape == (4, 4, disc_net.IN_CHANNELS)
    assert x[1, 1, 9] == pytest.approx(1.0, abs=1e-3)  # brighter than the frame before
    assert x[1, 1, 10] == pytest.approx(-1.0, abs=1e-3)  # gone in the frame after
    assert x[0, 0, 9] == 0.0


def test_frames_are_shrunk_to_1080_and_spaced_a_thirtieth_of_a_second() -> None:
    assert disc_net.work_scale(2160) == 0.5
    assert disc_net.work_scale(720) == 1.0
    assert disc_net.frame_gap(30.0) == 1
    assert disc_net.frame_gap(60.0) == 2
    assert disc_net.frame_gap(15.0) == 1


def test_crops_hold_the_disc_away_from_their_edges() -> None:
    labels = LabelFile(
        video={},
        labels=[
            Label(0, 0.0, "flight", (500.0, 300.0)),
            Label(1, 0.03, "none"),
            Label(2, 0.07, "held", (5.0, 5.0)),
        ],
    )
    rng = np.random.default_rng(1)
    crops = disc_net.plan_crops(labels, 0.5, (960, 540), 128, rng, per_flight=3)
    assert [i for i, _, _ in crops] == [0, 0, 0, 0, 1, 2]
    for _, x0, y0 in crops[:3]:
        assert x0 + 24 <= 250 <= x0 + 128 - 24
        assert y0 + 24 <= 150 <= y0 + 128 - 24
    assert all(0 <= x0 <= 960 - 128 and 0 <= y0 <= 540 - 128 for _, x0, y0 in crops)


def test_validation_frames_are_whole_ten_second_stretches() -> None:
    assert not disc_net.is_val(39.9)
    assert disc_net.is_val(40.0)
    assert disc_net.is_val(49.9)
    assert not disc_net.is_val(50.0)


def test_one_peak_near_the_disc_is_a_hit_and_the_rest_are_false() -> None:
    p = [disc_net.Peak(10, 10, 0.9, 4), disc_net.Peak(50, 50, 0.6, 4)]
    assert disc_net.match(p, (11.0, 9.0), 3.0) == (1, 0, 1)
    assert disc_net.match(p, (90.0, 90.0), 3.0) == (0, 1, 2)
    assert disc_net.match(p, (math.nan, math.nan), 3.0) == (0, 0, 2)


def test_both_finders_together_keep_the_motion_finders_point() -> None:
    m = [DiscCandidate(i=5, t=0.2, x=100, y=50, area=12, luma=200)]
    n = [
        DiscCandidate(i=5, t=0.2, x=102, y=51, area=9, luma=190, source="net"),
        DiscCandidate(i=6, t=0.23, x=110, y=52, area=9, luma=190, source="net"),
    ]
    merged = disc_net.merge_candidates(m, n, radius=4.0)
    assert [(c.i, c.source) for c in merged] == [(5, "motion"), (6, "net")]
    section = DiscSection(enabled=True, method="net", net_model="x.pt")
    assert disc_net.candidates_of(section, m, None, 1080) == m


def test_the_network_needs_a_model_file() -> None:
    with pytest.raises(ValueError, match="net_model"):
        disc_net.finder_for(DiscSection(enabled=True, method="both"), 320, 192, 30.0)
    assert disc_net.finder_for(DiscSection(enabled=True), 320, 192, 30.0) is None


def test_the_motion_finders_noise_checks_spare_a_flight_the_network_saw() -> None:
    """Tiny, faint candidates during a camera move: noise from the motion finder, kept from the network."""

    def flight(source: str) -> list[DiscCandidate]:
        return [
            DiscCandidate(
                i=k, t=k / 30, x=100 + 10 * k, y=200, area=2, luma=120, camera_shift=5.0, source=source
            )
            for k in range(10)
        ]

    finder = disc.DiscFinder(DiscSection(enabled=True), 1920, 1080, 1080, 40.0)
    p = finder.link_params(30.0)
    times = [k / 30 for k in range(10)]
    assert disc.link_flights(flight("motion"), times, p) == []
    assert len(disc.link_flights(flight("net"), times, p)) == 1


class _FakeNet:
    def __init__(self) -> None:
        self.updates: list[int] = []
        self.resets = 0
        self.finished = 0

    def update(self, rgb: np.ndarray, i: int, t: float, boxes: np.ndarray) -> None:
        self.updates.append(i)

    def reset(self) -> None:
        self.resets += 1

    def finish(self) -> None:
        self.finished += 1


def test_the_scan_feeds_the_network_and_skips_the_motion_finder_when_only_the_network_is_used(
    tmp_path: Path,
) -> None:
    path = write_disc_video(tmp_path / "d.mp4", seconds=1.0)
    finder = disc.DiscFinder(DiscSection(enabled=True, method="net", net_model="x.pt"), *SIZE, 192, 30.0)
    net = _FakeNet()
    seen = disc.scan_video(path, finder, 1, 0.0, None, {}, scene_cuts=[0.5], net=net)
    assert net.updates == list(range(len(seen)))
    assert (net.resets, net.finished) == (1, 1)
    assert finder.candidates == [] and finder.noisy_frames == 0


def test_crops_are_cut_from_the_labelled_frames_of_the_video(tmp_path: Path) -> None:
    path = write_disc_video(tmp_path / "d.mp4", seconds=2.0)
    save_labels(tmp_path / "d.labels.json", label_video(path, seconds=2.0))
    crops, shas = disc_net.build_crops(
        [(tmp_path / "d.labels.json", path)], tmp_path / "crops.npy", crop=64, per_flight=1
    )
    flights = sum(1 for k in range(60) if disc_at(k / FPS))
    # One crop per labelled frame and one more per flight frame, less the first and last frame (no neighbour).
    assert len(crops) == 60 + flights - 2 - (1 if disc_at(59 / FPS) else 0)
    assert len(shas) == 1
    k = int(np.flatnonzero(np.isfinite(crops.disc[:, 0]))[0])
    x, y = (round(v) for v in crops.disc[k])
    assert crops.frames[k][y, x, 3:6].min() > 200  # the middle frame shows the disc where it is labelled


def test_crops_refuse_a_video_the_labels_were_not_made_on(tmp_path: Path) -> None:
    a = write_disc_video(tmp_path / "a.mp4", seconds=1.0)
    b = write_disc_video(tmp_path / "b.mp4", seconds=1.5)
    save_labels(tmp_path / "a.labels.json", label_video(a, seconds=1.0))
    with pytest.raises(ValueError, match="not the video"):
        disc_net.build_crops([(tmp_path / "a.labels.json", b)], tmp_path / "c.npy")


# --------------------------------------------------------------------------------------------- PyTorch


def _torch_ok() -> bool:
    if not os.environ.get("TRACKER_TEST_ML"):
        return False
    try:
        import torch  # noqa: F401
    except ImportError:
        return False
    return True


@pytest.mark.ml
@pytest.mark.skipif(not _torch_ok(), reason="needs PyTorch and TRACKER_TEST_ML=1")
def test_a_network_trained_on_labelled_throws_finds_the_disc(tmp_path: Path) -> None:
    path = write_disc_video(tmp_path / "d.mp4", seconds=9.0)
    save_labels(tmp_path / "d.labels.json", label_video(path, seconds=9.0))
    model = tmp_path / "disc.pt"
    report = disc_net.train(
        [(tmp_path / "d.labels.json", path)], model, epochs=5, batch=8, base=8, per_flight=2
    )
    assert report["with_disc"] > 50 and report["val_crops"] == 0  # too short to keep any back
    info = disc_net.model_info(model)
    assert info["method"] == "tracknet" and len(info["id"]) == 12

    section = DiscSection(enabled=True, method="net", net_model=str(model), net_threshold=0.3)
    net = disc_net.finder_for(section, *SIZE, float(FPS))
    assert net is not None
    finder = disc.DiscFinder(section, *SIZE, 192, 30.0)
    disc.scan_video(path, finder, 1, 0.0, 3.0, {}, net=net)
    hits = [c for c in net.candidates if (xy := disc_at(c.t)) and math.hypot(c.x - xy[0], c.y - xy[1]) < 6]
    # Only the plumbing is checked: a network this small and this briefly trained still fires on the edges
    # of the standing shirt too, so how few false points it gives is for disc-score on real labels.
    assert len(hits) > 20
    assert all(c.source == "net" for c in net.candidates)
