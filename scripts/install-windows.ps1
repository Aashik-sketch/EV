# Installs E.V. on Windows 10/11 for the current user (no administrator rights needed).
#   - Start menu and desktop shortcut "E.V." (starts the companion if needed, opens EV in its own window)
#   - with -Login: the companion also starts silently at sign-in, so "Hey EV" can open EV at any time
param([switch]$Login, [switch]$Uninstall)
$ErrorActionPreference = 'Stop'
$dir = Split-Path -Parent $PSScriptRoot
$launcher = Join-Path $dir 'scripts\launch-windows.ps1'
$shell = New-Object -ComObject WScript.Shell
$startMenu = Join-Path ([Environment]::GetFolderPath('Programs')) 'E.V..lnk'
$desktop = Join-Path ([Environment]::GetFolderPath('Desktop')) 'E.V..lnk'
$startup = Join-Path ([Environment]::GetFolderPath('Startup')) 'E.V. companion.lnk'

if ($Uninstall) {
  foreach ($p in @($startMenu, $desktop, $startup)) { if (Test-Path $p) { Remove-Item $p } }
  Write-Host 'E.V. shortcuts removed. Your EV data stays in the browser until you erase it in Memory Vault.'
  exit 0
}
if (-not (Get-Command node -ErrorAction SilentlyContinue)) { throw 'Node.js 20 or newer is required: https://nodejs.org' }

function New-Shortcut($path, $arguments, $description) {
  $s = $shell.CreateShortcut($path)
  $s.TargetPath = (Get-Command powershell.exe).Source
  $s.Arguments = "-NoProfile -WindowStyle Hidden -ExecutionPolicy Bypass -File `"$launcher`" $arguments"
  $s.WorkingDirectory = $dir
  $s.WindowStyle = 7
  $s.Description = $description
  $icon = Join-Path $dir 'assets\ev.ico'
  if (Test-Path $icon) { $s.IconLocation = $icon }
  $s.Save()
}
New-Shortcut $startMenu '' 'E.V. study partner'
New-Shortcut $desktop '' 'E.V. study partner'
Write-Host "Installed: Start menu and desktop shortcut 'E.V.'"
if ($Login) {
  New-Shortcut $startup '-Background' 'E.V. companion (desktop control and Hey EV)'
  Write-Host 'The companion now starts at sign-in. Remove it with: npm run app -- -Uninstall'
}
