from __future__ import annotations

import os
import struct
from dataclasses import dataclass
from fractions import Fraction
from pathlib import Path

import av
import numpy as np
import pytest

from film_room_tracker.profiles import FootageProfile, load_profile

LIGHT = (235, 225, 200)  # cream shirt
DARK = (40, 60, 160)  # navy shirt (RGB)


@dataclass(frozen=True)
class Player:
    x0: float  # top-left at t=0, pixels
    y0: float
    vx: float  # pixels per second
    vy: float
    w: int
    h: int
    color: tuple[int, int, int]

    def box_at(self, t: float) -> tuple[float, float, float, float]:
        x, y = self.x0 + self.vx * t, self.y0 + self.vy * t
        return x, y, x + self.w, y + self.h


def write_synthetic_video(
    path: Path,
    players: list[Player],
    seconds: float = 3.0,
    fps: int = 30,
    size: tuple[int, int] = (320, 192),
    cut: tuple[float, list[Player]] | None = None,
    dark_from_x: int | None = None,
) -> Path:
    """A small H.264 file: dark field, solid rectangles as players (torso in the shirt colour, legs grey).

    `cut=(t, other_players)` switches to a brighter field and other players at time t, like a file
    made of two drone flights. `dark_from_x` makes the ground from that column on much darker, like the
    unlit side of a field.
    """
    width, height = size
    n = round(seconds * fps)
    with av.open(str(path), "w") as out:
        stream = out.add_stream("libx264", rate=Fraction(fps))
        stream.width, stream.height, stream.pix_fmt = width, height, "yuv420p"
        stream.options = {"crf": "12", "preset": "ultrafast", "g": str(fps)}
        for k in range(n):
            t = k / fps
            after_cut = cut is not None and t >= cut[0]
            field = (45, 75, 45) if after_cut else (20, 40, 20)
            img = np.full((height, width, 3), field, dtype=np.uint8)
            if dark_from_x is not None:
                img[:, dark_from_x:] = (6, 10, 6)
            for p in cut[1] if cut is not None and after_cut else players:
                x1, y1, x2, y2 = (round(v) for v in p.box_at(t))
                x1, y1, x2, y2 = max(0, x1), max(0, y1), min(width, x2), min(height, y2)
                if x2 <= x1 or y2 <= y1:
                    continue
                img[y1:y2, x1:x2] = (150, 150, 150)
                torso_end = y1 + max(1, (y2 - y1) // 2)
                img[y1:torso_end, x1:x2] = p.color
            frame = av.VideoFrame.from_ndarray(img, format="rgb24")
            for packet in stream.encode(frame):
                out.mux(packet)
        for packet in stream.encode():
            out.mux(packet)
    return path


def set_mp4_rotation(path: Path, clockwise: int, size: tuple[int, int]) -> None:
    """Write a phone-style rotation into the MP4 track header: viewers see the file turned clockwise."""
    w, h = size
    one = 1 << 16
    a, b, c, d, x, y = {
        90: (0, one, -one, 0, h * one, 0),
        180: (-one, 0, 0, -one, w * one, h * one),
        270: (0, -one, one, 0, 0, w * one),
    }[clockwise]
    data = bytearray(path.read_bytes())
    tkhd = data.index(b"tkhd")
    assert data[tkhd + 4] == 0, "expected a version 0 track header"
    data[tkhd + 44 : tkhd + 80] = struct.pack(">9i", a, b, 0, c, d, 0, x, y, 1 << 30)
    path.write_bytes(data)


DEFAULT_PLAYERS = [
    Player(20, 40, 30, 0, 12, 30, LIGHT),
    Player(200, 60, -20, 10, 12, 30, DARK),
    Player(60, 120, 15, -5, 12, 30, LIGHT),
    Player(250, 130, -10, -10, 12, 30, DARK),
]


@pytest.fixture
def synthetic_video(tmp_path: Path) -> Path:
    return write_synthetic_video(tmp_path / "synthetic.mp4", DEFAULT_PLAYERS)


@pytest.fixture
def fake_profile() -> FootageProfile:
    """The default profile tuned for the synthetic video and the fake detector (64 px tiles)."""
    return load_profile("drone-night").with_overrides(
        {
            "footage.expected_player_px": [20, 40],
            "footage.reference_height_px": 192,
            "tiling.target_player_px": 30,
            "tiling.overlap": 0.6,
            "tracker.process_fps": 15,
            "tracker.cmc": False,
            "postprocess.min_track_sec": 0.5,
            "teams.min_samples": 3,
        }
    )


SCHEMA_FIXTURES = Path(__file__).parent / "fixtures" / "schema"


def ml_available() -> bool:
    if not os.environ.get("TRACKER_TEST_ML"):
        return False
    try:
        import rfdetr  # noqa: F401
        import torch  # noqa: F401
    except ImportError:
        return False
    return True
