import base64
import json
from pathlib import Path

import cv2
import numpy as np
import pytest

from film_room_tracker import venue

LENGTH, WIDTH = 100.0, 37.0
PX_PER_M = 10
MARGIN_M = 15


def _ground(seed: int = 0) -> np.ndarray:
    """A field seen from straight above: dark grass with wear, paint lines and cones, plus its runoff."""
    rng = np.random.default_rng(seed)
    w = int((LENGTH + 2 * MARGIN_M) * PX_PER_M)
    h = int((WIDTH + 2 * MARGIN_M) * PX_PER_M)
    img = np.full((h, w, 3), (30, 70, 35), np.uint8)
    for _ in range(2500):  # worn patches and divots: the texture SIFT finds
        x, y = int(rng.integers(0, w)), int(rng.integers(0, h))
        r = int(rng.integers(2, 9))
        shade = int(rng.integers(20, 110))
        cv2.circle(img, (x, y), r, (shade, shade + 25, shade // 2), -1)
    o = MARGIN_M * PX_PER_M

    def p(fx: float, fy: float) -> tuple[int, int]:
        return int(o + fx * PX_PER_M), int(o + fy * PX_PER_M)

    for a, b in [
        ((0, 0), (LENGTH, 0)),
        ((0, WIDTH), (LENGTH, WIDTH)),
        ((0, 0), (0, WIDTH)),
        ((LENGTH, 0), (LENGTH, WIDTH)),
    ]:
        cv2.line(img, p(*a), p(*b), (235, 235, 235), 3)
    for fx in (18, LENGTH - 18):
        cv2.line(img, p(fx, 0), p(fx, WIDTH), (235, 235, 235), 3)
        for fy in (0, WIDTH):
            cv2.circle(img, p(fx, fy), 6, (255, 140, 0), -1)
    return img


def _view(
    ground: np.ndarray, corners_px: list[tuple[float, float]], size=(1280, 720)
) -> tuple[np.ndarray, np.ndarray]:
    """The field rendered into a size picture with its four corners at corners_px, and the true normalized
    frame-to-field homography."""
    o = MARGIN_M * PX_PER_M
    field_px = np.float32(
        [
            [o, o],
            [o + LENGTH * PX_PER_M, o],
            [o + LENGTH * PX_PER_M, o + WIDTH * PX_PER_M],
            [o, o + WIDTH * PX_PER_M],
        ]
    )
    g = cv2.getPerspectiveTransform(field_px, np.float32(corners_px))
    img = cv2.warpPerspective(ground, g, size)
    w, h = size
    # frame normalized -> frame px -> ground px -> field metres
    to_m = np.array([[1 / PX_PER_M, 0, -MARGIN_M], [0, 1 / PX_PER_M, -MARGIN_M], [0, 0, 1]])
    h_true = to_m @ np.linalg.inv(g) @ np.diag([w, h, 1.0])
    return img, h_true / h_true[2, 2]


def _venue_doc(img: np.ndarray, h: np.ndarray) -> dict:
    ok, jpeg = cv2.imencode(".jpg", cv2.cvtColor(img, cv2.COLOR_RGB2BGR), [cv2.IMWRITE_JPEG_QUALITY, 92])
    assert ok
    return {
        "kind": venue.KIND,
        "version": venue.VERSION,
        "name": "test field",
        "field": "wfdf",
        "size": None,
        "length": LENGTH,
        "width": WIDTH,
        "homography": h.ravel().tolist(),
        "image": base64.b64encode(jpeg.tobytes()).decode(),
        "source": {"video_sha256": None, "t": 0},
    }


def _to_field(h: np.ndarray, pts: np.ndarray) -> np.ndarray:
    p = np.c_[pts, np.ones(len(pts))] @ h.T
    return p[:, :2] / p[:, 2:]


GROUND = _ground()
# The venue: an oblique view of the whole field. The new flight: a little closer, panned and turned.
REF_IMG, REF_H = _view(GROUND, [(140, 520), (1140, 520), (1000, 200), (280, 200)])
NEW_IMG, NEW_H = _view(GROUND, [(-60, 600), (1180, 640), (1100, 230), (160, 190)])


def test_a_new_view_of_the_venue_maps_to_the_field_within_half_a_metre() -> None:
    v = venue.Venue(_venue_doc(REF_IMG, REF_H))
    m = venue.match_frame(v, NEW_IMG)
    assert m is not None and m["inliers"] >= venue.MIN_INLIERS and m["alignment"] >= venue.MIN_ALIGNMENT
    h = np.asarray(m["homography"]).reshape(3, 3)
    pts = np.array([[0.2, 0.4], [0.5, 0.5], [0.8, 0.6], [0.4, 0.8]])
    err = np.linalg.norm(_to_field(h, pts) - _to_field(NEW_H, pts), axis=1)
    assert err.max() < 0.5


def test_another_field_does_not_match() -> None:
    v = venue.Venue(_venue_doc(REF_IMG, REF_H))
    other, _ = _view(_ground(seed=7), [(-60, 600), (1180, 640), (1100, 230), (160, 190)])
    m = venue.match_frame(v, other)
    assert m is None or m["alignment"] < venue.MIN_ALIGNMENT


def test_the_field_area_covers_the_field_and_not_the_sky() -> None:
    mask = venue.field_mask(REF_H, 320, 180, LENGTH, WIDTH)
    assert mask[150, 160] == 255  # field centre-ish, near the bottom
    assert mask[5, 160] == 0  # above the far side


def test_a_venue_file_must_be_one(tmp_path: Path) -> None:
    with pytest.raises(ValueError, match="venue file"):
        venue.Venue({"kind": "something else"})
    with pytest.raises(ValueError, match="anchor export"):
        venue.save_venue({"kind": "nope"}, tmp_path / "x.mp4")
    assert json.loads(json.dumps(_venue_doc(REF_IMG, REF_H)))["name"] == "test field"


def _write_flight(path: Path, seconds: float = 4.0, fps: int = 15, size=(640, 360)) -> list[np.ndarray]:
    """A drone flight over the venue: the view slides from the venue's to the new one. Returns the true
    normalized frame-to-field homography of every frame."""
    from fractions import Fraction

    import av

    a = np.float32([(140, 520), (1140, 520), (1000, 200), (280, 200)]) / 2
    b = np.float32([(-60, 600), (1180, 640), (1100, 230), (160, 190)]) / 2
    truths = []
    n = round(seconds * fps)
    with av.open(str(path), "w") as out:
        stream = out.add_stream("libx264", rate=Fraction(fps))
        stream.width, stream.height, stream.pix_fmt = size[0], size[1], "yuv420p"
        stream.options = {"crf": "14", "preset": "ultrafast", "g": str(fps)}
        for k in range(n):
            s = k / max(1, n - 1)
            img, h = _view(GROUND, [tuple(p) for p in (a + (b - a) * s)], size)
            truths.append(h)
            frame = av.VideoFrame.from_ndarray(img, format="rgb24")
            for packet in stream.encode(frame):
                out.mux(packet)
        for packet in stream.encode():
            out.mux(packet)
    return truths


def test_a_tracked_film_gets_a_proposed_anchor_from_its_venue(fake_profile, tmp_path: Path) -> None:  # type: ignore[no-untyped-def]
    from film_room_tracker.pipeline import PipelineSpec, run_pipeline

    clip = tmp_path / "flight.mp4"
    truths = _write_flight(clip)
    spec = PipelineSpec(
        job_id="trk_venue",
        source_path=str(clip),
        profile=fake_profile,
        detector="fake",
        models_dir=str(tmp_path / "m"),
    )
    run_pipeline(spec, tmp_path / "run")
    # The venue: the flight's first frame, anchored.
    anchor = {
        "kind": "film-room-anchor",
        "field": "wfdf",
        "size": None,
        "length": LENGTH,
        "width": WIDTH,
        "homography": truths[0].ravel().tolist(),
        "t": 0.0,
        "videoSha256": None,
    }
    doc = venue.save_venue(anchor, clip, name="test field")
    out = venue.match_film(tmp_path / "run", clip, [venue.Venue(json.loads(json.dumps(doc)))])
    assert out["kind"] == venue.PROPOSALS_KIND and out["stretches"] == 1
    [p] = out["proposals"]
    k = round(p["t"] * 15)
    h = np.asarray(p["homography"]).reshape(3, 3)
    pts = np.array([[0.3, 0.6], [0.5, 0.5], [0.7, 0.7]])
    assert np.linalg.norm(_to_field(h, pts) - _to_field(truths[k], pts), axis=1).max() < 0.75
