#!/usr/bin/env bash
# Try `tracker masks` on one named film in a rented NVIDIA session and score it against the coach's names.
#   tracker/scripts/masks-test.sh RESULT_DIR VIDEO NAMES.json [OUT_DIR] [extra `tracker masks` flags]
# RESULT_DIR is the tracker's result folder the names were given on, VIDEO the file it was tracked from (its
# SHA-256 is checked), NAMES.json the app's naming export for that run. Sets up CUDA torch and SAM 2 the first
# time. Prints the score before and after; OUT_DIR/masks.tar.gz holds the changed result and masks.json.
set -euo pipefail

here="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
result="${1:?usage: masks-test.sh RESULT_DIR VIDEO NAMES.json [OUT_DIR] [flags]}"
video="${2:?video file}"
names="${3:?naming export}"
out="${4:-out/masks}"
shift $(( $# < 4 ? $# : 4 ))
cuda="$here/cuda.sh"

if ! "$here/uv.sh" run --no-sync python -c 'import torch, sys; sys.exit(0 if torch.cuda.is_available() else 1)' 2>/dev/null; then
  "$cuda" setup
fi
if ! "$here/uv.sh" run --no-sync python -c 'import sam2' 2>/dev/null; then
  "$cuda" setup-masks
fi

mkdir -p "$out"
echo "== a quick look first: 20 windows"
"$cuda" masks "$result" --video "$video" -o "$out/quick" --max-windows 20 "$@"
echo "== the whole film"
start=$(date +%s)
"$cuda" masks "$result" --video "$video" -o "$out/full" "$@"
echo "== took $(( $(date +%s) - start )) s"
echo "== score before"
"$cuda" score-names "$result" "$result" "$names" | tee "$out/score-before.json"
echo "== score after"
"$cuda" score-names "$out/full" "$result" "$names" | tee "$out/score-after.json"
tar -czf "$out/masks.tar.gz" -C "$out" full score-before.json score-after.json
echo "== download $out/masks.tar.gz"
