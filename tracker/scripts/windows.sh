#!/usr/bin/env bash
# From WSL, run the tracker natively on Windows (where the AMD GPU is usable) through tracker.ps1.
# Arguments go to the `tracker` command unchanged, so give file paths as Windows paths, for example
#   tracker/scripts/windows.sh doctor
#   tracker/scripts/windows.sh submit "$(wslpath -w /mnt/c/Users/me/Videos/game.mp4)" --wait
set -euo pipefail

here="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
ps1="$(wslpath -w "$here/tracker.ps1")"
exec powershell.exe -NoProfile -ExecutionPolicy Bypass -File "$ps1" "$@"
