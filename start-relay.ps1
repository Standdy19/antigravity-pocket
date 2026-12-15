param(
    [string]$BindIp = "",
    [int]$Port = 8421,
    [switch]$NoAuth,
    [string]$User = "agy",
    [string]$Pass = "",
    [string]$ScopeProject = "",
    [string]$ScopeProjectFile = "",
    [switch]$Background
)

$ErrorActionPreference = "Stop"
$scriptDir = $PSScriptRoot
$logSuffix = if ($Port -eq 8421) { "" } else { "-$Port" }
$logFile = Join-Path $scriptDir "relay$logSuffix.log"
$nodeOutLog = Join-Path $scriptDir "relay-node$logSuffix.out.log"
$nodeErrLog = Join-Path $scriptDir "relay-node$logSuffix.err.log"

if ([string]::IsNullOrWhiteSpace($ScopeProject) -and -not [string]::IsNullOrWhiteSpace($ScopeProjectFile)) {
    if (Test-Path $ScopeProjectFile) {
        $lines = Get-Content -Path $ScopeProjectFile -Encoding UTF8 -ErrorAction SilentlyContinue
        foreach ($rawLine in $lines) {
            $trimmed = $rawLine.Trim()
            if ($trimmed -and -not $trimmed.StartsWith("#")) {
                $ScopeProject = $trimmed
                break
            }
        }
    }
}

function Write-Log {
    param([string]$Message, [string]$Color = "Gray")
    $ts = Get-Date -Format "yyyy-MM-dd HH:mm:ss"
    $line = "[$ts] $Message"
    if ($Background) {
        Add-Content -Path $logFile -Value $line -Encoding UTF8
    } else {
        Write-Host $Message -ForegroundColor $Color
    }
}

# 后台模式：避免重复启动占用端口
if ($Background) {
    $existing = Get-NetTCPConnection -LocalPort $Port -State Listen -ErrorAction SilentlyContinue
    if ($existing) {
        Add-Content -Path $logFile -Value "[$(Get-Date -Format 'yyyy-MM-dd HH:mm:ss')] Port $Port is already listening (PID: $($existing[0].OwningProcess)); exiting duplicate launcher." -Encoding UTF8
        exit 0
    }
    Set-Content -Path $logFile -Value "[$(Get-Date -Format 'yyyy-MM-dd HH:mm:ss')] === Antigravity Relay Background Service Starting ===" -Encoding UTF8
}

# 1. 确保 OpenSSL 在 PATH 中（优先使用本目录自带的独立 OpenSSL，彻底脱离外部软件依赖）
$localOpenSslBin = Join-Path $scriptDir "vendor\openssl\bin"
$localOpenSslCnf = Join-Path $scriptDir "vendor\openssl\ssl\openssl.cnf"
if (Test-Path (Join-Path $localOpenSslBin "openssl.exe")) {
    if ($env:PATH -notlike "*$localOpenSslBin*") {
        $env:PATH = "$localOpenSslBin;$env:PATH"
    }
    if (Test-Path $localOpenSslCnf) {
        $env:OPENSSL_CONF = $localOpenSslCnf
    }
} elseif (-not (Get-Command openssl -ErrorAction SilentlyContinue)) {
    $openSslCandidates = @(
        "C:\Program Files\Git\usr\bin",
        "C:\Program Files (x86)\Git\usr\bin",
        (Join-Path $env:LOCALAPPDATA "Programs\Git\usr\bin")
    )
    foreach ($dir in $openSslCandidates) {
        if ($dir -and (Test-Path (Join-Path $dir "openssl.exe"))) {
            if ($env:PATH -notlike "*$dir*") {
                $env:PATH = "$dir;$env:PATH"
            }
            break
        }
    }
}

if (-not (Get-Command openssl -ErrorAction SilentlyContinue)) {
    Write-Log "[错误] 未找到 openssl.exe，请检查 vendor\openssl 或系统 Git 安装路径。" "Red"
    exit 1
}

