@echo off
rem bonos-ar - Puente del T+0 en vivo (ver t0-puente.ps1). Se corta con Ctrl+C.
title bonos-ar - T+0 en vivo
powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0t0-puente.ps1" %*
pause
