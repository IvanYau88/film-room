import json
import subprocess
import sys
from pathlib import Path

import pytest

from film_room_tracker.cli import (
    CliError,
    _parse_overrides,
    _parse_roi,
    _server_path,
    build_parser,
    cmd_quality,
    cmd_track,
)
from film_room_tracker.config import Settings
from film_room_tracker.output import read_document, validate

from .test_api import FAKE_OVERRIDES


def test_overrides_and_roi_parsing() -> None:
    assert _parse_overrides(["tracker.algo=bytetrack", "tracker.process_fps=30", "teams.enabled=false"]) == {
        "tracker.algo": "bytetrack",
        "tracker.process_fps": 30,
        "teams.enabled": False,
    }
    with pytest.raises(CliError):
        _parse_overrides(["oops"])
    assert _parse_roi("0,0.3;1,0.3;1,1") == [(0, 0.3), (1, 0.3), (1, 1)]
    with pytest.raises(CliError):
        _parse_roi("0,0;1,1")


def test_server_path_keeps_paths_meant_for_another_machine(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    (tmp_path / "game.mp4").write_bytes(b"x")
    monkeypatch.chdir(tmp_path)
    assert _server_path("game.mp4") == str(tmp_path / "game.mp4")
    windows = r"C:\Users\coach\Videos\game 1.mp4"
    assert _server_path(windows) == windows


def test_track_and_quality_commands(
    synthetic_video: Path, tmp_path: Path, monkeypatch: pytest.MonkeyPatch, capsys: pytest.CaptureFixture[str]
) -> None:
    settings = Settings(data_dir=tmp_path / "data", detector="fake")
    monkeypatch.setattr(Settings, "from_env", staticmethod(lambda: settings))
    sets = [f"{k}={json.dumps(v)}" for k, v in FAKE_OVERRIDES.items()]
    args = build_parser().parse_args(
        [
            "track",
            str(synthetic_video),
            "-o",
            str(tmp_path / "out"),
            "--job-id",
            "trk_cli",
            *[x for s in sets for x in ("--set", s)],
        ]
    )
    assert cmd_track(args) == 0
    summary = json.loads(capsys.readouterr().out.strip().splitlines()[-1])
    assert summary["tracks"] == 4 and summary["device"] == "cpu (fake detector)"
    doc = read_document(tmp_path / "out" / "result.json.gz")
    validate("document", doc)
    assert doc["job"]["id"] == "trk_cli"

    assert cmd_quality(build_parser().parse_args(["quality", str(tmp_path / "out")])) == 0
    quality = json.loads(capsys.readouterr().out)
    assert quality["tracks"] == 4 and quality["mid_field_starts"] == 0


@pytest.mark.parametrize("argv", [["track", "game.mp4", "-o", "out"], ["submit", "game.mp4"]])
def test_the_fake_detector_cannot_be_chosen_on_the_command_line(
    argv: list[str], capsys: pytest.CaptureFixture[str]
) -> None:
    with pytest.raises(SystemExit):
        build_parser().parse_args([*argv, "--detector", "fake"])
    assert "--detector" in capsys.readouterr().err


def test_an_unexpected_error_is_reported_before_the_forced_exit(tmp_path: Path) -> None:
    damaged = tmp_path / "result.json.gz"
    damaged.write_bytes(b"not gzip")
    proc = subprocess.run(
        [sys.executable, "-m", "film_room_tracker.cli", "quality", str(damaged)],
        capture_output=True,
        text=True,
        timeout=60,
        check=False,
    )
    assert proc.returncode == 1
    assert "tracker: BadGzipFile:" in proc.stderr
    assert "Traceback" in proc.stderr
