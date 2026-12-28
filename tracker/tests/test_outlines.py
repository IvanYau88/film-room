import base64
from pathlib import Path
from types import SimpleNamespace

import numpy as np

from film_room_tracker import outlines
from film_room_tracker.output import read_document, validate
from film_room_tracker.pipeline import PipelineSpec, run_pipeline
from film_room_tracker.profiles import FootageProfile, OutlinesSection


def _ellipse(h: int = 120, w: int = 120) -> np.ndarray:
    yy, xx = np.mgrid[0:h, 0:w]
    return ((xx - 60) / 20) ** 2 + ((yy - 60) / 45) ** 2 <= 1


def test_an_outline_is_even_clockwise_and_starts_at_the_top() -> None:
    pts = outlines.contour_points(_ellipse())
    assert pts is not None and pts.shape == (outlines.POINTS, 2)
    # Starts at the top of the shape, near its middle.
    assert pts[0, 1] < 20 and abs(pts[0, 0] - 60) < 3
    # Clockwise on screen (y down): the next points go right.
    assert pts[1, 0] > pts[0, 0]
    # Evenly spaced along the outline.
    steps = np.hypot(*np.diff(np.vstack([pts, pts[:1]]), axis=0).T)
    assert steps.max() < 1.5 * steps.min()


def test_an_empty_mask_has_no_outline() -> None:
    assert outlines.contour_points(np.zeros((40, 40), bool)) is None


def test_encoding_round_trips_relative_to_the_box() -> None:
    box = np.array([100.0, 50.0, 140.0, 150.0])
    pts = np.array([[100, 50], [140, 150], [120, 100], [130, 60]], dtype=np.float64)
    text = outlines.encode(pts, box)
    assert len(text) == 12  # 4 points, 8 bytes
    back = outlines.decode(text, box)
    assert np.abs(back - pts).max() <= 0.5
    # Moving the box moves the outline with it.
    moved = outlines.decode(text, box + 10)
    assert np.abs(moved - (pts + 10)).max() <= 0.5


def test_the_mask_chosen_is_the_tracked_player_not_a_neighbour() -> None:
    player = np.zeros((100, 100), bool)
    player[20:80, 40:60] = True
    neighbour = np.zeros((100, 100), bool)
    neighbour[10:90, 70:95] = True
    chosen = outlines.best_mask(np.stack([neighbour, player]), np.array([40, 20, 60, 80]))
    assert chosen is not None and np.array_equal(chosen, player)
    assert outlines.best_mask(np.stack([neighbour]), np.array([5, 5, 20, 20])) is None


def test_a_crop_is_square_around_the_box_and_stays_in_the_frame() -> None:
    x, y, side = outlines.square_crop(np.array([0.0, 0.0, 20.0, 60.0]), 320, 240)
    assert (x, y) == (0, 0) and side == round(60 * outlines.CROP_SCALE)
    x, y, side = outlines.square_crop(np.array([300.0, 200.0, 320.0, 240.0]), 320, 240)
    assert x + side <= 320 and y + side <= 240


def test_tracking_outlines_every_detected_box(
    synthetic_video: Path, fake_profile: FootageProfile, tmp_path: Path
) -> None:
    spec = PipelineSpec(
        job_id="trk_test",
        source_path=str(synthetic_video),
        profile=fake_profile,
        detector="fake",
        youtube_offset_sec=0,
        models_dir=str(tmp_path / "models"),
    )
    result = run_pipeline(spec, tmp_path / "out")
    doc = read_document(result.written.result_path)
    validate("document", doc)
    assert doc["pipeline"]["outlines"]["points"] == outlines.POINTS
    dets = [d for f in doc["frames"] for d in f["dets"]]
    detected = [d for d in dets if not d.get("interp")]
    assert detected and all("outline" in d for d in detected)
    assert not any("outline" in d for d in dets if d.get("interp"))
    # The synthetic players are rectangles: their outlines reach the edges of the box.
    q = np.frombuffer(base64.b64decode(detected[0]["outline"]), np.uint8).reshape(-1, 2)
    assert q[:, 0].min() < 40 and q[:, 0].max() > 215 and q[:, 1].min() < 40 and q[:, 1].max() > 215

    off = fake_profile.model_copy(update={"outlines": OutlinesSection(enabled=False)})
    doc = read_document(
        run_pipeline(spec.model_copy(update={"profile": off}), tmp_path / "off").written.result_path
    )
    assert "outlines" not in doc["pipeline"]
    assert not any("outline" in d for f in doc["frames"] for d in f["dets"])


def test_a_crowded_frame_is_outlined_in_groups_and_keeps_its_order() -> None:
    groups: list[int] = []

    def predict(images: list[np.ndarray], threshold: float) -> list[SimpleNamespace]:
        groups.append(len(images))
        return [SimpleNamespace(class_id=np.array([1]), mask=(im[None, :, :, 0] > 100)) for im in images]

    outliner = object.__new__(outlines.RfDetrSegOutliner)
    outliner._model, outliner.px, outliner.threshold = SimpleNamespace(predict=predict), 96, 0.3
    rgb = np.zeros((200, 2000, 3), np.uint8)
    boxes = np.array([[20 + 45 * k, 60, 40 + 45 * k, 90 + k] for k in range(40)], float)
    for x1, y1, x2, y2 in boxes.astype(int):
        rgb[y1:y2, x1:x2] = 255
    got = outliner.outline(rgb, boxes)
    assert groups == [16, 16, 8]
    assert None not in got
    assert got == [outliner.outline(rgb, boxes[k : k + 1])[0] for k in range(40)]
