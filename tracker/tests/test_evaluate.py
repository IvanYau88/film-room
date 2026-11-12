import numpy as np

from film_room_tracker.evaluate import detection_agreement, match_boxes, track_quality


def _doc(frames: list[tuple[float, list[tuple[int, list[float]]]]]) -> dict:  # type: ignore[type-arg]
    return {
        "frames": [
            {"i": k, "t": t, "dets": [{"track_id": tid, "box": box, "conf": 0.9} for tid, box in dets]}
            for k, (t, dets) in enumerate(frames)
        ]
    }


MID = [0.5, 0.5, 0.01, 0.03]
EDGE = [0.99, 0.5, 0.005, 0.03]


def test_mid_field_starts_count_breaks_but_not_entries_from_the_edge() -> None:
    frames = [(t / 10, [(1, MID)]) for t in range(0, 20)]  # track 1 for 2 s
    frames += [(t / 10, [(2, MID)]) for t in range(20, 40)]  # replaced mid-field by track 2: a break
    frames = [(t, d + ([(3, EDGE)] if t >= 1.0 else [])) for t, d in frames]  # track 3 walks in from the edge
    q = track_quality(_doc(frames))
    assert q["tracks"] == 3
    assert q["mid_field_starts"] == 1 and q["mid_field_ends"] == 1
    assert q["tracks_ge_5s"] == 0
    # The same handover at a scene cut is expected, not a break.
    at_cut = track_quality({**_doc(frames), "scene_cuts": [2.0]})
    assert at_cut["mid_field_starts"] == 0 and at_cut["mid_field_ends"] == 0


def test_match_boxes_is_one_to_one() -> None:
    a = np.array([[0, 0, 10, 10], [20, 0, 30, 10]], dtype=np.float32)
    b = np.array([[21, 0, 31, 10], [1, 0, 11, 10], [100, 100, 110, 110]], dtype=np.float32)
    assert sorted((i, j) for i, j, _ in match_boxes(a, b)) == [(0, 1), (1, 0)]


def test_detection_agreement_reports_strong_box_recall() -> None:
    ref = [
        (
            np.array([[0, 0, 10, 30], [50, 0, 60, 30]], dtype=np.float32),
            np.array([0.9, 0.25], dtype=np.float32),
        )
    ]
    cand = [(np.array([[0, 0, 10, 30]], dtype=np.float32), np.array([0.88], dtype=np.float32))]
    agree = detection_agreement(ref, cand)
    assert agree["recall_vs_reference"] == 0.5
    assert agree["strong_recall_vs_reference"] == 1.0  # only the weak 0.25 box was missed
    assert agree["missed_max_conf"] == 0.25
    assert agree["precision_vs_reference"] == 1.0


def test_tracks_tagged_off_the_field_are_not_counted() -> None:
    frames = [(t / 10, [(1, MID), (2, MID)]) for t in range(0, 20)]
    doc = _doc(frames)
    assert track_quality(doc)["tracks"] == 2
    doc["tracks"] = [{"track_id": 1}, {"track_id": 2, "off_field": {"reason": "crowd"}}]
    q = track_quality(doc)
    assert q["tracks"] == 1 and q["mean_tracked_per_frame"] == 1.0
