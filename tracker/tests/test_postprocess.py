import numpy as np

from film_room_tracker.postprocess import (
    Obs,
    RawTrack,
    StitchParams,
    drop_short,
    interpolate,
    renumber,
    stitch,
)

PARAMS = StitchParams(max_gap_sec=1.5, max_dist_box_h=1.5)


def track(
    tid: int, t0: float, t1: float, x0: float, vx: float, color: float | None = None, fps: float = 10
) -> RawTrack:
    """A player 10x30 px moving right at vx px/s, observed from t0 to t1."""
    tr = RawTrack(track_id=tid)
    n = round((t1 - t0) * fps)
    for k in range(n + 1):
        t = t0 + k / fps
        x = x0 + vx * (t - t0)
        tr.obs.append(
            Obs(i=round(t * 30), t=t, box=np.array([x, 100, x + 10, 130], dtype=np.float32), conf=0.8)
        )
        if color is not None:
            tr.colors.append(np.array([color, 0, 0]))
    return tr


def test_stitches_a_break_where_the_player_was_heading() -> None:
    a = track(1, 0, 2, 0, 20)  # ends at x=40
    b = track(2, 2.6, 4, 52, 20)  # starts where a would be after 0.6 s
    out, joins = stitch([a, b], PARAMS)
    assert joins == 1 and len(out) == 1
    assert out[0].first_t == 0 and out[0].last_t == 4


def test_does_not_stitch_far_away_or_too_late() -> None:
    a = track(1, 0, 2, 0, 20)
    far = track(2, 2.5, 4, 300, 0)
    late = track(3, 4.0, 5, 40, 0)
    out, joins = stitch([a, far, late], PARAMS)
    assert joins == 0 and len(out) == 3


def test_does_not_stitch_when_two_candidates_are_equally_likely() -> None:
    a = track(1, 0, 2, 0, 0)  # standing still at x=0
    left = track(2, 2.3, 4, -6, 0)
    right = track(3, 2.3, 4, 6, 0)
    out, joins = stitch([a, left, right], PARAMS)
    assert joins == 0 and len(out) == 3


def test_does_not_stitch_across_shirt_colours() -> None:
    a = track(1, 0, 2, 0, 20, color=90)
    b = track(2, 2.5, 4, 50, 20, color=20)
    _, joins = stitch([a, b], PARAMS)
    assert joins == 0


def test_stitches_chains() -> None:
    a = track(1, 0, 1, 0, 10)
    b = track(2, 1.5, 2.5, 15, 10)
    c = track(3, 3.0, 4, 30, 10)
    out, joins = stitch([c, a, b], PARAMS)
    assert joins == 2 and len(out) == 1
    assert [o.t for o in out[0].obs] == sorted(o.t for o in out[0].obs)


def test_drop_short_and_renumber() -> None:
    long1 = track(40, 1, 5, 0, 0)
    blip = track(41, 2, 2.3, 50, 0)
    long0 = track(7, 0, 3, 100, 0)
    kept, dropped = drop_short([long1, blip, long0], 1.0)
    assert dropped == 1
    ordered = renumber(kept)
    assert [(tr.track_id, tr.first_t) for tr in ordered] == [(1, 0), (2, 1)]


def test_interpolates_short_gaps_at_processed_frames_only() -> None:
    tr = RawTrack(track_id=1)
    tr.obs = [
        Obs(i=0, t=0.0, box=np.array([0, 0, 10, 30], dtype=np.float32), conf=0.9),
        Obs(i=8, t=0.4, box=np.array([8, 0, 18, 30], dtype=np.float32), conf=0.9),
        Obs(i=60, t=3.0, box=np.array([8, 0, 18, 30], dtype=np.float32), conf=0.9),
    ]
    processed = [(i, i / 20) for i in range(0, 61, 2)]
    added = interpolate([tr], processed, max_gap_sec=1.0)
    assert added == 3  # frames 2, 4, 6; the 2.6 s gap is left open
    filled = [o for o in tr.obs if o.interp]
    assert [o.i for o in filled] == [2, 4, 6]
    assert filled[1].conf is None
    np.testing.assert_allclose(filled[1].box, [4, 0, 14, 30])


OVERLAP = StitchParams(max_gap_sec=1.5, max_dist_box_h=1.5, max_overlap_sec=0.4)


def boxed(tid: int, rows: list[tuple[float, float, float, float]], fps: float = 15) -> RawTrack:
    """A track from (t, x, width, height) rows: one player whose box keeps its top-left corner."""
    tr = RawTrack(track_id=tid)
    for t, x, w, h in rows:
        tr.obs.append(Obs(i=round(t * fps), t=t, box=np.array([x, 100, x + w, 100 + h]), conf=0.9))
    return tr


def test_joins_a_track_that_starts_on_top_of_one_ending() -> None:
    # The night clip's tracks 3 and 15: mid-stride the detector boxed one player twice, a narrow box (the
    # old track) and a wide one (a new track), for 0.2 s; then the narrow one died.
    old = boxed(
        3, [(k / 15, 100 + k, 10, 40) for k in range(60)] + [(k / 15, 160, 4, 37) for k in range(60, 64)]
    )
    new = boxed(15, [(k / 15, 160, 11, 37) for k in range(60, 90)])
    out, joins = stitch([old, new], OVERLAP)
    assert joins == 1 and len(out) == 1
    times = [o.t for o in out[0].obs]
    assert times == sorted(times) and len(times) == len(set(times)) == 90
    assert out[0].obs[60].box[2] - out[0].obs[60].box[0] == 11  # the newer box wins where they overlapped


def test_overlap_joining_is_off_by_default_and_limited_in_time() -> None:
    def pair(first_new: int) -> list[RawTrack]:
        old = boxed(1, [(k / 15, 100, 10, 40) for k in range(40)])
        return [old, boxed(2, [(k / 15, 100, 12, 40) for k in range(first_new, 70)])]

    assert stitch(pair(36), PARAMS)[1] == 0  # 0.2 s on top of each other, joining not turned on
    assert stitch(pair(36), OVERLAP)[1] == 1
    assert stitch(pair(30), OVERLAP)[1] == 0  # 0.6 s on top of each other: two people


def test_does_not_join_a_neighbour_who_overlaps_in_time() -> None:
    old = boxed(1, [(k / 15, 100, 10, 40) for k in range(40)])
    beside = boxed(2, [(k / 15, 108, 10, 40) for k in range(36, 70)])  # a teammate shoulder to shoulder
    assert stitch([old, beside], OVERLAP)[1] == 0
