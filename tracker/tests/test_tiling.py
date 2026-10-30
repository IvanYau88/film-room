import itertools

import numpy as np

from film_room_tracker.tiling import cut_tiles, make_grid, merge_tile_detections, nms


def test_grid_covers_the_frame_with_overlap() -> None:
    grid = make_grid(1920, 1080, 1.5, 576, 0.25)
    assert (grid.width, grid.height) == (2880, 1620)
    xs = sorted({t.x for t in grid.tiles})
    ys = sorted({t.y for t in grid.tiles})
    assert xs[0] == 0 and xs[-1] + 576 == grid.width
    assert ys[0] == 0 and ys[-1] + 576 == grid.height
    assert all(b - a <= 576 * 0.75 for a, b in itertools.pairwise(xs))
    assert len(grid.tiles) == len(xs) * len(ys)


def test_small_frame_is_padded_not_tiled() -> None:
    grid = make_grid(100, 50, 1.0, 64, 0.25)
    tiles = cut_tiles(np.ones((50, 100, 3), dtype=np.uint8), grid)
    assert all(t.shape == (64, 64, 3) for t in tiles)
    assert tiles[0][50:].sum() == 0  # rows below the 50 px frame are padding


def test_nms_keeps_the_best_of_overlapping_boxes() -> None:
    boxes = np.array([[0, 0, 10, 20], [1, 0, 11, 20], [30, 30, 40, 50]], dtype=np.float32)
    scores = np.array([0.5, 0.9, 0.7], dtype=np.float32)
    assert nms(boxes, scores, 0.5).tolist() == [1, 2]


def _detections_for(grid, frame_boxes):  # type: ignore[no-untyped-def]
    """What a perfect detector reports per tile: every box clipped to each tile it touches."""
    t = grid.tile_px
    out = []
    for tile in grid.tiles:
        local = frame_boxes * grid.scale - np.array([tile.x, tile.y, tile.x, tile.y], dtype=np.float32)
        clipped = local.clip(0, t)
        keep = ((clipped[:, 2] - clipped[:, 0]) > 1) & ((clipped[:, 3] - clipped[:, 1]) > 1)
        out.append((clipped[keep], np.full(int(keep.sum()), 0.9, dtype=np.float32)))
    return out


def test_merge_reports_a_player_on_a_tile_seam_once() -> None:
    grid = make_grid(400, 200, 1.0, 128, 0.4)
    seam = grid.tiles[1].x  # left edge of the second tile column
    player = np.array([[seam - 8, 50, seam + 8, 90]], dtype=np.float32)
    boxes, _ = merge_tile_detections(grid, _detections_for(grid, player), merge_iou=0.5)
    assert len(boxes) == 1
    np.testing.assert_allclose(boxes[0], player[0], atol=0.01)


def test_merge_keeps_players_standing_close_together() -> None:
    grid = make_grid(400, 200, 2.0, 128, 0.4)
    pair = np.array([[100, 50, 112, 80], [113, 52, 125, 82]], dtype=np.float32)
    boxes, _ = merge_tile_detections(grid, _detections_for(grid, pair), merge_iou=0.5)
    assert len(boxes) == 2
    np.testing.assert_allclose(sorted(boxes.tolist()), pair.tolist(), atol=0.01)


def test_merge_keeps_a_cut_box_that_no_whole_box_covers() -> None:
    grid = make_grid(256, 128, 1.0, 128, 0.0)  # no overlap, so a seam player is never whole
    player = np.array([[120, 40, 136, 80]], dtype=np.float32)
    boxes, _ = merge_tile_detections(grid, _detections_for(grid, player), merge_iou=0.5)
    assert len(boxes) >= 1
