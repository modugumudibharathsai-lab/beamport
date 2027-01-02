# BeamPort quick-start — Windows PowerShell
# Usage:
#   .\start.ps1                            # auto-detect port, public relay
#   .\start.ps1 --port 3000               # explicit port
#   .\start.ps1 --subdomain myapp         # fixed tunnel name
#   .\start.ps1 --port 3000 --subdomain myapp
#
# On first run it installs dependencies automatically.
# Press Ctrl+C to close the tunnel.

$ErrorActionPreference = 'Stop'
$root   = Split-Path -Parent $MyInvocation.MyCommand.Definition
$server = Join-Path $root 'server'
$cli    = Join-Path $root 'cli'
$relay  = 'wss://beamport-relay.onrender.com'

Write-Host ""
Write-Host "  BeamPort  quick-start" -ForegroundColor White
Write-Host ""

# ── check node ────────────────────────────────────────────────────────────
if (-not (Get-Command node -ErrorAction SilentlyContinue)) {
  Write-Host "  Node.js is not installed." -ForegroundColor Yellow
  Write-Host "  Download it from https://nodejs.org (LTS) and re-run this script."
  exit 1
}

# ── install deps if needed ────────────────────────────────────────────────
if (-not (Test-Path (Join-Path $server 'node_modules'))) {
  Write-Host "  Installing relay dependencies..." -ForegroundColor DarkGray
  Push-Location $server; npm.cmd install --silent; Pop-Location
}
if (-not (Test-Path (Join-Path $cli 'node_modules'))) {
  Write-Host "  Installing CLI dependencies..." -ForegroundColor DarkGray
  Push-Location $cli; npm.cmd install --silent; Pop-Location
}

# ── check public relay ────────────────────────────────────────────────────
$relayOk = $false
try {
  $h = Invoke-RestMethod -Uri 'https://beamport-relay.onrender.com/health' -TimeoutSec 5 -ErrorAction Stop
  if ($h.status -eq 'ok') {
    $relayOk = $true
    Write-Host "  Using public relay  $relay" -ForegroundColor Green
  }
} catch {}

# ── fall back to local relay ──────────────────────────────────────────────
$relayJob = $null
if (-not $relayOk) {
  $relay = 'ws://localhost:4000'
  Write-Host "  Public relay unreachable, starting local relay on port 4000..." -ForegroundColor DarkGray
  $relayJob = Start-Job -ScriptBlock {
    param($p) Set-Location $p; node src\index.js
  } -ArgumentList $server
  $started = $false
  for ($i = 0; $i -lt 12; $i++) {
    Start-Sleep -Milliseconds 500
    try {
      $h = Invoke-RestMethod -Uri 'http://localhost:4000/health' -TimeoutSec 1 -ErrorAction Stop
      if ($h.status -eq 'ok') { $started = $true; break }
    } catch {}
  }
  if (-not $started) {
    Write-Host "  Could not start relay. Check that port 4000 is free." -ForegroundColor Yellow
    exit 1
  }
  Write-Host "  Local relay ready  http://localhost:4000" -ForegroundColor Green
}

Write-Host ""

# ── run CLI ───────────────────────────────────────────────────────────────
try {
  & node (Join-Path $cli 'bin\beamport.js') --server $relay @args
} finally {
  if ($relayJob) { Stop-Job $relayJob; Remove-Job $relayJob -Force }
}
