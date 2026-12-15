"""Conservatively join nearby track fragments when their CLIP end looks agree."""

from __future__ import annotations

import json
from collections import Counter, defaultdict
from dataclasses import dataclass, replace
from pathlib import Path
from typing import Any

import numpy as np

from film_room_tracker import output
from film_room_tracker.postprocess import Obs, OffField, RawTrack, StitchParams, _join_cost, mean_conf, stitch


@dataclass
class EndpointLooks:
    first: np.ndarray | None
    last: np.ndarray | None

    def extend(self, other: EndpointLooks) -> None:
        if other.last is not None:
            self.last = other.last


@dataclass(frozen=True)
class LookStitchParams:
    max_gap_sec: float = 3.0
    max_dist_box_h: float = 1.5
    max_look_distance: float = 0.35
    team_confidence: float = 0.45
    weak_team_confidence: float = 0.3
    weak_team_max_dist_box_h: float = 0.3
    team_conflict_look_distance: float = 0.2
    max_overlap_sec: float = 0.4


def stitch_with_looks(
    tracks: list[RawTrack],
    teams: dict[int, dict[str, Any] | None],
    params: LookStitchParams | None = None,
    scene_cuts: tuple[float, ...] = (),
) -> tuple[list[RawTrack], int]:
    """Join only motion-plausible fragments with matching CLIP endpoints and unambiguous candidates."""
    params = params or LookStitchParams()
    motion = StitchParams(
        max_gap_sec=params.max_gap_sec,
        max_dist_box_h=params.max_dist_box_h,
        max_overlap_sec=params.max_overlap_sec,
        scene_cuts=scene_cuts,
    )

    def join_cost(a: RawTrack, b: RawTrack, p: StitchParams) -> float | None:
        if a.off_field is not None or b.off_field is not None:
            return None
        cost = _join_cost(a, b, p)
        if cost is None:
            return None
        look_a = getattr(a.looks, "last", None)
        look_b = getattr(b.looks, "first", None)
        if look_a is None or look_b is None:
            return None
        distance = float(np.linalg.norm(look_a - look_b))
        team_a, team_b = teams.get(a.track_id), teams.get(b.track_id)
        reliable_teams = bool(
            team_a
            and team_b
            and team_a.get("estimate")
            and team_b.get("estimate")
            and team_a.get("confidence", 0) >= params.team_confidence
            and team_b.get("confidence", 0) >= params.team_confidence
        )
        if (
            reliable_teams
            and team_a.get("label") != team_b.get("label")
            and distance <= params.team_conflict_look_distance
        ):
            return None
        weak_teams = bool(
            team_a
            and team_b
            and team_a.get("estimate")
            and team_b.get("estimate")
            and team_a.get("confidence", 0) < params.weak_team_confidence
            and team_b.get("confidence", 0) < params.weak_team_confidence
        )
        if weak_teams:
            cost = _join_cost(a, b, replace(p, max_dist_box_h=params.weak_team_max_dist_box_h))
            if cost is None:
                return None
        return cost + distance if distance <= params.max_look_distance else None

    return stitch(tracks, motion, join_cost=join_cost)


def _unit(values: list[float]) -> list[float]:
    vector = np.asarray(values, dtype=np.float64)
    norm = float(np.linalg.norm(vector))
    if norm:
        vector /= norm
    return [round(float(x), 2) for x in vector]


def _merged_appearance(members: list[dict[str, Any]]) -> dict[str, Any] | None:
    appearances = [member.get("appearance") for member in members]
    present = [appearance for appearance in appearances if appearance]
    if not present:
        return None
    vectors = [(np.asarray(a["vector"], dtype=np.float64), max(1, int(a.get("samples", 1)))) for a in present]
    vector = np.average(np.stack([v for v, _ in vectors]), axis=0, weights=[n for _, n in vectors])
    result: dict[str, Any] = {
        "vector": _unit(vector.tolist()),
        "samples": sum(n for _, n in vectors),
    }
    for key, sequence in (("first", appearances), ("last", reversed(appearances))):
        edge = next((a.get(key) for a in sequence if a and a.get(key) is not None), None)
        if edge is not None:
            result[key] = edge
    return result


