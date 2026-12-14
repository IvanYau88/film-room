#!/usr/bin/env bash
# Linux with an NVIDIA GPU (for example a rented A10): the locked environment, with the CPU PyTorch
# wheels that uv.lock pins on Linux swapped for CUDA builds.
#   tracker/scripts/cuda.sh setup        # once, and again after anything runs `uv sync`
#   tracker/scripts/cuda.sh train-setup  # after setup, only to run `tracker finetune`
#   tracker/scripts/cuda.sh setup-clip   # after setup, only for `tracker reid-train --backbone clip`
#   tracker/scripts/cuda.sh setup-trt    # optional, after setup: TensorRT for --device tensorrt
#   tracker/scripts/cuda.sh setup-masks  # optional, after setup: SAM 2 for `tracker masks`
#   tracker/scripts/cuda.sh doctor       # any tracker command, run without re-syncing
# TORCH_CUDA picks the wheel variant and must suit the driver (the "CUDA Version" nvidia-smi shows):
# cu128 (default) needs driver 570 or newer, cu130 needs 580. Each variant only carries some PyTorch
# releases (cu128 tops out at 2.11), so setup installs the newest torch and torchvision pair that the
# variant has, rather than the CPU version in the lock.
set -euo pipefail

here="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
# Rented machines (Vast's images) start inside their own Python environment. `uv pip` installs into an active
# one before the project's .venv, so setup put CUDA torch there and the tracker kept the CPU build.
unset VIRTUAL_ENV CONDA_PREFIX
uv="$here/uv.sh"

if [[ "${1:-}" == "setup-trt" ]]; then
  # Optional, after `setup`: ONNX Runtime's GPU build with its TensorRT provider, for `--device tensorrt`.
  # Check its boxes against `--device cuda` first: tracker bench --devices cuda,tensorrt ...
  "$uv" pip uninstall onnxruntime || true
  "$uv" pip install "onnxruntime-gpu>=1.24" "tensorrt-cu12>=10.9"
  exec "$uv" run --no-sync python -c \
    'import onnxruntime as o; o.preload_dlls(); print("onnxruntime", o.__version__, o.get_available_providers())'
fi

if [[ "${1:-}" == "train-setup" ]]; then
  # Optional, for `tracker finetune`: RF-DETR's trainer (PyTorch Lightning) and the image augmentations it uses.
  # Not in uv.lock, so `setup` (or anything running `uv sync`) removes them again: run this after `setup`.
  "$uv" pip install "rfdetr[train,loggers]==1.11.2" "albumentations==2.0.8"
  exec "$uv" run --no-sync python -c \
    'import pytorch_lightning as pl, albumentations as a, torch; print("lightning", pl.__version__, "albumentations", a.__version__, "cuda", torch.cuda.is_available())'
fi

if [[ "${1:-}" == "setup-masks" ]]; then
  # Optional, after `setup`: SAM 2.1 for `tracker masks`. Built against the CUDA torch already installed (no
  # build isolation, no deps, so it cannot swap torch), without its optional CUDA extension.
  "$uv" pip install setuptools wheel "hydra-core>=1.3.2" "iopath>=0.1.10" "tqdm>=4.66.1" "pillow>=9.4.0"
  SAM2_BUILD_CUDA=0 "$uv" pip install --no-build-isolation --no-deps "sam2==1.1.0"
  exec "$uv" run --no-sync python -c \
    'import sam2, torch; from sam2.build_sam import build_sam2_video_predictor; print("sam2 ok", "cuda", torch.cuda.is_available())'
fi

if [[ "${1:-}" == "setup-clip" ]]; then
  # Optional, after `setup`: open_clip for `tracker reid-train --backbone clip` and its models (reid-clip).
  # Not in uv.lock (like train-setup), so run it again after anything that runs `uv sync`. The CUDA torch from setup
  # already meets its requirement, so it stays.
  "$uv" pip install "open_clip_torch==4.2.2" "ftfy>=6.1" "regex" "huggingface_hub>=0.24" "timm>=1.0.15" "safetensors"
  exec "$uv" run --no-sync python -c 'import open_clip, torch; print("open_clip", open_clip.__version__, "cuda", torch.cuda.is_available())'
fi

if [[ "${1:-}" == "setup" ]]; then
  "$uv" sync --frozen --extra ml
  "$uv" pip install --reinstall-package torch --reinstall-package torchvision \
    --index-url "https://download.pytorch.org/whl/${TORCH_CUDA:-cu128}" \
    "torch>=2.9.1" "torchvision>=0.24.1"
  exec "$uv" run --no-sync python -c \
    'import torch; print("torch", torch.__version__, "cuda", torch.version.cuda, "gpu", torch.cuda.is_available() and torch.cuda.get_device_name(0))'
fi

# TensorRT's libraries come as a pip package; ONNX Runtime finds them on the library path.
trt_libs="$("$uv" run --no-sync python -c 'import os, tensorrt_libs; print(os.path.dirname(tensorrt_libs.__file__))' 2>/dev/null || true)"
if [[ -n "$trt_libs" ]]; then
  export LD_LIBRARY_PATH="$trt_libs${LD_LIBRARY_PATH:+:$LD_LIBRARY_PATH}"
fi

# `uv run` would re-sync to the lockfile and put the CPU wheels back.
exec "$uv" run --no-sync tracker "$@"
