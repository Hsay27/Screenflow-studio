# One command to set up the gaming story engine's local environment on Windows.
#
#   powershell -ExecutionPolicy Bypass -File scripts\setup-story-env.ps1          asks before downloading
#   powershell -ExecutionPolicy Bypass -File scripts\setup-story-env.ps1 -Yes     no questions
#   powershell -ExecutionPolicy Bypass -File scripts\setup-story-env.ps1 -Deep    also run the render/export checks
#
# Steps: Node + pnpm (repo dependencies) -> pinned free tools into
# ~/.screenflow/tools (Blender, FFmpeg, Rhubarb, Piper + voice, MCprep,
# Mineways, uv, CPython + venv) -> hardware inspection and render profile ->
# doctor. No admin rights; nothing outside the repo and ~/.screenflow changes.
# Safe to run again: finished steps are skipped.
#
# Not installed here, on purpose: Minecraft and Roblox Studio (they need your
# own accounts) and anything paid (ElevenLabs). See docs/STORY_TOOLS.md.
param([switch]$Yes, [switch]$Deep)
$ErrorActionPreference = 'Stop'
Set-Location (Join-Path $PSScriptRoot '..')
$env:Path = [Environment]::GetEnvironmentVariable('Path', 'Machine') + ';' +
  [Environment]::GetEnvironmentVariable('Path', 'User') + ';' + $env:Path

function Step([string]$name) { Write-Host "`n== $name" -ForegroundColor Cyan }

Step 'Node.js and pnpm'
if (-not (Get-Command node -ErrorAction SilentlyContinue)) {
  Write-Host 'Node.js not found. Install Node 22.12+ and run this again:' -ForegroundColor Red
  Write-Host '  winget install --id OpenJS.NodeJS.22 -e'
  exit 1
}
$nodeVersion = [version]((node -p 'process.versions.node').Trim())
if ($nodeVersion -lt [version]'22.12.0') { Write-Host "Node $nodeVersion is too old (need 22.12+)." -ForegroundColor Red; exit 1 }
$pinnedPnpm = ((Get-Content package.json -Raw | ConvertFrom-Json).packageManager -split '@')[1]
if (-not (Get-Command pnpm -ErrorAction SilentlyContinue)) {
  Write-Host "installing pnpm $pinnedPnpm"
  npm install -g "pnpm@$pinnedPnpm"
  if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
}
Write-Host "node $(node -v), pnpm $(pnpm -v)"
pnpm install --frozen-lockfile
if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }

Step 'Free tools (pinned, checksum-verified)'
Write-Host @'
Downloads about 1 GB into ~/.screenflow/tools (licences in docs/STORY_TOOLS.md):
  Blender 5.2.5 LTS (GPL)      FFmpeg n8.1.4 (GPL build)   Rhubarb 1.14.0 (MIT)
  Piper 2023.11.14-2 (MIT)     LibriTTS-R voice (CC BY 4.0, credit required)
  MCprep 3.6.3 (GPL; usage tracking patched off)           Mineways (BSD-style)
  uv 0.13.9 (Apache/MIT)       CPython 3.13.13 + venv (PSF; packages MIT)
'@
if (-not $Yes) {
  $answer = Read-Host 'Continue? [y/N]'
  if ($answer -notmatch '^(y|yes)$') { Write-Host 'Stopped; nothing downloaded.'; exit 1 }
}
& powershell -NoProfile -ExecutionPolicy Bypass -File scripts\install-story-tools.ps1
if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }

Step 'Hardware and render profile'
node pipeline/story/hardware.mjs
if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }

Step 'Doctor'
if ($Deep) { node pipeline/story/doctor.mjs --deep } else { node pipeline/story/doctor.mjs }
exit $LASTEXITCODE
