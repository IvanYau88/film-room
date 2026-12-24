"""Rules past fixes set for the disc: what counts as a flight, where it began, who had it.

Each test names the commit whose fix it guards (docs/tracker-invariants.md lists what relies on them).
"""

from __future__ import annotations

import itertools
import math
from typing import Any

import numpy as np

from film_room_tracker import disc
from film_room_tracker.disc import DiscCandidate, DiscFinder, DiscPoint, Flight, LinkParams, link_flights
from film_room_tracker.postprocess import RawTrack
from film_room_tracker.profiles import DiscSection, load_profile
from film_room_tracker.release import fill_inside, follow_back, follow_forward, rts_smooth

from .properties import FPS, STEP, holds_for, make_track, moving

HZ = FPS / STEP
W, H = 1920, 1080
SECTION = load_profile("drone-night").disc.model_copy(update={"enabled": True})
NOBODY = np.zeros((0, 4), dtype=np.float32)


def linking(cuts: tuple[float, ...] = (), **settings: object) -> LinkParams:
    section = SECTION.model_copy(update=settings)
    return DiscFinder(section, W, H, H, 36).link_params(HZ, cuts)


def times(n: int) -> list[float]:
    return [k / HZ for k in range(n)]


def throw(
    rng: np.random.Generator, first: int, n: int, area: float = 20.0, luma: float = 200.0, shift: float = 0.0
) -> list[DiscCandidate]:
    """What the finder sees of a straight throw at a real one's speed: a blob in each of `n` frames."""
    x, y = rng.uniform(500, 1400), rng.uniform(300, 800)
    speed, angle = rng.uniform(250, 900), rng.uniform(0, 2 * math.pi)
    vx, vy = speed * math.cos(angle) / HZ, speed * math.sin(angle) / HZ
    return [
        DiscCandidate((first + k) * STEP, (first + k) / HZ, x + vx * k, y + vy * k, area, luma, shift)
        for k in range(n)
    ]


def check_flights(flights: list[Flight], frame_times: list[float], cuts: tuple[float, ...] = ()) -> None:
    assert [f.flight_id for f in flights] == list(range(1, len(flights) + 1))
    for f in flights:
        ts = [p.t for p in f.points]
        assert ts == [t for t in frame_times if f.first_t <= t <= f.last_t]  # every frame once, in order
        assert not f.points[0].interp and not f.points[-1].interp
        assert not any(f.first_t < c <= f.last_t for c in cuts)


# ---------------------------------------------------------------------------------------------- flights


@holds_for(200)
def test_five_sightings_of_a_straight_throw_are_a_flight(rng: np.random.Generator) -> None:
    """935f8d5: at 15 a second a short pass is seen five times, which the old 0.3 s limit refused."""
    n = int(rng.integers(5, 20))
    seen = throw(rng, int(rng.integers(0, 10)), n)
    flights = link_flights(seen, times(40), linking())
    check_flights(flights, times(40))
    assert [(p.t, p.x, p.y) for f in flights for p in f.points] == [(c.t, c.x, c.y) for c in seen]


@holds_for(200)
def test_flights_from_noise_keep_their_shape(rng: np.random.Generator) -> None:
    """63ae653, 0cd63ac: whatever the blobs, a flight is in time order, in one shot and at a disc's speed."""
    n = 40
    cuts = tuple(sorted(float(k) / HZ for k in rng.choice(np.arange(5, 35), int(rng.integers(0, 3)), False)))
    seen = [c for _ in range(int(rng.integers(0, 4))) for c in throw(rng, int(rng.integers(0, 25)), 14)]
    seen = [c for c in seen if rng.random() < 0.85]
    seen += [
        DiscCandidate(int(k) * STEP, k / HZ, *rng.uniform(300, 900, 2), 10, 180)
        for k in rng.integers(0, n, 60)
    ]
    p = linking(cuts)
    flights = link_flights(sorted(seen, key=lambda c: c.t), times(n), p)
    check_flights(flights, times(n), cuts)
    known = {(c.t, c.x, c.y) for c in seen}
    for f in flights:
        a, b = f.points[0], f.points[-1]
        assert all((q.t, q.x, q.y) in known for q in f.observed)
        assert p.min_speed <= math.hypot(b.x - a.x, b.y - a.y) / (b.t - a.t) <= p.max_speed
        assert len(f.observed) >= p.min_points


