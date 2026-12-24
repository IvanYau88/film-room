"""Rules past fixes set for scoring and training: what a detector is judged on, and which crops teach a look.

A wrong rule here gives no error, only a better-looking number, so each one is stated and checked.
"""

from __future__ import annotations

import itertools
import math
from collections import defaultdict

import numpy as np
import pytest

from film_room_tracker import finetune, reid, tiling
from film_room_tracker.detection import BoxFilter
from film_room_tracker.disc import DiscCandidate
from film_room_tracker.disc_label import View, wheel_delta
from film_room_tracker.disc_net import merge_candidates
from film_room_tracker.finetune import LabelledFrame, Scored

from .properties import holds_for


def some_boxes(rng: np.random.Generator, n: int, tall: tuple[float, float] = (10, 90)) -> np.ndarray:
    at = rng.uniform(0, 400, (n, 2))
    h = rng.uniform(*tall, n)
    return np.column_stack([at, at[:, 0] + h * 0.4, at[:, 1] + h]).astype(np.float32)


def near(rng: np.random.Generator, boxes: np.ndarray, off: float) -> np.ndarray:
    """What a detector might find: the boxes moved and resized a little, some missed, a few invented."""
    h = (boxes[:, 3] - boxes[:, 1])[:, None]
    moved = boxes + rng.uniform(-off, off, boxes.shape) * h
    kept = moved[rng.random(len(boxes)) < 0.8]
    return np.concatenate([kept, some_boxes(rng, int(rng.integers(0, 4)))]).astype(np.float32)


# ------------------------------------------------------------------------------- scoring a detector


@holds_for(200)
def test_a_match_pairs_one_box_with_one_person(rng: np.random.Generator) -> None:
    """88802cf: a small person may match loosely, a tall one never does, and no box counts twice."""
    truth = some_boxes(rng, int(rng.integers(1, 10)))
    found = near(rng, truth, 0.3)
    # Everybody has somebody right behind them, so one box could pass for two people.
    truth = np.concatenate([truth, truth + rng.uniform(-1, 1, truth.shape).astype(np.float32)])
    m = finetune.iou(found, truth)
    ok = finetune.pair_ok(found, truth, m)
    tall = truth[:, 3] - truth[:, 1] >= finetune.SMALL_PX
    assert (ok[:, tall] == (m[:, tall] >= finetune.MATCH_IOU)).all()
    assert ok[(m >= finetune.SMALL_IOU) & ~tall].all()
    hit = finetune.match(found, truth)
    assert hit.sum() <= len(found)
    assert not (hit & ~ok.any(axis=0)).any()  # nobody is found by a box that does not count for them


@holds_for(150)
def test_unsure_boxes_change_nothing_in_a_score(rng: np.random.Generator) -> None:
    """12bfc87, bd97e48: a detection on somebody nobody could judge is neither a find nor a mistake."""
    truth = some_boxes(rng, int(rng.integers(1, 8)))
    found = near(rng, truth, 0.1)
    unsure = some_boxes(rng, 3) + np.float32(1000)  # away from everybody else
    on_them = near(rng, unsure, 0.1)
    on_them = on_them[~finetune.off_unsure(on_them, unsure)]
    scores = rng.uniform(0, 1, len(found) + len(on_them))
    without = Scored((0, 0), found, scores[: len(found)], truth)
    including = Scored((0, 0), np.concatenate([found, on_them]), scores, truth, unsure)
    for th in (0.0, 0.5):
        assert finetune.at_threshold([without], th)[:3] == finetune.at_threshold([including], th)[:3]


@holds_for(150)
def test_people_too_short_to_track_are_not_scored(rng: np.random.Generator) -> None:
    """bd97e48: the tracker drops them whatever the detector finds, so they join the unsure ones."""
    boxes, unsure = some_boxes(rng, int(rng.integers(0, 12))), some_boxes(rng, int(rng.integers(0, 3)))
    limit = float(rng.uniform(10, 90))
    frame = LabelledFrame(0.0, boxes, 0, 0, unsure)
    truth, ignored = finetune.scored_truth(frame, BoxFilter(limit, 500, 0.1, 10, None))
    assert len(truth) + len(ignored) == len(boxes) + len(unsure)
    assert (truth[:, 3] - truth[:, 1] >= limit).all()
    assert not {tuple(b) for b in truth.tolist()} & {tuple(b) for b in ignored.tolist()}


