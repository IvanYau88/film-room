#!/usr/bin/env bash
# From WSL, run the tracker natively on Windows (where the graphics card is usable) through tracker.ps1.
# Arguments go to the `tracker` command unchanged, so give file paths as Windows paths, for example
#   tracker/scripts/windows.sh doctor
#   tracker/scripts/windows.sh agent --site https://film-room.example.com
#   tracker/scripts/windows.sh submit "$(wslpath -w /mnt/c/Users/me/Videos/game.mp4)" --wait
set -euo pipefail

# The helper's token and site address (README "The tracking helper"), and the speed settings under
# "Devices and speed" in the README, reach Windows when they are set here.
for name in TRACKER_HELPER_TOKEN TRACKER_SITE_URL TORCH_ROCM_AOTRITON_ENABLE_EXPERIMENTAL PYTORCH_TUNABLEOP_ENABLED; do
  if [[ -n "${!name:-}" && ":${WSLENV:-}:" != *":$name:"* ]]; then
    export WSLENV="${WSLENV:+$WSLENV:}$name"
  fi
done

here="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
ps1="$(wslpath -w "$here/tracker.ps1")"
exec powershell.exe -NoProfile -ExecutionPolicy Bypass -File "$ps1" "$@"
