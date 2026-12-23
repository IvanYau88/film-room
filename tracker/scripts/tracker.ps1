<#
.SYNOPSIS
  Runs the Film Room tracker natively on Windows, on an AMD GPU (AMD's PyTorch ROCm wheels) or an
  NVIDIA one (PyTorch's CUDA wheels). The card in the PC decides which is installed.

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
# FILM_ROOM_TRACKER_OPENVINO=1 (add Intel's OpenVINO plugin for `--device openvino` / `openvino-gpu`).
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

# Found by PCI vendor, so an NVIDIA card whose driver is missing stops here instead of getting AMD's wheels.
$Nvidia = Get-CimInstance Win32_VideoController | Where-Object { $_.PNPDeviceID -like 'PCI\VEN_10DE*' }
if ($Nvidia) {
  $Smi = Get-Command nvidia-smi -CommandType Application -ErrorAction SilentlyContinue | Select-Object -First 1
  if ($Smi) { $null = & $Smi.Source -L }
  if (-not $Smi -or $LASTEXITCODE -ne 0) {
    throw 'This PC has an NVIDIA graphics card but its driver is not working. Install driver 570 or newer from https://www.nvidia.com/drivers, restart the PC and run this again.'
  }
  # Named, not auto: a card that stops working must fail the job, not move it to the CPU.
  if (-not $env:TRACKER_DEVICE) { $env:TRACKER_DEVICE = 'cuda' }
}

if ($TrackerArgs.Count -and $TrackerArgs[0] -eq 'agent' -and -not $env:TRACKER_HELPER_TOKEN) {
  $Key = Read-Host 'Helper key (from the Team page)' -AsSecureString
  $env:TRACKER_HELPER_TOKEN = [System.Net.NetworkCredential]::new('', $Key).Password
}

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
  if (-not (Test-Path $env:UV_PROJECT_ENVIRONMENT)) {
    Write-Host 'first run: downloading PyTorch for this graphics card (about 3 GB); this can take a while'
  }
  # --locked re-reads AMD's package metadata from AMD's server, which an NVIDIA PC has no need to reach.
  $Build = if ($Nvidia) { @('--frozen', '--extra', 'cuda') } else { @('--locked', '--extra', 'ml') }
  $SyncArgs = @('sync', '--project', $Src) + $Build + @('--no-dev', '--quiet')
  # The OpenVINO plugin is not in the lock file; --inexact keeps sync from removing it again.
  if ($env:FILM_ROOM_TRACKER_OPENVINO -eq '1') { $SyncArgs += '--inexact' }
  & $Uv @SyncArgs
  if ($LASTEXITCODE -ne 0) { throw "uv sync failed (exit $LASTEXITCODE)" }
  if ($env:FILM_ROOM_TRACKER_OPENVINO -eq '1') {
    # --no-deps: the plugin loads into the ONNX Runtime already installed. Letting it pull the plain
    # onnxruntime package would overwrite onnxruntime-directml on an AMD PC and take DirectML away.
    $Python = Join-Path $env:UV_PROJECT_ENVIRONMENT 'Scripts\python.exe'
    & $Uv pip install --python $Python --no-deps --quiet 'onnxruntime-ep-openvino>=1.8,<2'
    if ($LASTEXITCODE -ne 0) { throw "installing the OpenVINO plugin failed (exit $LASTEXITCODE)" }
  }
}

& $Uv run --project $Src --no-sync tracker @TrackerArgs
exit $LASTEXITCODE
