"""RF-DETR person detector (Apache-2.0 sizes only), on PyTorch or on ONNX Runtime.

PyTorch serves ROCm (AMD) and CUDA (NVIDIA). ONNX Runtime serves DirectML and CPU: the
ONNX model is exported once from the PyTorch weights and cached next to them. Both paths share the
weights, the preprocessing (ImageNet normalization) and the person-only decoding, so they agree.
"""

from __future__ import annotations

import hashlib
import importlib.metadata
import logging
import os
import warnings
from pathlib import Path
from typing import Any

import numpy as np

from film_room_tracker.detection import (
    RFDETR_LICENSE,
    RFDETR_VARIANTS,
    DetectorInfo,
    Precision,
    TileDetections,
)

log = logging.getLogger(__name__)
# AMD's PyTorch warns on every attention call that its faster kernels are experimental and need
# TORCH_ROCM_AOTRITON_ENABLE_EXPERIMENTAL=1. That is an opt-in tuning choice (see the README), not a fault.
warnings.filterwarnings("ignore", message=r".*TORCH_ROCM_AOTRITON_ENABLE_EXPERIMENTAL.*")

_CLASS_NAMES = {
    "nano": "RFDETRNano",
    "small": "RFDETRSmall",
    "medium": "RFDETRMedium",
    "large": "RFDETRLarge",
}
#: Checkpoint file per variant. rfdetr 1.11's RFDETRLarge (patch 16) is the 2026 model; "rf-detr-large.pth" is
#: the deprecated patch-14 large, which RFDETRLarge refuses to load.
_WEIGHTS = {"large": "rf-detr-large-2026.pth"}
_MEAN = np.array([0.485, 0.456, 0.406], dtype=np.float32)
_STD = np.array([0.229, 0.224, 0.225], dtype=np.float32)
# The pretrained checkpoints use COCO's 91-slot category layout, where slot 1 is "person".
_PERSON_SLOT = 1
#: Written beside fine-tuned weights by `tracker finetune` (`finetune.py`): class count, person slot.
FINETUNE_META = "finetune.json"


def finetune_meta(models_dir: Path) -> dict[str, Any] | None:
    """What `tracker finetune` recorded about the weights in models_dir, or None for the pretrained ones."""
    path = models_dir / FINETUNE_META
    if not path.is_file():
        return None
    import json

    meta = json.loads(path.read_text())
    if not isinstance(meta.get("num_classes"), int) or not isinstance(meta.get("person_slot"), int):
        raise ValueError(f"{path} does not say num_classes and person_slot")
    return meta


def person_slot(models_dir: Path) -> int:
    meta = finetune_meta(models_dir)
    return _PERSON_SLOT if meta is None else int(meta["person_slot"])


def check_variant(variant: str) -> str:
    if variant not in RFDETR_VARIANTS:
        raise ValueError(
            f"RF-DETR variant {variant!r} is not allowed; use one of {', '.join(RFDETR_VARIANTS)} "
            "(the other sizes are under Roboflow's non-open PML licence)"
        )
    return variant


def rfdetr_version() -> str:
    return importlib.metadata.version("rfdetr")


def _file_sha256(path: Path) -> str:
    sidecar = path.with_name(path.name + ".sha256")
    stat = path.stat()
    stamp = f"{stat.st_size}:{stat.st_mtime_ns}"
    if sidecar.is_file():
        cached_stamp, _, digest = sidecar.read_text().strip().partition(" ")
        if cached_stamp == stamp and digest:
            return digest
    h = hashlib.sha256()
    with path.open("rb") as f:
        for block in iter(lambda: f.read(1 << 20), b""):
            h.update(block)
    digest = h.hexdigest()
    sidecar.write_text(f"{stamp} {digest}\n")
    return digest


def weights_name(variant: str) -> str:
    """The checkpoint file RF-DETR downloads for a variant, under the models directory."""
    return _WEIGHTS.get(variant, f"rf-detr-{variant}.pth")


