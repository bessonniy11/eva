# Prepare the small Russian Vosk model for Windows development and packaging.
# Source is a mirrored official model; expected checksum is verified before use.
$ErrorActionPreference = 'Stop'
$root = (Resolve-Path (Join-Path $PSScriptRoot '..')).Path
$destination = Join-Path $root 'assets\models'
$model = Join-Path $destination 'vosk-model-small-ru-0.22'
$archive = Join-Path $destination 'vosk-model-small-ru-0.22.zip'
$source = 'https://huggingface.co/rhasspy/vosk-models/resolve/e7ac2109d134b5f2404ba95389b2fb51916d4cab/ru/vosk-model-small-ru-0.22.zip'
$expectedSha256 = '961d5ff98a17f4aa6de69864d0aa71fa5bac682301d2b5d17a3f24c5c99a46d4'
New-Item -ItemType Directory -Force -Path $destination | Out-Null
if (!(Test-Path (Join-Path $model 'am\final.mdl'))) {
    Write-Host 'Downloading the small Russian Vosk model...'
    Invoke-WebRequest -Uri $source -OutFile $archive
    $actual = (Get-FileHash -LiteralPath $archive -Algorithm SHA256).Hash.ToLowerInvariant()
    if ($actual -ne $expectedSha256) {
        throw 'Voice recognition model SHA256 mismatch. Will not install unverified model.'
    }
    Expand-Archive -LiteralPath $archive -DestinationPath $destination -Force
    Remove-Item -LiteralPath $archive
}
if (!(Test-Path (Join-Path $root '.voice-stop-venv\Scripts\python.exe'))) {
    python -m venv (Join-Path $root '.voice-stop-venv')
}
& (Join-Path $root '.voice-stop-venv\Scripts\python.exe') -m pip install -r (Join-Path $PSScriptRoot 'requirements-voice-stop.txt')
Write-Host 'Offline Russian stop-command recognition is ready.'
