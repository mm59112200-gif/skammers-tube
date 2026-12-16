# SKAMMER'S TUBE - local engine + free public tunnel
# Starts the real download engine on this PC and exposes it over HTTPS.
# YouTube blocks datacenter IPs, so running here on a home connection is the
# reliable free option. Keep this window open while you use the site.

$ErrorActionPreference = "Stop"
$root = Split-Path -Parent $MyInvocation.MyCommand.Path
Set-Location $root

$cloudflared = Join-Path $root "tools\cloudflared.exe"
$logFile = Join-Path $root "tools\tunnel.log"
$port = 4173
$frontend = "https://skammers-tube-2.onrender.com"

Write-Host ""
Write-Host "  SKAMMER'S TUBE - engine startup" -ForegroundColor Magenta
Write-Host ""

if (-not (Get-Command node -ErrorAction SilentlyContinue)) {
  Write-Host "Node.js not found. Install it from https://nodejs.org and run this again." -ForegroundColor Red
  Read-Host "Press Enter to close"
  exit 1
}

if (-not (Test-Path (Join-Path $root "node_modules"))) {
  Write-Host "Installing dependencies (first run only)..." -ForegroundColor Yellow
  npm install --omit=dev
}

if (-not (Test-Path $cloudflared)) {
  New-Item -ItemType Directory -Force -Path (Join-Path $root "tools") | Out-Null
  Write-Host "Downloading cloudflared..." -ForegroundColor Yellow
  curl.exe -sL -o $cloudflared "https://github.com/cloudflare/cloudflared/releases/latest/download/cloudflared-windows-amd64.exe"
}

function Test-Engine {
  try {
    $r = Invoke-RestMethod "http://127.0.0.1:$port/api/health" -TimeoutSec 5
    return [bool]$r.ok
  } catch {
    return $false
  }
}

$server = $null
if (Test-Engine) {
  Write-Host "Engine already running on port $port." -ForegroundColor Green
} else {
  Write-Host "Starting extraction engine..." -ForegroundColor Yellow
  $server = Start-Process node -ArgumentList "server.js" -WorkingDirectory $root -PassThru -WindowStyle Hidden
  for ($i = 0; $i -lt 30; $i++) {
    Start-Sleep -Milliseconds 700
    if (Test-Engine) { break }
  }
  if (-not (Test-Engine)) {
    Write-Host "Engine did not start. Run 'node server.js' in this folder to see the error." -ForegroundColor Red
    Read-Host "Press Enter to close"
    exit 1
  }
  Write-Host "Engine ready on http://127.0.0.1:$port" -ForegroundColor Green
}

Get-Process cloudflared -ErrorAction SilentlyContinue | Stop-Process -Force
if (Test-Path $logFile) { Remove-Item $logFile -Force }

Write-Host "Opening public tunnel..." -ForegroundColor Yellow
$tunnel = Start-Process $cloudflared -ArgumentList "tunnel", "--url", "http://127.0.0.1:$port", "--no-autoupdate" -RedirectStandardError $logFile -RedirectStandardOutput "$logFile.out" -PassThru -WindowStyle Hidden

$publicUrl = $null
for ($i = 0; $i -lt 60; $i++) {
  Start-Sleep -Milliseconds 1000
  $text = Get-Content $logFile -Raw -ErrorAction SilentlyContinue
  if ($text -and $text -match "https://[a-z0-9-]+\.trycloudflare\.com") {
    $publicUrl = $Matches[0]
    break
  }
}

if (-not $publicUrl) {
  Write-Host "Tunnel did not come up. Check your internet connection and try again." -ForegroundColor Red
  if ($server) { Stop-Process -Id $server.Id -Force -ErrorAction SilentlyContinue }
  Stop-Process -Id $tunnel.Id -Force -ErrorAction SilentlyContinue
  Read-Host "Press Enter to close"
  exit 1
}

$siteUrl = "$frontend/?api=$publicUrl"
Write-Host ""
Write-Host "  Public engine : $publicUrl" -ForegroundColor Cyan
Write-Host "  Open the site : $siteUrl" -ForegroundColor Cyan
Write-Host ""
Write-Host "  Keep this window open while downloading." -ForegroundColor Yellow
Write-Host "  Closing it stops the engine and the tunnel." -ForegroundColor Yellow
Write-Host ""

Start-Process $siteUrl

Write-Host "Waiting for the tunnel to close (Ctrl+C to stop)..." -ForegroundColor DarkGray
try {
  Wait-Process -Id $tunnel.Id
} catch {
}
if ($server) { Stop-Process -Id $server.Id -Force -ErrorAction SilentlyContinue }
Write-Host "Stopped." -ForegroundColor DarkGray