def _load_torch_model(variant: str, models_dir: Path) -> tuple[Any, Path]:
    """Build the RF-DETR model with its weights cached in models_dir (downloaded on first use)."""
    models_dir.mkdir(parents=True, exist_ok=True)
    os.environ["RF_HOME"] = str(models_dir)
    import rfdetr

    # rf-detr sets up its own logger on import. Its INFO and WARNING lines at load time ("not loading
    # DINOv2 backbone weights", which is expected for the pretrained detector) only mislead in job logs.
    logging.getLogger("rf-detr").setLevel(logging.ERROR)
    cls = getattr(rfdetr, _CLASS_NAMES[check_variant(variant)])
    weights = models_dir / weights_name(variant)
    meta = finetune_meta(models_dir)
    if meta is not None:
        # Fine-tuned weights (`tracker finetune`): never downloaded, and their head has their own classes.
        if meta.get("variant") != variant:
            raise ValueError(
                f"the fine-tuned weights in {models_dir} are RF-DETR {meta.get('variant')}, not {variant}"
            )
        if not weights.is_file():
            raise FileNotFoundError(f"no fine-tuned weights at {weights}")
        return cls(pretrain_weights=str(weights), num_classes=int(meta["num_classes"])), weights
    if not weights.is_file():
        log.info("downloading RF-DETR %s weights into %s", variant, models_dir)
    model = cls(pretrain_weights=str(weights))
    return model, weights


def _normalize_batch(tiles: list[np.ndarray]) -> np.ndarray:
    batch = np.stack(tiles).astype(np.float32) / 255.0
    batch = (batch - _MEAN) / _STD
    return np.ascontiguousarray(batch.transpose(0, 3, 1, 2))


def _decode(
    dets: np.ndarray, logits: np.ndarray, input_px: int, threshold: float, slot: int = _PERSON_SLOT
) -> list[TileDetections]:
    """Person boxes from raw outputs: dets (B, Q, 4) normalized cxcywh, logits (B, Q, C)."""
    out: list[TileDetections] = []
    scores = 1.0 / (1.0 + np.exp(-logits[:, :, slot]))
    for b in range(dets.shape[0]):
        keep = scores[b] >= threshold
        cxcywh = dets[b][keep] * input_px
        xyxy = np.stack(
            [
                cxcywh[:, 0] - cxcywh[:, 2] / 2,
                cxcywh[:, 1] - cxcywh[:, 3] / 2,
                cxcywh[:, 0] + cxcywh[:, 2] / 2,
                cxcywh[:, 1] + cxcywh[:, 3] / 2,
            ],
            axis=1,
        ).clip(0, input_px)
        out.append(TileDetections(xyxy.astype(np.float32), scores[b][keep].astype(np.float32)))
    return out


class RfDetrTorchDetector:
    """RF-DETR on PyTorch: ROCm or CUDA GPU (FP16 autocast or FP32), or CPU (FP32)."""

    def __init__(
        self,
        variant: str,
        models_dir: Path,
        device: str,
        device_label: str,
        precision: Precision,
        batch_size: int = 32,
    ) -> None:
        import torch

        if precision == "fp16" and not device.startswith("cuda"):
            raise ValueError("FP16 needs a GPU; use fp32 on CPU")
        model, weights = _load_torch_model(variant, models_dir)
        self._slot = person_slot(models_dir)
        self._torch = torch
        self._device = torch.device(device)
        # RF-DETR's own wrapper keeps the nn.Module here; we call it directly to get raw outputs.
        self._module = model.model.model.to(self._device).eval()
        self._precision = precision
        self.batch_size = batch_size
        input_px = int(model.model_config.resolution)
        self._mean = torch.tensor(_MEAN, device=self._device).view(1, 3, 1, 1)
        self._std = torch.tensor(_STD, device=self._device).view(1, 3, 1, 1)
        self.info = DetectorInfo(
            name="rf-detr",
            variant=variant,
            package="rfdetr",
            package_version=rfdetr_version(),
            weights_sha256=_file_sha256(weights),
            license=RFDETR_LICENSE,
            input_px=input_px,
            precision=precision,
            runtime=f"torch {torch.__version__}",
            device=device_label,
        )

    def detect(self, tiles: list[np.ndarray], threshold: float) -> list[TileDetections]:
        torch = self._torch
        out: list[TileDetections] = []
        for start in range(0, len(tiles), self.batch_size):
            chunk = np.stack(tiles[start : start + self.batch_size])
            with torch.inference_mode():
                x = torch.from_numpy(chunk).to(self._device, non_blocking=True)
                x = x.permute(0, 3, 1, 2).float().div_(255.0)
                x = (x - self._mean) / self._std
                if self._precision == "fp16":
                    with torch.autocast(device_type="cuda", dtype=torch.float16):
                        res = self._module(x)
                else:
                    res = self._module(x)
                dets = res["pred_boxes"].float().cpu().numpy()
                logits = res["pred_logits"].float().cpu().numpy()
            out.extend(_decode(dets, logits, self.info.input_px, threshold, self._slot))
        return out

    def close(self) -> None:
        torch = self._torch
        del self._module
        if self._device.type == "cuda":
            torch.cuda.empty_cache()

    def pause(self) -> None:
        """Give cached device memory back while tracking is paused for another GPU user."""
        if self._device.type == "cuda":
            self._torch.cuda.empty_cache()


