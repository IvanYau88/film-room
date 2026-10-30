"""Hard cuts in the footage (a game file is often several drone flights joined together).

At a cut every player jumps somewhere else, so the tracker must start over: carrying track IDs across
would hand one player's ID to whoever happens to stand in the same spot after the cut.

A cut is a frame whose small greyscale thumbnail differs from the previous processed frame by much
more than usual: above an absolute level, and several times the recent median (drone motion raises the
difference gradually; a cut jumps). On the 10-26 practice file a cut measured 11.3 grey levels against
a 99th percentile of 1.8 for normal flying.
"""

from __future__ import annotations

from collections import deque

import cv2
import numpy as np

THUMB = (96, 54)


class SceneCutDetector:
    def __init__(self, min_diff: float, min_ratio: float, history: int = 30) -> None:
        self.min_diff = min_diff
        self.min_ratio = min_ratio
        self._prev: np.ndarray | None = None
        self._recent: deque[float] = deque(maxlen=history)

    def is_cut(self, rgb: np.ndarray) -> bool:
        """True when this frame starts a new shot. The first frame is never a cut."""
        thumb = cv2.cvtColor(cv2.resize(rgb, THUMB, interpolation=cv2.INTER_AREA), cv2.COLOR_RGB2GRAY)
        thumb = thumb.astype(np.float32)
        prev, self._prev = self._prev, thumb
        if prev is None:
            return False
        diff = float(np.abs(thumb - prev).mean())
        baseline = float(np.median(self._recent)) if self._recent else 0.0
        cut = diff >= self.min_diff and diff >= self.min_ratio * max(baseline, 0.1)
        if cut:
            self._recent.clear()
        else:
            self._recent.append(diff)
        return cut
