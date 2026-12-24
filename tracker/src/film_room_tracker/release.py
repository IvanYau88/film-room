"""Following a disc flight back to the release, so the thrower is named from where the disc left the hand.

The disc finder (`disc.py`) only keeps blobs outside every player box, so a flight starts after the disc
has cleared the thrower and whoever stands next to the release. Its first point therefore sits past the
marker, and "the track closest to the start of the path" names the marker. The evidence for who threw it
is in the pixels before that first point.

So, for each flight, a second and short decode pass over the frames just before it looks for the disc
again with lower thresholds and no player-box mask, walking backward in time: at each processed frame the
newly bright blob nearest the straight-line prediction is accepted when it is within a tight gate, heads
the same way as the flight and is not much slower. The walk stops after a few frames without a blob. The
farthest point back is the release; `disc.assign_owners` ranks the tracks around it.

Nothing here is sure. The walk can latch onto a moving arm, a white shirt or a shoe, which is why the
result keeps a ranked list of thrower candidates for the coach, and why a flight where the walk finds
nothing falls back to the plain trace-back rule.
"""

from __future__ import annotations

import bisect
import math
from collections.abc import Iterator, Sequence
from dataclasses import replace
from pathlib import Path

import numpy as np

from film_room_tracker import video
from film_room_tracker.disc import (
    DiscCandidate,
    DiscFinder,
    DiscPoint,
    Flight,
    _fill_gaps,
    _fit_velocity,
    find_all,
)

_NO_BOXES = np.zeros((0, 4), dtype=np.float32)
# Points of the flight's own start used to measure its velocity.
START_POINTS = 6
# Points at the end of the walk used to refresh the velocity as it goes back.
RECENT_POINTS = 4


def follow_back(
    start: Sequence[DiscPoint],
    frames: Sequence[tuple[float, Sequence[DiscCandidate]]],
    *,
    gate: float,
    max_sec: float,
    max_misses: int,
    min_cos: float,
    min_speed_ratio: float,
) -> list[DiscPoint]:
    """Points before the flight's start, newest first, found by walking back through `frames`.

    `start` is the flight's observed points, earliest first. `frames` are (t, candidates) in time order and
    may include times at or after the flight's start (ignored). Positions and `gate` are in source pixels.
    """
    first = start[0]
    v0 = _fit_velocity(list(start[:START_POINTS]))
    if v0 is None:
        return []
    speed0 = math.hypot(*v0)
    if speed0 <= 0:
        return []
    chain = list(start[:RECENT_POINTS])  # earliest first, grows at the front as the walk goes back
    found: list[DiscPoint] = []
    misses = 0
    for t, cands in reversed(frames):
        if t >= first.t - 1e-6:
            continue
        if first.t - t > max_sec:
            break
        last = chain[0]
        v = _fit_velocity(chain) or v0
        dt = last.t - t
        px, py = last.x - v[0] * dt, last.y - v[1] * dt
        best: tuple[float, DiscCandidate] | None = None
        for c in cands:
            d = math.hypot(c.x - px, c.y - py)
            if d > gate:
                continue
            # The step from this blob to the last point, as a velocity: it must head the flight's way.
            sx, sy = (last.x - c.x) / dt, (last.y - c.y) / dt
            step = math.hypot(sx, sy)
            if step < min_speed_ratio * speed0:
                continue
            if (sx * v0[0] + sy * v0[1]) / (step * speed0) < min_cos:
                continue
            if best is None or d < best[0]:
                best = (d, c)
        if best is None:
            misses += 1
            if misses >= max_misses:
                break
            continue
        misses = 0
        point = DiscPoint(best[1].t, best[1].x, best[1].y)
        found.append(point)
        chain.insert(0, point)
        del chain[RECENT_POINTS:]
    return found


def follow_forward(
    end: Sequence[DiscPoint],
    frames: Sequence[tuple[float, Sequence[DiscCandidate]]],
    **gates: float,
) -> list[DiscPoint]:
    """Points after the flight's last point, earliest first: `follow_back` run on the flight with time
    reversed, so the same gates walk forward toward the catch. `end` is the flight's observed points,
    earliest first."""
    mirrored = [replace(p, t=-p.t) for p in reversed(end)]
    flipped = [(-t, [replace(c, t=-c.t) for c in cands]) for t, cands in reversed(frames)]
    found = follow_back(mirrored, flipped, **gates)  # type: ignore[arg-type]
    return [replace(p, t=-p.t) for p in found]