def onnx_model_path(variant: str, models_dir: Path) -> Path:
    return models_dir / "onnx" / f"rf-detr-{variant}-{rfdetr_version()}-dynbatch.onnx"


def export_onnx(variant: str, models_dir: Path) -> Path:
    """Export the PyTorch weights to ONNX (dynamic batch, opset 17) once; reuse the cached file after."""
    target = onnx_model_path(variant, models_dir)
    if target.is_file():
        return target
    model, _ = _load_torch_model(variant, models_dir)
    target.parent.mkdir(parents=True, exist_ok=True)
    tmp_dir = target.parent / f".export-{variant}-{os.getpid()}"
    with warnings.catch_warnings():
        # torch.jit tracing warns about every shape-dependent branch in the model; harmless for export.
        warnings.simplefilter("ignore")
        exported = Path(
            model.export(output_dir=str(tmp_dir), verbose=False, dynamic_batch=True, batch_size=4)
        )
    exported.replace(target)
    for leftover in tmp_dir.glob("*"):
        leftover.unlink()
    tmp_dir.rmdir()
    return target


#: Tiles per TensorRT call: a whole 1080p frame (15 to 28 tiles) in one call. The engine is built for
#: batches of 1 to this many, so a larger frame is split into calls of at most this size.
TRT_MAX_BATCH = 32


