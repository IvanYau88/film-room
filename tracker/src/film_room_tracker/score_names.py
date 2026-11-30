"""Score a tracking run against the coach's names from another run of the same video (`tracker score-names`).

The coach's names are the only ground truth Film Room has, and they belong to one run's tracks. Each named
box of that run, at its frame, says "this person is player P here". A new run of the same video (other
tracker settings, another frame rate) is scored by matching its boxes to those named boxes frame by frame
(Hungarian on IoU), which ignores the old run's track ids: a swap the coach fixed in the old run counts as
the right answer, not as the old tracker's mistake.

From the matches:
- `idf1`: identity F1 over the named boxes. Within each shot, each new track is mapped to at most one player
  and each player to at most one track (Hungarian on matched-box counts), as in IDF1; per shot because
  tracking starts over at every cut, so no setting could keep an id across one.
- `switches`: how often a named player's matched new track changes between consecutive matched frames
  (breaks and swaps both count). Lower is better.
- `tracks_per_player_min`: new tracks used per minute of named player: fragmentation.
- `purity`: of the named boxes each new track covers, the share with its majority player. Swaps lower it.
- `coverage`: named boxes with any new box over `MIN_IOU`. A setting that drops people scores well on
  everything else, so read this one first.

Only named boxes are scored; unnamed people do not count either way. Compare settings on the same film.
"""

from __future__ import annotations

import json
from bisect import bisect_right
from collections import Counter, defaultdict
from itertools import pairwise
from pathlib import Path
from typing import Any

import numpy as np
from scipy.optimize import linear_sum_assignment

from film_room_tracker import output
from film_room_tracker.reid import load_names
from film_room_tracker.tiling import iou_matrix

MIN_IOU = 0.5
#: Frames of two runs are the same moment when their times are this close (a 30 fps frame is 33 ms).
SAME_FRAME_SEC = 0.012


def _xyxy(boxes: list[list[float]]) -> np.ndarray:
    a = np.asarray(boxes, dtype=np.float32).reshape(-1, 4)
    return np.concatenate([a[:, :2], a[:, :2] + a[:, 2:]], axis=1)


def named_boxes(
    frames: list[dict[str, Any]], names_player_at: Any
) -> list[tuple[float, list[str], np.ndarray]]:
    """Per frame of the named run: its time, the players named there and their boxes (xyxy).

    A player named on two boxes in one frame (a name conflict the coach has not fixed) is left out of that
    frame: either box could be them.
    """
    out = []
    for f in frames:
        named = [(names_player_at(d["track_id"], f["t"]), d["box"]) for d in f["dets"]]
        seen = Counter(p for p, _ in named if p)
        players: list[str] = []
        boxes: list[list[float]] = []
        for p, box in named:
            if p and seen[p] == 1:
                players.append(p)
                boxes.append(box)
        if players:
            out.append((f["t"], players, _xyxy(boxes)))
    return out