def _merged_team(members: list[dict[str, Any]]) -> dict[str, Any] | None:
    estimates = [(m.get("team"), int(m.get("frames", 0))) for m in members if m.get("team")]
    if not estimates:
        return None
    votes: Counter[str] = Counter()
    for team, frames in estimates:
        votes[team["label"]] += frames
    label = votes.most_common(1)[0][0]
    group = [(team, frames) for team, frames in estimates if team["label"] == label]
    total = sum(frames for _, frames in group)
    color = [round(sum(team["color_rgb"][i] * frames for team, frames in group) / total) for i in range(3)]
    confidence = sum(team["confidence"] * frames for team, frames in group) / total
    return {"label": label, "color_rgb": color, "confidence": round(confidence, 3), "estimate": True}


def _remap_header_track_ids(header: dict[str, Any], id_map: dict[str, int]) -> None:
    """Keep track references in header metadata aligned with the linked frames."""

    def mapped(track_id: int) -> int:
        try:
            return id_map[str(track_id)]
        except KeyError as error:
            raise ValueError(f"header metadata refers to unmapped track {track_id}") from error

    disc = header.get("disc") or {}
    for flight in disc.get("flights", []):
        for key in ("thrower_track_id", "receiver_track_id"):
            track_id = flight.get(key)
            if track_id is not None:
                flight[key] = mapped(int(track_id))

        candidates = flight.get("thrower_candidates")
        if candidates:
            probabilities: dict[int, float] = defaultdict(float)
            for candidate in candidates:
                track_id = mapped(int(candidate["track_id"]))
                probabilities[track_id] += float(candidate["p"])
            flight["thrower_candidates"] = [
                {"track_id": track_id, "p": round(min(1.0, probability), 3)}
                for track_id, probability in sorted(probabilities.items(), key=lambda item: -item[1])
            ]
            flight["thrower_track_id"] = flight["thrower_candidates"][0]["track_id"]

    checks = []
    for check in header.get("swap_checks", []):
        remapped = {**check, "a": mapped(int(check["a"])), "b": mapped(int(check["b"]))}
        if remapped["a"] != remapped["b"]:
            checks.append(remapped)
    header["swap_checks"] = checks


