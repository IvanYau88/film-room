"""How the camera moved between processed frames, for carrying a field mapping through a moving shot.

The app's field mapping (`src/tracking/field.ts`) starts from a frame where the coach clicked field marks
and chains these motions to the frames before and after it. Each processed frame gets `cam`: the
homography that takes a point of the previous processed frame to where it is in this one, on normalized
coordinates, as [h11, h12, h13, h21, h22, h23, h31, h32] with h33 = 1. It is null at the start of a shot
and when the motion could not be measured; the app does not chain across a null.

Why a homography and not the partial affine of BoT-SORT's camera-motion compensation (`disc.py`): the
field is a plane, and between two views of a plane the exact mapping is a homography. A partial affine
(shift, turn, zoom) cannot follow the drone tilting or changing height, and on a synthetic flight that
error built up to a median 3.5 m after 10 s against under a metre for the homography.
"""

from __future__ import annotations

import cv2
import numpy as np

from .disc import _grid_features

METHOD = "sparse-flow-homography"
VERSION = 1
MAX_SIDE = 960
# The players move; the ground does not. Points off the ground's motion by more than this many pixels
# (at MAX_SIDE) are outliers.
RANSAC_PX = 1.0
MIN_INLIERS = 24


def header_params() -> dict[str, object]:
    return {"method": METHOD, "version": VERSION, "max_side_px": MAX_SIDE}


def estimate_homography(prev: np.ndarray, cur: np.ndarray) -> np.ndarray | None:
    """3x3 homography (pixels) mapping `prev` onto `cur` (greyscale, same size), or None."""
    f = min(1.0, MAX_SIDE / max(prev.shape))
    if f < 1.0:
        p = cv2.resize(prev, None, fx=f, fy=f, interpolation=cv2.INTER_AREA)
        c = cv2.resize(cur, None, fx=f, fy=f, interpolation=cv2.INTER_AREA)
    else:
        p, c = prev, cur
    # Local contrast equalization and corners per grid cell, as in `disc.estimate_motion`: at night the
    # strongest corners are lights, which would leave the field without points.
    clahe = cv2.createCLAHE(clipLimit=3.0, tileGridSize=(8, 8))
    p, c = clahe.apply(p), clahe.apply(c)
    pts = _grid_features(p)
    if pts is None or len(pts) < MIN_INLIERS:
        return None
    nxt, status, _err = cv2.calcOpticalFlowPyrLK(p, c, pts, None, winSize=(21, 21), maxLevel=3)
    good = status.ravel() == 1
    if good.sum() < MIN_INLIERS:
        return None
    m, inliers = cv2.findHomography(
        pts[good], nxt[good], cv2.RANSAC, RANSAC_PX, maxIters=2000, confidence=0.995
    )
    if m is None or inliers is None or int(inliers.sum()) < MIN_INLIERS:
        return None
    s = np.diag([f, f, 1.0])
    return np.linalg.inv(s) @ m @ s


def normalize(m: np.ndarray, width: int, height: int) -> list[float] | None:
    """A pixel homography as [h11..h32] on coordinates normalized by the frame size (h33 = 1)."""
    s = np.diag([float(width), float(height), 1.0])
    n = np.linalg.inv(s) @ m.astype(np.float64) @ s
    if abs(n[2, 2]) < 1e-12:
        return None
    n = n / n[2, 2]
    return [round(float(v), 9) for v in n.ravel()[:8]]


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
        m = estimate_homography(prev, grey)
        return None if m is None else normalize(m, self.width, self.height)
