# Windows counterpart of macOS `say` for narrate.mjs (--provider say) and the
# story engine's local voice provider (pipeline/story/voice). Speaks with the
# built-in Windows speech synthesizer (System.Speech) into a 16-bit mono WAV.
# Runs locally; nothing is uploaded.
#
#   powershell -NoProfile -ExecutionPolicy Bypass -File say-win.ps1 `
#     -OutFile seg.wav -Text "Hello" [-Voice "Microsoft Zira Desktop"] [-Rate 0] [-SampleRate 24000] `
#     [-Ssml] [-WordsFile words.json]
#   powershell ... -File say-win.ps1 -JobsFile jobs.json      # many lines, one process
#   powershell ... -File say-win.ps1 -ListVoices [-Json]
#
# -Voice: an installed voice name (default: the first English voice).
# -Rate:  -10 (slowest) .. 10 (fastest), 0 = normal.
# -Ssml:  -Text is an SSML document (prosody, emphasis, sub/alias, phoneme).
# -WordsFile: write the measured word timings as JSON
#   [{"text","start","end"}] in ms. System.Speech reports audio positions as if
#   the output were 16 kHz, so they are rescaled to -SampleRate here.
# -JobsFile: JSON array of {text, ssml?, voice?, rate?, sampleRate?, out, words?}.
param(
  [string]$OutFile,
  [string]$Text,
  [string]$Voice = '',
  [int]$Rate = 0,
  [int]$SampleRate = 24000,
  [switch]$Ssml,
  [string]$WordsFile = '',
  [string]$JobsFile = '',
  [switch]$ListVoices,
  [switch]$Json
)
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Speech

function Speak-One($text, $isSsml, $voice, $rate, $sampleRate, $outFile, $wordsFile) {
  $synth = New-Object System.Speech.Synthesis.SpeechSynthesizer
  try {
    $voices = $synth.GetInstalledVoices() | Where-Object { $_.Enabled }
    if ($voice) {
      $synth.SelectVoice($voice)
    } else {
      $english = $voices | Where-Object { $_.VoiceInfo.Culture.Name -like 'en-*' } | Select-Object -First 1
      if ($english) { $synth.SelectVoice($english.VoiceInfo.Name) }
    }
    $synth.Rate = [Math]::Max(-10, [Math]::Min(10, $rate))
    $format = New-Object System.Speech.AudioFormat.SpeechAudioFormatInfo(
      $sampleRate,
      [System.Speech.AudioFormat.AudioBitsPerSample]::Sixteen,
      [System.Speech.AudioFormat.AudioChannel]::Mono
    )
    $synth.SetOutputToWaveFile($outFile, $format)
    $words = New-Object System.Collections.ArrayList
    $scale = 16000.0 / $sampleRate
    $synth.add_SpeakProgress({
        param($src, $e)
        [void]$words.Add([ordered]@{ text = $e.Text; start = [Math]::Round($e.AudioPosition.TotalMilliseconds * $scale, 1) })
      })
    if ($isSsml) { $synth.SpeakSsml($text) } else { $synth.Speak($text) }
    $synth.SetOutputToNull()
    if ($wordsFile) {
      # A word ends where the next begins; the last one where the audio ends (trimmed later by silence).
      $bytes = (Get-Item $outFile).Length - 44
      $total = [Math]::Round($bytes / 2 / $sampleRate * 1000, 1)
      for ($i = 0; $i -lt $words.Count; $i++) {
        $words[$i].end = if ($i + 1 -lt $words.Count) { $words[$i + 1].start } else { $total }
      }
      ConvertTo-Json -InputObject @($words) -Depth 3 | Set-Content -Path $wordsFile -Encoding utf8
    }
  } finally {
    $synth.Dispose()
  }
}

if ($ListVoices) {
  $synth = New-Object System.Speech.Synthesis.SpeechSynthesizer
  $voices = $synth.GetInstalledVoices() | Where-Object { $_.Enabled }
  if ($Json) {
    $list = @($voices | ForEach-Object { [ordered]@{ name = $_.VoiceInfo.Name; culture = $_.VoiceInfo.Culture.Name; gender = "$($_.VoiceInfo.Gender)"; age = "$($_.VoiceInfo.Age)" } })
    ConvertTo-Json -InputObject $list -Depth 3
  } else {
    $voices | ForEach-Object { "$($_.VoiceInfo.Name)`t$($_.VoiceInfo.Culture.Name)`t$($_.VoiceInfo.Gender)" }
  }
  $synth.Dispose()
  exit 0
}

if ($JobsFile) {
  $jobs = Get-Content $JobsFile -Raw -Encoding utf8 | ConvertFrom-Json
  foreach ($j in @($jobs)) {
    $sr = if ($j.sampleRate) { [int]$j.sampleRate } else { $SampleRate }
    $r = if ($null -ne $j.rate) { [int]$j.rate } else { 0 }
    Speak-One $j.text ([bool]$j.ssml) $j.voice $r $sr $j.out $j.words
  }
  exit 0
}

if (-not $OutFile -or -not $Text) { throw 'usage: say-win.ps1 -OutFile <wav> -Text <text> [-Voice name] [-Rate n] [-Ssml] [-WordsFile f]' }
Speak-One $Text ([bool]$Ssml) $Voice $Rate $SampleRate $OutFile $WordsFile
