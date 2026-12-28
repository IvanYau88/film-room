"""Device selection for the local backend: ROCm GPU, CUDA GPU, then DirectML, then CPU.

`auto` walks that order and records why each skipped option was skipped. Naming a device makes it
mandatory: if it does not work the job fails instead of silently running somewhere slower. `tensorrt`
(an NVIDIA GPU through ONNX Runtime's TensorRT provider), `openvino` (Intel's engine on the CPU) and
`openvino-gpu` (Intel's engine on an Intel GPU) are never picked by `auto`: check their boxes against
`cuda` or `cpu` with `tracker bench` before relying on them.
"""

from __future__ import annotations

import logging
import platform
import time
from dataclasses import asdict, dataclass, field
from pathlib import Path
from typing import Literal

import numpy as np

from film_room_tracker.detection import Detector, FakeDetector, Precision

log = logging.getLogger(__name__)

DeviceRequest = Literal["auto", "rocm", "cuda", "tensorrt", "directml", "openvino", "openvino-gpu", "cpu"]
PrecisionRequest = Literal["auto", "fp16", "fp32"]
AUTO_ORDER: tuple[DeviceRequest, ...] = ("rocm", "cuda", "directml", "cpu")
# Not "install the ml extra": on Windows that is AMD's PyTorch, and on Linux the CPU build.
INSTALL_CUDA = (
    "Start the tracker with tracker/scripts/tracker.ps1 on Windows (without FILM_ROOM_TRACKER_NO_SYNC=1), "
    "or run tracker/scripts/cuda.sh setup on Linux"
)


class DeviceUnavailable(RuntimeError):
    pass


@dataclass
class DeviceChoice:
    kind: Literal["rocm", "cuda", "tensorrt", "directml", "openvino", "openvino-gpu", "cpu", "fake"]
    label: str  # human readable, e.g. "rocm:0 AMD Radeon RX 7800 XT"
    details: dict[str, object] = field(default_factory=dict)
    skipped: list[str] = field(default_factory=list)  # why earlier options in `auto` were not used

    @property
    def is_gpu(self) -> bool:
        return self.kind in ("rocm", "cuda", "tensorrt", "directml", "openvino-gpu")

    @property
    def is_torch_gpu(self) -> bool:
        """PyTorch on a GPU: the path that runs FP16 (ROCm and CUDA builds both use the torch.cuda API)."""
        return self.kind in ("rocm", "cuda")


def _probe_rocm() -> DeviceChoice:
    try:
        import torch
    except ImportError as e:
        raise DeviceUnavailable("rocm: PyTorch is not installed (install the ml extra)") from e
    hip = getattr(torch.version, "hip", None)
    if not hip:
        raise DeviceUnavailable(f"rocm: this PyTorch build ({torch.__version__}) has no ROCm/HIP support")
    if not torch.cuda.is_available():
        raise DeviceUnavailable(f"rocm: PyTorch {torch.__version__} sees no usable GPU")
    name = torch.cuda.get_device_name(0)
    free, total = torch.cuda.mem_get_info(0)
    details: dict[str, object] = {
        "torch": torch.__version__,
        "hip": hip,
        "name": name,
        "vram_free_gib": round(free / 2**30, 1),
        "vram_total_gib": round(total / 2**30, 1),
    }
    arch = getattr(torch.cuda.get_device_properties(0), "gcnArchName", None)
    if arch:
        details["arch"] = arch.split(":")[0]
    return DeviceChoice(kind="rocm", label=f"rocm:0 {name}", details=details)


def _probe_cuda() -> DeviceChoice:
    """An NVIDIA GPU through a CUDA build of PyTorch (scripts/tracker.ps1, or scripts/cuda.sh on Linux)."""
    try:
        import torch
    except ImportError as e:
        raise DeviceUnavailable(f"cuda: PyTorch is not installed. {INSTALL_CUDA}") from e
    cuda = getattr(torch.version, "cuda", None)
    if not cuda or getattr(torch.version, "hip", None):
        raise DeviceUnavailable(
            f"cuda: this PyTorch build ({torch.__version__}) has no CUDA support. {INSTALL_CUDA}"
        )
    if not torch.cuda.is_available():
        raise DeviceUnavailable(
            f"cuda: PyTorch {torch.__version__} sees no usable GPU. Install NVIDIA driver 570 or newer "
            "(nvidia.com/drivers), restart the PC and try again"
        )
    name = torch.cuda.get_device_name(0)
    free, total = torch.cuda.mem_get_info(0)
    major, minor = torch.cuda.get_device_capability(0)
    details: dict[str, object] = {
        "torch": torch.__version__,
        "cuda": cuda,
        "name": name,
        "arch": f"sm_{major}{minor}",
        "vram_free_gib": round(free / 2**30, 1),
        "vram_total_gib": round(total / 2**30, 1),
    }
    return DeviceChoice(kind="cuda", label=f"cuda:0 {name}", details=details)


