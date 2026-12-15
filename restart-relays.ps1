$ErrorActionPreference = "Continue"
$scriptDir = $PSScriptRoot

function Get-RelayCheckIp {
    $tsCmd = Get-Command tailscale -ErrorAction SilentlyContinue
    if (-not $tsCmd -and (Test-Path "C:\Program Files\Tailscale\tailscale.exe")) {
        $tsCmd = "C:\Program Files\Tailscale\tailscale.exe"
    }
    if ($tsCmd) {
        try {
            $tsIp = (& $tsCmd ip -4 2>$null | Select-Object -First 1).Trim()
            if ($tsIp -match "^100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7])\.\d+\.\d+$") {
                return $tsIp
            }
        } catch {}
    }
    $cgnat = Get-NetIPAddress -AddressFamily IPv4 -ErrorAction SilentlyContinue | Where-Object {
        $_.IPAddress -match "^100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7])\." -or $_.IPAddress -like "10.126.126.*"
    } | Select-Object -First 1
    if ($cgnat) { return $cgnat.IPAddress }
    return "127.0.0.1"
}

Write-Host "正在停止旧的后台中继进程..." -ForegroundColor Yellow
$procs = Get-CimInstance Win32_Process | Where-Object {
    $_.ProcessId -ne $PID -and ($_.CommandLine -like "*start-relay.ps1*" -or $_.CommandLine -like "*agy-web-relay.mjs*")
}
foreach ($p in $procs) {
    Stop-Process -Id $p.ProcessId -Force -ErrorAction SilentlyContinue
    Write-Host ("  已停止 PID " + $p.ProcessId + " (" + $p.Name + ")")
}
Start-Sleep -Seconds 2

$hasPhoneBConfig = Test-Path (Join-Path $scriptDir "phone-b-project.txt")
if ($hasPhoneBConfig) {
    Write-Host "正在后台启动主中继 (8421) 与项目隔离中继 (8422)..." -ForegroundColor Cyan
} else {
    Write-Host "正在后台启动主中继 (8421)..." -ForegroundColor Cyan
}

Start-Process -FilePath "wscript.exe" -ArgumentList ("`"" + (Join-Path $scriptDir "start-relay-hidden.vbs") + "`"")
if ($hasPhoneBConfig) {
    Start-Process -FilePath "wscript.exe" -ArgumentList ("`"" + (Join-Path $scriptDir "start-relay-phone-b-hidden.vbs") + "`"")
}
Start-Sleep -Seconds 3

$checkIp = Get-RelayCheckIp
Write-Host ""
Write-Host "主中继 (8421) 状态 [$checkIp]:" (curl.exe --noproxy "*" -sk --max-time 3 "https://${checkIp}:8421/relay-health") -ForegroundColor Green
if ($hasPhoneBConfig) {
    Write-Host "隔离中继 (8422) 状态 [$checkIp]:" (curl.exe --noproxy "*" -sk --max-time 3 "https://${checkIp}:8422/relay-health") -ForegroundColor Green
}
Write-Host ""
Write-Host "重启完成！手机/iPad 端无需重配，刷新页面或重开 PWA 即可生效。" -ForegroundColor Cyan
