import numpy as np

from film_room_tracker.score_names import named_boxes, score


def _frames(ids_at: dict[float, list[tuple[int, float]]]) -> list[dict]:
    """Frames with boxes at x positions: {t: [(track id, x), ...]}."""
    return [
        {"i": k, "t": t, "dets": [{"track_id": tid, "box": [x, 0.5, 0.02, 0.06]} for tid, x in dets]}
        for k, (t, dets) in enumerate(sorted(ids_at.items()))
    ]


TIMES = [k / 15 for k in range(30)]
# The named run: track 1 is Ann at x=0.2, track 2 is Bo at x=0.6, all through.
NAMED = _frames({t: [(1, 0.2), (2, 0.6)] for t in TIMES})
NAMES = {1: "ann", 2: "bo"}


def _truth():
    return named_boxes(NAMED, lambda tid, t: NAMES.get(tid))


def test_a_run_that_keeps_everyone_scores_perfectly_whatever_its_ids() -> None:
    run = _frames({t: [(7, 0.2), (9, 0.6)] for t in TIMES})
    s = score(_truth(), run)
    assert s["coverage"] == 1 and s["idf1"] == 1 and s["switches"] == 0 and s["purity"] == 1


def test_a_swap_and_a_break_cost_switches_idf1_and_purity() -> None:
    swapped = {t: [(7, 0.2), (9, 0.6)] if t < 1 else [(9, 0.2), (7, 0.6)] for t in TIMES}
    s = score(_truth(), _frames(swapped))
    assert s["switches"] == 2 and s["idf1"] < 1 and s["purity"] < 1
    broken = {t: [(7, 0.2), (9 if t < 1 else 11, 0.6)] for t in TIMES}
    b = score(_truth(), _frames(broken))
    assert b["switches"] == 1 and b["purity"] == 1 and b["idf1"] < 1


def test_missed_people_lower_coverage_and_30_fps_runs_match_by_time() -> None:
    fast = [k / 30 for k in range(60)]
    s = score(_truth(), _frames({t: [(7, 0.2)] for t in fast}))
    assert s["coverage"] == 0.5 and np.isclose(s["idf1"], 2 * 30 / (60 + 30), atol=1e-4)


def test_a_new_track_after_a_cut_is_not_held_against_the_run() -> None:
    after_cut = {t: [(7, 0.2), (9, 0.6)] if t < 1 else [(17, 0.2), (19, 0.6)] for t in TIMES}
    s = score(_truth(), _frames(after_cut), cuts=[0.99])
    assert s["switches"] == 0 and s["idf1"] == 1


def test_a_player_named_twice_in_a_frame_is_left_out_there() -> None:
    twice = named_boxes(
        _frames({0.0: [(1, 0.2), (2, 0.6), (3, 0.9)]}), lambda tid, t: {1: "ann", 2: "bo", 3: "bo"}[tid]
    )
    assert [players for _, players, _ in twice] == [["ann"]]
