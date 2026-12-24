"""`tracker retag`: the off-field rules applied again to a finished result, from its boxes."""

from __future__ import annotations

import gzip
import json
from pathlib import Path
from typing import Any

import pytest

from film_room_tracker import output
from film_room_tracker.cli import build_parser, cmd_retag
from film_room_tracker.config import Settings
from film_room_tracker.retag import retag

from .conftest import SCHEMA_FIXTURES

# The real-run fixture (first 10 s of the 45 s clip), tracks 1 to 14 players, see test_field_filter.py.
PLAYERS = set(range(1, 15))
BENCH = {15, 16, 17, 19, 20}
FAR_OFF = {18, 23}
STRAYS = {21, 22}


def write_fixture_result(out: Path, *, ground_tagged: set[int] = frozenset()) -> Path:  # type: ignore[assignment]
    """The first chunk of the real-run fixture as a result folder, as an earlier tracker wrote them."""
    header = json.loads((SCHEMA_FIXTURES / "real-run" / "header.json").read_text())
    with gzip.open(SCHEMA_FIXTURES / "real-run" / "0000.json.gz", "rt") as f:
        frames = json.load(f)["frames"]
    base = {k: v for k, v in header.items() if k != "chunks"}
    base["tracks"] = [
        t for t in base["tracks"] if any(d["track_id"] == t["track_id"] for fr in frames for d in fr["dets"])
    ]
    for t in base["tracks"]:
        if t["track_id"] in ground_tagged:
            t["off_field"] = {"reason": "ground", "outside_share": 1.0}
    base["pipeline"] = {**base["pipeline"], "window": {"start_sec": 0.0, "end_sec": 10.0}}
    output.write_result(out, base, frames, window_start_sec=0.0, chunk_sec=10.0)
    return out


def header_of(path: Path) -> dict[str, Any]:
    return json.loads((path / "header.json").read_text())


def tags_of(header: dict[str, Any]) -> dict[int, str]:
    return {t["track_id"]: t["off_field"]["reason"] for t in header["tracks"] if t.get("off_field")}


def test_a_result_without_tags_gets_them_and_keeps_every_box(tmp_path: Path) -> None:
    src = write_fixture_result(tmp_path / "src")
    summary = retag(src, tmp_path / "out")
    assert summary["profile"] == "drone-night"
    new = header_of(tmp_path / "out")
    output.validate("header", new)

    tags = tags_of(new)
    # Without the ground rule (the result has no pixels to run it on) the boxes alone find the bench, the
    # people far off and the strays, and no player.
    assert set(tags) == BENCH | FAR_OFF | STRAYS
    assert all(tags[t] == "stray" for t in STRAYS | FAR_OFF) and all(tags[t] == "crowd" for t in BENCH)
    assert summary["tagged_total"] == len(tags) and summary["newly_tagged"] == len(tags)
    record = new["pipeline"]["field_filter"]
    assert record["tagged"] == {"ground": 0, "line": 0, "stray": 4, "crowd": 5}
    assert record["ground"] is False  # the result had no ground rule record: it did not run
    assert record["stray"]["max_sec"] == 0 and "crowd" in record

    # Frames, track ids and the other header fields are exactly as they were.
    old_frames, _ = output.read_chunks(tmp_path / "src", header_of(tmp_path / "src"))
    new_frames, _ = output.read_chunks(tmp_path / "out", new)
    assert new_frames == old_frames
    old = header_of(tmp_path / "src")
    assert [t["track_id"] for t in new["tracks"]] == [t["track_id"] for t in old["tracks"]]
    assert new["video"] == old["video"] and new["stats"] == old["stats"]


def test_retagging_in_place_is_repeatable(tmp_path: Path) -> None:
    src = write_fixture_result(tmp_path / "r")
    first = retag(src, src)
    once = header_of(src)
    second = retag(src, src)
    assert header_of(src)["tracks"] == once["tracks"]
    assert second["newly_tagged"] == 0 and second["untagged"] == 0
    assert first["tagged"] == second["tagged"]


def test_ground_tags_are_kept_and_their_settings_recorded(tmp_path: Path) -> None:
    src = write_fixture_result(tmp_path / "src", ground_tagged={15, 16})
    header = header_of(src)
    header["pipeline"]["field_filter"] = {
        "method": "ground-luma",
        "version": 2,
        "min_ground_ratio": 0.55,
        "max_outside_share": 0.7,
        "min_reference_tracks": 6,
        "min_judged_obs": 9,
        "excluded": [{"first_t": 1.0, "last_t": 2.0, "obs": 15, "outside_share": 1.0, "reason": "ground"}],
    }
    (src / "header.json").write_text(json.dumps(header))
    retag(src, tmp_path / "out")
    new = header_of(tmp_path / "out")
    tags = tags_of(new)
    assert tags[15] == tags[16] == "ground"
    record = new["pipeline"]["field_filter"]
    assert (
        record["min_ground_ratio"] == 0.55 and record["min_judged_obs"] == 9
    )  # the original run's, not this profile's
    assert record["ground"] is True
    assert record["excluded"] == header["pipeline"]["field_filter"]["excluded"]  # older drops stay on record
    assert record["tagged"]["ground"] == 2


def test_line_tags_are_kept_since_they_need_the_film(tmp_path: Path) -> None:
    src = write_fixture_result(tmp_path / "src")
    header = header_of(src)
    header["tracks"][0]["off_field"] = {"reason": "line", "outside_share": 0.9}
    (src / "header.json").write_text(json.dumps(header))
    retag(src, tmp_path / "out")
    assert header_of(tmp_path / "out")["tracks"][0]["off_field"] == {"reason": "line", "outside_share": 0.9}


def test_a_tag_the_rules_no_longer_give_is_removed(tmp_path: Path) -> None:
    src = write_fixture_result(tmp_path / "src")
    header = header_of(src)
    header["tracks"][0]["off_field"] = {"reason": "crowd"}  # a player the tracker once suspected
    (src / "header.json").write_text(json.dumps(header))
    summary = retag(src, tmp_path / "out")
    assert header["tracks"][0]["track_id"] not in tags_of(header_of(tmp_path / "out"))
    assert summary["untagged"] == 1


def test_a_profile_that_does_not_look_for_off_field_people_is_refused(tmp_path: Path) -> None:
    src = write_fixture_result(tmp_path / "src")
    with pytest.raises(ValueError, match="does not look for people off the field"):
        retag(src, tmp_path / "out", "drone-night", {"field.enabled": False})


def test_the_rules_can_be_turned_off_one_by_one(tmp_path: Path) -> None:
    src = write_fixture_result(tmp_path / "src")
    retag(src, tmp_path / "out", overrides={"field.crowd.enabled": False})
    tags = tags_of(header_of(tmp_path / "out"))
    assert set(tags) == STRAYS | FAR_OFF
    assert "crowd" not in header_of(tmp_path / "out")["pipeline"]["field_filter"]


def test_the_command_prints_what_changed(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, capsys: pytest.CaptureFixture[str]
) -> None:
    monkeypatch.setattr(Settings, "from_env", staticmethod(lambda: Settings(data_dir=tmp_path / "data")))
    src = write_fixture_result(tmp_path / "src")
    args = build_parser().parse_args(
        ["retag", str(src), "-o", str(tmp_path / "out"), "--set", "field.crowd.enabled=false"]
    )
    assert cmd_retag(args) == 0
    summary = json.loads(capsys.readouterr().out.strip().splitlines()[-1])
    assert summary["tagged"] == {"ground": 0, "line": 0, "stray": 4, "crowd": 0}
    assert summary["output"] == str(tmp_path / "out")
