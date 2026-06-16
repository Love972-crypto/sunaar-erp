# Generate English voice-over WAVs (one per scene) from scenes.json.
#
# Primary path: Windows OneCore / WinRT voices (Windows.Media.SpeechSynthesis),
# which include the natural Indian-English voices "Microsoft Ravi" (male) and
# "Microsoft Heera" (female) — far more relatable for RSO staff than the old
# SAPI "David". Falls back to classic SAPI if the requested OneCore voice is
# missing on this machine.  Output -> public/audio/<id>.wav
param(
  [string]$ScenesPath = "$PSScriptRoot\scenes.json",
  [string]$OutDir     = "$PSScriptRoot\public\audio",
  [string]$VoiceName  = "Microsoft Ravi",   # try: "Microsoft Heera" (female, en-IN)
  [double]$Rate       = 0.9                  # OneCore SpeakingRate: 1.0 = normal, <1 slower
)
$ErrorActionPreference = 'Stop'
New-Item -ItemType Directory -Force -Path $OutDir | Out-Null
$scenes = Get-Content -Raw -Path $ScenesPath | ConvertFrom-Json

# --- WinRT await helper (PS 5.1) -------------------------------------------
Add-Type -AssemblyName System.Runtime.WindowsRuntime
$asTaskGeneric = ([System.WindowsRuntimeSystemExtensions].GetMethods() |
  Where-Object { $_.Name -eq 'AsTask' -and $_.GetParameters().Count -eq 1 -and
                 $_.GetParameters()[0].ParameterType.Name -eq 'IAsyncOperation`1' })[0]
function Await($op, $resultType) {
  $task = $asTaskGeneric.MakeGenericMethod($resultType).Invoke($null, @($op))
  $task.Wait(-1) | Out-Null
  $task.Result
}

function Write-OneCoreWavs {
  param($scenes, $OutDir, $VoiceName, $Rate)
  [void][Windows.Media.SpeechSynthesis.SpeechSynthesizer, Windows.Media.SpeechSynthesis, ContentType=WindowsRuntime]
  [void][Windows.Storage.Streams.DataReader, Windows.Storage.Streams, ContentType=WindowsRuntime]
  $voice = [Windows.Media.SpeechSynthesis.SpeechSynthesizer]::AllVoices |
           Where-Object { $_.DisplayName -eq $VoiceName }
  if (-not $voice) {
    $have = ([Windows.Media.SpeechSynthesis.SpeechSynthesizer]::AllVoices | ForEach-Object { $_.DisplayName }) -join ', '
    throw "OneCore voice '$VoiceName' not found. Available: $have"
  }
  $synth = New-Object Windows.Media.SpeechSynthesis.SpeechSynthesizer
  $synth.Voice = $voice
  try { $synth.Options.SpeakingRate = $Rate } catch { Write-Output "  (SpeakingRate unsupported on this build, using default)" }
  foreach ($s in $scenes) {
    if (-not $s.narration) { continue }
    $stream = Await ($synth.SynthesizeTextToStreamAsync([string]$s.narration)) ([Windows.Media.SpeechSynthesis.SpeechSynthesisStream])
    $size   = [uint32]$stream.Size
    $reader = New-Object Windows.Storage.Streams.DataReader($stream.GetInputStreamAt(0))
    [void](Await ($reader.LoadAsync($size)) ([uint32]))
    $bytes = New-Object byte[] $size
    $reader.ReadBytes($bytes)
    [System.IO.File]::WriteAllBytes((Join-Path $OutDir ("{0}.wav" -f $s.id)), $bytes)
    $reader.Dispose()
    Write-Output ("wrote {0}.wav  ({1:N0} KB)" -f $s.id, ($bytes.Length / 1KB))
  }
  $synth.Dispose()
  Write-Output ("TTS done (OneCore '{0}', rate {1}) -> {2}" -f $VoiceName, $Rate, $OutDir)
}

function Write-SapiWavs {
  param($scenes, $OutDir, $VoiceName)
  Add-Type -AssemblyName System.Speech
  $synth = New-Object System.Speech.Synthesis.SpeechSynthesizer
  try { $synth.SelectVoice($VoiceName) } catch { Write-Output "SAPI voice fallback ($VoiceName): $($_.Exception.Message)" }
  $synth.Rate = -1; $synth.Volume = 100
  foreach ($s in $scenes) {
    if (-not $s.narration) { continue }
    $wav = Join-Path $OutDir ("{0}.wav" -f $s.id)
    $synth.SetOutputToWaveFile($wav)
    $synth.Speak([string]$s.narration)
    Write-Output ("wrote {0}.wav (SAPI)" -f $s.id)
  }
  $synth.SetOutputToNull(); $synth.Dispose()
  Write-Output ("TTS done (SAPI '{0}') -> {1}" -f $VoiceName, $OutDir)
}

try {
  Write-OneCoreWavs -scenes $scenes -OutDir $OutDir -VoiceName $VoiceName -Rate $Rate
} catch {
  Write-Output "OneCore TTS unavailable: $($_.Exception.Message)"
  Write-Output "Falling back to SAPI 'Microsoft David Desktop'..."
  Write-SapiWavs -scenes $scenes -OutDir $OutDir -VoiceName 'Microsoft David Desktop'
}
