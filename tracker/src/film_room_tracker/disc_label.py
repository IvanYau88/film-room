"""`tracker disc-label`: click the disc frame by frame on the original video, for scoring the finder.

A window shows each frame of the stretch asked for (every `every`-th source frame). The labels go to a JSON
file after every change (`disc_eval.LabelFile`), so the work survives closing the window, and opening the
same file again carries on where it stopped.

Mouse:
  left click        the disc is in the air here            (then the next frame)
  right click       the disc is in a hand or on the ground (then the next frame)
  wheel             zoom in and out around the pointer, to click a far disc exactly
Keys:
  n                 no disc to be seen / not in play       (then the next frame)
  N                 no disc for the next second            (then on)
  h                 in the air but cannot be seen (behind a player, a blur too faint to place)
  space, d, right   next frame without labelling          a, left, backspace   previous frame
  x                 clear this frame's label               g                    first frame not labelled yet
  q, Esc            save and close
"""

from __future__ import annotations

import logging
from dataclasses import dataclass
from pathlib import Path

import cv2
import numpy as np

from film_room_tracker import video
from film_room_tracker.disc_eval import Label, LabelFile, LabelState, load_labels, save_labels

log = logging.getLogger(__name__)

# The longest stretch held in memory at once (frames are kept as JPEG, about 0.3 MB each at 1080p).
MAX_SEC = 300.0
WINDOW = "disc labels"
_NEXT_KEYS = {2555904, 65363}  # right arrow (cv2.waitKeyEx on Windows, on GTK)
_PREV_KEYS = {2424832, 65361}  # left arrow
_BACKSPACE = 8
COLOURS = {"flight": (60, 220, 60), "held": (0, 200, 255), "hidden": (200, 200, 200), "none": (90, 90, 255)}


@dataclass(frozen=True)
class View:
    """The part of the frame on screen: top-left corner and size, as fractions of the frame."""

    x: float = 0.0
    y: float = 0.0
    size: float = 1.0

    def zoom(self, at: tuple[float, float], factor: float, min_size: float = 1 / 8) -> View:
        """Zoom by `factor` (below 1 zooms in) keeping the point `at` (fractions of the screen) still."""
        size = min(1.0, max(min_size, self.size * factor))
        fx, fy = self.x + at[0] * self.size, self.y + at[1] * self.size
        return View(
            min(1 - size, max(0.0, fx - at[0] * size)), min(1 - size, max(0.0, fy - at[1] * size)), size
        )

    def to_source(
        self, sx: float, sy: float, shown: tuple[int, int], frame: tuple[int, int]
    ) -> tuple[float, float]:
        """A point of the shown image (`shown` = its w, h) in source pixels of the frame (`frame` = w, h)."""
        return (self.x + sx / shown[0] * self.size) * frame[0], (self.y + sy / shown[1] * self.size) * frame[
            1
        ]

    def to_screen(
        self, px: float, py: float, shown: tuple[int, int], frame: tuple[int, int]
    ) -> tuple[int, int]:
        return (
            round((px / frame[0] - self.x) / self.size * shown[0]),
            round((py / frame[1] - self.y) / self.size * shown[1]),
        )


def wheel_delta(flags: int) -> int:
    """The wheel's turn from a mouse event's flags (the high 16 bits, signed; positive is away from you).

    Read from the flags rather than `cv2.getMouseWheelDelta`, which not every OpenCV build has.
    """
    d = (flags >> 16) & 0xFFFF
    return d - 0x10000 if d >= 0x8000 else d


@dataclass
class _State:
    k: int
    view: View


def _load_frames(path: Path, start: float, end: float, every: int) -> list[tuple[int, float, bytes]]:
    frames = []
    for f in video.iter_frames(path, stride=every, start_sec=start, end_sec=end):
        ok, jpg = cv2.imencode(".jpg", cv2.cvtColor(f.rgb, cv2.COLOR_RGB2BGR), [cv2.IMWRITE_JPEG_QUALITY, 92])
        if ok:
            frames.append((f.index, f.t, jpg.tobytes()))
    return frames


def open_labels(path: Path, out: Path) -> LabelFile:
    """The label file `out` for the video `path`: carried on if it exists (same file only), else new."""
    sha = video.sha256_file(path)
    if out.exists():
        labels = load_labels(out)
        if labels.video.get("sha256") != sha:
            raise ValueError(f"{out} was made on another file (SHA-256 differs)")
        return labels
    info = video.probe(path)
    return LabelFile(
        {"name": path.name, "sha256": sha, "width": info.width, "height": info.height, "fps": info.fps}
    )


