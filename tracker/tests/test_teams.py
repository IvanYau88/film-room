import numpy as np

from film_room_tracker.postprocess import RawTrack
from film_room_tracker.teams import estimate_teams, lab_to_rgb, torso_lab


def _lab(rgb: tuple[int, int, int]) -> np.ndarray:
    img = np.zeros((40, 20, 3), dtype=np.uint8)
    img[:, :] = rgb
    lab = torso_lab(img, np.array([0, 0, 20, 40]))
    assert lab is not None
    return lab


def _track(tid: int, rgb: tuple[int, int, int], n: int = 6) -> RawTrack:
    rng = np.random.default_rng(tid)
    base = _lab(rgb)
    return RawTrack(track_id=tid, colors=[base + rng.normal(0, 1.5, 3) for _ in range(n)])


def test_torso_colour_round_trips() -> None:
    assert lab_to_rgb(_lab((230, 220, 190))) == [230, 220, 190]


def test_light_and_dark_shirts_split_into_a_and_b() -> None:
    tracks = [
        _track(1, (235, 225, 200)),
        _track(2, (40, 50, 110)),
        _track(3, (230, 220, 195)),
        _track(4, (35, 45, 100)),
    ]
    teams = estimate_teams(tracks, min_samples=5)
    assert {tid: t.label for tid, t in teams.items()} == {1: "A", 2: "B", 3: "A", 4: "B"}
    assert all(t.confidence > 0.5 for t in teams.values())
    assert teams[1].as_dict()["estimate"] is True


def test_in_between_colour_is_unknown_and_few_samples_get_nothing() -> None:
    light = [_track(tid, (235, 225, 200)) for tid in (1, 2, 3)]
    dark = [_track(tid, (40, 50, 110)) for tid in (4, 5, 6)]
    grey = _track(7, (125, 125, 140))
    sparse = _track(8, (240, 230, 205), n=2)
    teams = estimate_teams([*light, *dark, grey, sparse], min_samples=5)
    assert 8 not in teams
    assert teams[7].label == "unknown"
    assert {teams[t].label for t in (1, 2, 3)} == {"A"}


def test_needs_two_tracks() -> None:
    assert estimate_teams([_track(1, (200, 200, 200))], min_samples=5) == {}


def test_torso_needs_a_few_pixels() -> None:
    img = np.zeros((100, 100, 3), dtype=np.uint8)
    assert torso_lab(img, np.array([10, 10, 13, 14])) is None


def test_groups_can_be_found_among_some_tracks_and_given_to_all() -> None:
    # Bench clothes are not on the field: they must not pull the two groups, but still get the nearer one.
    field = [
        _track(1, (235, 225, 200)),
        _track(2, (40, 50, 110)),
        _track(3, (230, 220, 195)),
        _track(4, (35, 45, 100)),
    ]
    bench = [_track(tid, (250, 250, 250)) for tid in range(10, 16)]
    everyone = [*field, *bench]
    pulled = estimate_teams(everyone, min_samples=5)
    separate = estimate_teams(everyone, min_samples=5, centers_from=field)
    assert estimate_teams(field, min_samples=5).keys() == {1, 2, 3, 4}
    assert {tid: separate[tid].label for tid in (1, 2, 3, 4)} == {1: "A", 2: "B", 3: "A", 4: "B"}
    assert {separate[tid].label for tid in range(10, 16)} == {"A"}  # white is nearest the light group
    assert separate[1].color_rgb == estimate_teams(field, min_samples=5)[1].color_rgb
    assert pulled[2].color_rgb == separate[2].color_rgb  # a track's own colour never depends on the others
    assert estimate_teams(everyone, min_samples=5, centers_from=field[:1]) == {}


def _looked(track_id: int, look: list[float]) -> RawTrack:
    from film_room_tracker.appearance import MIN_SAMPLES as LOOK_SAMPLES
    from film_room_tracker.appearance import Looks

    tr = RawTrack(track_id=track_id)
    looks = Looks.empty()
    for k in range(max(LOOK_SAMPLES, 3)):
        looks.times.append(float(k))
        looks.vectors.append(np.array(look, dtype=np.float64))
    tr.looks = looks
    return tr


def test_fill_from_looks_names_a_clearly_closer_team_and_leaves_doubtful_ones() -> None:
    from film_room_tracker.teams import MIN_CONFIDENCE, TeamEstimate, fill_from_looks

    a1, a2, b1, b2 = _looked(1, [0, 0]), _looked(2, [0.2, 0]), _looked(3, [4, 0]), _looked(4, [4.2, 0])
    near_a, between, no_colour = _looked(5, [0.5, 0]), _looked(6, [2.1, 0]), _looked(7, [3.9, 0.1])
    est = {
        1: TeamEstimate("A", [230, 230, 230], 0.6),
        2: TeamEstimate("A", [230, 230, 230], 0.6),
        3: TeamEstimate("B", [30, 30, 90], 0.6),
        4: TeamEstimate("B", [30, 30, 90], 0.6),
        5: TeamEstimate("unknown", [120, 120, 120], 0.05),
        6: TeamEstimate("unknown", [120, 120, 120], 0.05),
    }
    filled = fill_from_looks([a1, a2, b1, b2, near_a, between, no_colour], est)
    assert filled == 2
    assert est[5].label == "A" and est[5].confidence == MIN_CONFIDENCE
    assert est[6].label == "unknown"  # halfway between the two looks: left alone
    assert est[7].label == "B" and est[7].color_rgb == [30, 30, 90]  # no shirt colour: the team's
