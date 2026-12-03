from pathlib import Path

import pytest

from film_room_tracker.disc_eval import (
    FlightTrack,
    Label,
    LabelFile,
    flights_from_header,
    load_labels,
    save_labels,
    score,
    throws_of,
)

VIDEO = {"name": "clip.mp4", "sha256": "x", "width": 1920, "height": 1080, "fps": 30.0}


def labels(*items: tuple[int, str, tuple[float, float] | None]) -> LabelFile:
    return LabelFile(VIDEO, [Label(i, i / 30, state, xy) for i, state, xy in items])  # type: ignore[arg-type]


def line(flight_id: int, t0: float, t1: float, x0: float, x1: float, y: float = 500.0) -> FlightTrack:
    return FlightTrack(flight_id, [t0, t1], [x0, x1], [y, y])


def test_a_flight_on_the_clicks_is_found_in_full() -> None:
    # The disc flies from x 100 to x 190 over frames 0..9 (10 px a frame); the finder reports the same line.
    labs = labels(*[(i, "flight", (100.0 + 10 * i, 500.0)) for i in range(10)])
    s = score(labs, [line(1, 0, 9 / 30, 100, 190)])
    assert s.recall == 1.0
    assert s.precision == 1.0
    assert (s.throws, s.throws_found, s.false_flights) == (1, 1, 0)
    assert s.mean_error_px == pytest.approx(0.0)


def test_a_flight_that_stops_halfway_misses_the_rest() -> None:
    labs = labels(*[(i, "flight", (100.0 + 10 * i, 500.0)) for i in range(10)])
    s = score(labs, [line(1, 0, 4 / 30, 100, 140)])
    assert s.hits == 5
    assert s.recall == 0.5
    assert s.throws_found == 1


def test_a_flight_where_there_is_no_disc_is_false() -> None:
    labs = labels(*[(i, "none", None) for i in range(30)])
    s = score(labs, [line(7, 0.2, 0.6, 300, 600)])
    assert s.false_flights == 1
    assert s.false_flight_ids == [7]
    assert s.precision == 0.0
    assert s.false_per_min == pytest.approx(1 / (30 / 30 / 60))


def test_hidden_frames_are_neither_misses_nor_wrong_positions() -> None:
    labs = labels((0, "flight", (100.0, 500.0)), (1, "hidden", None), (2, "flight", (120.0, 500.0)))
    s = score(labs, [line(1, 0, 2 / 30, 100, 120)])
    assert s.flight_frames == 2
    assert s.recall == 1.0
    assert s.reported_frames == 2


def test_far_from_the_click_is_a_miss() -> None:
    labs = labels(*[(i, "flight", (100.0, 500.0)) for i in range(5)])
    s = score(labs, [line(1, 0, 4 / 30, 200, 200)])
    assert s.hits == 0
    assert s.throws_found == 0
    assert s.missed_throws == [(0.0, round(4 / 30, 2))]


def test_throws_break_where_the_disc_is_held() -> None:
    labs = labels(
        (0, "flight", (1.0, 1.0)),
        (1, "flight", (2.0, 1.0)),
        (2, "held", (3.0, 1.0)),
        (3, "flight", (4.0, 1.0)),
    )
    assert len(throws_of(labs.labels)) == 2


def test_labels_round_trip_and_reject_a_flight_without_a_position(tmp_path: Path) -> None:
    labs = labels((3, "flight", (10.25, 20.5)), (4, "none", None))
    p = tmp_path / "labels.json"
    save_labels(p, labs)
    back = load_labels(p)
    assert [(lab.i, lab.state, lab.xy) for lab in back.labels] == [
        (3, "flight", (10.2, 20.5)),
        (4, "none", None),
    ]
    p.write_text(p.read_text().replace('"none"', '"flight"'))
    with pytest.raises(ValueError, match="no position"):
        load_labels(p)


def test_flights_are_read_from_a_result_header_in_pixels() -> None:
    header = {
        "video": {"width": 1000, "height": 500},
        "disc": {
            "flights": [
                {"flight_id": 2, "points": [{"t": 1.0, "xy": [0.5, 0.5]}, {"t": 0.5, "xy": [0.1, 0.2]}]}
            ]
        },
    }
    [f] = flights_from_header(header)
    assert f.ts == [0.5, 1.0]
    assert (f.xs[0], f.ys[0]) == (100.0, 100.0)
    assert f.at(0.75, 0) == pytest.approx((300.0, 175.0))
    assert f.at(2.0, 0.1) is None


def test_the_label_window_maps_clicks_through_the_zoom() -> None:
    from film_room_tracker.disc_label import View

    shown, frame = (800, 450), (1920, 1080)
    whole = View()
    assert whole.to_source(400, 225, shown, frame) == pytest.approx((960.0, 540.0))
    # Zoomed in 4x around the top-left quarter point: the same spot stays under the pointer.
    z = whole.zoom((0.25, 0.25), 0.25)
    assert z.size == 0.25
    assert z.to_source(200, 112.5, shown, frame) == pytest.approx((480.0, 270.0))
    assert z.to_screen(480.0, 270.0, shown, frame) == (200, 112)
    # Never past the edges, never closer than an eighth of the frame.
    assert whole.zoom((1.0, 1.0), 0.01).size == pytest.approx(1 / 8)
    assert z.zoom((0.5, 0.5), 100) == View()


def test_a_label_file_is_carried_on_only_for_its_own_video(synthetic_video: Path, tmp_path: Path) -> None:
    from film_room_tracker.disc_label import open_labels

    out = tmp_path / "labels.json"
    fresh = open_labels(synthetic_video, out)
    assert (fresh.video["width"], fresh.video["height"]) == (320, 192)
    fresh.labels.append(Label(3, 0.1, "none"))
    save_labels(out, fresh)
    assert [lab.i for lab in open_labels(synthetic_video, out).labels] == [3]
    other = tmp_path / "other.mp4"
    other.write_bytes(synthetic_video.read_bytes() + b"\0")
    with pytest.raises(ValueError, match="another file"):
        open_labels(other, out)


def test_the_disc_score_command_reads_a_result_and_labels(
    tmp_path: Path, capsys: pytest.CaptureFixture[str]
) -> None:
    import json

    from film_room_tracker.cli import CliError, build_parser, cmd_disc_score

    result = tmp_path / "result"
    result.mkdir()
    header = {
        "video": {"width": 1920, "height": 1080, "sha256": "x"},
        "disc": {
            "flights": [
                {"flight_id": 1, "points": [{"t": 0.0, "xy": [0.05, 0.5]}, {"t": 0.3, "xy": [0.1, 0.5]}]}
            ]
        },
    }
    (result / "header.json").write_text(json.dumps(header))
    labs = labels(*[(i, "flight", (96.0 + 96 * i / 9, 540.0)) for i in range(10)])
    save_labels(tmp_path / "labels.json", labs)
    args = build_parser().parse_args(["disc-score", str(result), str(tmp_path / "labels.json"), "--json"])
    assert cmd_disc_score(args) == 0
    out = json.loads(capsys.readouterr().out)
    assert out["recall"] == 1.0 and out["throws_found"] == 1
    header["video"]["sha256"] = "y"
    (result / "header.json").write_text(json.dumps(header))
    with pytest.raises(CliError, match="another file"):
        cmd_disc_score(args)


def test_the_wheel_direction_is_read_from_the_event_flags() -> None:
    from film_room_tracker.disc_label import wheel_delta

    assert wheel_delta(120 << 16) == 120
    assert wheel_delta((-120 & 0xFFFF) << 16) == -120