def _probe_tensorrt() -> DeviceChoice:
    """An NVIDIA GPU through ONNX Runtime's TensorRT provider (onnxruntime-gpu; scripts/cuda.sh setup-trt)."""
    try:
        import onnxruntime as ort
    except ImportError as e:
        raise DeviceUnavailable("tensorrt: ONNX Runtime is not installed (install the ml extra)") from e
    providers = ort.get_available_providers()
    if "TensorrtExecutionProvider" not in providers:
        raise DeviceUnavailable(
            f"tensorrt: ONNX Runtime {ort.__version__} has no TensorRT provider "
            "(it needs onnxruntime-gpu and TensorRT, on Linux: tracker/scripts/cuda.sh setup-trt)"
        )
    return DeviceChoice(kind="tensorrt", label="tensorrt:0", details={"onnxruntime": ort.__version__})


def _probe_directml() -> DeviceChoice:
    try:
        import onnxruntime as ort
    except ImportError as e:
        raise DeviceUnavailable("directml: ONNX Runtime is not installed (install the ml extra)") from e
    if "DmlExecutionProvider" not in ort.get_available_providers():
        raise DeviceUnavailable(
            f"directml: ONNX Runtime {ort.__version__} has no DirectML provider "
            "(it needs onnxruntime-directml on Windows)"
        )
    return DeviceChoice(kind="directml", label="directml:0", details={"onnxruntime": ort.__version__})


def _probe_openvino(kind: Literal["openvino", "openvino-gpu"]) -> DeviceChoice:
    """Intel's OpenVINO engine through its ONNX Runtime plugin, on the CPU or an Intel GPU (`ovep.py`)."""
    from film_room_tracker.ovep import OpenVinoUnavailable, describe

    target = "GPU" if kind == "openvino-gpu" else "CPU"
    try:
        details = describe(target)
    except OpenVinoUnavailable as e:
        raise DeviceUnavailable(f"{kind}: {e}") from e
    return DeviceChoice(kind=kind, label=f"openvino:{details.get('ov_device', target)}", details=details)


def _probe_cpu() -> DeviceChoice:
    try:
        import onnxruntime as ort
    except ImportError as e:
        raise DeviceUnavailable("cpu: ONNX Runtime is not installed (install the ml extra)") from e
    details: dict[str, object] = {
        "machine": platform.machine(),
        "processor": platform.processor() or None,
        "onnxruntime": ort.__version__,
    }
    return DeviceChoice(kind="cpu", label="cpu", details=details)


def probe(kind: DeviceRequest) -> DeviceChoice:
    if kind == "rocm":
        return _probe_rocm()
    if kind == "cuda":
        return _probe_cuda()
    if kind == "tensorrt":
        return _probe_tensorrt()
    if kind == "directml":
        return _probe_directml()
    if kind in ("openvino", "openvino-gpu"):
        return _probe_openvino(kind)
    if kind == "cpu":
        return _probe_cpu()
    raise ValueError(f"unknown device {kind!r}")


def resolve_precision(requested: PrecisionRequest, choice: DeviceChoice) -> Precision:
    if choice.kind == "tensorrt":
        # The point of TensorRT is its FP16 engine; fp32 is there to compare against.
        return "fp32" if requested == "fp32" else "fp16"
    if choice.kind == "openvino-gpu":
        # Intel GPUs run FP16 by default in OpenVINO; FP32 stays the default here until bench shows the
        # FP16 boxes match.
        return "fp16" if requested == "fp16" else "fp32"
    if requested == "auto":
        # FP16 detections were checked against FP32 on real footage (on ROCm) before becoming the GPU
        # default (see the tracker README, "Choosing defaults"); CUDA runs the same PyTorch model.
        return "fp16" if choice.is_torch_gpu else "fp32"
    if requested == "fp16" and not choice.is_torch_gpu:
        raise DeviceUnavailable(f"fp16 is only supported on the PyTorch GPU path, not on {choice.kind}")
    return requested


