"""Hard cuts in the footage (a game file is often several drone flights joined together).

At a cut every player jumps somewhere else, so the tracker must start over: carrying track IDs across
would hand one player's ID to whoever happens to stand in the same spot after the cut.

Each processed frame is reduced to a small greyscale thumbnail and compared with the previous one. A cut
is a single-frame jump: the frame differs from the one before by at least `min_diff` grey levels and by
`min_ratio` times the recent median, while the differences just before and just after it are at most
1 / `settle_ratio` of the jump. Fast drone pans and exposure changes also raise the difference, but over
several frames in a row, so the settle test tells them apart; that needs the next frame, so a frame's
verdict comes one frame late.

Measured on the whole 10-26 practice (23 minutes, YouTube copy): the old test (no settle check, history
cleared at every cut) reported 223 cuts, almost all during fast pans; this one reports 10, every one a
real change of flight.
"""

from __future__ import annotations

import statistics
from collections import deque

import cv2
import numpy as np

THUMB = (96, 54)


def thumbnail(rgb: np.ndarray) -> np.ndarray:
    return cv2.cvtColor(cv2.resize(rgb, THUMB, interpolation=cv2.INTER_AREA), cv2.COLOR_RGB2GRAY).astype(
        np.float32
    )


class SceneCutDetector:
    """Feed every processed frame to `push`, in order; each call judges the frame pushed before it."""

    def __init__(
        self, min_diff: float, min_ratio: float, settle_ratio: float = 3.0, history: int = 30
    ) -> None:
        self.min_diff = min_diff
        self.min_ratio = min_ratio
        self.settle_ratio = settle_ratio
        self._prev: np.ndarray | None = None
        self._recent: deque[float] = deque(maxlen=history)
        self._before = 0.0  # difference into the frame before the one awaiting a verdict
        self._pending: float | None = None  # difference into the frame awaiting a verdict

    def push(self, rgb: np.ndarray) -> bool | None:
        """Add the next frame; returns whether the previous one starts a new shot (None on the first push)."""
        thumb = thumbnail(rgb)
        prev, self._prev = self._prev, thumb
        if prev is None:
            return None
        diff = float(np.abs(thumb - prev).mean())
        verdict = self._judge(diff) if self._pending is not None else False
        self._before, self._pending = self._pending or 0.0, diff
        return verdict

    def flush(self) -> bool | None:
        """Verdict on the last pushed frame, as if the footage stayed still after it."""
        if self._prev is None:
            return None
        if self._pending is None:
            return False
        verdict = self._judge(0.0)
        self._pending = None
        return verdict

    def _judge(self, after: float) -> bool:
        d = self._pending
        assert d is not None
        baseline = statistics.median(self._recent) if self._recent else 0.0
        cut = (
            d >= self.min_diff
            and d >= self.min_ratio * max(baseline, 0.1)
            and self._before * self.settle_ratio <= d
            and after * self.settle_ratio <= d
        )
        if not cut:
            self._recent.append(d)
        return cut