def link_result(
    source: Path,
    destination: Path,
    params: LookStitchParams | None = None,
) -> dict[str, Any]:
    """Write a new result with CLIP-linked IDs and a sidecar mapping from old IDs to new ones."""
    params = params or LookStitchParams()
    source = source.resolve()
    destination = destination.resolve()
    if source == destination:
        raise ValueError("write linked tracks to a new result folder; the source is never changed")
    if destination.exists() and any(destination.iterdir()):
        raise ValueError(f"output folder is not empty: {destination}")

    header = json.loads((source / "header.json").read_text(encoding="utf-8"))
    output.validate("header", header)
    if (header.get("pipeline", {}).get("appearance") or {}).get("method") != "reid-clip":
        raise ValueError("link-looks needs a result written by tracker reid with the reid-clip model")
    frames, thumbs = output.read_chunks(source, header)
    width, height = int(header["video"]["width"]), int(header["video"]["height"])
    summaries = {int(track["track_id"]): track for track in header["tracks"]}
    tracks: dict[int, RawTrack] = {tid: RawTrack(track_id=tid) for tid in summaries}
    obs_source: dict[int, tuple[int, int]] = {}
    for frame in frames:
        for det in frame["dets"]:
            track_id = int(det["track_id"])
            x, y, w, h = det["box"]
            appearance = summaries[track_id].get("appearance") or {}
            raw = tracks[track_id]
            raw.obs.append(
                Obs(
                    i=int(frame["i"]),
                    t=float(frame["t"]),
                    box=np.asarray([x * width, y * height, (x + w) * width, (y + h) * height], np.float32),
                    conf=det.get("conf"),
                    interp=bool(det.get("interp")),
                )
            )
            obs_source[id(raw.obs[-1])] = (track_id, int(frame["i"]))
            off_field = summaries[track_id].get("off_field")
            if off_field is not None:
                raw.off_field = OffField(off_field["reason"], float(off_field.get("outside_share", 0)))
            raw.looks = EndpointLooks(
                np.asarray(appearance["first"], dtype=np.float32) if appearance.get("first") else None,
                np.asarray(appearance["last"], dtype=np.float32) if appearance.get("last") else None,
            )

    result_tracks, joins = stitch_with_looks(
        list(tracks.values()),
        {tid: summary.get("team") for tid, summary in summaries.items()},
        params,
        tuple(float(t) for t in header.get("scene_cuts", [])),
    )
    selected: dict[tuple[int, int], int] = {}
    members_by_id: dict[int, set[int]] = defaultdict(set)
    for track in result_tracks:
        for obs in track.obs:
            source_id, frame_index = obs_source[id(obs)]
            selected[(source_id, frame_index)] = track.track_id
            members_by_id[track.track_id].add(source_id)
    id_map = {str(old_id): new_id for new_id, members in members_by_id.items() for old_id in members}
    linked_frames: list[dict[str, Any]] = []
    for frame in frames:
        dets = []
        for det in frame["dets"]:
            new_id = selected.get((int(det["track_id"]), int(frame["i"])))
            if new_id is not None:
                dets.append({**det, "track_id": new_id})
        linked_frames.append({**frame, "dets": dets})

    linked_summaries: list[dict[str, Any]] = []
    linked_thumbs: dict[int, bytes] = {}
    for track in result_tracks:
        member_ids = sorted(members_by_id[track.track_id], key=lambda tid: summaries[tid]["first_t"])
        member_rows = [summaries[tid] for tid in member_ids]
        if len(member_rows) == 1:
            linked_summaries.append(member_rows[0])
        else:
            summary = dict(member_rows[0])
            summary.update(
                first_t=round(track.first_t, 3),
                last_t=round(track.last_t, 3),
                frames=len(track.obs),
                mean_conf=round(mean_conf(track), 3),
                team=_merged_team(member_rows),
                appearance=_merged_appearance(member_rows),
            )
            if any(row.get("off_field") for row in member_rows):
                summary["off_field"] = next(row["off_field"] for row in member_rows if row.get("off_field"))
            votes: Counter[str] = Counter()
            for row in member_rows:
                for number, count in (row.get("jersey") or {}).get("votes", {}).items():
                    votes[number] += count
            if votes:
                summary["jersey"] = {"votes": dict(votes)}
            else:
                summary.pop("jersey", None)
            linked_summaries.append(summary)
        thumb = next((thumbs[tid] for tid in member_ids if tid in thumbs), None)
        if thumb is not None:
            linked_thumbs[track.track_id] = thumb

    linked_header = {key: value for key, value in header.items() if key != "chunks"}
    linked_header["tracks"] = sorted(linked_summaries, key=lambda row: (row["first_t"], row["track_id"]))
    _remap_header_track_ids(linked_header, id_map)
    linked_header["stats"] = dict(header["stats"])
    linked_header["stats"]["stitched_joins"] += joins
    output.write_result(
        destination,
        linked_header,
        linked_frames,
        window_start_sec=float(header["pipeline"]["window"]["start_sec"]),
        chunk_sec=float(header["chunks"]["window_sec"]),
        thumbs=linked_thumbs,
    )
    mapping = {
        "schema": "film-room.track-id-map",
        "schema_version": 1,
        "track_id_map": id_map,
    }
    (destination / "track-id-map.json").write_text(json.dumps(mapping, indent=2) + "\n", encoding="utf-8")
    return {
        "source": str(source),
        "output": str(destination),
        "tracks_before": len(summaries),
        "tracks_after": len(linked_summaries),
        "joins": joins,
        "track_id_map": str(destination / "track-id-map.json"),
        "params": {
            "max_gap_sec": params.max_gap_sec,
            "max_dist_box_h": params.max_dist_box_h,
            "max_look_distance": params.max_look_distance,
            "team_confidence": params.team_confidence,
            "weak_team_confidence": params.weak_team_confidence,
            "weak_team_max_dist_box_h": params.weak_team_max_dist_box_h,
            "team_conflict_look_distance": params.team_conflict_look_distance,
        },
    }