@holds_for(100)
def test_the_threshold_keeps_within_the_false_boxes_allowed(rng: np.random.Generator) -> None:
    """9dd6c34: detectors are compared at the same noise, so the one chosen must keep to it."""
    frames = []
    for k in range(int(rng.integers(1, 6))):
        truth = some_boxes(rng, 5)
        found = near(rng, truth, 0.2)
        frames.append(Scored((0, k), found, np.round(rng.uniform(0, 1, len(found)), 2), truth))
    budget = float(rng.uniform(0, 3))
    th = finetune.threshold_for_fp(frames, budget)
    false = finetune.at_threshold(frames, th)[1]
    assert false / len(frames) <= budget or th == 1.0


# --------------------------------------------------------------------------------- what is held back


@holds_for(200)
def test_no_shot_is_trained_on_and_tested_on(rng: np.random.Generator) -> None:
    """9dd6c34: frames of one shot look alike, so a shot on both sides would be a test on the answers."""
    films = [
        [
            LabelledFrame(float(k), some_boxes(rng, 1), int(shot), film)
            for k, shot in enumerate(np.sort(rng.integers(0, rng.integers(1, 12), rng.integers(1, 30))))
        ]
        for film in range(int(rng.integers(1, 4)))
    ]
    frames = [f for film in films for f in film]
    kept, held = finetune.hold_out_shots(frames, int(rng.integers(2, 8)))
    assert sorted((f.film, f.t) for f in kept + held) == [(f.film, f.t) for f in frames]
    for film in {f.film for f in frames}:
        mine = [f for f in kept if f.film == film]
        out = [f for f in held if f.film == film]
        assert mine
        if len({f.shot for f in films[film]}) >= 2:
            assert out and not {f.shot for f in mine} & {f.shot for f in out}
        elif out:  # a film of one shot gives up its last stretch
            assert max(f.t for f in mine) < min(f.t for f in out)


@holds_for(100)
def test_a_tile_holds_only_the_people_mostly_inside_it(rng: np.random.Generator) -> None:
    """9dd6c34, 12bfc87: the boxes a tile teaches lie inside it, each at least half of a person."""
    grid = tiling.make_grid(800, 600, float(rng.uniform(0.5, 2)), 256, 0.25)
    boxes = some_boxes(rng, 12)
    tile = grid.tiles[int(rng.integers(0, len(grid.tiles)))]
    got = finetune.tile_boxes(boxes, grid, tile)
    assert (got >= 0).all() and (got <= grid.tile_px).all()
    whole = boxes * grid.scale - np.array([tile.x, tile.y, tile.x, tile.y])
    inside = (whole >= 0).all(axis=1) & (whole <= grid.tile_px).all(axis=1)
    centre = (whole[:, :2] + whole[:, 2:]) / 2
    middle_out = (centre < 0).any(axis=1) | (centre > grid.tile_px).any(axis=1)
    assert inside.sum() <= len(got) <= (~middle_out).sum()


# ----------------------------------------------------------------------------------- learning a look


def looks_like(vectors: dict[int, np.ndarray]) -> reid.Embedder:
    """An embedder that knows each crop by its first pixel."""
    return lambda crops: np.stack([vectors[int(c[0, 0, 0])] for c in crops])


