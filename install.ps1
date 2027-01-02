# BeamPort single-command installer + launcher — Windows PowerShell
# Run from any terminal:
#   iwr https://raw.githubusercontent.com/modugumudibharathsai-lab/beamport/main/install.ps1 | iex
# Or with options:
#   $env:BP_ARGS="--port 3000 --subdomain myapp"; iwr https://raw.githubusercontent.com/modugumudibharathsai-lab/beamport/main/install.ps1 | iex

$ErrorActionPreference = 'Stop'
$repo = 'https://github.com/modugumudibharathsai-lab/beamport.git'
$dir  = "$env:USERPROFILE\.beamport"

Write-Host ""
Write-Host "  BeamPort" -ForegroundColor White
Write-Host ""

# ── check node ────────────────────────────────────────────────────────────
if (-not (Get-Command node -ErrorAction SilentlyContinue)) {
  Write-Host "  Node.js is not installed." -ForegroundColor Yellow
  Write-Host "  Download it from https://nodejs.org (LTS) then run this command again."
  exit 1
}

# ── clone or update ───────────────────────────────────────────────────────
if (Test-Path (Join-Path $dir '.git')) {
  Write-Host "  Updating BeamPort..." -ForegroundColor DarkGray
  git -C $dir pull --ff-only -q
} else {
  Write-Host "  Installing BeamPort into $dir..." -ForegroundColor DarkGray
  git clone -q $repo $dir
}

# ── hand off to start.ps1 ─────────────────────────────────────────────────
$startScript = Join-Path $dir 'start.ps1'
$extraArgs = if ($env:BP_ARGS) { $env:BP_ARGS -split ' ' } else { @() }
& powershell -NoProfile -ExecutionPolicy Bypass -File $startScript @extraArgs @args
