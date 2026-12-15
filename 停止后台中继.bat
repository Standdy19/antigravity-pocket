@echo off
chcp 65001 >nul
echo 正在停止后台运行的 Antigravity 手机远程中继...
powershell -NoProfile -ExecutionPolicy Bypass -Command ^
  "Get-CimInstance Win32_Process | Where-Object { $_.ProcessId -ne $PID -and ($_.CommandLine -like '*start-relay.ps1*' -or $_.CommandLine -like '*agy-web-relay.mjs*') } | ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue; Write-Host ('已停止 PID ' + $_.ProcessId + ' (' + $_.Name + ')') }"
echo 已全部停止。
pause
