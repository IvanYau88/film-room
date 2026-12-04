#!/usr/bin/env bash
# CLIP (and the small network) trained on every named film but 10-21, scored on 10-21. Run in /workspace/reid-all.
set -euo pipefail
D=$(pwd)
python3 -m venv /workspace/v && /workspace/v/bin/pip install -q torch torchvision open_clip_torch numpy pillow gdown
tar -xzf film-room-tracker-masks.tar.gz
(cd tracker && bash scripts/uv.sh sync --frozen --no-install-package rocm --no-install-package rocm-sdk-core --no-install-package rocm-sdk-libraries-custom)
python3 -m zipfile -e run1021.zip run1021
declare -A DRIVE=([1026]=1KmT31CvujYTbDNN9yvcdy4wRPDj_8n11 [1028]=1PqpxBi0xWl8__82HfpTb1ZTzzubjJ2wl [1102]=1ft9dV8XFjrtAzpdkoBlgUvGiB8vcgtIy [1104]=1cByMw0M94gCsQqN1b1_4R17Prz4bXQ04 [1114]=1zu0wBudtAUMy3Xpr9CTL427Q2CooB_Xl)
mkdir -p videos runs
crops=()
for f in 1026 1028 1102 1104 1114; do
  [[ -s videos/$f.webm ]] || /workspace/v/bin/gdown --quiet "${DRIVE[$f]}" -O videos/$f.webm
  python3 -m zipfile -e run$f-reid.zip runs/
  tracker/.venv/bin/python dump_crops.py runs/run$f-reid videos/$f.webm names-$f.json crops-$f.npz
  crops+=(crops-$f.npz)
done
tracker/.venv/bin/python dump_crops.py run1021 1021.webm names-1021.json crops-1021.npz
/workspace/v/bin/python gpu_train2.py --train "${crops[@]}" crops-1111j.npz crops-1109j.npz --test crops-1021.npz names-1021.json \
  --color run1021/header.json --models clip small
echo DONE