@holds_for(100)
def test_a_burst_of_flights_is_the_camera_moving(rng: np.random.Generator) -> None:
    """37ec203, 0cd63ac: a game has one disc, so more flights at once than the limit are all dropped, and
    faint ones count towards the burst before they are dropped for being faint."""
    limit = SECTION.max_concurrent_flights
    n = int(rng.integers(2, 9))
    faint = int(rng.integers(0, n + 1))
    seen: list[DiscCandidate] = []
    for k in range(n):
        area = 1.0 if k < faint else 20.0
        # Side by side, far enough apart that they cannot be linked to each other.
        seen += [
            DiscCandidate(f * STEP, f / HZ, 200 + 30.0 * f, 60 + 130.0 * k, area, 200.0) for f in range(12)
        ]
    flights = link_flights(sorted(seen, key=lambda c: c.t), times(12), linking())
    assert len(flights) == (n - faint if n <= limit else 0)


@holds_for(150)
def test_faint_streaks_only_count_while_the_camera_is_still(rng: np.random.Generator) -> None:
    """0cd63ac: specks are never a disc, and blurred grass is faint and small while the drone moves."""
    area, luma = float(rng.uniform(1, 50)), float(rng.uniform(140, 230))
    shift = float(rng.choice([0.0, rng.uniform(0, 0.9), rng.uniform(1.1, 20)]))
    flights = link_flights(throw(rng, 2, 12, area, luma, shift), times(20), linking())
    grass = (
        shift >= SECTION.moving_shift_px
        and luma < SECTION.moving_min_luma
        and area < SECTION.moving_min_area_px
    )
    assert len(flights) == (0 if area < SECTION.min_flight_area_px or grass else 1)


@holds_for(150)
def test_a_flight_that_rides_with_a_player_is_dropped(rng: np.random.Generator) -> None:
    """fead73b: legs keep their place beside one player's box; a thrown disc does not."""
    n = int(rng.integers(6, 16))
    vx, vy = rng.uniform(-25, 25, 2)
    runner = make_track(7, range(n), lambda f: (900 + vx * f, 500 + vy * f), size=(20, 40))
    foot = rng.uniform([-10, 30], [30, 45])
    rides = Flight([DiscPoint(k / HZ, 900 + vx * k + foot[0], 500 + vy * k + foot[1]) for k in range(n)], 1)
    dx, dy = rng.uniform(4, 10, 2) * rng.choice([-1, 1], 2)  # it leaves the runner behind
    thrown = Flight(
        [DiscPoint(k / HZ, 910 + (vx + dx) * k, 520 + (vy + dy) * k) for k in range(n)],
        int(rng.integers(2, 9)),
    )
    kept = disc.drop_riders([rides, thrown], [runner], SECTION)
    assert kept == [thrown] and thrown.flight_id == 1


# ------------------------------------------------------------------------------------------ thrower


@holds_for(200)
def test_throwers_are_a_short_ranked_list_of_real_tracks(rng: np.random.Generator) -> None:
    """c16e210, 63ae653: at most three, best first, their shares no more than one, the first being the
    thrower; and only tracks that are there, near the disc."""
    flights = []
    for k in range(int(rng.integers(1, 4))):
        seen = throw(rng, k * 15, 10)
        flights.append(Flight([DiscPoint(c.t, c.x, c.y) for c in seen], k + 1))
        if rng.random() < 0.5:
            flights[-1].release = DiscPoint(max(0.0, seen[0].t - 2 / HZ), seen[0].x, seen[0].y)
    ends = [(f.points[-1 if rng.random() < 0.5 else 0]) for f in flights]
    tracks: list[RawTrack] = []
    for tid in range(1, int(rng.integers(1, 12))):
        p = ends[int(rng.integers(0, len(ends)))]
        x, y = p.x + rng.normal(0, 40), p.y + rng.normal(0, 40)
        tracks.append(make_track(tid, range(50), moving(x, y), size=(20, 40)))
    disc.assign_owners(flights, tracks, SECTION)
    ids = {tr.track_id for tr in tracks}
    for f in flights:
        shares = [p for _, p in f.thrower_candidates]
        named = [tid for tid, _ in f.thrower_candidates]
        assert len(named) == len(set(named)) <= 3 and set(named) <= ids
        assert shares == sorted(shares, reverse=True) and sum(shares) <= 1 + 1e-9
        assert all(p >= disc.MIN_CANDIDATE_P for p in shares)
        assert f.thrower_track_id == (named[0] if named else None)
        assert f.receiver_track_id is None or f.receiver_track_id in ids


def section_gates() -> dict[str, float]:
    return {
        "gate": SECTION.release_gate_px,
        "max_sec": SECTION.release_max_sec,
        "max_misses": SECTION.release_max_misses,
        "min_cos": SECTION.release_min_cos,
        "min_speed_ratio": SECTION.release_min_speed_ratio,
    }


