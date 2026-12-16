# Launch from the repository root in PowerShell. The helper token is only passed to the worker.
[CmdletBinding()]
param([Parameter(Mandatory)][uri]$Site)

$ErrorActionPreference = "Stop"
if (-not $Site.IsAbsoluteUri -or $Site.UserInfo -or $Site.Query -or $Site.Fragment -or $Site.AbsolutePath -ne "/" -or
    ($Site.Scheme -ne "https" -and -not ($Site.Scheme -eq "http" -and $Site.IsLoopback))) {
    throw "Enter the HTTPS origin of your Film Room site or a local development address."
}
$tracker = Split-Path -Parent $PSScriptRoot
$models = Join-Path $tracker ".data\cpu-models"
$model = Join-Path $models "yolox_tiny.onnx"
$sha = "427cc366d34e27ff7a03e2899b5e3671425c262ea2291f88bb942bc1cc70b0f7"
$oldEnvironment = $env:UV_PROJECT_ENVIRONMENT
$oldDir = $env:TRACKER_DETECTOR_DIR
$oldKey = $env:TRACKER_HELPER_TOKEN
try {
    if (-not (Test-Path -LiteralPath $model)) {
        New-Item -ItemType Directory -Force -Path $models | Out-Null
        $part = Join-Path $models ([guid]::NewGuid().ToString() + ".part")
        Invoke-WebRequest -UseBasicParsing -Uri "https://github.com/Megvii-BaseDetection/YOLOX/releases/download/0.1.1rc0/yolox_tiny.onnx" -OutFile $part
        if ((Get-FileHash -LiteralPath $part).Hash -ne $sha) { throw "Unexpected model checksum." }
        Move-Item -LiteralPath $part -Destination $model
    }
    if ((Get-FileHash -LiteralPath $model).Hash -ne $sha) { throw "Unexpected model checksum." }
    $env:TRACKER_DETECTOR_DIR = $models
    $env:UV_PROJECT_ENVIRONMENT = Join-Path $tracker ".data\cpu-env"
    uv sync --directory $tracker --frozen --no-dev
    if ($LASTEXITCODE -ne 0) { throw "Could not restore the base tracker dependencies." }
    if (-not $oldKey) {
        $secret = Read-Host "Helper key from the Team page" -AsSecureString
        $env:TRACKER_HELPER_TOKEN = [System.Net.NetworkCredential]::new("",$secret).Password
    }
    & (Join-Path $env:UV_PROJECT_ENVIRONMENT "Scripts\tracker.exe") agent --cpu --site $Site.GetLeftPart([System.UriPartial]::Authority)
    if ($LASTEXITCODE -ne 0) { throw "CPU helper stopped with an error." }
} finally {
    $env:UV_PROJECT_ENVIRONMENT = $oldEnvironment
    $env:TRACKER_HELPER_TOKEN = $oldKey
    $env:TRACKER_DETECTOR_DIR = $oldDir
}
