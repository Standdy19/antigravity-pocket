@echo off
chcp 65001 >nul
title 重启双手机 Antigravity 中继 (8421 + 8422)
powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0restart-relays.ps1"
pause
