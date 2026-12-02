# One command to get a fresh Windows machine ready to build (the Windows
# counterpart of scripts/setup.sh).
#
#   powershell -ExecutionPolicy Bypass -File scripts\setup.ps1          install + quick checks
#   powershell -ExecutionPolicy Bypass -File scripts\setup.ps1 -Full    also lint and build the web app
#
# Safe to run again at any time. It never touches projects, media or settings.
param([switch]$Full)
$ErrorActionPreference = 'Stop'
Set-Location (Join-Path $PSScriptRoot '..')

# Pick up Node/pnpm installed since this window was opened (winget, MSI).
$env:Path = [Environment]::GetEnvironmentVariable('Path', 'Machine') + ';' +
  [Environment]::GetEnvironmentVariable('Path', 'User') + ';' + $env:Path

if (-not (Get-Command node -ErrorAction SilentlyContinue)) {
  Write-Host 'Node.js not found. Install Node 22.12+ and run this again:' -ForegroundColor Red
  Write-Host '  winget install --id OpenJS.NodeJS.22 -e'
  exit 1
}
$nodeVersion = [version]((node -p 'process.versions.node').Trim())
if ($nodeVersion -lt [version]'22.12.0') {
  Write-Host "Node $nodeVersion is too old: this repo needs Node 22.12 or newer." -ForegroundColor Red
  exit 1
}
if (-not (Get-Command pnpm -ErrorAction SilentlyContinue)) {
  Write-Host 'pnpm not found: installing the version this repo pins...'
  $pinned = ((Get-Content package.json -Raw | ConvertFrom-Json).packageManager -split '@')[1]
  npm install -g "pnpm@$pinned"
  if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
}
Write-Host "node $(node -v) - pnpm $(pnpm -v) - $((Get-Command node).Source)"

Write-Host '-- installing dependencies'
pnpm install --frozen-lockfile
if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }

# Electron downloads its binary on first launch; fetch it now so the recorder
# starts straight away (and a slow download shows up here, not at launch).
Write-Host '-- Electron binary'
$electron = Get-ChildItem node_modules\.pnpm -Directory -Filter 'electron@*' |
  ForEach-Object { Join-Path $_.FullName 'node_modules\electron' } |
  Where-Object { Test-Path (Join-Path $_ 'install.js') } | Select-Object -First 1
if ($electron -and -not (Test-Path (Join-Path $electron 'dist\electron.exe'))) {
  node (Join-Path $electron 'install.js')
  if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
}
Write-Host 'ok'

Write-Host '-- typecheck'
pnpm typecheck | Out-Null
if ($LASTEXITCODE -ne 0) { Write-Host 'typecheck FAILED (run pnpm typecheck to see why)' -ForegroundColor Red; exit 1 }
Write-Host 'ok'

Write-Host '-- unit tests'
pnpm test 2>&1 | Select-String -Pattern 'Tests |FAIL|failed'

if ($Full) {
  Write-Host '-- lint'
  pnpm lint | Out-Null
  if ($LASTEXITCODE -ne 0) { Write-Host 'lint FAILED' -ForegroundColor Red; exit 1 }
  Write-Host 'ok'
  Write-Host '-- build (web)'
  pnpm --filter '@screenflow/web' build | Out-Null
  if ($LASTEXITCODE -ne 0) { Write-Host 'build FAILED' -ForegroundColor Red; exit 1 }
  Write-Host 'ok'
}

Write-Host @'

Ready. Next steps (open a NEW terminal first so Node is on PATH):
  node apps/web/mcp/sf-cli.mjs start                # web editor + connected browser tab
  node apps/web/mcp/sf-cli.mjs start --autopilot    # same, with full control (no approval clicks)
  pnpm dev:desktop                                  # the screen recorder
Recordings and exports go to %USERPROFILE%\Videos\ScreenFlow Studio.
Read AGENTS.md first, then docs/PLAN.md for what to build next.
'@