def fill_inside(
    observed: Sequence[DiscPoint],
    frames: Sequence[tuple[float, Sequence[DiscCandidate]]],
    gate: float,
    tol: float,
) -> list[DiscPoint]:
    """Points for frames inside the flight that have none (the disc behind or past a player): the blob
    nearest where the flight puts the disc, halfway along its neighbours, if one is within `gate`."""
    times = [p.t for p in observed]
    out: list[DiscPoint] = []
    for t, cands in frames:
        if not cands or t <= times[0] + tol or t >= times[-1] - tol:
            continue
        k = bisect.bisect_left(times, t)
        a, b = observed[k - 1], observed[k]
        if min(t - a.t, b.t - t) < tol:
            continue  # the frame already has its point
        f = (t - a.t) / (b.t - a.t)
        px, py = a.x + (b.x - a.x) * f, a.y + (b.y - a.y) * f
        best = min(cands, key=lambda c: math.hypot(c.x - px, c.y - py))
        if math.hypot(best.x - px, best.y - py) <= gate:
            out.append(DiscPoint(best.t, best.x, best.y))
    return out


def find_releases(
    flights: list[Flight],
    path: Path,
    finder: DiscFinder,
    frame_times: Sequence[float],
    process_fps: float,
    scene_cuts: Sequence[float] = (),
) -> None:
    """Set `release` on every flight whose start can be followed back through the pixels and, with
    `extend_search`, add the points found forward toward the catch and in the flight's own gaps.

    `finder` is the run's disc finder (its settings and sizes are reused), `frame_times` every frame the
    disc was looked for, and `path` the video it came from, read again in short windows around each flight.
    """
    s = finder.section
    if not (s.release_search or s.extend_search) or not flights:
        return
    period = 1.0 / process_fps
    lead = s.release_max_sec + 2 * period  # one frame more to compare the earliest with
    cuts = sorted(scene_cuts)
    windows: list[tuple[float, float]] = []
    for f in flights:
        t0 = f.observed[0].t
        k = bisect.bisect_right(cuts, t0 + 1e-6)
        start = max(t0 - lead, cuts[k - 1]) if k else t0 - lead  # a shot cut ends the look back
        if s.extend_search:
            # The whole flight and the stretch after it, up to the next cut, for the look forward.
            t1 = f.observed[-1].t
            nxt = bisect.bisect_right(cuts, t1 + 1e-6)
            stop = (
                min(t1 + s.extend_max_sec, cuts[nxt] - period) if nxt < len(cuts) else t1 + s.extend_max_sec
            )
        else:
            stop = t0
        windows.append((max(0.0, start) - 0.25 * period, stop + 0.25 * period))
    seen: list[list[tuple[float, list[DiscCandidate]]]] = [[] for _ in flights]
    last_t = [-1.0] * len(flights)
    tol = 0.25 * period
    looked: list[tuple[int, float]] = []

    def probes() -> Iterator[tuple[DiscFinder, np.ndarray, int, float, np.ndarray]]:
        probe, probe_for = finder, -1
        for n, t, rgb in video.iter_windows(path, windows):  # windows come in order: one finder at a time
            if n != probe_for:
                probe, probe_for = finder.release_finder(), n
            j = bisect.bisect_left(frame_times, t - tol)
            if j >= len(frame_times) or abs(frame_times[j] - t) > tol or frame_times[j] == last_t[n]:
                continue  # a frame the run did not process
            t = last_t[n] = frame_times[j]
            looked.append((n, t))
            yield probe, rgb, j, t, _NO_BOXES

    found = list(find_all(probes()))
    for (n, t), cands in zip(looked, found, strict=True):
        seen[n].append((t, cands))
    gate = s.release_gate_px * finder.k
    for f, frames in zip(flights, seen, strict=True):
        observed = f.observed
        if s.release_search:
            back = follow_back(
                observed,
                frames,
                gate=gate,
                max_sec=s.release_max_sec,
                max_misses=s.release_max_misses,
                min_cos=s.release_min_cos,
                min_speed_ratio=s.release_min_speed_ratio,
            )
            if back:
                f.release = smoothed_release(back, observed)
        if s.extend_search:
            ahead = follow_forward(
                observed,
                frames,
                gate=gate,
                max_sec=s.extend_max_sec,
                max_misses=s.release_max_misses,
                min_cos=s.release_min_cos,
                min_speed_ratio=s.release_min_speed_ratio,
            )
            inside = fill_inside(observed, frames, gate, tol)
            if ahead or inside:
                points = sorted([*observed, *inside, *ahead], key=lambda p: p.t)
                f.points = _fill_gaps(points, list(frame_times))


