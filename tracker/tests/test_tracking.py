import numpy as np
import pytest

from film_room_tracker.tracking import TrackerParams, build_tracker


def _params(**kw: object) -> TrackerParams:
    base = {
        "algo": "botsort",
        "process_fps": 15.0,
        "track_buffer_sec": 2.0,
        "track_activation_threshold": 0.45,
        "high_conf_det_threshold": 0.45,
        "minimum_consecutive_frames": 2,
        "cmc": False,
    }
    return TrackerParams(**{**base, **kw})  # type: ignore[arg-type]


@pytest.mark.parametrize(
    ("algo", "key"),
    [("botsort", "minimum_iou_threshold_first_assoc"), ("bytetrack", "minimum_iou_threshold")],
)
def test_min_match_iou_reaches_the_tracker(algo: str, key: str) -> None:
    assert key not in build_tracker(_params(algo=algo)).info.params  # library default
    tracker = build_tracker(_params(algo=algo, min_match_iou=0.1))
    assert tracker.info.params[key] == 0.1


def test_ids_follow_a_moving_box_and_stay_in_input_order() -> None:
    tracker = build_tracker(_params())
    ids = []
    for k in range(6):
        boxes = np.array([[10 + 2 * k, 10, 20 + 2 * k, 40], [100, 50, 110, 80]], dtype=np.float32)
        ids.append(tracker.update(boxes, np.array([0.9, 0.8]), None, k / 15).tolist())
    assert len(set(ids[0])) == 2 and min(ids[0]) >= 0  # first frame activates at once (renumbered later)
    assert all(frame == ids[0] for frame in ids)


def test_grow_boxes_keeps_the_centre() -> None:
    from film_room_tracker.tracking import grow_boxes

    boxes = np.array([[10, 20, 20, 60]], dtype=np.float32)
    assert grow_boxes(boxes, 1.0) is boxes
    np.testing.assert_allclose(grow_boxes(boxes, 1.5), [[7.5, 10, 22.5, 70]])


def test_grown_boxes_keep_a_small_player_who_sprints_off() -> None:
    """A 10 px wide player stands, then moves 9 px a frame: a plain box loses them, a grown one does not."""

    def run(scale: float) -> list[int]:
        tracker = build_tracker(_params(match_box_scale=scale, min_match_iou=0.1))
        xs = [10] * 4 + [10 + 9 * k for k in range(1, 8)]
        return [
            int(
                tracker.update(
                    np.array([[x, 10, x + 10, 40]], dtype=np.float32), np.array([0.9]), None, k / 15
                )[0]
            )
            for k, x in enumerate(xs)
        ]

    grown = run(1.3)
    assert len(set(grown)) == 1 and grown[0] >= 0
    assert -1 in run(1.0)
    assert build_tracker(_params(match_box_scale=1.3)).info.params["match_box_scale"] == 1.3
