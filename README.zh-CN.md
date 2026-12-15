# Antigravity Pocket — 装进口袋的 Antigravity（iOS / iPadOS 原生手感远程遥控端）

[English](./README.md) | 简体中文

[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](./LICENSE)
[![Node.js >= 22](https://img.shields.io/badge/Node.js-%3E%3D22-brightgreen.svg)](https://nodejs.org/)
[![Dependencies: Zero](https://img.shields.io/badge/npm%20dependencies-0-success.svg)](#)

> **开源致谢**：本项目 Fork 并深度二次开发自 [`xihale/agy-web-relay`](https://github.com/xihale/agy-web-relay)（MIT 协议）。在完整保留原版零依赖 HTTP/2、可选 Go HTTP/3 WebTransport、WebSocket 压缩桥接与 Web Push 推送的基础上，全新构建了 **iOS / iPadOS 原生手感 PWA 极速端（`/m`）**、**实时语音通话**、**单项目硬隔离模式**、**项目文件双向管理器** 以及 **Windows + Tailscale 一键静默后台自启脚本**。

出门在外通过 Tailscale / EasyTier 私有组网，直接用 **iPhone、iPad 或任意手机浏览器**流畅操控家里电脑上运行的 **Google Antigravity**。

---

## 界面预览

### iPhone 极速端（原生浅色 & OLED 深色双主题）

<table>
  <tr>
    <td align="center" width="50%">
      <img src="./docs/screenshots/iphone-home.png" alt="iPhone 主页与模型额度圆环" width="320" /><br />
      <sub><b>项目主页、全局搜索与实时 SVG 模型额度圆环</b></sub>
    </td>
    <td align="center" width="50%">
      <img src="./docs/screenshots/iphone-chat.png" alt="iPhone 深色模式对话界面" width="320" /><br />
      <sub><b>OLED 深色对话、Markdown 表格/代码块与实时语音入口</b></sub>
    </td>
  </tr>
</table>

### iPadOS 自适应左右分屏（支持 `⌘\` 快捷展开/收起侧栏）

<p align="center">
  <img src="./docs/screenshots/ipad-split.png" alt="iPadOS 左右分屏视图" width="900" />
</p>

---

## 相比原版新增了什么？

| 能力维度 | 原版 `agy-web-relay` | **Antigravity Pocket** |
|---|---|---|
| **移动端极速界面（`/m`）** | 在桌面版 SPA 上注入移动端样式与抽屉 | 全新打造的 **iOS / iPadOS 原生手感 PWA（`/m`）**——三层视图 + 纯 GPU 120Hz 侧滑返回、精简移动端 API + SSE 流，彻底摆脱桌面端重包卡顿 |
| **iPadOS 分屏适配** | 单栏移动视图 | **iPadOS 自适应左右分屏**（支持 `⌘\` 快捷键展开/收起左侧项目与对话栏） |
| **实时语音与录音** | — | 内置 **实时双向语音通话（`/voice/ws`）**（动态语音球、实时双语/双端字幕、静音与挂断）+ 输入框一键录音发送 |
| **单项目硬隔离** | 所有设备看到全部项目 | **服务端单项目隔离（`--scope-project`）**——可单独开副端口（如 `8422`）仅暴露某一个指定项目，服务端拦截跨项目读写与建删操作、自动脱敏主账号邮箱、独立隔离浏览器缓存与推送 |
| **项目文件互传** | — | 内置 **项目文件管理器**（`/relay-files/*`，支持单文件最高 512 MiB 流式上传、断点 Range 下载、新建文件夹、删除与防路径穿越，隔离模式下仅限目标项目目录） |
| **额度环与快捷操作** | 桌面端入口 | 首页与抽屉内置 **SVG 实时模型额度圆环**、模型快捷切换、`/` 快捷指令栏、交互式工具审批与消息队列面板 |
| **阅读与看图体验** | 普通网页打开 | **全屏 Markdown / Artifact 阅读器** + **iOS 安全图片灯箱**（下滑关闭、原生分享存相册，解决 Standalone PWA 跳转丢失状态）+ 直接调起相册/相机传图 |
| **Windows + Tailscale 开箱即用** | 偏向 Linux / systemd | 配套 **Windows PowerShell / VBS / BAT 一键脚本**——自动识别 Tailscale / EasyTier 虚拟网卡 IP、无黑框后台守护（掉线自动拉起）、双端口热重启 |

---

## 核心架构亮点

- **零外部 npm 依赖**：服务端与全新移动前端 100% 基于 **Node.js `>= 22`** 标准库和原生浏览器 API（仅可选的 `h3-edge` HTTP/3 代理需要 Go）。
- **毫秒级移动端冷启动**：`/m` 极速版采用独立精简 App Shell、隔离 Service Worker 缓存和单调递增 IndexedDB 快照（`agy-mobile-app-v1`）；同时完整保留原版 `/` 桌面代理的四层冷启动加速与 CSRF 自动刷新。
- **高可靠传输与推送**：内置 `node:http2` + WSS、池化 RFC 7692 `permessage-deflate` 压缩、可选 Go HTTP/3 + WebTransport（自动 Happy Eyeballs 回退）、HTTP/2 PING 保活以及 VAPID + RFC 8291 加密 Web Push 通知。
- **纵深防御级单项目隔离**：启用 `--scope-project` 后，HTTP Connect-JSON 流、WebSocket 帧、`/voice/ws`、文件根目录及推送追踪全部由服务端强制收敛在目标项目内，适合把某一个专属项目安全分享给家人、同事或第二台设备使用。

---

## 运行原理与 3 分钟零门槛内网穿透配置

### 先说清楚 3 个大家最关心的问题
1. **电脑端需要一直开着吗？**  
   **需要**。本工具是轻量级本地中继，AI 和代码环境依然运行在你的电脑上，手机 / 平板（**iPhone、iPad、安卓手机、安卓平板浏览器均通用**）只负责极速交互，几乎零耗电。Windows 配套提供了一键无黑框后台常驻脚本，电脑开机即可随时远程连。
2. **出门在外怎么连？（免费内网穿透，不用买服务器）**  
   不需要公网 IP，也不需要买云服务器，直接用下方免费的私有组网工具（Tailscale 或 EasyTier）即可 5G 加密直连。
3. **安不安全？**  
   **纯本地设备间直连，零第三方云端中转**。私有虚拟内网隔离（公网扫不到端口）+ 本机自动签发独立自签名 HTTPS CA 证书端到端加密 + 零外部 npm 依赖透明开源；副端口还支持「单项目硬隔离」，分享给家人或第二台设备也不会泄露其他项目与个人邮箱。

### 内网穿透方案选择（三选一）

| 使用场景 | 推荐方案 | 3 步配置方法 |
|---|---|---|
| **出门 5G / 异地远程（最推荐）** | **Tailscale**（个人免费、WireGuard 点对点加密） | 1. 电脑和手机/平板分别安装 [Tailscale](https://tailscale.com/download)（注：iOS 端需外区 App Store 账号下载）。<br>2. 两端登录**同一个账号**并打开开关，电脑会自动获得固定私有 IP（`100.x.x.x`）。<br>3. 电脑双击本仓库启动脚本会自动识别该 IP，手机直接打开 `https://<100.x.x.x>:8421/m` 即可。 |
| **出门 5G（无外区苹果账号备选）** | **EasyTier**（免费开源组网） | 电脑与手机端安装 EasyTier 并加入同一私有网络名称与密钥，脚本会自动检测虚拟网卡 IP（也可手动 `--bind <你的组网IP>`）。 |
| **仅在家同一 Wi-Fi 下使用** | **局域网直连**（免装任何穿透软件） | 查看电脑局域网 IP（如 `192.168.1.50`），启动时指定 `node agy-web-relay.mjs --bind 192.168.1.50 --port 8421` 即可。 |

---

## 快速开始

### 运行前提

- **Node.js `>= 22.0.0`**
- 系统 `PATH` 中有 **OpenSSL**（用于首次自动签发本机自签名 CA 根证书；Windows 安装 [Git for Windows](https://git-scm.com/download/win) 即可自带 `openssl.exe`）
- 电脑与手机 / iPad 均已登录 **Tailscale**（或 EasyTier）私有组网
- 电脑端正常运行 **Google Antigravity**

### 方式一：Windows 一键启动（推荐搭配 Tailscale）

1. 克隆项目：
   ```powershell
   git clone https://github.com/Standdy19/antigravity-pocket.git
   cd antigravity-pocket
   ```
2. 启动中继（脚本会自动获取你的 Tailscale IPv4 地址）：
   - **前台调试启动**：双击 `启动手机远程中继.bat`（或运行 `.\start-relay.ps1 -NoAuth`）
   - **无黑框静默后台常驻（意外退出自动拉起）**：双击 `start-relay-hidden.vbs`（将该文件的快捷方式放到 `Win+R` → `shell:startup` 启动文件夹，即可开机自动无感运行）
   - **一键停止 / 重启**：分别双击 `停止后台中继.bat` 或 `重启双手机中继.bat`
3. 手机 / iPad 首次配置（保持 Tailscale 开启）：
   - **安装并信任本地 CA 证书**：用 Safari 打开 `https://<你的Tailscale-IP>:8421/setup`，下载描述文件后依次进入 **设置 → 通用 → VPN 与设备管理** 安装，再到 **设置 → 通用 → 关于本机 → 证书信任设置** 中打开完全信任。
   - **添加到桌面（获得原生 App 体验）**：Safari 打开 `https://<你的Tailscale-IP>:8421/m`，点底部分享按钮 → **添加到主屏幕**。
   - **开启后台任务完成推送（可选）**：在桌面 PWA 内访问 `https://<你的Tailscale-IP>:8421/push` 订阅推送。

### 方式二：开启副设备单项目隔离中继（端口 `8422`）

如果你想把电脑上的**某一个单独项目**开放给第二台手机 / iPad，且对方完全看不到你的其他项目与个人邮箱：

1. 将 `phone-b-project.example.txt` 复制一份并改名为 `phone-b-project.txt`，把里面的示例项目名改成你的真实 Antigravity 项目名（或项目 UUID）。
2. 启动副端口隔离中继：
   - **Windows**：双击 `启动手机B隔离中继.bat`（前台）或 `start-relay-phone-b-hidden.vbs`（后台无黑框）。
   - **跨平台命令行**：
     ```bash
     node agy-web-relay.mjs --bind <你的Tailscale-IP> --port 8422 --scope-project "你的项目名称"
     ```
3. 副设备访问 `https://<你的Tailscale-IP>:8422/m` 即可。

### 方式三：macOS / Linux 命令行启动

```bash
git clone https://github.com/Standdy19/antigravity-pocket.git
cd antigravity-pocket

# 默认开启 Basic Auth
node agy-web-relay.mjs --bind <你的私有内网IP> --port 8421

# 仅在受信 Tailscale / EasyTier 私有网络内可加 --no-auth
node agy-web-relay.mjs --bind <你的私有内网IP> --no-auth --port 8421
```

可选：构建并启用 Go HTTP/3 + WebTransport 边缘代理：

```bash
npm run build:h3
node agy-web-relay.mjs --wait-easytier --no-auth --port 8421 --http3
```

---

## 安全提醒

> **重要**：Windows 一键脚本默认附带 `--no-auth`（用于规避 iOS Safari 在“自签名证书 + HTTP 401 Basic Auth”下安装证书和加载 PWA 资源的兼容问题）。**请务必仅在 Tailscale / EasyTier 等受信任的私有虚拟内网（`--bind 100.x.x.x`）下使用 `--no-auth`，严禁将无鉴权端口直接暴露到公网！**

---

## 常用路由一览

| 路径 | 用途 |
|---|---|
| `/m` 与 `/m/c/<uuid>` | **iOS / iPadOS 原生手感极速 PWA 主入口**（手机与平板强烈推荐） |
| `/m/api/*` | 移动端专用精简 JSON / SSE 接口 |
| `/voice/ws` | 实时双向语音对话 WebSocket 桥接 |
| `/relay-files/*` | 项目文件管理接口（根目录、列表、上传、下载、新建目录、删除） |
| `/` 与 `/c/<uuid>` | 原版 Antigravity 桌面 SPA 代理界面 |
| `/setup` 与 `/ca.crt` | 移动端 HTTPS 根证书安装引导页与证书直链下载 |
| `/push` | 多设备 Web Push 通知订阅与测试页 |
| `/relay-health` | 本地 `language_server` 自动发现状态检查（`200` / `503`） |
| `/_relay_local/<proto>/<port>/` | 本机开发服务器反向代理前缀 |

---

## 语法检查与自动化测试

```bash
npm run check
npm test
```

内置 45 项自动化测试，覆盖移动极速端 API/壳层、单项目硬隔离（HTTP + WS + 文件管理器 + Web Push）、IndexedDB/SW 缓存、WebSocket 压缩桥接与 VAPID 加密。

## 延伸文档

- [CLI 参数、环境变量与 systemd 部署](./docs/configuration.md)
- [模块架构、请求链路与多层缓存](./docs/architecture.md)
- [移动端 PWA、CA 证书、Web Push 与插件桥接](./docs/mobile-pwa.md)

## 开源协议

基于 [MIT License](./LICENSE) 开源。原项目版权归 `agy-web-relay` 贡献者（`xihale/agy-web-relay`）所有，本分支新增增强部分由 `Standdy19` 维护。
