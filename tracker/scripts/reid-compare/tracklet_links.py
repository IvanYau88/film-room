"""Measure whether CLIP end looks can make within-shot tracklet stitching safer.

Reads saved tracking runs and coach names. No video, detector, model inference or output files.
"""

from __future__ import annotations

import bisect
import gzip
import json
from collections import Counter, defaultdict
from dataclasses import replace
from itertools import pairwise
from pathlib import Path
from typing import Any

import numpy as np

from film_room_tracker.postprocess import Obs, OffField, RawTrack, StitchParams, _join_cost, stitch
from film_room_tracker.reid import load_names
from film_room_tracker.score_names import _best_mapping


class EndLooks:
    def __init__(self, first: list[float] | None, last: list[float] | None) -> None:
        self.first = np.asarray(first, dtype=np.float32) if first else None
        self.last = np.asarray(last, dtype=np.float32) if last else None

    def extend(self, other: EndLooks) -> None:
        if other.last is not None:
            self.last = other.last


def load_film(root: Path, film: str) -> dict[str, Any]:
    run = root / "clip-results" / f"run{film}-clip"
    header = json.loads((run / "header.json").read_text(encoding="utf-8"))
    names = load_names(root / f"naming-{film}" / f"naming-{film}.json", header)
    frames: list[dict[str, Any]] = []
    for item in header["chunks"]["items"]:
        path = run / "chunks" / f"{item['index']:04d}.json.gz"
        with gzip.open(path, "rt", encoding="utf-8") as stream:
            frames.extend(json.load(stream)["frames"])

    width, height = header["video"]["width"], header["video"]["height"]
    original: dict[int, RawTrack] = {}
    obs_source: dict[int, int] = {}
    summaries = {track["track_id"]: track for track in header["tracks"]}
    for frame in frames:
        for det in frame["dets"]:
            track_id = det["track_id"]
            x, y, w, h = det["box"]
            box = np.array(
                [x * width, y * height, (x + w) * width, (y + h) * height], dtype=np.float32
            )
            obs = Obs(
                i=frame["i"],
                t=frame["t"],
                box=box,
                conf=det.get("conf"),
                interp=bool(det.get("interp")),
            )
            track = original.setdefault(track_id, RawTrack(track_id=track_id))
            track.obs.append(obs)
            obs_source[id(obs)] = track_id

    ends: dict[int, EndLooks] = {}
    teams: dict[int, dict[str, Any] | None] = {}
    for track_id, track in original.items():
        appearance = summaries[track_id].get("appearance") or {}
        ends[track_id] = EndLooks(appearance.get("first"), appearance.get("last"))
        teams[track_id] = summaries[track_id].get("team")
    return {
        "film": film,
        "header": header,
        "header_tracks": summaries,
        "names": names,
        "frames": frames,
        "tracks": original,
        "obs_source": obs_source,
        "ends": ends,
        "teams": teams,
        "cuts": tuple(header.get("scene_cuts", [])),
    }


def candidate_pairs(data: dict[str, Any], gap_sec: float = 5.0) -> tuple[list[float], list[float], int]:
    tracks = sorted(data["tracks"].values(), key=lambda track: track.first_t)
    firsts = [track.first_t for track in tracks]
    params = StitchParams(
        max_gap_sec=gap_sec,
        max_dist_box_h=2.5,
        max_overlap_sec=0.0,
        scene_cuts=data["cuts"],
    )
    same: list[float] = []
    different: list[float] = []
    unknown = 0
    names = data["names"]
    for a in tracks:
        lo = bisect.bisect_right(firsts, a.last_t)
        hi = bisect.bisect_right(firsts, a.last_t + gap_sec)
        look_a = data["ends"][a.track_id].last
        for b in tracks[lo:hi]:
            if _join_cost(a, b, params) is None:
                continue
            look_b = data["ends"][b.track_id].first
            if look_a is None or look_b is None:
                continue
            look_distance = float(np.linalg.norm(look_a - look_b))
            person_a = names.player_at(a.track_id, a.last_t)
            person_b = names.player_at(b.track_id, b.first_t)
            if person_a is None or person_b is None:
                unknown += 1
            elif person_a == person_b:
                same.append(look_distance)
            else:
                different.append(look_distance)
    return same, different, unknown


