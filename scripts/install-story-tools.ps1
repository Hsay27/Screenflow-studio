# Installs the pinned, free tools the gaming story engine uses, into
# ~/.screenflow/tools (override with SCREENFLOW_HOME). No admin rights, no
# changes outside that folder: Blender runs in portable mode, so a Blender you
# installed yourself keeps its own settings.
#
#   powershell -ExecutionPolicy Bypass -File scripts\install-story-tools.ps1
#   powershell -ExecutionPolicy Bypass -File scripts\install-story-tools.ps1 -Only rhubarb,piper
#
# Every download is checked against the SHA-256 pinned below; a mismatch stops
# the install. Safe to run again: finished tools are skipped. Writes
# tools.json (versions, paths, licences) that pipeline/story/tools.mjs reads.
# See docs/STORY_TOOLS.md for why each tool is here and what its licence allows.
param([string[]]$Only = @(), [switch]$Force)
$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
# With -File, "-Only a,b" arrives as one string; accept both forms.
$Only = @($Only | ForEach-Object { $_ -split ',' } | ForEach-Object { $_.Trim() } | Where-Object { $_ })

$sfHome = if ($env:SCREENFLOW_HOME) { $env:SCREENFLOW_HOME } else { Join-Path $env:USERPROFILE '.screenflow' }
$root = Join-Path $sfHome 'tools'
$dl = Join-Path $root '_downloads'
New-Item -ItemType Directory -Force $dl | Out-Null
$tar = Join-Path $env:SystemRoot 'System32\tar.exe'
$repo = Split-Path $PSScriptRoot -Parent

$hf = 'https://huggingface.co/rhasspy/piper-voices/resolve/main/en/en_US'
$tools = @(
  @{ id = 'blender'; version = '5.2.5'; kind = 'zip'; exe = 'blender.exe'
    url = 'https://download.blender.org/release/Blender5.2/blender-5.2.5-windows-x64.zip'
    sha256 = '1fad54a676c3bb08fdcb5a2ae1eaaf02f8c492af02bd5ca292bcdbb28b6bb29a'
    license = 'GPL-2.0-or-later (the program). Renders you make are yours to use commercially.' },
  @{ id = 'ffmpeg'; version = 'n8.1.4 (BtbN autobuild-2026-12-03-12-48, gpl)'; kind = 'zip'; exe = 'ffmpeg.exe'
    url = 'https://github.com/FFmpeg-Builds/FFmpeg-Builds/releases/download/autobuild-2026-12-03-12-48/ffmpeg-n8.1.4-win64-gpl-8.1.zip'
    sha256 = 'c20a76695d3f14e1a2fb5923782522d58ebda1937ec97c077ae39a5b388aa517'
    license = 'GPL-3.0 build (includes x264). Run as a separate program, never shipped with ScreenFlow, so the GPL does not reach this repo.' },
  @{ id = 'rhubarb'; version = '1.14.0'; kind = 'zip'; exe = 'rhubarb.exe'
    url = 'https://github.com/DanielSWolf/rhubarb-lip-sync/releases/download/v1.14.0/Rhubarb-Lip-Sync-1.14.0-Windows.zip'
    sha256 = '62fa416a8d5e382a3828ee4bef358ce520d0b4cabdeaea75a7ac266d098d1fe3'
    license = 'MIT; dependencies MIT/BSD/Boost. Lip-sync output belongs to you.' },
  @{ id = 'piper'; version = '2023.11.14-2'; kind = 'zip'; exe = 'piper.exe'
    url = 'https://github.com/rhasspy/piper/releases/download/2023.11.14-2/piper_windows_amd64.zip'
    sha256 = 'f3c58906402b24f3a96d92145f58acba6d86c9b5db896d207f78dc80811efcea'
    license = 'MIT (last MIT release; the project moved to OHF-Voice/piper1-gpl, GPL-3.0). Each voice has its own licence.' },
  # Voices must be trained for Piper 1.0-1.2 (see "piper_version" in the .onnx.json):
  # newer ones (e.g. en_US-joe, Piper 1.5) fail on this MIT build with
  # '"aɪ" is not a single codepoint'.
  @{ id = 'voice-libritts'; version = 'en_US-libritts_r-medium (904 speakers)'; kind = 'files'
    files = @(
      @{ url = "$hf/libritts_r/medium/en_US-libritts_r-medium.onnx"; sha256 = '10bb85e071d616fcf4071f369f1799d0491492ab3c5d552ec19fb548fac13195' },
      @{ url = "$hf/libritts_r/medium/en_US-libritts_r-medium.onnx.json"; sha256 = 'b471dc60d2d8335e819c393d196d6fbf792817f40051257b269878505bc9afb3' })
    license = 'Voice trained on LibriTTS-R, CC BY 4.0: commercial use allowed with credit ("Voices: LibriTTS-R, CC BY 4.0").' },
  # Forced alignment: whisper.cpp times the words of any recording (Piper,
  # your own takes), and pipeline/story/voice/align.mjs matches them to the
  # script. CPU build; the multilingual base model also covers non-English lines.
  @{ id = 'whisper'; version = 'b5907'; kind = 'zip'; exe = 'whisper-cli.exe'
    url = 'https://github.com/ggml-org/whisper.cpp/releases/download/b5907/whisper-bin-x64.zip'
    sha256 = 'ecca07b277d943e9b9f4712856a144b857271a6b333104e511e1988e80db582b'
    license = 'MIT (whisper.cpp). Runs offline; nothing is uploaded.' },
  @{ id = 'whisper-model'; version = 'ggml-base (multilingual)'; kind = 'files'
    files = @(
      @{ url = 'https://huggingface.co/ggerganov/whisper.cpp/resolve/main/ggml-base.bin'; sha256 = '60ed5bc3dd14eea856493d334349b405782ddcaf0028d4b5df4088345fba2efe' })
    license = 'MIT (OpenAI Whisper weights, converted by whisper.cpp).' },
  @{ id = 'mcprep'; version = '3.6.3'; kind = 'blender-addon'; module = 'MCprep_addon'
    url = 'https://github.com/Moo-Ack-Productions/MCprep/releases/download/3.6.3/MCprep_addon_3.6.3.zip'
    sha256 = '8141c5ac003d14d90170a86f0313fb5938dbe171ac5085a65ebe638ec914030e'
    license = 'GPL-3.0 add-on. Its bundled Minecraft textures/mobs are Mojang assets: using them needs your own legal copy of Minecraft.' },
  # Mineways' own site refuses scripted downloads, so this is the zip from its
  # GitHub repo pinned to a commit. It exports Minecraft worlds to OBJ/USD;
  # without Minecraft installed it can still export its built-in test world.
  @{ id = 'mineways'; version = '1746250'; kind = 'zip'; exe = 'Mineways.exe'
    url = 'https://github.com/erich666/Mineways/raw/1746250c40788508ec427479f168a7ddd99eb1c0/mineways.zip'
    sha256 = '13d27b067798469191edafa0f02da7ddbaf3cfdb78559a44acb6c79c7ce6826d'
    license = 'BSD-3-Clause style (the program). Exported textures come from Minecraft resource packs: treat them as Mojang assets.' },
  # uv manages a private CPython that matches Blender 5.2's bundled Python, and
  # the story engine's venv (see the python-env step below).
  @{ id = 'uv'; version = '0.13.9'; kind = 'zip'; exe = 'uv.exe'
    url = 'https://github.com/astral-sh/uv/releases/download/0.13.9/uv-x86_64-pc-windows-msvc.zip'
    sha256 = 'edd61f7f5728a56cc62455386661860bdfc7bab65872f39b0c25bdcc1d8e1beb'
    license = 'Apache-2.0 OR MIT.' },
  @{ id = 'python'; version = '3.13.13'; kind = 'python-env'
    lock = 'pipeline\story\requirements.lock'
    license = 'PSF-2.0 (CPython). Packages: see the lock file.' }
)

