"""Cutting tracks where two players crossed and swapped identities (`crossings.py`)."""

from __future__ import annotations

import numpy as np

from film_room_tracker.appearance import Looks
from film_room_tracker.crossings import CrossingParams, find_crossings, split_swaps, undo_swaps
from film_room_tracker.postprocess import Obs, RawTrack

RED = np.array([1.0, 0.0, 0.0])
BLUE = np.array([0.0, 0.0, 1.0])
WHITE = [90.0, 0.0, 0.0]
BLACK = [30.0, 0.0, 0.0]
FPS = 10


def track(track_id: int, xs: list[float], looks: list[np.ndarray]) -> RawTrack:
    """A player walking along x, one box per frame, looking like `looks[k]` at frame k."""
    tr = RawTrack(track_id=track_id)
    times, vectors = [], []
    for i, (x, look) in enumerate(zip(xs, looks, strict=True)):
        t = i / FPS
        tr.obs.append(Obs(i=i, t=t, box=np.array([x, 100.0, x + 20.0, 160.0]), conf=0.9))
        if i % 5 == 0:
            times.append(t)
            vectors.append(look)
    tr.looks = Looks(times, vectors, [])
    return tr


def passing(swap: bool) -> list[RawTrack]:
    """Red walks right, blue walks left, overlapping 3.3 s to 4.7 s; with `swap` the tracker swapped them."""
    n = 80
    xs_a = [300.0 + i for i in range(n)]
    xs_b = [380.0 - i for i in range(n)]
    looks_a = [RED if not swap or i < 40 else BLUE for i in range(n)]
    looks_b = [BLUE if not swap or i < 40 else RED for i in range(n)]
    return [track(1, xs_a, looks_a), track(2, xs_b, looks_b)]


def test_finds_the_crossing() -> None:
    [c] = find_crossings(passing(swap=False), CrossingParams())
    assert (c.a, c.b) == (1, 2)
    assert 3.2 < c.start_t < 3.5 and 4.5 < c.end_t < 4.8


def test_a_clean_crossing_is_left_alone() -> None:
    tracks, cut = split_swaps(passing(swap=False))
    assert cut == 0
    assert [tr.track_id for tr in tracks] == [1, 2]
    assert len(tracks[0].obs) == 80


def test_a_swap_cuts_both_tracks_after_the_crossing() -> None:
    before = passing(swap=True)
    tracks, cut = split_swaps(before)
    assert cut == 1
    assert sorted(tr.track_id for tr in tracks) == [1, 2, 3, 4]
    by_id = {tr.track_id: tr for tr in tracks}
    end = max(by_id[1].last_t, by_id[2].last_t)
    assert 4.5 < end < 4.8
    assert all(by_id[k].first_t > end for k in (3, 4))
    # The tails keep their own appearance samples; nothing was lost or doubled.
    assert len(by_id[1].obs) + len(by_id[3].obs) == 80
    assert all(t > end for t in by_id[3].looks.times)
    # The input tracks are untouched.
    assert len(before[0].obs) == 80


def test_without_enough_looks_nothing_is_cut() -> None:
    tracks = passing(swap=True)
    for tr in tracks:
        tr.looks = Looks.empty()
    assert split_swaps(tracks)[1] == 0


def dressed(tracks: list[RawTrack], shirts: list[list[list[float]]]) -> list[RawTrack]:
    """The tracks with a torso colour on every box, cut to as many boxes as there are colours."""
    for tr, worn in zip(tracks, shirts, strict=True):
        tr.obs = tr.obs[: len(worn)]
        tr.colors = [np.array(c) for c in worn]
        tr.color_t = [o.t for o in tr.obs]
    return tracks


def test_two_different_shirts_that_changed_places_are_swapped_back() -> None:
    before = dressed(passing(swap=True), [[WHITE] * 40 + [BLACK] * 40, [BLACK] * 40 + [WHITE] * 40])
    tracks, undone = undo_swaps(before)
    assert undone == 1
    for tr, shirt in zip(tracks, (WHITE, BLACK), strict=True):
        assert len(tr.obs) == len(tr.colors) == len(tr.color_t) == 80
        assert all(np.array_equal(c, shirt) for c in tr.colors)
        assert [o.t for o in tr.obs] == sorted(o.t for o in tr.obs)
        assert len({tuple(v) for v in tr.looks.vectors}) == 1
    assert split_swaps(tracks)[1] == 0
    # The input tracks are untouched.
    assert np.array_equal(before[0].colors[-1], BLACK)


def test_shirts_that_stay_or_look_alike_are_left_alone() -> None:
    assert undo_swaps(dressed(passing(swap=False), [[WHITE] * 80, [BLACK] * 80]))[1] == 0
    grey = [75.0, 0.0, 0.0]
    assert (
        undo_swaps(dressed(passing(swap=True), [[WHITE] * 40 + [grey] * 40, [grey] * 40 + [WHITE] * 40]))[1]
        == 0
    )


def test_a_track_that_took_over_the_other_player_gives_him_back() -> None:
    [white, black], undone = undo_swaps(
        dressed(passing(swap=True), [[WHITE] * 40, [BLACK] * 40 + [WHITE] * 40])
    )
    assert undone == 1
    assert (len(white.obs), len(black.obs)) == (80, 40)
    assert all(np.array_equal(c, WHITE) for c in white.colors)


def test_a_lost_player_seen_in_the_others_box_for_a_moment_is_no_takeover() -> None:
    """Practice 10-28, 263.9 s: white was lost in front of black, whose box then showed white for a second."""
    tracks = dressed(passing(swap=False), [[WHITE] * 40, [BLACK] * 40 + [WHITE] * 8 + [BLACK] * 6])
    assert undo_swaps(tracks)[1] == 0
