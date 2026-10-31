#!/usr/bin/env bash
# Linux with an NVIDIA GPU (for example a rented A10): the locked environment, with the CPU PyTorch
# wheels that uv.lock pins on Linux swapped for CUDA builds of the same versions.
#   tracker/scripts/cuda.sh setup        # once, and again after anything runs `uv sync`
#   tracker/scripts/cuda.sh doctor       # any tracker command, run without re-syncing
# TORCH_CUDA picks the wheel variant: cu128 (default) or cu126 for an older NVIDIA driver.
set -euo pipefail

here="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
uv="$here/uv.sh"

if [[ "${1:-}" == "setup" ]]; then
  "$uv" sync --frozen --extra ml
  read -r torch_v vision_v < <("$uv" run --no-sync python -c \
    'import torch, torchvision; print(torch.__version__.split("+")[0], torchvision.__version__.split("+")[0])')
  "$uv" pip install --reinstall-package torch --reinstall-package torchvision \
    --index-url "https://download.pytorch.org/whl/${TORCH_CUDA:-cu128}" \
    "torch==$torch_v" "torchvision==$vision_v"
  exec "$uv" run --no-sync python -c \
    'import torch; print("torch", torch.__version__, "cuda", torch.version.cuda, "gpu", torch.cuda.is_available() and torch.cuda.get_device_name(0))'
fi

# `uv run` would re-sync to the lockfile and put the CPU wheels back.
exec "$uv" run --no-sync tracker "$@"