@holds_for(100)
def test_a_guessed_name_never_puts_a_player_in_two_places(rng: np.random.Generator) -> None:
    """Pseudo-labels: never a player the coach ruled out, or one who is on another track at that time."""
    players = ["ann", "bo", "cy"]
    centre = {p: np.eye(3)[k] for k, p in enumerate(players)}
    header: dict[str, list[dict[str, float]]] = {"tracks": []}
    labels: dict[int, list[tuple[float, float, str]]] = {}
    vectors, samples, rejected = {}, [], {}
    for tid in range(1, 16):
        a = float(rng.uniform(0, 60))
        b = a + float(rng.uniform(2, 20))
        header["tracks"].append({"track_id": tid, "first_t": a, "last_t": b})
        who = players[tid - 1] if tid <= 3 else str(rng.choice(players))
        vectors[tid] = centre[who] + rng.normal(0, 0.1, 3)
        if tid <= 3:
            labels[tid] = [(a, b, who)]
        elif rng.random() < 0.3:
            rejected[tid] = frozenset([who])
        image = np.full((4, 4, 3), tid, np.uint8)
        samples += [reid.Sample(tid, float(t), image) for t in np.linspace(a, b, 4)]
    names = reid.Names(labels, frozenset(), rejected)
    crops, accepted = reid.pseudo_crops(looks_like(vectors), header, names, samples)
    guessed = {int(img[0, 0, 0]): p for img, p in zip(crops.images, crops.players, strict=True)}
    assert len(guessed) == accepted and not set(guessed) & set(labels)
    span = {int(t["track_id"]): (t["first_t"], t["last_t"]) for t in header["tracks"]}
    on = defaultdict(list)
    for tid, p in [*((t, labs[0][2]) for t, labs in labels.items()), *guessed.items()]:
        assert p not in rejected.get(tid, frozenset())
        on[p].append(span[tid])
    for times in on.values():
        assert all(a[1] < b[0] or b[1] < a[0] for a, b in itertools.combinations(times, 2))


def test_the_sign_test_is_the_share_of_coin_flips_as_bad() -> None:
    """Every split of up to 12 changed tracks, against counting the outcomes one by one."""
    for n in range(13):
        flips = [sum(f) for f in itertools.product((0, 1), repeat=n)]
        for lost in range(n + 1):
            assert reid.sign_test(lost, n - lost) == pytest.approx(sum(f >= lost for f in flips) / len(flips))


# ------------------------------------------------------------------------------- the disc's own tools


@holds_for(200)
def test_a_click_lands_on_the_pixel_under_it_at_any_zoom(rng: np.random.Generator) -> None:
    """19d4559: the point under the pointer stays put while zooming, and a click maps there and back."""
    frame, shown = (3840, 2160), (1600, 900)
    view = View()
    for _ in range(int(rng.integers(0, 12))):
        at = tuple(rng.uniform(0, 1, 2))
        before = view.to_source(at[0] * shown[0], at[1] * shown[1], shown, frame)
        zoomed = view.zoom(at, float(rng.choice([0.8, 1.25])))
        assert 0 <= zoomed.x <= 1 - zoomed.size + 1e-9 and 0 <= zoomed.y <= 1 - zoomed.size + 1e-9
        if zoomed.size < view.size:
            after = zoomed.to_source(at[0] * shown[0], at[1] * shown[1], shown, frame)
            assert math.dist(before, after) < 1e-6
        view = zoomed
    x, y = int(rng.integers(0, shown[0])), int(rng.integers(0, shown[1]))
    assert view.to_screen(*view.to_source(x, y, shown, frame), shown, frame) == (x, y)


def test_the_wheel_turns_the_way_it_was_turned() -> None:
    """19d4559: every signed 16-bit turn, whatever keys the low bits say are down."""
    for turn in range(-0x8000, 0x8000):
        assert wheel_delta(((turn & 0xFFFF) << 16) | (turn & 0x1F)) == turn


@holds_for(200)
def test_both_finders_together_never_show_one_disc_twice(rng: np.random.Generator) -> None:
    """The motion finder's blobs all stay, and the network only adds what is not already there."""

    def blobs(source: str) -> list[DiscCandidate]:
        n = int(rng.integers(0, 12))
        frames = rng.integers(0, 4, n)
        return [DiscCandidate(int(i), i / 15, *rng.uniform(0, 60, 2), 9, 200, 0, source) for i in frames]

    motion, net = blobs("motion"), blobs("net")
    both = merge_candidates(motion, net, 10)
    assert [c for c in motion if c not in both] == []
    assert [c.t for c in both] == sorted(c.t for c in both)
    for c in net:
        close = any(m.i == c.i and math.dist((m.x, m.y), (c.x, c.y)) <= 10 for m in motion)
        assert (c in both) != close
