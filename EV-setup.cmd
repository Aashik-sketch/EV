@echo off
rem One-time setup on Windows: offline "Hey EV", speech recognition, optional local AI, shortcuts.
powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0scripts\setup-windows.ps1" %*
pause