def score(
    data: dict[str, Any],
    max_gap: float,
    max_dist: float,
    look_limit: float,
    team_confidence: float | None = None,
    weak_team_max_dist: float | None = None,
    weak_team_confidence: float = 0.3,
) -> tuple[Any, ...]:
    base_join = _join_cost

    def look_join(a: RawTrack, b: RawTrack, params: StitchParams) -> float | None:
        if a.off_field is not None or b.off_field is not None:
            return None
        cost = base_join(a, b, params)
        if cost is None:
            return None
        look_a = getattr(a.looks, "last", None)
        look_b = getattr(b.looks, "first", None)
        if look_a is None or look_b is None:
            return None
        distance = float(np.linalg.norm(look_a - look_b))
        if team_confidence is not None:
            ta, tb = data["teams"].get(a.track_id), data["teams"].get(b.track_id)
            reliable = bool(
                ta
                and tb
                and ta.get("estimate")
                and tb.get("estimate")
                and ta.get("confidence", 0) >= team_confidence
                and tb.get("confidence", 0) >= team_confidence
            )
            if reliable and ta.get("label") != tb.get("label") and distance <= 0.2:
                return None
            weak = bool(
                ta
                and tb
                and ta.get("estimate")
                and tb.get("estimate")
                and ta.get("confidence", 0) < weak_team_confidence
                and tb.get("confidence", 0) < weak_team_confidence
            )
            if weak and weak_team_max_dist is not None:
                cost = base_join(a, b, replace(params, max_dist_box_h=weak_team_max_dist))
                if cost is None:
                    return None
        return cost + distance if distance <= look_limit else None

    tracks: list[RawTrack] = []
    obs_source = data["obs_source"]
    for track_id, original in data["tracks"].items():
        copied = RawTrack(track_id=track_id, obs=list(original.obs))
        off_field = data["header_tracks"][track_id].get("off_field")
        if off_field is not None:
            copied.off_field = OffField(off_field["reason"], float(off_field.get("outside_share", 0)))
        looks = data["ends"][track_id]
        copied.looks = EndLooks(
            looks.first.tolist() if looks.first is not None else None,
            looks.last.tolist() if looks.last is not None else None,
        )
        tracks.append(copied)
    merged, joins = stitch(
        tracks,
        StitchParams(
            max_gap_sec=max_gap,
            max_dist_box_h=max_dist,
            max_overlap_sec=0.4,
            scene_cuts=data["cuts"],
        ),
        join_cost=look_join,
    )

    new_id = {obs_source[id(obs)]: track.track_id for track in merged for obs in track.obs}
    shot_counts: dict[int, Counter[tuple[str, int]]] = defaultdict(Counter)
    player_tracks: dict[str, set[int]] = defaultdict(set)
    player_sequence: dict[str, list[tuple[float, int, int]]] = defaultdict(list)
    track_players: dict[int, Counter[str]] = defaultdict(Counter)
    named_frames: list[tuple[float, int]] = []
    total = 0
    cuts = np.asarray(data["cuts"], dtype=np.float64)
    for frame in data["frames"]:
        people = [
            (data["names"].player_at(det["track_id"], frame["t"]), new_id[det["track_id"]])
            for det in frame["dets"]
        ]
        duplicates = Counter(person for person, _ in people if person)
        named = [(person, track_id) for person, track_id in people if person and duplicates[person] == 1]
        if not named:
            continue
        time = frame["t"]
        shot = int(np.searchsorted(cuts, time, side="right"))
        named_frames.append((time, len(named)))
        total += len(named)
        for person, track_id in named:
            shot_counts[shot][(person, track_id)] += 1
            player_tracks[person].add(track_id)
            player_sequence[person].append((time, track_id, shot))
            track_players[track_id][person] += 1

    idtp = sum(_best_mapping(counts) for counts in shot_counts.values())
    switches = 0
    for sequence in player_sequence.values():
        sequence.sort()
        switches += sum(1 for a, b in pairwise(sequence) if a[1] != b[1] and a[2] == b[2])
    dt = float(np.median(np.diff([time for time, _ in named_frames])))
    named_minutes = sum(count for _, count in named_frames) * dt / 60
    per_minute = sum(len(track_ids) for track_ids in player_tracks.values()) / named_minutes
    purity = sum(counts.most_common(1)[0][1] for counts in track_players.values()) / total
    idf1 = 2 * idtp / (2 * total)
    source_tracks: dict[int, list[int]] = defaultdict(list)
    for old_id, merged_id in new_id.items():
        source_tracks[merged_id].append(old_id)
    wrong_new_joins = [
        (merged_id, source_tracks[merged_id], counts.most_common())
        for merged_id, counts in track_players.items()
        if len(counts) > 1 and len(source_tracks[merged_id]) > 1
    ]
    return joins, round(idf1, 4), switches, round(per_minute, 3), round(purity, 4), total, wrong_new_joins


def quantiles(values: list[float]) -> str:
    if not values:
        return "none"
    return ", ".join(f"{q:g}%={v:.2f}" for q, v in zip((10, 25, 50, 75, 90), np.percentile(values, (10, 25, 50, 75, 90)), strict=True))


def main() -> None:
    import argparse

    parser = argparse.ArgumentParser()
    parser.add_argument("root", type=Path)
    parser.add_argument("films", nargs="+", help="film ids, e.g. 1021 1111")
    parser.add_argument("--look-limits", type=float, nargs="+", default=[0.25, 0.35, 0.45])
    parser.add_argument("--gap", type=float, default=3.0)
    parser.add_argument("--max-dist", type=float, default=1.5)
    parser.add_argument("--team-confidence", type=float, help="veto joins across confident opposing team estimates")
    parser.add_argument("--weak-team-max-dist", type=float, help="stricter motion gate when team is uncertain")
    parser.add_argument("--weak-team-confidence", type=float, default=0.3)
    args = parser.parse_args()
    for film in args.films:
        data = load_film(args.root, film)
        same, different, unknown = candidate_pairs(data)
        print(
            film,
            f"candidate pairs same={len(same)} different={len(different)} unknown={unknown}",
            f"same look distance: {quantiles(same)}",
            f"different look distance: {quantiles(different)}",
        )
        for look_limit in args.look_limits:
            result = score(
                data,
                args.gap,
                args.max_dist,
                look_limit,
                args.team_confidence,
                args.weak_team_max_dist,
                args.weak_team_confidence,
            )
            print(
                "score",
                film,
                args.gap,
                args.max_dist,
                look_limit,
                "team_confidence",
                args.team_confidence,
                "weak_team_max_dist",
                args.weak_team_max_dist,
                "weak_team_confidence",
                args.weak_team_confidence,
                result[:6],
                flush=True,
            )
            if result[4] < 1:
                print("mixed named tracks", result[6], flush=True)


if __name__ == "__main__":
    main()
