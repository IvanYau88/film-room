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
from collections.abc import Sequence
from pathlib import Path

import numpy as np

from film_room_tracker import video
from film_room_tracker.disc import DiscCandidate, DiscFinder, DiscPoint, Flight, _fit_velocity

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


def find_releases(
    flights: list[Flight],
    path: Path,
    finder: DiscFinder,
    frame_times: Sequence[float],
    process_fps: float,
    scene_cuts: Sequence[float] = (),
) -> None:
    """Set `release` on every flight whose start can be followed back through the pixels.

    `finder` is the run's disc finder (its settings and sizes are reused), `frame_times` every processed
    frame's t, and `path` the video it came from, read again in short windows before each flight.
    """
    s = finder.section
    if not s.release_search or not flights:
        return
    period = 1.0 / process_fps
    lead = s.release_max_sec + 2 * period  # one frame more to compare the earliest with
    cuts = sorted(scene_cuts)
    windows: list[tuple[float, float]] = []
    for f in flights:
        t0 = f.observed[0].t
        k = bisect.bisect_right(cuts, t0 + 1e-6)
        start = max(t0 - lead, cuts[k - 1]) if k else t0 - lead  # a shot cut ends the look back
        windows.append((max(0.0, start) - 0.25 * period, t0 + 0.25 * period))
    seen: list[list[tuple[float, list[DiscCandidate]]]] = [[] for _ in flights]
    last_t = [-1.0] * len(flights)
    tol = 0.25 * period
    probe: DiscFinder | None = None
    probe_for = -1
    for n, t, rgb in video.iter_windows(path, windows):  # windows come in order: one finder at a time
        if n != probe_for:
            probe, probe_for = finder.release_finder(), n
        j = bisect.bisect_left(frame_times, t - tol)
        if j >= len(frame_times) or abs(frame_times[j] - t) > tol or frame_times[j] == last_t[n]:
            continue  # a frame the run did not process
        t = last_t[n] = frame_times[j]
        assert probe is not None
        seen[n].append((t, probe.update(rgb, j, t, _NO_BOXES)))
    for f, frames in zip(flights, seen, strict=True):
        back = follow_back(
            f.observed,
            frames,
            gate=s.release_gate_px * finder.k,
            max_sec=s.release_max_sec,
            max_misses=s.release_max_misses,
            min_cos=s.release_min_cos,
            min_speed_ratio=s.release_min_speed_ratio,
        )
        if back:
            f.release = back[-1]
            f.release_path = back
