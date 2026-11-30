"""Cutting a track where its shirt switches team (`shirts.py`)."""

from __future__ import annotations

import numpy as np

from film_room_tracker.postprocess import Obs, RawTrack
from film_room_tracker.shirts import split_shirt_switches, switch_times, team_centers

WHITE = np.array([92.0, 0.0, 0.0])
BLACK = np.array([15.0, 1.0, -2.0])
FPS = 15


def track(track_id: int, shirts: list[np.ndarray], start: float = 0.0) -> RawTrack:
    """One box and one torso sample per frame, wearing `shirts[k]` at frame k."""
    tr = RawTrack(track_id=track_id)
    for k, shirt in enumerate(shirts):
        t = start + k / FPS
        tr.obs.append(Obs(i=k, t=t, box=np.array([100.0, 100.0, 120.0, 160.0]), conf=0.9))
        tr.colors.append(shirt + np.random.default_rng(k).normal(0, 2, 3))
        tr.color_t.append(t)
    return tr


def film(*extra: RawTrack) -> list[RawTrack]:
    """Ten steady players, five per team, plus the tracks under test."""
    steady = [track(10 + k, [WHITE if k % 2 else BLACK] * 60) for k in range(10)]
    return [*steady, *extra]


def test_finds_the_two_shirt_colours() -> None:
    centers = team_centers(film(), 5)
    assert centers is not None
    assert {round(float(c[0])) for c in centers} == {92, 15}


def test_cuts_where_the_shirt_switches_for_good() -> None:
    swapped = track(1, [WHITE] * 45 + [BLACK] * 45)  # 3 s white, then 3 s black
    tracks, cuts = split_shirt_switches(film(swapped), 5)
    assert cuts == 1
    pieces = sorted((tr for tr in tracks if tr.track_id == 1 or tr.track_id > 19), key=lambda tr: tr.first_t)
    assert len(pieces) == 2
    assert pieces[0].last_t < 3.0 <= pieces[1].first_t
    # Each piece keeps its own torso samples.
    assert np.median(np.stack(pieces[0].colors)[:, 0]) > 80
    assert np.median(np.stack(pieces[1].colors)[:, 0]) < 30


def test_ignores_flickers_and_samples_too_close_to_call() -> None:
    grey = (WHITE + BLACK) / 2
    flicker = [WHITE] * 40 + [BLACK] * 8 + [WHITE] * 40  # half a second of black: an arm, a shadow
    unsure = [WHITE] * 40 + [grey] * 40 + [WHITE] * 20
    assert split_shirt_switches(film(track(1, flicker), track(2, unsure)), 5)[1] == 0


def test_cuts_twice_when_it_switches_back() -> None:
    centers = np.stack([WHITE, BLACK])
    times = [k / FPS for k in range(135)]
    colors = [WHITE] * 45 + [BLACK] * 45 + [WHITE] * 45
    cuts = switch_times(times, colors, centers)
    assert len(cuts) == 2 and 2.9 < cuts[0] < 3.0 and 5.9 < cuts[1] < 6.0


def test_leaves_the_film_alone_when_the_shirts_are_not_apart() -> None:
    near = [track(10 + k, [WHITE + (k % 2) * 5] * 60) for k in range(10)]
    assert split_shirt_switches([*near, track(1, [WHITE] * 45 + [WHITE + 5] * 45)], 5)[1] == 0
