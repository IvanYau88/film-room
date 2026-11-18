"""How the camera moved between processed frames, for carrying a field mapping through a moving shot.

The app's field mapping (`src/tracking/field.ts`) starts from a frame where the coach clicked field marks
and chains these motions to the frames before and after it. Each processed frame gets `cam`: the affine
that takes a point of the previous processed frame to where it is in this one, on normalized coordinates.
It is null at the start of a shot and when the motion could not be measured; the app does not chain
across a null.

The motion is the same sparse optical flow and partial affine fit as the disc finder's (`disc.py`), which
is BoT-SORT's idea of camera-motion compensation. A partial affine (shift, turn, zoom) is what a drone
does between two frames a fifteenth of a second apart; the slow perspective change of a long move is
what the coach's next anchor corrects.
"""

from __future__ import annotations

import cv2
import numpy as np

from .disc import CMC_MAX_SIDE, estimate_motion

METHOD = "sparse-flow-partial-affine"
VERSION = 1


def header_params() -> dict[str, object]:
    return {"method": METHOD, "version": VERSION, "max_side_px": CMC_MAX_SIDE}


def normalize(m: np.ndarray, width: int, height: int) -> list[float]:
    """A 2x3 pixel affine as [a, b, c, d, e, f] on coordinates normalized by the frame size."""
    s = np.array([[width, 0, 0], [0, height, 0], [0, 0, 1]], dtype=np.float64)
    full = np.vstack([m.astype(np.float64), [0, 0, 1]])
    n = np.linalg.inv(s) @ full @ s
    return [round(float(v), 7) for v in n[:2].ravel()]


class MotionRecorder:
    """Feeds frames in processing order and returns each one's `cam`."""

    def __init__(self, width: int, height: int) -> None:
        self.width = width
        self.height = height
        self._prev: np.ndarray | None = None

    def update(self, rgb: np.ndarray, cut: bool) -> list[float] | None:
        grey = cv2.cvtColor(rgb, cv2.COLOR_RGB2GRAY)
        prev, self._prev = self._prev, grey
        if prev is None or cut:
            return None
        m = estimate_motion(prev, grey)
        return None if m is None else normalize(m, self.width, self.height)
