# E.V. setup for Windows 10/11 (run EV-setup.cmd). Installs, for the current user only:
#   1. the offline voice engine: Python venv + faster-whisper + Vosk (+ openWakeWord) and their models (~350 MB)
#   2. optionally "EV Brain": llama.cpp + Qwen2.5-1.5B (~1.2 GB), an AI that works with no key and no internet
#   3. Start menu / desktop shortcuts, and the companion at sign-in so "Hey EV" always works
param([switch]$Brain, [switch]$NoBrain, [switch]$WakeModel, [string]$Stt = 'base')
$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
[Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12
$dir = Split-Path -Parent $PSScriptRoot
$ev = Join-Path $env:LOCALAPPDATA 'EV'
$voice = Join-Path $ev 'voice'
$models = Join-Path $voice 'models'
$brainDir = Join-Path $ev 'brain'
New-Item -ItemType Directory -Force -Path $models, $brainDir | Out-Null
function Step($t) { Write-Host "`n== $t" -ForegroundColor Cyan }
function Ok($t) { Write-Host "   $t" -ForegroundColor Green }
function Ask($q) { $a = Read-Host "$q [y/N]"; return $a -match '^(y|yes)$' }

Step 'Checking Node.js'
if (-not (Get-Command node -ErrorAction SilentlyContinue)) {
  if ((Get-Command winget -ErrorAction SilentlyContinue) -and (Ask 'Node.js is missing. Install Node.js LTS with winget now?')) {
    winget install -e --id OpenJS.NodeJS.LTS --accept-source-agreements --accept-package-agreements
    $env:Path = [Environment]::GetEnvironmentVariable('Path', 'Machine') + ';' + [Environment]::GetEnvironmentVariable('Path', 'User')
  } else { throw 'Install Node.js LTS from https://nodejs.org and run EV-setup.cmd again.' }
}
Ok "Node $(node --version)"

Step 'Finding Python 3.10 to 3.12 (64-bit x64)'
$py = $null
foreach ($v in @('3.12', '3.11', '3.10')) {
  try { $exe = (& py "-$v" -c 'import sys,platform; print(sys.executable if platform.machine().lower() in (''amd64'',''x86_64'') else '''')' 2>$null); if ($exe) { $py = $exe.Trim(); break } } catch {}
}
if (-not $py) {
  $arm = $env:PROCESSOR_ARCHITECTURE -eq 'ARM64'
  if ((Get-Command winget -ErrorAction SilentlyContinue) -and (Ask 'Python 3.12 (x64) is needed for offline voice. Install it with winget now?')) {
    winget install -e --id Python.Python.3.12 --architecture x64 --scope user --accept-source-agreements --accept-package-agreements
    $py = Join-Path $env:LOCALAPPDATA 'Programs\Python\Python312\python.exe'
    if ($arm) { Write-Host '   ARM64 laptop: the x64 Python runs under Windows emulation; voice still works, a little slower.' -ForegroundColor Yellow }
  } else { throw 'Install Python 3.12 (64-bit) from https://www.python.org/downloads/windows/ and run EV-setup.cmd again.' }
}
Ok "Python: $py"

Step 'Creating the voice environment'
$venv = Join-Path $voice 'venv'
if (-not (Test-Path (Join-Path $venv 'Scripts\python.exe'))) { & $py -m venv $venv }
$vpy = Join-Path $venv 'Scripts\python.exe'
& $vpy -m pip install --upgrade pip --quiet --disable-pip-version-check
$pkgs = @('faster-whisper>=1.0', 'vosk>=0.3.45', 'sounddevice>=0.4.6', 'numpy', 'psutil')
if ($WakeModel) { $pkgs += 'openwakeword' }
& $vpy -m pip install --quiet --disable-pip-version-check @pkgs
if ($LASTEXITCODE) { throw 'pip install failed (see the messages above).' }
Ok 'faster-whisper, Vosk, sounddevice installed'

Step 'Downloading speech models'
if (-not (Get-ChildItem $models -Directory -Filter 'vosk-model*' -ErrorAction SilentlyContinue)) {
  $zip = Join-Path $env:TEMP 'vosk-model-small.zip'
  Invoke-WebRequest -UseBasicParsing 'https://alphacephei.com/vosk/models/vosk-model-small-en-us-0.15.zip' -OutFile $zip
  Expand-Archive -Force $zip $models
  Remove-Item $zip
}
Ok 'Wake-word model (Vosk small, 40 MB)'
& $vpy (Join-Path $dir 'voice\ev_voice.py') --download --stt $Stt --models-dir $models | Out-Null
if ($LASTEXITCODE) { throw 'Could not download the speech model. Check your internet connection and run EV-setup.cmd again.' }
Ok "Speech model (faster-whisper $Stt)"

Step 'Testing the microphone'
& $vpy -c "import sounddevice as sd; d=sd.query_devices(kind='input'); print('   Microphone:', d['name'])"
if ($LASTEXITCODE) { Write-Host '   No microphone found. Check Settings > Privacy & security > Microphone > "Let desktop apps access your microphone".' -ForegroundColor Yellow }

$wantBrain = $Brain -or (-not $NoBrain -and (Ask 'Install EV Brain, a local AI that answers with no API key and no internet (about 1.2 GB)?'))
if ($wantBrain) {
  Step 'Installing EV Brain (llama.cpp + Qwen2.5 1.5B)'
  $arch = if ($env:PROCESSOR_ARCHITECTURE -eq 'ARM64') { 'arm64' } else { 'x64' }
  $rel = Invoke-RestMethod -UseBasicParsing 'https://api.github.com/repos/ggml-org/llama.cpp/releases/latest' -Headers @{ 'User-Agent' = 'EV-setup' }
  $asset = $rel.assets | Where-Object { $_.name -match "^llama-.*-bin-win-cpu-$arch\.zip$" } | Select-Object -First 1
  if (-not $asset) { throw "No llama.cpp build for win-cpu-$arch in release $($rel.tag_name)." }
  $zip = Join-Path $env:TEMP $asset.name
  Invoke-WebRequest -UseBasicParsing $asset.browser_download_url -OutFile $zip
  $llama = Join-Path $brainDir 'llama'
  if (Test-Path $llama) { Remove-Item -Recurse -Force $llama }
  Expand-Archive -Force $zip $llama
  Remove-Item $zip
  $gguf = Join-Path $brainDir 'qwen2.5-1.5b-instruct-q4_k_m.gguf'
  if (-not (Test-Path $gguf)) {
    Write-Host '   Downloading the model (1.1 GB)...'
    Invoke-WebRequest -UseBasicParsing 'https://huggingface.co/Qwen/Qwen2.5-1.5B-Instruct-GGUF/resolve/main/qwen2.5-1.5b-instruct-q4_k_m.gguf' -OutFile $gguf
  }
  Ok "EV Brain ready ($($asset.name)). It starts only when needed and stops after 5 idle minutes."
}

Step 'Turning on "Hey EV" and adding shortcuts'
$conf = Join-Path $env:APPDATA 'EV\config.json'
New-Item -ItemType Directory -Force -Path (Split-Path $conf) | Out-Null
$cfg = @{ wake = 'on'; engine = 'local'; stt = $Stt; lang = 'auto' }
if (Test-Path $conf) { try { $old = Get-Content $conf -Raw | ConvertFrom-Json; foreach ($p in $old.PSObject.Properties) { if (-not $cfg.ContainsKey($p.Name)) { $cfg[$p.Name] = $p.Value } } } catch {} }
$cfg | ConvertTo-Json | Set-Content -Encoding UTF8 $conf
& (Join-Path $dir 'scripts\install-windows.ps1') -Login
# Restart the companion so it picks up the new engine.
Get-CimInstance Win32_Process -Filter "Name = 'node.exe'" | Where-Object { $_.CommandLine -like '*ev-companion.mjs*' } | ForEach-Object { Stop-Process -Id $_.ProcessId -Force }
& (Join-Path $dir 'scripts\launch-windows.ps1')
Write-Host "`nDone. Say ""Hey EV, open Spotify"" (EV can be closed; the companion is listening)." -ForegroundColor Green
Write-Host 'Disk used:' ('{0:N0} MB' -f ((Get-ChildItem $ev -Recurse -File | Measure-Object Length -Sum).Sum / 1MB))
