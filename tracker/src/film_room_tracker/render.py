"""Debug renders of a tracking result: an H.264 video and still frames with boxes and track IDs.

For checking tracking quality by eye (ID swaps, missed players, shadows). Not the coach-facing player.
"""

from __future__ import annotations

import colorsys
import gzip
import json
from collections.abc import Iterable
from fractions import Fraction
from pathlib import Path
from typing import Any

import av
import cv2
import numpy as np

from film_room_tracker import video

TEAM_COLORS_BGR = {"A": (255, 235, 140), "B": (40, 140, 255), "unknown": (200, 200, 200)}


def load_result(path: Path) -> dict[str, Any]:
    """A result directory (header.json + chunks/) or a result.json.gz file, as one document."""
    if path.is_dir():
        header = json.loads((path / "header.json").read_text(encoding="utf-8"))
        frames: list[dict[str, Any]] = []
        for item in header["chunks"]["items"]:
            with gzip.open(path / "chunks" / f"{item['index']:04d}.json.gz", "rt", encoding="utf-8") as f:
                frames.extend(json.load(f)["frames"])
        doc = {k: v for k, v in header.items() if k != "chunks"}
        doc["frames"] = frames
        return doc
    with gzip.open(path, "rt", encoding="utf-8") as f:
        result: dict[str, Any] = json.load(f)
        return result


def _id_color(track_id: int) -> tuple[int, int, int]:
    h = (track_id * 0.618033988749895) % 1.0
    r, g, b = colorsys.hsv_to_rgb(h, 0.75, 1.0)
    return int(b * 255), int(g * 255), int(r * 255)


