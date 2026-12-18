<#
  VOD Helper - First-Time Windows Setup
  Checks for Node.js & FFmpeg (installing official packages via winget if missing)
  and compiles VODHelper.exe locally from launcher\VODHelper.cs.
#>
$ErrorActionPreference = 'Stop'
$root = $PSScriptRoot

Write-Host "`n=== VOD Helper Setup ===`n" -ForegroundColor Yellow

function Has-Tool($name) {
  $bundled = Join-Path $root "runtime\$name.exe"
  if (Test-Path $bundled) { return $true }
  return [bool](Get-Command $name -ErrorAction SilentlyContinue)
}

function Refresh-Path {
  $machine = [Environment]::GetEnvironmentVariable('Path', 'Machine')
  $user = [Environment]::GetEnvironmentVariable('Path', 'User')
  $env:Path = "$machine;$user"
}

$needNode = -not (Has-Tool 'node')
$needFfmpeg = (-not (Has-Tool 'ffmpeg')) -or (-not (Has-Tool 'ffprobe'))

if ($needNode -or $needFfmpeg) {
  if (-not (Get-Command winget -ErrorAction SilentlyContinue)) {
    Write-Host "Missing dependencies and winget is not available." -ForegroundColor Red
    if ($needNode) { Write-Host " - Install Node.js 20+: https://nodejs.org/" }
    if ($needFfmpeg) { Write-Host " - Install FFmpeg: https://www.gyan.dev/ffmpeg/builds/" }
    exit 1
  }

  if ($needNode) {
    Write-Host "Installing Node.js LTS via winget..." -ForegroundColor Cyan
    winget install --id OpenJS.NodeJS.LTS -e --accept-source-agreements --accept-package-agreements
  }
  if ($needFfmpeg) {
    Write-Host "Installing FFmpeg via winget..." -ForegroundColor Cyan
    winget install --id Gyan.FFmpeg -e --accept-source-agreements --accept-package-agreements
  }
  Refresh-Path
} else {
  Write-Host "Node.js and FFmpeg already installed." -ForegroundColor Green
}

Write-Host "`nCompiling VODHelper.exe from source (launcher\VODHelper.cs)..." -ForegroundColor Cyan
& (Join-Path $root 'launcher\build.ps1')

Write-Host "`nSetup complete! Double-click VODHelper.exe to launch." -ForegroundColor Green