def score(
    truth: list[tuple[float, list[str], np.ndarray]],
    frames: list[dict[str, Any]],
    cuts: list[float] | None = None,
) -> dict[str, Any]:
    """Match `frames` (the run being scored) to the named boxes and report the scores above."""
    times = np.asarray([f["t"] for f in frames], dtype=np.float64)
    # Only the stretch the scored run covers (a run of part of the film, --start/--end).
    if len(times):
        truth = [x for x in truth if times[0] - SAME_FRAME_SEC <= x[0] <= times[-1] + SAME_FRAME_SEC]
    pairs: list[tuple[float, str, int]] = []  # (t, player, new track) per matched named box
    total = 0
    for t, players, gt in truth:
        total += len(players)
        if len(times) == 0:
            continue
        k = int(np.searchsorted(times, t))
        best = min((j for j in (k - 1, k) if 0 <= j < len(times)), key=lambda j: abs(times[j] - t))
        if abs(times[best] - t) > SAME_FRAME_SEC:
            continue
        dets = frames[best]["dets"]
        if not dets:
            continue
        iou = iou_matrix(gt, _xyxy([d["box"] for d in dets]))
        rows, cols = linear_sum_assignment(-iou)
        for r, c in zip(rows, cols, strict=True):
            if iou[r, c] >= MIN_IOU:
                pairs.append((t, players[r], dets[c]["track_id"]))
    matched = len(pairs)
    cut_times = sorted(cuts or [])
    shot_of = lambda t: bisect_right(cut_times, t)  # noqa: E731
    counts: dict[int, Counter[tuple[str, int]]] = defaultdict(Counter)
    for t, p, tid in pairs:
        counts[shot_of(t)][(p, tid)] += 1
    idtp = sum(_best_mapping(c) for c in counts.values())
    # IDF1 over named boxes: misses count against recall, matched boxes on the wrong track against both.
    idf1 = 2 * idtp / (total + matched) if total + matched else 0.0
    by_player: dict[str, list[tuple[float, int]]] = defaultdict(list)
    for t, p, tid in pairs:
        by_player[p].append((t, tid))
    switches = 0
    for seq in by_player.values():
        seq.sort()
        # A new track after a cut is not a switch: tracking starts over there.
        switches += sum(1 for a, b in pairwise(seq) if a[1] != b[1] and shot_of(a[0]) == shot_of(b[0]))
    per_track: dict[int, Counter[str]] = defaultdict(Counter)
    for _, p, tid in pairs:
        per_track[tid][p] += 1
    pure = sum(c.most_common(1)[0][1] for c in per_track.values())
    player_tracks = sum(len({tid for _, tid in seq}) for seq in by_player.values())
    named_min = _named_minutes(truth)
    return {
        "named_boxes": total,
        "coverage": round(matched / total, 4) if total else None,
        "idf1": round(idf1, 4),
        "switches": switches,
        "tracks_per_player_min": round(player_tracks / named_min, 3) if named_min else None,
        "purity": round(pure / matched, 4) if matched else None,
    }


def _best_mapping(counts: Counter[tuple[str, int]]) -> int:
    """Matched boxes on the one-to-one player-to-track mapping that keeps the most."""
    players = sorted({p for p, _ in counts})
    tracks = sorted({tid for _, tid in counts})
    if not players or not tracks:
        return 0
    m = np.zeros((len(players), len(tracks)))
    pi = {p: i for i, p in enumerate(players)}
    ti = {t: i for i, t in enumerate(tracks)}
    for (p, tid), n in counts.items():
        m[pi[p], ti[tid]] = n
    rows, cols = linear_sum_assignment(-m)
    return int(m[rows, cols].sum())


def _named_minutes(truth: list[tuple[float, list[str], np.ndarray]]) -> float:
    """Minutes of named player, from the named run's frame spacing."""
    if len(truth) < 2:
        return 0.0
    dt = float(np.median(np.diff([t for t, _, _ in truth])))
    return sum(len(players) for _, players, _ in truth) * dt / 60


def score_against_names(result_dir: Path, named_dir: Path, names_path: Path) -> dict[str, Any]:
    """Score `result_dir` against the names given on `named_dir` (the run the app's export came from)."""
    named_header = json.loads((named_dir / "header.json").read_text(encoding="utf-8"))
    header = json.loads((result_dir / "header.json").read_text(encoding="utf-8"))
    if header["video"]["sha256"] != named_header["video"]["sha256"]:
        raise ValueError(f"{result_dir.name} and {named_dir.name} are not runs of the same video")
    names = load_names(names_path, named_header)
    named_frames, _ = output.read_chunks(named_dir, named_header)
    frames, _ = output.read_chunks(result_dir, header)
    report = score(named_boxes(named_frames, names.player_at), frames, named_header.get("scene_cuts", []))
    report["tracker"] = header["pipeline"]["tracker"]
    return report