function Get-Verified([string]$url, [string]$sha) {
  $file = Join-Path $dl (Split-Path $url -Leaf)
  if (Test-Path $file) {
    if ((Get-FileHash $file -Algorithm SHA256).Hash -eq $sha.ToUpper()) { return $file }
    Remove-Item $file -Force
  }
  Write-Host "   downloading $(Split-Path $url -Leaf)"
  & curl.exe -sSL --fail --retry 3 -o $file $url
  if ($LASTEXITCODE -ne 0) { throw "download failed: $url" }
  $got = (Get-FileHash $file -Algorithm SHA256).Hash
  if ($got -ne $sha.ToUpper()) {
    Remove-Item $file -Force
    throw "SHA-256 mismatch for $url`n  expected $sha`n  got      $got"
  }
  return $file
}

function Find-Exe([string]$dir, [string]$name) {
  $hit = Get-ChildItem $dir -Recurse -Filter $name -File | Sort-Object { $_.FullName.Length } | Select-Object -First 1
  if (-not $hit) { throw "$name not found under $dir" }
  return $hit.FullName
}

$manifestPath = Join-Path $root 'tools.json'
$manifest = @{}
if (Test-Path $manifestPath) {
  (Get-Content $manifestPath -Raw | ConvertFrom-Json).tools.PSObject.Properties |
    Where-Object { $tools.id -contains $_.Name } |   # forget tools no longer in this list
    ForEach-Object { $manifest[$_.Name] = $_.Value }
}

