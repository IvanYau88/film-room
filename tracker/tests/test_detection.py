import sys

import numpy as np
import pytest

from film_room_tracker.detection import BoxFilter, FakeDetector
from film_room_tracker.detectors.rfdetr import check_variant
from film_room_tracker.devices import (
    DeviceChoice,
    DeviceUnavailable,
    open_detector,
    probe,
    resolve_precision,
)

from .conftest import ml_available


def test_box_filter_drops_implausible_boxes() -> None:
    f = BoxFilter(min_h=10, max_h=100, min_aspect=0.6, max_aspect=6)
    boxes = np.array(
        [
            [0, 0, 10, 30],  # a player
            [0, 0, 5, 6],  # too small
            [0, 0, 60, 200],  # too tall
            [0, 0, 60, 20],  # lying flat: a shadow
        ],
        dtype=np.float32,
    )
    kept, conf = f.apply(boxes, np.ones(4, dtype=np.float32))
    assert kept.tolist() == [[0, 0, 10, 30]] and len(conf) == 1


def test_box_filter_roi_uses_the_feet() -> None:
    roi = np.array([[0, 50], [200, 50], [200, 200], [0, 200]], dtype=np.float32)
    f = BoxFilter(min_h=1, max_h=1000, min_aspect=0.1, max_aspect=10, roi=roi)
    boxes = np.array(
        [[10, 30, 20, 60], [10, 0, 20, 30]], dtype=np.float32
    )  # feet at y=60 inside, y=30 outside
    kept, _ = f.apply(boxes, np.ones(2, dtype=np.float32))
    assert kept.tolist() == [[10, 30, 20, 60]]


def test_fake_detector_finds_blobs() -> None:
    tile = np.zeros((64, 64, 3), dtype=np.uint8)
    tile[10:40, 20:30] = 200
    tile[50:52, 50:52] = 200  # too small
    (dets,) = FakeDetector().detect([tile], threshold=0.5)
    assert dets.xyxy.tolist() == [[20, 10, 30, 40]]


def test_only_apache_licensed_rfdetr_sizes_are_allowed() -> None:
    for ok in ("nano", "small", "medium", "large"):
        assert check_variant(ok) == ok
    for plus in ("atto", "femto", "pico", "xlarge", "2xlarge"):
        with pytest.raises(ValueError, match="PML"):
            check_variant(plus)


def test_precision_defaults() -> None:
    gpu = DeviceChoice(kind="rocm", label="rocm:0")
    dml = DeviceChoice(kind="directml", label="directml:0")
    assert resolve_precision("auto", gpu) == "fp16"
    assert resolve_precision("auto", dml) == "fp32"
    with pytest.raises(DeviceUnavailable):
        resolve_precision("fp16", dml)


def test_named_device_that_is_missing_fails_instead_of_falling_back(tmp_path) -> None:  # type: ignore[no-untyped-def]
    try:
        import torch

        if torch.cuda.is_available():
            pytest.skip("this machine has a GPU visible to PyTorch")
    except ImportError:
        pass
    with pytest.raises(DeviceUnavailable, match="rocm"):
        open_detector("rocm", "rfdetr", "medium", "auto", tmp_path)