class RfDetrOnnxDetector:
    """RF-DETR on ONNX Runtime: TensorRT on an NVIDIA GPU, DirectML on any DirectX 12 GPU, OpenVINO on an
    Intel CPU or GPU, or the CPU provider.

    TensorRT builds an engine for this GPU from the ONNX file on first use (minutes) and caches it next to
    the weights (`onnx/trt-cache/fp16` or `fp32`), so later runs start in seconds. It is opt-in: DETR-style
    models have lost detections under TensorRT FP16 on some GPU and TensorRT versions, so compare it
    with `tracker bench --devices cuda,tensorrt` (the agreement column) before tracking with it.
    """

    def __init__(
        self,
        variant: str,
        models_dir: Path,
        provider: str,
        device_label: str,
        batch_size: int | None = None,
        trt_fp16: bool = True,
        ov_target: str = "CPU",
        ov_fp16: bool = False,
    ) -> None:
        import onnxruntime as ort

        path = export_onnx(variant, models_dir)
        # Only errors: on Windows the provider-assignment notices arrive as unreadable UTF-16 on stderr.
        ort.set_default_logger_severity(3)
        opts = ort.SessionOptions()
        if provider == "DmlExecutionProvider":
            # DirectML needs these (ONNX Runtime DirectML EP docs) and one Run call at a time per session.
            opts.enable_mem_pattern = False
            opts.execution_mode = ort.ExecutionMode.ORT_SEQUENTIAL
        providers: list[Any] = [provider]
        if provider == "TensorrtExecutionProvider":
            # CUDA and cuDNN come from the pip packages the CUDA PyTorch install brought (scripts/cuda.sh).
            if hasattr(ort, "preload_dlls"):
                ort.preload_dlls()
            # The input's name and size, read on the CPU, to give TensorRT the batch sizes to build for.
            probe = ort.InferenceSession(str(path), providers=["CPUExecutionProvider"]).get_inputs()[0]
            name, px = probe.name, int(probe.shape[-1])

            def shape(n: int) -> str:
                return f"{name}:{n}x3x{px}x{px}"

            cache = path.parent / "trt-cache" / ("fp16" if trt_fp16 else "fp32")
            cache.mkdir(parents=True, exist_ok=True)
            providers = [
                (
                    provider,
                    {
                        "trt_fp16_enable": trt_fp16,
                        "trt_engine_cache_enable": True,
                        "trt_engine_cache_path": str(cache),
                        "trt_timing_cache_enable": True,
                        "trt_timing_cache_path": str(cache),
                        "trt_profile_min_shapes": shape(1),
                        "trt_profile_opt_shapes": shape(28),
                        "trt_profile_max_shapes": shape(TRT_MAX_BATCH),
                    },
                ),
                # Nodes TensorRT cannot take run on CUDA rather than failing the session.
                "CUDAExecutionProvider",
            ]
        ov = provider == "OpenVINOExecutionProvider"
        if ov:
            from film_room_tracker.ovep import ep_device

            # A plugin provider is added through its device, not by name in `providers`.
            device, provider = ep_device(ov_target)  # type: ignore[arg-type]
            ov_options: dict[str, str] = {}
            if ov_target == "GPU":
                # The GPU compiles the model on first use; the cache makes later runs start fast.
                cache = path.parent / "openvino-cache"
                cache.mkdir(parents=True, exist_ok=True)
                ov_options = {"precision": "FP16" if ov_fp16 else "FP32", "cache_dir": str(cache)}
            opts.add_provider_for_devices([device], ov_options)
            self._session = ort.InferenceSession(str(path), sess_options=opts)
        else:
            self._session = ort.InferenceSession(str(path), sess_options=opts, providers=providers)
        if self._session.get_providers()[0] != provider:
            raise RuntimeError(f"ONNX Runtime did not activate {provider}: {self._session.get_providers()}")
        inp = self._session.get_inputs()[0]
        self._input_name = inp.name
        # Measured with `tracker bench`: DirectML is fastest with a whole frame of tiles per call, the CPU
        # provider with one tile per call.
        # OpenVINO is unmeasured: one tile per call on its CPU, like the CPU provider, a frame on its GPU.
        batched = {"DmlExecutionProvider": 32, "TensorrtExecutionProvider": TRT_MAX_BATCH}
        if ov and ov_target == "GPU":
            batched[provider] = 16
        self.batch_size = batch_size or batched.get(provider, 1)
        trt = provider == "TensorrtExecutionProvider"
        self._slot = person_slot(models_dir)
        self.info = DetectorInfo(
            name="rf-detr",
            variant=variant,
            package="rfdetr",
            package_version=rfdetr_version(),
            weights_sha256=_file_sha256(models_dir / weights_name(variant)),
            license=RFDETR_LICENSE,
            input_px=int(inp.shape[-1]),
            precision="fp16" if (trt and trt_fp16) or (ov and ov_target == "GPU" and ov_fp16) else "fp32",
            runtime=f"onnxruntime {ort.__version__} {provider}",
            device=device_label,
        )

    def detect(self, tiles: list[np.ndarray], threshold: float) -> list[TileDetections]:
        out: list[TileDetections] = []
        for start in range(0, len(tiles), self.batch_size):
            batch = _normalize_batch(tiles[start : start + self.batch_size])
            dets, logits = self._session.run(None, {self._input_name: batch})[:2]
            out.extend(_decode(dets, logits, self.info.input_px, threshold, self._slot))
        return out

    def close(self) -> None:
        del self._session

    def pause(self) -> None:
        pass
