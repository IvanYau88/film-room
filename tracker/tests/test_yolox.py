from pathlib import Path

import numpy as np
import pytest

from film_room_tracker.agent import CPU_PROFILE
from film_room_tracker.detectors.yolox import checked_weights, decode
from film_room_tracker.devices import DeviceUnavailable, open_detector
from film_room_tracker.profiles import load_profile


def test_cpu_is_explicit_and_checks_the_weights(tmp_path: Path) -> None:
    with pytest.raises(DeviceUnavailable, match="explicit CPU"):
        open_detector("auto", "yolox", "tiny", "auto", tmp_path)
    with pytest.raises(ValueError, match="needs YOLOX"):
        checked_weights(tmp_path)
    (tmp_path / "yolox_tiny.onnx").write_bytes(b"not weights")
    with pytest.raises(ValueError, match="checksum"):
        checked_weights(tmp_path)
    profile = load_profile("drone-night").with_overrides(CPU_PROFILE)
    assert profile.tracker.detect_every == 4
    assert profile.tile_scale(1080) < 0.4


def test_decode_person_boxes_on_each_scale() -> None:
    out = np.zeros((1, 3549, 85), dtype=np.float32)
    assert not len(decode(out, 0.2))
    for k in [0, 2704, 3380]:
        out[0, k, :6] = [2, 2, 0, 0, 0.9, 0.8]
    out[0, 50, 4:7] = [1, 0.1, 0.9]
    boxes = decode(out, 0.2)
    assert len(boxes) == 3
    np.testing.assert_allclose(sorted(boxes.xyxy[:, 0]), [12, 24, 48])
    np.testing.assert_allclose(boxes.conf, 0.72)