@holds_for(100)
def test_the_disc_is_followed_back_only_along_its_own_path(rng: np.random.Generator) -> None:
    """c16e210, 952f441: as far as the limit and no further, newest first, whatever else is in the picture;
    and forward to the catch is the same walk with time turned round."""
    hidden = int(rng.integers(1, 20))  # frames before the flight in which only the careful look sees it
    path = throw(rng, 5, hidden + 12)
    flight = [DiscPoint(c.t, c.x, c.y) for c in path[hidden:]]
    frames = []
    for k in range(5 + len(path) + 5):
        here = [c for c in path if c.i == k * STEP]
        # Other blobs, all outside the gate around where the disc is or would be.
        a, b = path[0], path[1]
        ox, oy = a.x + (b.x - a.x) * (k - 5), a.y + (b.y - a.y) * (k - 5)
        for _ in range(int(rng.integers(0, 4))):
            angle, far = rng.uniform(0, 2 * math.pi), rng.uniform(15, 200)
            here.append(
                DiscCandidate(
                    k * STEP, k / HZ, ox + far * math.cos(angle), oy + far * math.sin(angle), 9, 150
                )
            )
        frames.append((k / HZ, here))
    back = follow_back(flight, frames, **section_gates())
    assert [(p.t, p.x, p.y) for p in back] == [
        (c.t, c.x, c.y) for c in reversed(path[:hidden]) if flight[0].t - c.t <= SECTION.release_max_sec
    ]

    turned = [DiscPoint(-p.t, p.x, p.y) for p in reversed(flight)]
    mirror = [
        (-t, [DiscCandidate(c.i, -c.t, c.x, c.y, c.area, c.luma) for c in cs]) for t, cs in reversed(frames)
    ]
    ahead = follow_forward(turned, mirror, **section_gates())
    assert [(-p.t, p.x, p.y) for p in ahead] == [(p.t, p.x, p.y) for p in back]


@holds_for(150)
def test_missed_frames_are_filled_only_near_the_path(rng: np.random.Generator) -> None:
    """952f441: a frame inside a flight gets the blob where the disc must be, or none."""
    path = throw(rng, 0, 14)
    missed = {int(k) for k in rng.choice(np.arange(1, 13), int(rng.integers(1, 5)), replace=False)}
    observed = [DiscPoint(c.t, c.x, c.y) for k, c in enumerate(path) if k not in missed]
    near = {k for k in missed if rng.random() < 0.5}
    frames = []
    for k, c in enumerate(path):
        off = rng.uniform(0, 6) if k in near else rng.uniform(11, 60)
        angle = rng.uniform(0, 2 * math.pi)
        blob = DiscCandidate(c.i, c.t, c.x + off * math.cos(angle), c.y + off * math.sin(angle), 9, 150)
        frames.append((c.t, [blob]))
    filled = fill_inside(observed, frames, SECTION.release_gate_px, 0.25 / HZ)
    assert [p.t for p in filled] == [path[k].t for k in sorted(near)]


@holds_for(100)
def test_smoothing_leaves_a_straight_flight_where_it_is(rng: np.random.Generator) -> None:
    """50c4337: a constant-velocity path comes back unchanged, so smoothing only ever removes noise."""
    path = throw(rng, 0, int(rng.integers(2, 20)))
    points = [DiscPoint(c.t, c.x, c.y) for c in path if c is path[0] or rng.random() < 0.8]
    assert np.allclose(rts_smooth(points), [(p.x, p.y) for p in points], atol=0.05)


# ------------------------------------------------------------------------------------------- the finder


@holds_for(30)
def test_a_frame_is_compared_with_the_newest_one_far_enough_back(rng: np.random.Generator) -> None:
    """952f441: about 1/15 s earlier at any frame rate, so a slow disc does not cancel itself out."""
    finder = DiscFinder(SECTION, 32, 32, H, 36)
    fps = float(rng.choice([15, 24, 25, 29.97, 30, 50, 59.94, 60]))
    seen: list[float] = []
    for k in range(20):
        if rng.random() < 0.2:
            continue
        t = round(k / fps, 6)
        ref = finder._reference(t)
        far_enough = [s for s in seen if t - s >= SECTION.compare_sec * 0.75]
        assert (ref[0] if ref else None) == (max(far_enough) if far_enough else None)
        finder.update(rng.integers(0, 255, (32, 32, 3), np.uint8), k, t, NOBODY)
        seen.append(t)


def scene(rng: np.random.Generator, spots: list[tuple[float, float]]) -> list[np.ndarray]:
    """Dark ground with a few lights that stay put, and a small bright disc at each spot."""
    ground = rng.integers(20, 60, (120, 200), np.uint8)
    for x, y in rng.integers([5, 80], [195, 115], (6, 2)):
        ground[y : y + 3, x : x + 3] = 250
    out = []
    for x, y in spots:
        img = ground.copy()
        img[round(y) - 1 : round(y) + 2, round(x) - 2 : round(x) + 3] = 240
        out.append(np.repeat(img[..., None], 3, axis=2))
    return out


