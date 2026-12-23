"""Property tests without a library: a check run on many generated inputs, each from its own seeded generator.

A failure prints the seed and case, so the same input can be built again. Set TRACKER_PROPERTY_SEED to
look at other inputs than the ones every run checks.
"""

from __future__ import annotations

import inspect
import os
from collections.abc import Callable

import numpy as np

from film_room_tracker.postprocess import Obs, RawTrack

SEED = int(os.environ.get("TRACKER_PROPERTY_SEED", "0"))


def holds_for(cases: int) -> Callable[[Callable[..., None]], Callable[..., None]]:
    """Run a test `cases` times; its `rng` argument is a new generator each time, the rest are fixtures."""

    def wrap(check: Callable[..., None]) -> Callable[..., None]:
        def test(**fixtures: object) -> None:
            for case in range(cases):
                try:
                    check(rng=np.random.default_rng([SEED, case]), **fixtures)
                except BaseException:
                    print(f"{check.__name__}: failed on case {case}, np.random.default_rng([{SEED}, {case}])")
                    raise

        # pytest reads the signature to find fixtures; `rng` is not one.
        signature = inspect.signature(check)
        rest = [p for name, p in signature.parameters.items() if name != "rng"]
        vars(test)["__signature__"] = signature.replace(parameters=rest)
        test.__name__, test.__doc__, test.__module__ = check.__name__, check.__doc__, check.__module__
        return test

    return wrap


FPS = 30
STEP = 2  # every other frame is processed: 15 a second


def moving(x: float, y: float, vx: float = 0, vy: float = 0) -> Callable[[int], tuple[float, float]]:
    """Straight ahead from (x, y), so many pixels a processed frame."""
    return lambda frame: (x + vx * frame, y + vy * frame)


def make_track(
    track_id: int,
    frames: range | list[int],
    at: Callable[[int], tuple[float, float]],
    size: tuple[float, float] = (12.0, 30.0),
    conf: float = 0.8,
) -> RawTrack:
    """A track with one box at each processed frame in `frames`, its top-left corner at `at(frame)`."""
    track = RawTrack(track_id)
    for k in frames:
        x, y = at(k)
        box = np.array([x, y, x + size[0], y + size[1]], dtype=np.float32)
        track.obs.append(Obs(i=k * STEP, t=k * STEP / FPS, box=box, conf=conf))
    return track
