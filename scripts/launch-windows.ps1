# Starts the E.V. companion if it is not running, then opens EV in its own app window (Chrome or Edge).
param([switch]$Background)
$dir = Split-Path -Parent $PSScriptRoot
$url = 'http://127.0.0.1:7777/'
function Test-Ev { try { Invoke-WebRequest -UseBasicParsing -TimeoutSec 1 ($url + 'bridge/status') | Out-Null; $true } catch { $false } }
if (-not (Test-Ev)) {
  $node = (Get-Command node -ErrorAction Stop).Source
  $log = Join-Path $env:LOCALAPPDATA 'EV\companion.log'
  New-Item -ItemType Directory -Force -Path (Split-Path $log) | Out-Null
  Start-Process -FilePath $node -ArgumentList "`"$dir\companion\ev-companion.mjs`"" -WorkingDirectory $dir -WindowStyle Hidden -RedirectStandardOutput $log -RedirectStandardError "$log.err"
  for ($i = 0; $i -lt 20 -and -not (Test-Ev); $i++) { Start-Sleep -Milliseconds 250 }
}
if ($Background) { exit 0 }
$browsers = @("$env:ProgramFiles\Google\Chrome\Application\chrome.exe", "${env:ProgramFiles(x86)}\Google\Chrome\Application\chrome.exe",
  "$env:LOCALAPPDATA\Google\Chrome\Application\chrome.exe", "${env:ProgramFiles(x86)}\Microsoft\Edge\Application\msedge.exe", "$env:ProgramFiles\Microsoft\Edge\Application\msedge.exe")
$exe = $browsers | Where-Object { Test-Path $_ } | Select-Object -First 1
if ($exe) { Start-Process -FilePath $exe -ArgumentList "--app=$url" } else { Start-Process $url }