def small_finder(**settings: Any) -> DiscFinder:
    section = DiscSection(enabled=True, cmc=False, **settings)
    return DiscFinder(section, 200, 120, reference_height_px=120, typical_player_px=36)


@holds_for(20)
def test_repeated_frames_do_not_hide_the_disc(rng: np.random.Generator) -> None:
    """11ff68f: a stuttering capture at twice the frame rate gives each place the disc was in once."""
    y = rng.uniform(20, 60)
    frames = scene(rng, [(15 + 18 * k, y) for k in range(9)])

    def found(copies: list[int], hz: float) -> list[tuple[float, float]]:
        finder, i = small_finder(), 0
        for img, times_shown in zip(frames, copies, strict=True):
            for _ in range(times_shown):
                noise = rng.integers(0, 4, img.shape, np.uint8)  # re-encoding, a few grey levels everywhere
                finder.update(img + noise, i, i / hz, NOBODY)
                i += 1
        return [(round(c.x), round(c.y)) for c in finder.candidates]

    clean = found([1] * len(frames), HZ)
    assert len(clean) == len(frames) - 1
    assert found([int(n) for n in rng.integers(2, 5, len(frames))], 2 * HZ) == clean


@holds_for(40)
def test_a_picture_a_pixel_or_two_off_shows_no_disc(rng: np.random.Generator) -> None:
    """63ae653: the motion estimate is never exact, and every bright edge would look newly bright."""
    wide = scene(rng, [(100, 40)])[0]
    finder = small_finder(isolation_max_px=1e9)
    slack = int(finder.section.align_slack_px)
    finder.update(wide[5:115, 5:195], 0, 0.0, NOBODY)
    dx, dy = rng.integers(-slack, slack + 1, 2)
    shifted = wide[5 + dy : 115 + dy, 5 + dx : 195 + dx]
    found = finder.update(shifted, STEP, 1 / HZ, NOBODY)
    assert [c for c in found if 5 < c.x < 185 and 5 < c.y < 105] == []


@holds_for(40)
def test_a_long_streak_counts_only_beside_tall_players(rng: np.random.Generator) -> None:
    """c995c11: the size limits grow with the players at the blob's row, never for far ones."""
    y, long = int(rng.integers(20, 90)), int(rng.integers(36, 60))
    ground = rng.integers(20, 60, (120, 200), np.uint8)
    streak = ground.copy()
    streak[y : y + 3, 60 : 60 + long] = 240
    for player_h, counts in ((36.0, False), (100.0, True)):
        finder = small_finder(isolation_max_px=1e9)
        box = np.array([[170, y - player_h / 2, 185, y + player_h / 2]], dtype=np.float32)
        finder.update(np.repeat(ground[..., None], 3, axis=2), 0, 0.0, box)
        found = finder.update(np.repeat(streak[..., None], 3, axis=2), STEP, 1 / HZ, box)
        assert len(found) == int(counts)


@holds_for(200)
def test_between_tracked_frames_both_neighbours_hide_their_players(rng: np.random.Generator) -> None:
    """952f441: a frame players were not tracked in takes the boxes on both sides of it."""
    indices = sorted(int(i) for i in rng.choice(60, int(rng.integers(1, 12)), replace=False))
    boxes = {i: rng.uniform(0, 100, (int(rng.integers(0, 4)), 4)).astype(np.float32) for i in indices}
    i = int(rng.integers(-3, 63))
    got = disc.boxes_between(boxes, indices, i)
    if i in boxes:
        want = [i]
    else:
        want = [
            max((k for k in indices if k < i), default=None),
            min((k for k in indices if k > i), default=None),
        ]
    rows = [row for k in want if k is not None for row in boxes[k].tolist()]
    assert got.shape == (len(rows), 4) and got.tolist() == rows


@holds_for(150)
def test_the_disc_document_passes_the_apps_checks(rng: np.random.Generator) -> None:
    """The app refuses a flight whose points are out of order or whose ends do not match its points."""
    seen = [c for k in range(3) for c in throw(rng, k * 14, 10)]
    flights = link_flights(seen, times(45), linking())
    disc.assign_owners(flights, [make_track(1, range(45), lambda f: (900, 500), size=(400, 400))], SECTION)
    doc = disc.to_document(flights, len(seen), {}, W, H)
    assert len(doc["flights"]) == len(flights) > 0
    for f in doc["flights"]:
        ts = [p["t"] for p in f["points"]]
        assert all(a < b for a, b in itertools.pairwise(ts))
        assert (f["first_t"], f["last_t"]) == (ts[0], ts[-1])
        assert all(0 <= v <= 1 for p in f["points"] for v in p["xy"])
        shares = [c["p"] for c in f.get("thrower_candidates", [])]
        assert shares == sorted(shares, reverse=True)
