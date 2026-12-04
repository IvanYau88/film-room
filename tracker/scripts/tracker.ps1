<#
.SYNOPSIS
  Runs the Film Room tracker natively on Windows (AMD GPU through AMD's PyTorch ROCm wheels).

.DESCRIPTION
  Everything lives under one folder, FILM_ROOM_TRACKER_HOME (default %LOCALAPPDATA%\film-room-tracker):
    tools\uv-<version>\uv.exe   pinned uv, downloaded and checksum-verified on first use
    python\  cache\  venv\      uv-managed Python 3.12, download cache and the virtualenv
    src\                        a copy of the repo's tracker\ folder, refreshed on every run
    miopen\                     MIOpen's compiled-kernel cache (normally under %USERPROFILE%)
    data\                       jobs, results, model weights, cost log (TRACKER_DATA_DIR)
  Nothing is installed system-wide; deleting the folder removes it all.

  The source is copied because the repository usually lives inside WSL, and loading a 2 GB GPU
  runtime over the WSL file bridge is slow and unreliable.

.EXAMPLE
  powershell -ExecutionPolicy Bypass -File tracker\scripts\tracker.ps1 doctor
  powershell -ExecutionPolicy Bypass -File tracker\scripts\tracker.ps1 serve
  $env:TRACKER_HELPER_TOKEN = '...'; powershell -ExecutionPolicy Bypass -File tracker\scripts\tracker.ps1 agent --site https://film-room.example.com
#>
# No declared parameters on purpose: every argument (including ones like -o) goes to `tracker`.
# Settings: FILM_ROOM_TRACKER_HOME (the folder above), FILM_ROOM_TRACKER_NO_SYNC=1 (skip `uv sync`),
# FILM_ROOM_TRACKER_OPENVINO=1 (add Intel's OpenVINO plugin for `--device openvino` / `openvino-gpu`),
# FILM_ROOM_TRACKER_TRAIN=1 (add RF-DETR's trainer and Albumentations, for `tracker finetune`).
$TrackerArgs = $args
$TrackerHome = if ($env:FILM_ROOM_TRACKER_HOME) { $env:FILM_ROOM_TRACKER_HOME } else { Join-Path $env:LOCALAPPDATA 'film-room-tracker' }
$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'

$UvVersion = '0.13.6'
$Source = Split-Path -Parent $PSScriptRoot
$Tools = Join-Path $TrackerHome "tools\uv-$UvVersion"
$Uv = Join-Path $Tools 'uv.exe'
$Src = Join-Path $TrackerHome 'src'

New-Item -ItemType Directory -Force -Path $TrackerHome | Out-Null

if (-not (Test-Path $Uv)) {
  $url = "https://github.com/astral-sh/uv/releases/download/$UvVersion/uv-x86_64-pc-windows-msvc.zip"
  $tmp = Join-Path $TrackerHome 'tools\download'
  New-Item -ItemType Directory -Force -Path $tmp | Out-Null
  Write-Host "downloading uv $UvVersion into $Tools"
  Invoke-WebRequest -Uri $url -OutFile "$tmp\uv.zip"
  Invoke-WebRequest -Uri "$url.sha256" -OutFile "$tmp\uv.zip.sha256"
  $expected = ((Get-Content "$tmp\uv.zip.sha256" -Raw).Trim() -split '\s+')[0].ToLower()
  $actual = (Get-FileHash "$tmp\uv.zip" -Algorithm SHA256).Hash.ToLower()
  if ($expected -ne $actual) { throw "uv download checksum mismatch ($actual, expected $expected)" }
  Expand-Archive -Path "$tmp\uv.zip" -DestinationPath $Tools -Force
  Remove-Item -Recurse -Force $tmp
}

# Mirror the source tree (not the Linux virtualenv, caches or local data).
$null = robocopy $Source $Src /MIR /NFL /NDL /NJH /NJS /NP /R:2 /W:1 /XD .venv .tools .cache .data .pytest_cache .ruff_cache __pycache__
if ($LASTEXITCODE -ge 8) { throw "copying the tracker source failed (robocopy exit $LASTEXITCODE)" }

$env:UV_CACHE_DIR = Join-Path $TrackerHome 'cache'
$env:UV_PYTHON_INSTALL_DIR = Join-Path $TrackerHome 'python'
$env:UV_PYTHON_PREFERENCE = 'only-managed'
$env:UV_PROJECT_ENVIRONMENT = Join-Path $TrackerHome 'venv'
# MIOpen compiles GPU kernels on first use and caches them; keep that cache in this folder too.
$env:MIOPEN_USER_DB_PATH = Join-Path $TrackerHome 'miopen'
$env:MIOPEN_CUSTOM_CACHE_DIR = Join-Path $TrackerHome 'miopen'
if (-not $env:TRACKER_DATA_DIR) { $env:TRACKER_DATA_DIR = Join-Path $TrackerHome 'data' }
$env:PYTHONUTF8 = '1'

if ($env:FILM_ROOM_TRACKER_NO_SYNC -ne '1') {
  $SyncArgs = @('sync', '--project', $Src, '--locked', '--extra', 'ml', '--no-dev', '--quiet')
  # The OpenVINO plugin is not in the lock file; --inexact keeps sync from removing it again.
  if ($env:FILM_ROOM_TRACKER_OPENVINO -eq '1' -or $env:FILM_ROOM_TRACKER_TRAIN -eq '1') { $SyncArgs += '--inexact' }
  & $Uv @SyncArgs
  if ($LASTEXITCODE -ne 0) { throw "uv sync failed (exit $LASTEXITCODE)" }
  if ($env:FILM_ROOM_TRACKER_OPENVINO -eq '1') {
    # --no-deps: the plugin loads into the onnxruntime-directml already installed. Letting it pull the
    # plain onnxruntime package would overwrite that and take DirectML away.
    $Python = Join-Path $env:UV_PROJECT_ENVIRONMENT 'Scripts\python.exe'
    & $Uv pip install --python $Python --no-deps --quiet 'onnxruntime-ep-openvino>=1.8,<2'
    if ($LASTEXITCODE -ne 0) { throw "installing the OpenVINO plugin failed (exit $LASTEXITCODE)" }
  }
  if ($env:FILM_ROOM_TRACKER_TRAIN -eq '1') {
    # Not in the lock file. Pinned to the torch and torchvision already installed, so AMD's ROCm builds
    # are never swapped for plain ones from PyPI.
    $Python = Join-Path $env:UV_PROJECT_ENVIRONMENT 'Scripts\python.exe'
    $Pins = Join-Path $TrackerHome 'train-pins.txt'
    & $Python -c "import importlib.metadata as m; print('torch==' + m.version('torch')); print('torchvision==' + m.version('torchvision'))" | Set-Content -Encoding ascii $Pins
    & $Uv pip install --python $Python --quiet --constraint $Pins 'rfdetr[train,loggers]==1.11.2' 'albumentations==2.0.8'
    if ($LASTEXITCODE -ne 0) { throw "installing the trainer failed (exit $LASTEXITCODE)" }
  }
}

& $Uv run --project $Src --no-sync tracker @TrackerArgs
exit $LASTEXITCODE
