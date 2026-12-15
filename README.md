# Antigravity Pocket — Native-Feel iOS / iPadOS PWA & Project-Isolated Relay for Antigravity

English | [简体中文](./README.zh-CN.md)

[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](./LICENSE)
[![Node.js >= 22](https://img.shields.io/badge/Node.js-%3E%3D22-brightgreen.svg)](https://nodejs.org/)
[![Dependencies: Zero](https://img.shields.io/badge/npm%20dependencies-0-success.svg)](#)

> **Upstream Attribution**: Forked from and built on top of [`xihale/agy-web-relay`](https://github.com/xihale/agy-web-relay) (MIT License). All original zero-dependency HTTP/2, optional Go HTTP/3 WebTransport, RFC 7692 WebSocket compression, and Web Push capabilities are preserved and extended with a full native-feel mobile/iPad client, real-time voice chat, single-project hard isolation, project file manager, and turnkey Windows + Tailscale background scripts.

Access and control your local **Google Antigravity** desktop agent from **iPhone, iPad, or any mobile browser** over a private Tailscale / EasyTier network — with native iOS 120Hz gestures, iPadOS split-view, live voice calls, file transfers, and optional per-device single-project sandboxing.

---

## Screenshots

### iPhone — Native-Feel PWA (Light & OLED Dark Mode)

<table>
  <tr>
    <td align="center" width="50%">
      <img src="./docs/screenshots/iphone-home.png" alt="iPhone Home & Model Quota Rings" width="320" /><br />
      <sub><b>Projects, Spotlight Search & Live SVG Model Quota Rings</b></sub>
    </td>
    <td align="center" width="50%">
      <img src="./docs/screenshots/iphone-chat.png" alt="iPhone Chat OLED Dark Mode" width="320" /><br />
      <sub><b>OLED Dark Chat, Rich Markdown Tables/Code & Live Voice Button</b></sub>
    </td>
  </tr>
</table>

### iPadOS — Adaptive Dual-Pane Split View (`⌘\` Collapsible Sidebar)

<p align="center">
  <img src="./docs/screenshots/ipad-split.png" alt="iPadOS Dual-Pane Split View" width="900" />
</p>

---

## What's New vs. Upstream

| Capability | Upstream `agy-web-relay` | **Antigravity Pocket** |
|---|---|---|
| **Mobile UI (`/m`)** | Patches desktop SPA with mobile CSS & drawer | Dedicated **Native-Feel iOS / iPadOS PWA (`/m`)** — 3-layer GPU 120Hz edge-swipe navigation, lightweight slim API + SSE, zero desktop bundle bloat |
| **iPadOS Support** | Single-column mobile view | **Adaptive iPadOS Split-View** (collapsible sidebar with `⌘\` shortcut + right chat pane) |
| **Real-Time Voice** | — | **Live Bidirectional Voice Call (`/voice/ws`)** with animated orb, live user/AI captions, mute/hangup controls + in-composer voice memo recording |
| **Single-Project Isolation** | Single shared view of all projects | **Hard Server-Side Project Scope (`--scope-project`)** — lock a secondary port (e.g., `8422`) to one Antigravity project, block cross-project RPCs/mutations, redact host email, isolate IndexedDB & Web Push |
| **Project File Manager** | — | Built-in **Upload / Browse / Range Download / Mkdir / Delete** (`/relay-files/*`, up to 512 MiB per file, path-traversal safe, isolated in scoped mode) |
| **Quota & Model Controls** | Desktop UI controls | **Live Model Quota Ring Gauge**, instant model switcher, quick `/` slash-command picker, interactive tool-approval & queue docks |
| **Media & Reader UX** | Basic browser links | **Fullscreen Markdown / Artifact Reader** + **iOS-Safe Image Lightbox** (swipe-down dismiss, native Share-to-Photos, zero PWA navigation trap) + direct camera/photo upload |
| **Windows + Tailscale Setup** | Linux/systemd focus | **Turnkey Windows PowerShell / VBS / BAT Scripts** — auto-detects Tailscale/EasyTier IP, hidden background auto-restart daemon, dual-relay launcher (`8421` + `8422`) |

---

## Core Architecture Highlights

- **Zero External npm Dependencies**: Server and mobile PWA run strictly on **Node.js `>= 22`** standard library and vanilla browser APIs (only the optional `h3-edge` HTTP/3 proxy uses Go).
- **Ultra-Fast Mobile Cold Start**:
  - Dedicated `/m` App Shell + scoped Service Worker cache + monotonic IndexedDB snapshot cache (`agy-mobile-app-v1`).
  - Classic `/` desktop SPA still retains 4-layer cold-start acceleration (`#root:empty` shell + SW + IDB + stream prefetch) and automatic CSRF refresh.
- **Transport & Reliability**: Built-in `node:http2` + WSS with pooled RFC 7692 `permessage-deflate` compression, optional Go HTTP/3 + WebTransport edge proxy (`--http3`) with Happy Eyeballs fallback, HTTP/2 PING & TCP Keep-Alive, and VAPID + RFC 8291 encrypted Web Push notifications.
- **Defense-in-Depth Project Isolation**: When `--scope-project <name-or-uuid>` is active, both HTTP Connect-JSON streams and WebSocket frames are filtered server-side, `StartCascade` is automatically bound to the target project, project-level mutations (`CreateProject`, `DeleteProject`, etc.) are blocked, and `/voice/ws` & `/relay-files/` enforce the same boundary.

---

## How It Works & Private Network Setup (3-Minute Remote Access)

### How It Works
- **Host PC Stays On**: Your computer runs **Google Antigravity** and this lightweight background relay (`agy-web-relay.mjs`). Your phone or tablet acts as a zero-compute remote terminal (works on **iPhone, iPad, Android phones, and Android tablets**).
- **100% Direct & Private (Zero Third-Party Cloud)**: All traffic travels directly between your own devices over a private encrypted virtual LAN + locally generated self-signed HTTPS CA certificate. Zero third-party relay servers, zero npm dependencies.

### Remote Tunneling Options (No VPS / No Public IP Needed)

| Scenario | Recommended Setup | Steps |
|---|---|---|
| **Outside (5G / Office / Travel) — Recommended** | **Tailscale** (free personal plan, WireGuard P2P encryption) | 1. Install [Tailscale](https://tailscale.com/download) on both your host PC and phone/tablet.<br>2. Sign in with the **same account** and turn Tailscale ON on both devices.<br>3. Your PC gets a stable private `100.x.x.x` IP — `start-relay.ps1` detects it automatically! |
| **Outside (Mainland China / No Foreign App Store ID)** | **EasyTier** (free, open-source mesh VPN) | Join both your PC and phone/tablet to the same private EasyTier network (`10.126.126.x` or `100.64.x.x`), then run with `--wait-easytier` or `--bind <your-easytier-ip>`. |
| **Home Wi-Fi Only** | **Direct LAN IP** (no VPN app needed) | Find your PC's local IP (e.g., `192.168.1.50`) and start with `--bind 192.168.1.50`. |

---

## Quick Start

### Prerequisites

- **Node.js `>= 22.0.0`**
- **OpenSSL** in `PATH` (for first-time self-signed local CA certificate generation; on Windows, Git for Windows includes `openssl.exe`)
- **Tailscale** or **EasyTier** running on both your host computer and your iPhone / iPad
- **Google Antigravity** running on the host computer

### Option A: Windows One-Click Setup (Recommended for Tailscale)

1. Clone this repository:
   ```powershell
   git clone https://github.com/Standdy19/antigravity-pocket.git
   cd antigravity-pocket
   ```
2. Start the relay (auto-detects your Tailscale IPv4 address):
   - **Interactive console**: Double-click `启动手机远程中继.bat` (or run `.\start-relay.ps1 -NoAuth`)
   - **Silent hidden background service (auto-restarts on exit)**: Double-click `start-relay-hidden.vbs` (you can place a shortcut to it in `shell:startup` for automatic login startup)
3. Connect from iPhone / iPad (with Tailscale enabled):
   - **First-time HTTPS CA trust**: Open `https://<your-tailscale-ip>:8421/setup` in Safari, download & install the profile in **Settings → General → VPN & Device Management**, then enable full trust in **Settings → General → About → Certificate Trust Settings**.
   - **Daily use (Native-feel PWA)**: Open `https://<your-tailscale-ip>:8421/m` in Safari → tap **Share → Add to Home Screen**.
   - **Optional Web Push**: Open `https://<your-tailscale-ip>:8421/push` from the Home Screen PWA to subscribe to task completion / waiting alerts.

### Option B: Secondary Isolated Relay (Share One Project on Port `8422`)

Want to give a family member, collaborator, or secondary device access to **only one specific Antigravity project** without exposing your other projects or personal email?

1. Copy `phone-b-project.example.txt` to `phone-b-project.txt` and put your exact Antigravity project name (or project UUID) on the active line.
2. Start the isolated secondary relay:
   - **Windows**: Double-click `启动手机B隔离中继.bat` (interactive) or `start-relay-phone-b-hidden.vbs` (silent background).
   - **CLI (any OS)**:
     ```bash
     node agy-web-relay.mjs --bind <your-tailscale-ip> --port 8422 --scope-project "Your Project Name"
     ```
3. Point the secondary phone/iPad to `https://<your-tailscale-ip>:8422/m`.

### Option C: macOS / Linux CLI

```bash
git clone https://github.com/Standdy19/antigravity-pocket.git
cd antigravity-pocket

# With Basic Auth (default)
node agy-web-relay.mjs --bind <your-tailscale-or-easytier-ip> --port 8421

# On a trusted private Tailscale/EasyTier tailnet only:
node agy-web-relay.mjs --bind <your-tailscale-or-easytier-ip> --no-auth --port 8421
```

Optional Go HTTP/3 + WebTransport edge proxy:

```bash
npm run build:h3
node agy-web-relay.mjs --wait-easytier --no-auth --port 8421 --http3
```

---

## Security Notice

> **IMPORTANT**: The `--no-auth` flag disables HTTP Basic Auth (helpful on iOS Safari where self-signed certificates + HTTP 401 Basic Auth can stall `/setup` and PWA assets). **ONLY use `--no-auth` when bound exclusively to a private Tailscale / EasyTier virtual LAN interface (`--bind 100.x.x.x`). NEVER expose a `--no-auth` relay directly to the public internet.**

---

## Routes Reference

| Path | Purpose |
|---|---|
| `/m` and `/m/c/<uuid>` | **Native-feel iOS / iPadOS Mobile PWA** (recommended for phones & tablets) |
| `/m/api/*` | Slim JSON & SSE backend endpoints powering the mobile PWA |
| `/voice/ws` | Bidirectional real-time voice chat WebSocket bridge |
| `/relay-files/*` | Project file manager API (`roots`, `list`, `upload`, `download`, `mkdir`, `delete`) |
| `/` and `/c/<uuid>` | Classic patched Antigravity desktop SPA proxy |
| `/setup` and `/ca.crt` | Mobile HTTPS root CA certificate installer & direct `.crt` download |
| `/push` | Multi-device Web Push subscription manager & test trigger |
| `/relay-health` | Local `language_server` discovery status (`200` / `503`) |
| `/_relay_local/<proto>/<port>/` | Reverse proxy for local dev servers with path & iframe rewriting |

---

## Checks & Automated Tests

```bash
npm run check
npm test
```

All 45 unit & end-to-end tests cover the mobile PWA shell & slim API, single-project hard isolation (HTTP Connect-JSON + WS + file manager + Web Push), IndexedDB/SW caching, WebSocket deflate pooling, and VAPID/RFC 8291 encryption.

## Additional Documentation

- [CLI Options, Environment Variables & systemd Deployment](./docs/configuration.md)
- [Architecture, Request Pipeline & Multi-Layer Cache](./docs/architecture.md)
- [Mobile PWA, CA Certificates, Web Push & Plugin Bridges](./docs/mobile-pwa.md)

## License

[MIT](./LICENSE) — Original work by `agy-web-relay` contributors (`xihale/agy-web-relay`), enhancements by `Standdy19`.
