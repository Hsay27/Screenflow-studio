# Windows counterpart of macOS `say` for narrate.mjs (--provider say).
# Speaks <Text> with the built-in Windows speech synthesizer (System.Speech)
# into a 16-bit mono WAV at <SampleRate> Hz. Runs locally; nothing is uploaded.
#
#   powershell -NoProfile -ExecutionPolicy Bypass -File say-win.ps1 `
#     -OutFile seg.wav -Text "Hello" [-Voice "Microsoft Zira Desktop"] [-Rate 0] [-SampleRate 24000]
#
# -Voice: an installed voice name (default: the first English voice).
# -Rate:  -10 (slowest) .. 10 (fastest), 0 = normal.
# -ListVoices: print the installed voices and exit.
param(
  [string]$OutFile,
  [string]$Text,
  [string]$Voice = '',
  [int]$Rate = 0,
  [int]$SampleRate = 24000,
  [switch]$ListVoices
)
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Speech
$synth = New-Object System.Speech.Synthesis.SpeechSynthesizer
try {
  $voices = $synth.GetInstalledVoices() | Where-Object { $_.Enabled }
  if ($ListVoices) {
    $voices | ForEach-Object { "$($_.VoiceInfo.Name)`t$($_.VoiceInfo.Culture.Name)`t$($_.VoiceInfo.Gender)" }
    exit 0
  }
  if (-not $OutFile -or -not $Text) { throw 'usage: say-win.ps1 -OutFile <wav> -Text <text> [-Voice name] [-Rate n]' }
  if ($Voice) {
    $synth.SelectVoice($Voice)
  } else {
    $english = $voices | Where-Object { $_.VoiceInfo.Culture.Name -like 'en-*' } | Select-Object -First 1
    if ($english) { $synth.SelectVoice($english.VoiceInfo.Name) }
  }
  $synth.Rate = [Math]::Max(-10, [Math]::Min(10, $Rate))
  $format = New-Object System.Speech.AudioFormat.SpeechAudioFormatInfo(
    $SampleRate,
    [System.Speech.AudioFormat.AudioBitsPerSample]::Sixteen,
    [System.Speech.AudioFormat.AudioChannel]::Mono
  )
  $synth.SetOutputToWaveFile($OutFile, $format)
  $synth.Speak($Text)
} finally {
  $synth.Dispose()
}
