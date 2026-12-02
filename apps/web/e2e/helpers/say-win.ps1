# Test helper: the Windows counterpart of macOS `say` for the Whisper e2e test.
# Writes <text> as 48 kHz 16-bit mono WAV speech using the built-in Windows
# speech synthesizer (System.Speech), preferring an English voice.
#
# Usage: powershell -NoProfile -ExecutionPolicy Bypass -File say-win.ps1 <out.wav> <text>
param(
  [Parameter(Mandatory = $true)][string]$OutFile,
  [Parameter(Mandatory = $true)][string]$Text
)
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Speech
$synth = New-Object System.Speech.Synthesis.SpeechSynthesizer
try {
  $english = $synth.GetInstalledVoices() |
    Where-Object { $_.Enabled -and $_.VoiceInfo.Culture.Name -like 'en-*' } |
    Select-Object -First 1
  if ($english) { $synth.SelectVoice($english.VoiceInfo.Name) }
  $format = New-Object System.Speech.AudioFormat.SpeechAudioFormatInfo(
    48000,
    [System.Speech.AudioFormat.AudioBitsPerSample]::Sixteen,
    [System.Speech.AudioFormat.AudioChannel]::Mono
  )
  $synth.SetOutputToWaveFile($OutFile, $format)
  $synth.Speak($Text)
} finally {
  $synth.Dispose()
}