def test_cpu_is_unavailable_without_onnx_runtime(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setitem(sys.modules, "onnxruntime", None)
    with pytest.raises(DeviceUnavailable, match="cpu: ONNX Runtime is not installed"):
        probe("cpu")


@pytest.mark.ml
@pytest.mark.skipif(not ml_available(), reason="set TRACKER_TEST_ML=1 with the ml extra installed")
def test_onnx_and_torch_detectors_agree(tmp_path) -> None:  # type: ignore[no-untyped-def]
    from film_room_tracker.detectors.rfdetr import RfDetrOnnxDetector, RfDetrTorchDetector

    rng = np.random.default_rng(0)
    torch_det = RfDetrTorchDetector("nano", tmp_path, "cpu", "cpu", "fp32")
    tiles = [rng.integers(0, 255, (torch_det.info.input_px,) * 2 + (3,), dtype=np.uint8) for _ in range(2)]
    onnx_det = RfDetrOnnxDetector("nano", tmp_path, "CPUExecutionProvider", "cpu")
    for a, b in zip(torch_det.detect(tiles, 0.05), onnx_det.detect(tiles, 0.05), strict=True):
        assert len(a) == len(b)
        np.testing.assert_allclose(a.conf, b.conf, atol=2e-3)
        np.testing.assert_allclose(a.xyxy, b.xyxy, atol=0.5)


class _FakeCuda:
    def __init__(self, available: bool) -> None:
        self._available = available

    def is_available(self) -> bool:
        return self._available

    def get_device_name(self, index: int) -> str:
        return "NVIDIA A10"

    def mem_get_info(self, index: int) -> tuple[int, int]:
        return (22 * 2**30, 24 * 2**30)

    def get_device_capability(self, index: int) -> tuple[int, int]:
        return (8, 6)


def _fake_torch(*, cuda: str | None, hip: str | None, available: bool = True):  # type: ignore[no-untyped-def]
    import types

    torch = types.ModuleType("torch")
    torch.__version__ = "2.15.0+cu128" if cuda else "2.15.0+cpu"  # type: ignore[attr-defined]
    torch.version = types.SimpleNamespace(cuda=cuda, hip=hip)  # type: ignore[attr-defined]
    torch.cuda = _FakeCuda(available)  # type: ignore[attr-defined]
    return torch


def test_cuda_probe_reports_an_nvidia_gpu(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setitem(sys.modules, "torch", _fake_torch(cuda="12.8", hip=None))
    choice = probe("cuda")
    assert choice.kind == "cuda" and choice.label == "cuda:0 NVIDIA A10"
    assert choice.details["arch"] == "sm_86" and choice.details["vram_total_gib"] == 24.0
    assert choice.is_gpu and choice.is_torch_gpu
    assert resolve_precision("auto", choice) == "fp16"
    with pytest.raises(DeviceUnavailable, match=r"rocm: .* no ROCm"):
        probe("rocm")


def test_cuda_probe_rejects_cpu_and_rocm_builds_and_missing_drivers(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setitem(sys.modules, "torch", _fake_torch(cuda=None, hip=None))
    with pytest.raises(DeviceUnavailable, match=r"cuda: .* no CUDA support"):
        probe("cuda")
    monkeypatch.setitem(sys.modules, "torch", _fake_torch(cuda="12.8", hip="7.2"))
    with pytest.raises(DeviceUnavailable, match="no CUDA support"):
        probe("cuda")
    monkeypatch.setitem(sys.modules, "torch", _fake_torch(cuda="12.8", hip=None, available=False))
    with pytest.raises(DeviceUnavailable, match="NVIDIA driver"):
        probe("cuda")


def test_tensorrt_is_opt_in_and_fp16_by_default(monkeypatch: pytest.MonkeyPatch) -> None:
    import onnxruntime as ort

    from film_room_tracker import devices

    assert "tensorrt" not in devices.AUTO_ORDER  # its boxes must be checked against cuda first
    monkeypatch.setattr(ort, "get_available_providers", lambda: ["CPUExecutionProvider"])
    with pytest.raises(DeviceUnavailable, match="setup-trt"):
        probe("tensorrt")
    monkeypatch.setattr(
        ort, "get_available_providers", lambda: ["TensorrtExecutionProvider", "CUDAExecutionProvider"]
    )
    choice = probe("tensorrt")
    assert choice.is_gpu and not choice.is_torch_gpu
    assert resolve_precision("auto", choice) == "fp16"
    assert resolve_precision("fp32", choice) == "fp32"


def test_tensorrt_engine_is_built_for_whole_frames_and_cached_per_precision(
    monkeypatch: pytest.MonkeyPatch, tmp_path
) -> None:  # type: ignore[no-untyped-def]
    import onnxruntime as ort

    from film_room_tracker.detectors import rfdetr

    model = tmp_path / "onnx" / "rf-detr-medium.onnx"
    model.parent.mkdir()
    model.write_bytes(b"onnx")
    (tmp_path / "rf-detr-medium.pth").write_bytes(b"weights")
    monkeypatch.setattr(rfdetr, "export_onnx", lambda variant, models_dir: model)
    seen: list[object] = []

    class FakeInput:
        name, shape = "input", ["batch", 3, 576, 576]

    class FakeSession:
        def __init__(
            self, path: str, sess_options: object = None, providers: list[object] | None = None
        ) -> None:
            self.providers = providers or []
            seen.append(self.providers)

        def get_inputs(self) -> list[FakeInput]:
            return [FakeInput()]

        def get_providers(self) -> list[str]:
            first = self.providers[0]
            return [first[0] if isinstance(first, tuple) else first]  # type: ignore[index]

    monkeypatch.setattr(ort, "InferenceSession", FakeSession)
    monkeypatch.setattr(ort, "preload_dlls", lambda: None, raising=False)
    det = rfdetr.RfDetrOnnxDetector("medium", tmp_path, "TensorrtExecutionProvider", "tensorrt:0")
    name, opts = seen[-1][0]  # type: ignore[index, misc]
    assert name == "TensorrtExecutionProvider" and seen[-1][1] == "CUDAExecutionProvider"  # type: ignore[index]
    assert opts["trt_fp16_enable"] is True
    assert opts["trt_profile_opt_shapes"] == "input:28x3x576x576"
    assert opts["trt_profile_max_shapes"] == f"input:{rfdetr.TRT_MAX_BATCH}x3x576x576"
    assert opts["trt_engine_cache_path"].endswith("trt-cache/fp16")
    assert det.batch_size == rfdetr.TRT_MAX_BATCH and det.info.precision == "fp16"

    fp32 = rfdetr.RfDetrOnnxDetector(
        "medium", tmp_path, "TensorrtExecutionProvider", "tensorrt:0", trt_fp16=False
    )
    assert seen[-1][0][1]["trt_engine_cache_path"].endswith("trt-cache/fp32")  # type: ignore[index]
    assert fp32.info.precision == "fp32"
