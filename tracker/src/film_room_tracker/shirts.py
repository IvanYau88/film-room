"""Cutting a track where its shirt switches between the two teams' colours.

In a game the two teams wear different jerseys, so one person's torso colour stays with one team for the
whole track. When the tracker hands an ID from a white-shirted player to a black-shirted one (often while
one is hidden behind the other, so no crossing of two boxes is seen), the torso colour switches team and
stays switched. Here each torso sample (`RawTrack.colors`, taken on every processed frame for boxes big
enough) is given the nearer of the two shirt colours found across the film, samples too close to call
are left out, and a track is cut between two stretches of at least `MIN_RUN_SEC` on different teams.

Only used for game film (`postprocess.split_shirt_switches`): at a practice the two "teams" are whatever
people happen to wear, and night lights shift colours.
"""

from __future__ import annotations

import itertools

import numpy as np

from film_room_tracker.crossings import _split
from film_room_tracker.postprocess import RawTrack
from film_room_tracker.teams import K, _kmeans2

# A sample counts for a team when it is this much nearer that team's colour (as in `teams.estimate_teams`).
MIN_MARGIN = 0.25
# A stretch on one team must last this long, and hold this many samples, to count; shorter flickers (an arm
# across the torso, a shadow, the other player in front for a moment) are ignored.
MIN_RUN_SEC = 1.0
MIN_RUN_SAMPLES = 5
# The two shirt colours must be at least this far apart (CIELAB) for the film to be cut at all.
MIN_SEPARATION = 25.0


def team_centers(tracks: list[RawTrack], min_samples: int) -> np.ndarray | None:
    """The two shirt colours (CIELAB) across the film's tracks, or None when they are not clearly apart."""
    fit = [tr for tr in tracks if len(tr.colors) >= min_samples]
    if len(fit) < K:
        return None
    medians = np.stack([np.median(np.stack(tr.colors), axis=0) for tr in fit])
    centers = _kmeans2(medians, np.sqrt([len(tr.colors) for tr in fit]))
    return centers if float(np.linalg.norm(centers[0] - centers[1])) >= MIN_SEPARATION else None


def switch_times(times: list[float], colors: list[np.ndarray], centers: np.ndarray) -> list[float]:
    """Where a track's shirt switches team for good: the times to cut it (after each one)."""
    if not colors:
        return []
    order = np.argsort(times)
    t = np.asarray(times, dtype=np.float64)[order]
    x = np.stack(colors)[order]
    d = np.linalg.norm(x[:, None, :] - centers[None, :, :], axis=2)
    own = d.argmin(axis=1)
    near = d[np.arange(len(d)), own]
    far = d[np.arange(len(d)), 1 - own]
    sure = (far - near) / np.maximum(far + near, 1e-6) >= MIN_MARGIN
    t, own = t[sure], own[sure]
    # Runs of one team, then flickers too short to count dropped, then neighbouring runs of one team merged.
    runs: list[list[float]] = []  # [team, first t, last t, samples]
    for ti, team in zip(t, own, strict=True):
        if runs and runs[-1][0] == team:
            runs[-1][2] = ti
            runs[-1][3] += 1
        else:
            runs.append([team, ti, ti, 1])
    runs = [r for r in runs if r[2] - r[1] >= MIN_RUN_SEC and r[3] >= MIN_RUN_SAMPLES]
    merged: list[list[float]] = []
    for r in runs:
        if merged and merged[-1][0] == r[0]:
            merged[-1][2] = r[2]
        else:
            merged.append(list(r))
    return [float(a[2]) for a, _ in itertools.pairwise(merged)]


def split_shirt_switches(tracks: list[RawTrack], min_samples: int) -> tuple[list[RawTrack], int]:
    """Cut every track where its shirt switches team; returns the tracks and how many cuts were made."""
    centers = team_centers(tracks, min_samples)
    if centers is None:
        return tracks, 0
    next_id = max((tr.track_id for tr in tracks), default=0) + 1
    out: list[RawTrack] = []
    cuts = 0
    for tr in tracks:
        if len(tr.color_t) != len(tr.colors):
            out.append(tr)
            continue
        pieces = [tr]
        for cut in switch_times(tr.color_t, tr.colors, centers):
            rest = _split(pieces[-1], cut, next_id)
            if rest is None:
                continue
            next_id += 1
            cuts += 1
            pieces.append(rest)
        out.extend(pieces)
    out.sort(key=lambda tr: tr.first_t)
    return out, cuts
