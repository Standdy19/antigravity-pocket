@echo off
chcp 65001 >nul
title Antigravity 手机 B 隔离中继 (端口 8422)
powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0start-relay.ps1" -Port 8422 -NoAuth -ScopeProjectFile "%~dp0phone-b-project.txt" %*
pause