def label_video(
    path: Path, out: Path, start: float, end: float, every: int = 2, screen_w: int = 1600
) -> LabelFile:
    """Open the labelling window on `path` between `start` and `end` seconds (see the module docstring)."""
    if end - start > MAX_SEC:
        raise ValueError(f"label at most {MAX_SEC:.0f} s at a time (asked for {end - start:.0f} s)")
    labels = open_labels(path, out)
    width, height = int(labels.video["width"]), int(labels.video["height"])
    log.info("reading %.1f s of %s ...", end - start, path.name)
    frames = _load_frames(path, start, end, every)
    if not frames:
        raise ValueError("no frames in that stretch")
    by_i = labels.by_index()
    frame_wh = (width, height)
    shown_w = min(screen_w, width)
    shown_wh = (shown_w, round(shown_w * height / width))
    last = len(frames) - 1
    st = _State(next((k for k, f in enumerate(frames) if f[0] not in by_i), 0), View())

    def put(k: int, what: LabelState, xy: tuple[float, float] | None) -> None:
        i, t, _ = frames[k]
        by_i[i] = Label(i, round(t, 4), what, xy)
        labels.labels = sorted(by_i.values(), key=lambda lab: lab.i)
        save_labels(out, labels)

    def clear(k: int) -> None:
        by_i.pop(frames[k][0], None)
        labels.labels = sorted(by_i.values(), key=lambda lab: lab.i)
        save_labels(out, labels)

    def on_mouse(event: int, x: int, y: int, flags: int, _param: object) -> None:
        if event == cv2.EVENT_MOUSEWHEEL:
            factor = 1 / 1.25 if wheel_delta(flags) > 0 else 1.25
            st.view = st.view.zoom((x / shown_wh[0], y / shown_wh[1]), factor)
        elif event in (cv2.EVENT_LBUTTONDOWN, cv2.EVENT_RBUTTONDOWN):
            xy = st.view.to_source(x, y, shown_wh, frame_wh)
            put(st.k, "flight" if event == cv2.EVENT_LBUTTONDOWN else "held", xy)
            st.k = min(last, st.k + 1)

    cv2.namedWindow(WINDOW, cv2.WINDOW_AUTOSIZE)
    cv2.setMouseCallback(WINDOW, on_mouse)
    try:
        while True:
            k = st.k
            i, t, jpg = frames[k]
            img = cv2.imdecode(np.frombuffer(jpg, np.uint8), cv2.IMREAD_COLOR)
            v = st.view
            x0, y0 = round(v.x * width), round(v.y * height)
            x1, y1 = round((v.x + v.size) * width), round((v.y + v.size) * height)
            shown = cv2.resize(img[y0:y1, x0:x1], shown_wh, interpolation=cv2.INTER_LINEAR)
            # The previous frame's click, faint, to see where the disc was heading.
            prev = by_i.get(frames[k - 1][0]) if k > 0 else None
            if prev and prev.xy:
                cv2.circle(shown, v.to_screen(*prev.xy, shown_wh, frame_wh), 9, (150, 150, 150), 1)
            lab = by_i.get(i)
            if lab and lab.xy:
                cv2.circle(shown, v.to_screen(*lab.xy, shown_wh, frame_wh), 9, COLOURS[lab.state], 2)
            done = sum(1 for f in frames if f[0] in by_i)
            text = (
                f"{k + 1}/{len(frames)}  t {t:.2f}s  {lab.state if lab else 'not labelled'}"
                f"  ({done} labelled)  zoom {1 / v.size:.1f}x   left: in the air  right: held"
                "  n: none  h: hidden  a/d: back/next  q: quit"
            )
            cv2.rectangle(shown, (0, 0), (shown_wh[0], 26), (0, 0, 0), -1)
            cv2.putText(shown, text, (8, 18), cv2.FONT_HERSHEY_SIMPLEX, 0.5, (255, 255, 255), 1, cv2.LINE_AA)
            cv2.imshow(WINDOW, shown)
            key = cv2.waitKeyEx(30)
            if key == -1:
                if cv2.getWindowProperty(WINDOW, cv2.WND_PROP_VISIBLE) < 1:
                    break
                continue
            ch = chr(key) if 0 <= key < 256 else ""
            if ch in ("q", "\x1b"):
                break
            if ch == "n":
                put(k, "none", None)
                st.k = min(last, k + 1)
            elif ch == "N":
                n = k
                while n <= last and frames[n][1] < t + 1.0:
                    put(n, "none", None)
                    n += 1
                st.k = min(last, n)
            elif ch == "h":
                put(k, "hidden", None)
                st.k = min(last, k + 1)
            elif ch == "x":
                clear(k)
            elif ch == "g":
                st.k = next((n for n, f in enumerate(frames) if f[0] not in by_i), k)
            elif ch in (" ", "d") or key in _NEXT_KEYS:
                st.k = min(last, k + 1)
            elif ch == "a" or key in _PREV_KEYS or key == _BACKSPACE:
                st.k = max(0, k - 1)
    finally:
        cv2.destroyAllWindows()  # unlike destroyWindow, fine when the coach already closed it
        save_labels(out, labels)
    return labels