def draw(
    bgr: np.ndarray,
    dets: Iterable[dict[str, Any]],
    teams: dict[int, str],
    hud: str | None = None,
    color_by: str = "team",
) -> np.ndarray:
    h, w = bgr.shape[:2]
    scale = max(1.0, h / 1080)
    thick = max(1, round(2 * scale))
    font = cv2.FONT_HERSHEY_SIMPLEX
    for det in dets:
        x, y, bw, bh = det["box"]
        p1 = (round(x * w), round(y * h))
        p2 = (round((x + bw) * w), round((y + bh) * h))
        tid = int(det["track_id"])
        color = TEAM_COLORS_BGR.get(teams.get(tid, "unknown"), TEAM_COLORS_BGR["unknown"])
        if color_by == "id":
            color = _id_color(tid)
        if det.get("interp"):
            # Interpolated: thin corners only, so filled-in boxes are easy to tell apart.
            cl = max(3, (p2[0] - p1[0]) // 4)
            for (cx, cy), (dx, dy) in (
                ((p1[0], p1[1]), (1, 1)),
                ((p2[0], p1[1]), (-1, 1)),
                ((p1[0], p2[1]), (1, -1)),
                ((p2[0], p2[1]), (-1, -1)),
            ):
                cv2.line(bgr, (cx, cy), (cx + dx * cl, cy), color, 1, cv2.LINE_AA)
                cv2.line(bgr, (cx, cy), (cx, cy + dy * cl), color, 1, cv2.LINE_AA)
        else:
            cv2.rectangle(bgr, p1, p2, color, thick, cv2.LINE_AA)
        label = str(tid)
        fs = 0.5 * scale
        (tw, th), _ = cv2.getTextSize(label, font, fs, 1)
        ty = max(p1[1] - 4, th + 2)
        cv2.rectangle(bgr, (p1[0], ty - th - 3), (p1[0] + tw + 4, ty + 2), (0, 0, 0), -1)
        cv2.putText(bgr, label, (p1[0] + 2, ty), font, fs, color, 1, cv2.LINE_AA)
    if hud:
        fs = 0.6 * scale
        (tw, th), _ = cv2.getTextSize(hud, font, fs, 1)
        cv2.rectangle(bgr, (8, 8), (8 + tw + 12, 8 + th + 14), (0, 0, 0), -1)
        cv2.putText(bgr, hud, (14, 8 + th + 6), font, fs, (255, 255, 255), 1, cv2.LINE_AA)
    return bgr


def _teams(doc: dict[str, Any]) -> dict[int, str]:
    return {t["track_id"]: (t["team"] or {}).get("label", "unknown") for t in doc["tracks"]}


def _frames_by_index(doc: dict[str, Any]) -> dict[int, dict[str, Any]]:
    return {f["i"]: f for f in doc["frames"]}


def render_video(
    doc: dict[str, Any],
    source: Path,
    dest: Path,
    start_sec: float = 0.0,
    end_sec: float | None = None,
    width: int | None = None,
    color_by: str = "team",
    crf: int = 23,
) -> int:
    """Draw every processed frame (the boxes' own frames) into an H.264 MP4. Returns frames written."""
    by_index = _frames_by_index(doc)
    teams = _teams(doc)
    stride = int(doc["pipeline"]["frame_stride"])
    fps = Fraction(doc["video"]["fps"]).limit_denominator(1001) / stride
    tracker = doc["pipeline"]["tracker"]["name"]
    written = 0
    with av.open(str(dest), "w") as out:
        stream = out.add_stream("libx264", rate=fps)
        stream.pix_fmt = "yuv420p"
        stream.options = {"crf": str(crf), "preset": "medium"}
        for frame in video.iter_frames(source, stride=stride, start_sec=start_sec, end_sec=end_sec):
            bgr = cv2.cvtColor(frame.rgb, cv2.COLOR_RGB2BGR)
            entry = by_index.get(frame.index)
            dets = entry["dets"] if entry else []
            hud = f"t={frame.t:7.2f}s  frame {frame.index}  {len(dets)} tracked  {tracker}"
            draw(bgr, dets, teams, hud, color_by)
            if width and width != bgr.shape[1]:
                bgr = cv2.resize(
                    bgr,
                    (width, round(bgr.shape[0] * width / bgr.shape[1] / 2) * 2),
                    interpolation=cv2.INTER_AREA,
                )
            if written == 0:
                stream.width, stream.height = bgr.shape[1], bgr.shape[0]
            for packet in stream.encode(av.VideoFrame.from_ndarray(bgr, format="bgr24")):
                out.mux(packet)
            written += 1
        for packet in stream.encode():
            out.mux(packet)
    return written


def render_still(
    doc: dict[str, Any],
    source: Path,
    t: float,
    dest: Path,
    crop: tuple[float, float, float, float] | None = None,
    zoom_width: int | None = None,
    color_by: str = "team",
) -> float:
    """Annotated JPEG of the processed frame nearest to t; optional normalized crop (x, y, w, h)."""
    frames = doc["frames"]
    if not frames:
        raise ValueError("the result has no frames")
    entry = min(frames, key=lambda f: abs(f["t"] - t))
    target_t = entry["t"]
    for frame in video.iter_frames(source, start_sec=max(0.0, target_t - 0.001)):
        if frame.index >= entry["i"]:
            break
    else:
        raise ValueError(f"frame {entry['i']} not found in {source.name}")
    bgr = cv2.cvtColor(frame.rgb, cv2.COLOR_RGB2BGR)
    hud = f"t={target_t:.2f}s  frame {entry['i']}  {len(entry['dets'])} tracked"
    draw(bgr, entry["dets"], _teams(doc), None, color_by)
    if crop:
        h, w = bgr.shape[:2]
        x, y, cw, ch = crop
        bgr = bgr[round(y * h) : round((y + ch) * h), round(x * w) : round((x + cw) * w)]
        if zoom_width:
            bgr = cv2.resize(
                bgr,
                (zoom_width, round(bgr.shape[0] * zoom_width / bgr.shape[1])),
                interpolation=cv2.INTER_CUBIC,
            )
    draw(bgr, [], {}, hud)
    cv2.imwrite(str(dest), bgr, [cv2.IMWRITE_JPEG_QUALITY, 92])
    return float(target_t)
