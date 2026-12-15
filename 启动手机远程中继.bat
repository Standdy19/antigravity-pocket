@echo off
chcp 65001 >nul
title Antigravity 手机远程中继 (agy-web-relay)
powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0start-relay.ps1" -NoAuth %*
pause
