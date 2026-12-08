"""Scoring swap and switch checks against the switches in the coach's names (`switch_eval.py`)."""

from film_room_tracker import switch_eval


def naming() -> dict:
    return {
        "hidden": [9],
        "tracks": [
            {"trackId": 1, "firstT": 0.0, "lastT": 20.0},
            {"trackId": 2, "firstT": 0.0, "lastT": 20.0},
            {"trackId": 3, "firstT": 0.0, "lastT": 20.0},
            {"trackId": 9, "firstT": 0.0, "lastT": 20.0},
        ],
        "labels": [
            # 1 switches from ann to bo at 8 s; 2 is cy until 12 s and then nobody (the tracker went on with
            # someone unnamed); 3 is dee all along.
            {"trackId": 1, "playerId": "ann", "startT": 0.0, "endT": 8.0},
            {"trackId": 1, "playerId": "bo", "startT": 8.0, "endT": 20.0},
            {"trackId": 2, "playerId": "cy", "startT": 0.0, "endT": 12.0},
            {"trackId": 3, "playerId": "dee", "startT": 0.0, "endT": 20.0},
            {"trackId": 9, "playerId": "ed", "startT": 0.0, "endT": 5.0},
        ],
    }


def test_switches_are_name_changes_and_names_that_end_early() -> None:
    assert switch_eval.truth_switches(naming()) == [(1, 8.0), (2, 12.0)]


def test_checks_are_right_wrong_or_unknown_and_switches_found() -> None:
    header = {
        "switch_checks": [
            {"track": 1, "start_t": 7.5, "end_t": 8.2, "score": 4.0},  # right
            {"track": 3, "start_t": 10.0, "end_t": 10.5, "score": 3.0},  # wrong: dee all along
            {"track": 4, "start_t": 3.0, "end_t": 3.5, "score": 2.0},  # nobody named there: unknown
        ],
        "swap_checks": [{"a": 2, "b": 3, "start_t": 11.0, "end_t": 11.5, "ratio": 0.3}],
    }
    [all_, sure] = switch_eval.score(header, naming(), "switch", [None, 3.5])
    assert (all_["checks"], all_["right"], all_["wrong"], all_["unknown"], all_["found"]) == (3, 1, 1, 1, 1)
    assert all_["precision"] == 0.5 and all_["recall"] == 0.5
    assert (sure["checks"], sure["right"], sure["wrong"]) == (1, 1, 0)
    [swap] = switch_eval.score(header, naming(), "swap", [None])
    assert (swap["right"], swap["found"]) == (1, 1)
