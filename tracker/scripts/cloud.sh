#!/usr/bin/env bash
# One command on a rented Linux machine with an NVIDIA GPU (Vast, RunPod): set up, then work the site's next
# "Track this film" request: download the film from YouTube, track it, upload the result, and exit.
#   TRACKER_HELPER_TOKEN=... tracker/scripts/cloud.sh https://SITE            # download from YouTube
#   TRACKER_HELPER_TOKEN=... tracker/scripts/cloud.sh https://SITE film.mp4   # YouTube refuses the server
# Press "Track again" on the film first: the helper only works requests the coach made. Then destroy the machine.
set -euo pipefail

here="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
site="${1:?usage: cloud.sh https://SITE [VIDEO FILE]}"
video="${2:-}"
: "${TRACKER_HELPER_TOKEN:?set TRACKER_HELPER_TOKEN to the helper token set on the site}"
command -v nvidia-smi >/dev/null || { echo "no NVIDIA GPU here (nvidia-smi is missing)" >&2; exit 1; }
nvidia-smi --query-gpu=name,driver_version --format=csv,noheader

"$here/cuda.sh" setup

export TRACKER_DEVICE="${TRACKER_DEVICE:-cuda}" TRACKER_PRECISION="${TRACKER_PRECISION:-fp16}"
args=(agent --site "$site" --once --poll-sec 10)
if [[ -n "$video" ]]; then
  args+=(--video "$(realpath "$video")")
fi
exec "$here/cuda.sh" "${args[@]}"