$unknown = $Only | Where-Object { $tools.id -notcontains $_ }
if ($unknown) { throw "unknown tool id(s): $($unknown -join ', '). Known: $($tools.id -join ', ')" }
$handled = 0
foreach ($t in $tools) {
  if ($Only.Count -gt 0 -and $Only -notcontains $t.id) { continue }
  $handled++
  $dir = Join-Path $root "$($t.id)-$(($t.version -split ' ')[0])"
  Write-Host "-- $($t.id) $($t.version)"
  $entry = [ordered]@{ version = $t.version; license = $t.license; dir = $dir }

  if ($t.kind -eq 'zip') {
    $done = (Test-Path $dir) -and -not $Force -and (Get-ChildItem $dir -Recurse -Filter $t.exe -File | Select-Object -First 1)
    if (-not $done) {
      $zip = Get-Verified $t.url $t.sha256
      if (Test-Path $dir) { Remove-Item $dir -Recurse -Force }
      New-Item -ItemType Directory $dir | Out-Null
      & $tar -xf $zip -C $dir
      if ($LASTEXITCODE -ne 0) { throw "could not extract $zip" }
    }
    $entry.path = Find-Exe $dir $t.exe
    $entry.source = $t.url
    $entry.sha256 = $t.sha256
  }
  elseif ($t.kind -eq 'files') {
    New-Item -ItemType Directory -Force $dir | Out-Null
    $paths = @()
    foreach ($f in $t.files) {
      $target = Join-Path $dir (Split-Path $f.url -Leaf)
      if ($Force -or -not (Test-Path $target) -or (Get-FileHash $target -Algorithm SHA256).Hash -ne $f.sha256.ToUpper()) {
        Copy-Item (Get-Verified $f.url $f.sha256) $target -Force
      }
      $paths += $target
    }
    $entry.path = $paths[0]
    $entry.source = ($t.files | ForEach-Object { $_.url }) -join ' '
  }
  elseif ($t.kind -eq 'blender-addon') {
    if (-not $manifest.ContainsKey('blender')) { throw 'install blender first (it hosts this add-on)' }
    $blender = $manifest['blender'].path
    $zip = Get-Verified $t.url $t.sha256
    $script = Join-Path $repo 'pipeline\story\blender\install_addon.py'
    $out = & $blender -b --factory-startup --python-exit-code 1 --python $script -- $zip $t.module 2>&1
    $line = $out | Where-Object { $_ -match '^ADDON_OK' } | Select-Object -First 1
    if (-not $line) { $out | Select-Object -Last 20 | Write-Host; throw "add-on $($t.module) did not enable" }
    Write-Host "   $line"
    $entry.path = $t.module
    $entry.dir = (Split-Path $blender -Parent)
    $entry.source = $t.url
    $entry.sha256 = $t.sha256
  }
  elseif ($t.kind -eq 'python-env') {
    # A private CPython (no registry, no PATH change) plus a venv synced
    # exactly to a hash-pinned lock file.
    if (-not $manifest.ContainsKey('uv')) { throw 'install uv first' }
    $uv = $manifest['uv'].path
    $env:UV_PYTHON_INSTALL_DIR = Join-Path $root 'python'
    $env:UV_CACHE_DIR = Join-Path $root '_uv-cache'
    $env:UV_PYTHON_PREFERENCE = 'only-managed'
    $env:UV_NO_MODIFY_PATH = '1'
    & $uv python install $t.version --no-bin
    if ($LASTEXITCODE -ne 0) { throw "uv could not install CPython $($t.version)" }
    $venv = Join-Path $root 'venv'
    if ($Force -and (Test-Path $venv)) { Remove-Item $venv -Recurse -Force }
    if (-not (Test-Path (Join-Path $venv 'Scripts\python.exe'))) {
      & $uv venv --python $t.version $venv
      if ($LASTEXITCODE -ne 0) { throw 'uv venv failed' }
    }
    $py = Join-Path $venv 'Scripts\python.exe'
    $lock = Join-Path $repo $t.lock
    & $uv pip sync --python $py --require-hashes $lock
    if ($LASTEXITCODE -ne 0) { throw "uv pip sync failed for $lock" }
    $got = (& $py -c 'import platform; print(platform.python_version())').Trim()
    if ($got -ne $t.version) { throw "venv runs Python $got, expected $($t.version)" }
    $entry.path = $py
    $entry.dir = $venv
    $entry.source = "uv python install $($t.version); uv pip sync $($t.lock)"
  }
  $manifest[$t.id] = [pscustomobject]$entry

  # Blender: portable mode keeps its settings and add-ons inside its own folder.
  if ($t.id -eq 'blender') {
    New-Item -ItemType Directory -Force (Join-Path (Split-Path $entry.path -Parent) 'portable') | Out-Null
  }
  Write-Host "   ok: $($entry.path)"
}

$ordered = [ordered]@{}
foreach ($k in ($manifest.Keys | Sort-Object)) { $ordered[$k] = $manifest[$k] }
$doc = [ordered]@{ generatedAt = (Get-Date).ToUniversalTime().ToString('o'); root = $root; tools = $ordered }
$json = $doc | ConvertTo-Json -Depth 6
[System.IO.File]::WriteAllText($manifestPath, $json, (New-Object System.Text.UTF8Encoding $false))
Write-Host "wrote $manifestPath ($handled tool(s) installed or checked)"
