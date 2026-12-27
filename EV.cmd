@echo off
rem Double-click to start E.V. on Windows (starts the companion and opens the app window).
powershell -NoProfile -WindowStyle Hidden -ExecutionPolicy Bypass -File "%~dp0scripts\launch-windows.ps1"