def build_detector(
    choice: DeviceChoice,
    detector: str,
    variant: str,
    precision: Precision,
    models_dir: Path,
) -> Detector:
    if detector == "fake":
        return FakeDetector()
    if detector != "rfdetr":
        raise ValueError(f"unknown detector {detector!r} (rfdetr or fake)")
    from film_room_tracker.detectors.rfdetr import RfDetrOnnxDetector, RfDetrTorchDetector

    if choice.is_torch_gpu:
        return RfDetrTorchDetector(variant, models_dir, "cuda:0", choice.label, precision)
    if choice.kind == "tensorrt":
        return RfDetrOnnxDetector(
            variant, models_dir, "TensorrtExecutionProvider", choice.label, trt_fp16=precision == "fp16"
        )
    if choice.kind == "directml":
        return RfDetrOnnxDetector(variant, models_dir, "DmlExecutionProvider", choice.label)
    if choice.kind in ("openvino", "openvino-gpu"):
        return RfDetrOnnxDetector(
            variant,
            models_dir,
            "OpenVINOExecutionProvider",
            choice.label,
            ov_target="GPU" if choice.kind == "openvino-gpu" else "CPU",
            ov_fp16=precision == "fp16",
        )
    if choice.kind == "cpu":
        # ONNX Runtime's CPU provider is about twice as fast as PyTorch on CPU for this model.
        return RfDetrOnnxDetector(variant, models_dir, "CPUExecutionProvider", choice.label)
    raise ValueError(f"cannot build a detector for {choice.kind}")


def warm_up(det: Detector, threshold: float = 0.5) -> float:
    """Run a few forward passes on a dummy tile; returns the last pass in milliseconds."""
    tile = np.zeros((det.info.input_px, det.info.input_px, 3), dtype=np.uint8)
    elapsed = 0.0
    for _ in range(3):
        t0 = time.perf_counter()
        det.detect([tile], threshold)
        elapsed = time.perf_counter() - t0
    return elapsed * 1000


@dataclass
class OpenedDetector:
    choice: DeviceChoice
    detector: Detector
    tile_ms: float

    def log_line(self, backend: str = "local") -> str:
        d = self.choice.details
        parts = [
            f"backend={backend}",
            f"device={self.choice.kind}",
            f'name="{d.get("name", self.choice.label)}"',
        ]
        for key in ("arch", "hip", "cuda", "torch", "onnxruntime", "openvino_ep"):
            if d.get(key):
                parts.append(f"{key}={d[key]}")
        if "vram_free_gib" in d:
            parts.append(f"vram_free={d['vram_free_gib']}GiB")
        info = self.detector.info
        parts += [
            f"detector={info.name}-{info.variant}",
            f"precision={info.precision}",
            f"tile_ms={self.tile_ms:.1f}",
        ]
        if self.choice.skipped:
            parts.append(f'skipped="{"; ".join(self.choice.skipped)}"')
        return " ".join(parts)

    def as_dict(self) -> dict[str, object]:
        return {
            "choice": asdict(self.choice),
            "detector": self.detector.info.as_dict(),
            "tile_ms": round(self.tile_ms, 2),
        }


def open_detector(
    requested: DeviceRequest,
    detector: str,
    variant: str,
    precision: PrecisionRequest,
    models_dir: Path,
) -> OpenedDetector:
    """Pick a device, build the detector there and prove it runs with a dummy forward pass.

    With `auto`, a device that probes fine but fails to build or run (for example a driver problem)
    is skipped with its reason, and the next device is tried.
    """
    if detector == "fake":
        det = FakeDetector()
        return OpenedDetector(DeviceChoice(kind="fake", label="cpu (fake detector)"), det, warm_up(det))
    order = AUTO_ORDER if requested == "auto" else (requested,)
    skipped: list[str] = []
    for kind in order:
        try:
            choice = probe(kind)
            prec = resolve_precision(precision, choice)
            det = build_detector(choice, detector, variant, prec, models_dir)
            tile_ms = warm_up(det)
        except Exception as e:  # each failure is recorded; the last one is raised
            reason = str(e) if isinstance(e, DeviceUnavailable) else f"{kind}: {type(e).__name__}: {e}"
            if requested != "auto":
                raise DeviceUnavailable(reason) from e
            log.info("device %s not used: %s", kind, reason)
            skipped.append(reason)
            continue
        choice.skipped = skipped
        return OpenedDetector(choice, det, tile_ms)
    raise DeviceUnavailable("no usable device: " + "; ".join(skipped))