function Find-VirtualLanIp {
    # 1. 优先直接调用 tailscale CLI 获取最准确的本机 Tailscale IPv4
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

    $adapters = Get-NetIPAddress -AddressFamily IPv4 -ErrorAction SilentlyContinue | Where-Object {
        $_.IPAddress -ne "127.0.0.1" -and
        $_.IPAddress -notlike "169.254.*" -and
        $_.PrefixOrigin -ne "WellKnown"
    }

    # 2. 匹配 Tailscale / EasyTier 虚拟网卡名称或描述
    foreach ($a in $adapters) {
        $netAdapter = Get-NetAdapter -InterfaceIndex $a.InterfaceIndex -ErrorAction SilentlyContinue
        if ($null -ne $netAdapter -and $netAdapter.Status -eq "Up") {
            $desc = "$($netAdapter.Name) $($netAdapter.InterfaceDescription)"
            if ($desc -match "Tailscale|EasyTier|et_|Wintun") {
                return $a.IPAddress
            }
        }
    }

    # 3. 兜底匹配 100.64.0.0/10 (Tailscale / CGNAT) 或 10.126.126.x
    foreach ($a in $adapters) {
        if ($a.IPAddress -match "^100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7])\." -or $a.IPAddress -like "10.126.126.*") {
            return $a.IPAddress
        }
    }

    return $null
}

# 2. 等待并获取 Tailscale / 虚拟内网 IP
if ([string]::IsNullOrWhiteSpace($BindIp)) {
    $BindIp = Find-VirtualLanIp
    if (-not $BindIp) {
        Write-Log "未检测到 Tailscale 虚拟网卡 IP，正在等待 Tailscale 就绪..." "Yellow"
        while (-not $BindIp) {
            Start-Sleep -Seconds 3
            $BindIp = Find-VirtualLanIp
        }
    }
}

if (-not $Background) {
    Write-Host ""
    Write-Host "==================================================" -ForegroundColor Green
    Write-Host " 已检测到 Tailscale / 虚拟内网 IP: $BindIp" -ForegroundColor Green
    if (-not [string]::IsNullOrWhiteSpace($ScopeProject)) {
        Write-Host " 项目隔离模式 (仅可见该项目): $ScopeProject" -ForegroundColor Yellow
    }
    Write-Host " 手机首次安装证书访问: https://${BindIp}:${Port}/setup" -ForegroundColor Cyan
    Write-Host " 手机日常使用地址:     https://${BindIp}:${Port}/" -ForegroundColor Cyan
    Write-Host " 手机开启推送通知:     https://${BindIp}:${Port}/push" -ForegroundColor Cyan
    Write-Host "==================================================" -ForegroundColor Green
    Write-Host ""
} else {
    $scopeLog = if (-not [string]::IsNullOrWhiteSpace($ScopeProject)) { " | ScopeProject: $ScopeProject" } else { "" }
    Write-Log "Detected Tailscale IP: $BindIp | Listening URL: https://${BindIp}:${Port}/$scopeLog"
}

# 3. 组装启动参数
$nodeArgs = @("agy-web-relay.mjs", "--bind", $BindIp, "--port", "$Port")
if ($NoAuth) {
    $nodeArgs += "--no-auth"
} else {
    $nodeArgs += @("--user", $User)
    if (-not [string]::IsNullOrWhiteSpace($Pass)) {
        $nodeArgs += @("--pass", $Pass)
    }
}

if (-not [string]::IsNullOrWhiteSpace($ScopeProject)) {
    $env:AGY_RELAY_SCOPE_PROJECT = $ScopeProject
} else {
    Remove-Item Env:AGY_RELAY_SCOPE_PROJECT -ErrorAction SilentlyContinue
}

Set-Location $scriptDir

if ($Background) {
    # 后台守护循环：若进程意外退出，5 秒后自动拉起
    while ($true) {
        Write-Log "Launching node $($nodeArgs -join ' ')"
        $argStr = ($nodeArgs | ForEach-Object { if ($_ -match '\s') { "`"$_`"" } else { $_ } }) -join ' '
        $proc = Start-Process -FilePath "node" -ArgumentList $argStr -WorkingDirectory $scriptDir -WindowStyle Hidden -PassThru -RedirectStandardOutput $nodeOutLog -RedirectStandardError $nodeErrLog
        $proc.WaitForExit()
        Write-Log "Node process exited with code $($proc.ExitCode). Restarting in 5 seconds..."
        Start-Sleep -Seconds 5
    }
} else {
    & node @nodeArgs
}