# Constant-velocity smoother for the release: process noise (pixels per second squared) lets a disc slow
# and curve; measurement noise is how far a blob centre sits from the disc. On simulated 15 Hz flights with
# 3 px blob noise, 150 cuts the release's error by about 30% on straight flights and costs about 3% on
# flights curving at 300 px/s^2 (far more than a disc curves at drone heights).
SMOOTH_ACCEL_PX = 150.0
SMOOTH_MEAS_PX = 3.0
# Points of the flight itself that steady the smoothing after the release.
SMOOTH_AHEAD = 6


def rts_smooth(
    points: Sequence[DiscPoint], accel: float = SMOOTH_ACCEL_PX, meas: float = SMOOTH_MEAS_PX
) -> list[tuple[float, float]]:
    """Positions after a forward Kalman pass and a backward (Rauch-Tung-Striebel) pass over points in time
    order, constant velocity in x and y. The backward pass is what fixes the earliest point: it borrows
    from every later one, where a single blob centre has only itself."""
    n = len(points)
    if n < 3:
        return [(p.x, p.y) for p in points]
    xs = np.zeros((n, 4))
    ps = np.zeros((n, 4, 4))
    xp = np.zeros((n, 4))
    pp = np.zeros((n, 4, 4))
    fs = np.zeros((n, 4, 4))
    h = np.array([[1.0, 0, 0, 0], [0, 1.0, 0, 0]])
    r = np.eye(2) * meas**2
    v0 = _fit_velocity(list(points[: min(n, START_POINTS)])) or (0.0, 0.0)
    x = np.array([points[0].x, points[0].y, v0[0], v0[1]])
    p = np.diag([meas**2, meas**2, 1e4, 1e4])
    for k, pt in enumerate(points):
        dt = pt.t - points[k - 1].t if k else 0.0
        f = np.eye(4)
        f[0, 2] = f[1, 3] = dt
        q1 = np.array([[dt**4 / 4, dt**3 / 2], [dt**3 / 2, dt**2]]) * accel**2
        q = np.zeros((4, 4))
        q[np.ix_([0, 2], [0, 2])] = q1
        q[np.ix_([1, 3], [1, 3])] = q1
        if k:
            x = f @ x
            p = f @ p @ f.T + q
        xp[k], pp[k], fs[k] = x, p, f
        y = np.array([pt.x, pt.y]) - h @ x
        s_ = h @ p @ h.T + r
        gain = p @ h.T @ np.linalg.inv(s_)
        x = x + gain @ y
        p = (np.eye(4) - gain @ h) @ p
        xs[k], ps[k] = x, p
    out = xs.copy()
    for k in range(n - 2, -1, -1):
        c = ps[k] @ fs[k + 1].T @ np.linalg.inv(pp[k + 1])
        out[k] = xs[k] + c @ (out[k + 1] - xp[k + 1])
    return [(float(a[0]), float(a[1])) for a in out]


def smoothed_release(back: Sequence[DiscPoint], observed: Sequence[DiscPoint]) -> DiscPoint:
    """The release (`back[-1]`, the earliest point found) moved to where the smoothed path puts it."""
    chain = list(reversed(back)) + list(observed[:SMOOTH_AHEAD])
    x, y = rts_smooth(chain)[0]
    first = back[-1]
    return replace(first, x=x, y=y)
