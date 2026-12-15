export function renderSetupHtml(bindIp, port) {
  const origin = `https://${bindIp}:${port}`;
  return `<!doctype html>
<html lang="zh-CN">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover" />
  <title>Antigravity 手机端配置</title>
  <style>
    :root { color-scheme: dark light; }
    body {
      margin: 0;
      padding:
        calc(24px + env(safe-area-inset-top, 0px))
        calc(18px + env(safe-area-inset-right, 0px))
        calc(24px + env(safe-area-inset-bottom, 0px))
        calc(18px + env(safe-area-inset-left, 0px));
      background: #0b0b0f; color: #e4e4e7;
      font: 15px/1.6 system-ui, -apple-system, sans-serif;
      max-width: 560px; margin-inline: auto;
      box-sizing: border-box;
    }
    h1 { font-size: 20px; margin: 0 0 12px; color: #fff; }
    h2 { font-size: 14px; margin: 14px 0 6px; color: #c4c4d4; }
    .card {
      background: #14141c; border: 1px solid #27273a;
      border-radius: 14px; padding: 16px; margin-bottom: 14px;
    }
    a.btn {
      display: inline-block; padding: 11px 16px; border-radius: 10px;
      background: #7aa2f7; color: #0b0b0f; font-weight: 600;
      text-decoration: none; margin-top: 8px; margin-right: 8px;
    }
    a.btn.sec { background: #27273a; color: #e4e4e7; }
    ol { padding-left: 20px; margin: 8px 0 0; }
    li { margin-bottom: 4px; }
    code {
      background: #1e1e2c; padding: 2px 6px; border-radius: 6px;
      font-size: 13px; overflow-wrap: anywhere;
    }
    @media (prefers-color-scheme: light) {
      body { background: #f8fafc; color: #18181b; }
      h1 { color: #09090b; }
      h2 { color: #3f3f46; }
      .card { background: #ffffff; border-color: #e4e4e7; }
      a.btn.sec { background: #e4e4e7; color: #18181b; }
      code { background: #f1f5f9; }
    }
  </style>
</head>
<body>
  <h1>Antigravity EasyTier 手机端指引</h1>
  <div class="card">
    <strong>1. 安装本地根证书（消除浏览器安全警告、启用独立全屏 App）</strong>
    <p>本机中继使用专属私有 CA 签发 <code>${bindIp}</code> 证书。安装并信任根证书后，浏览器与 PWA 才能正常启用 Service Worker 与离线缓存：</p>
    <a class="btn" href="/ca.crt" download="agy-relay-ca.crt">下载 CA 证书 (agy-relay-ca.crt)</a>
    <h2>Android（Chrome / Via）</h2>
    <ol>
      <li>点击上方按钮下载证书文件。</li>
      <li>打开手机 <strong>设置 → 安全与隐私 → 更多安全设置 → 加密与凭据 → 安装证书 → CA 证书</strong>，选择刚下载的文件安装。</li>
      <li>返回浏览器重新打开 <code>${origin}/</code>，并在菜单里选择“添加到主屏幕 / 安装应用”。</li>
    </ol>
    <h2>iOS / iPadOS（Safari）</h2>
    <ol>
      <li>使用 Safari 点击上方按钮下载配置描述文件，弹窗提示时点击<strong>允许</strong>。</li>
      <li>打开 <strong>设置 → 已下载描述文件</strong>（或 <strong>设置 → 通用 → VPN 与设备管理</strong>）安装该 CA 证书。</li>
      <li>打开 <strong>设置 → 通用 → 关于本机 → 证书信任设置（Certificate Trust Settings）</strong>，开启对该根证书的<strong>完全信任</strong>。</li>
      <li>返回 Safari 重新打开 <code>${origin}/</code>，点击分享按钮 → <strong>添加到主屏幕</strong>。</li>
    </ol>
  </div>
  <div class="card">
    <strong>2. 多设备后台推送（Web Push，静默通知）</strong>
    <p>添加主屏幕后，可在任意多台手机/电脑设备上分别订阅后台推送，锁屏或切后台时也能收到任务完成与待确认提醒：</p>
    <a class="btn sec" href="/push">管理推送设备与测试</a>
  </div>
  <div class="card">
    <strong>3. 项目大文件收发（不限数量与大小）</strong>
    <p>突破对话附件限制，批量上传原图、PDF、Word、Excel、压缩包到项目目录，或把电脑上生成的文件下载回手机：</p>
    <a class="btn sec" href="/files">打开项目文件收发</a>
  </div>
  <div class="card">
    <strong>4. 直接进入工作台</strong>
    <p>如果已经在当前设备信任过根证书，可以直接进入：</p>
    <a class="btn sec" href="/">打开 Antigravity</a>
  </div>
</body>
</html>`;
}

export function renderPushHtml() {
  return `<!doctype html>
<html lang="zh-CN">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover" />
  <title>Antigravity 后台推送管理</title>
  <link rel="manifest" href="/manifest.webmanifest" crossorigin="use-credentials" />
  <link rel="icon" type="image/png" sizes="192x192" href="/relay-icon-192.png" />
  <style>
    :root { color-scheme: dark light; }
    body {
      margin: 0;
      padding:
        calc(24px + env(safe-area-inset-top, 0px))
        calc(18px + env(safe-area-inset-right, 0px))
        calc(24px + env(safe-area-inset-bottom, 0px))
        calc(18px + env(safe-area-inset-left, 0px));
      background: #0b0b0f; color: #e4e4e7;
      font: 15px/1.6 system-ui, -apple-system, sans-serif;
      max-width: 600px; margin-inline: auto;
      box-sizing: border-box;
    }
    h1 { font-size: 20px; margin: 0 0 12px; color: #fff; }
    .card {
      background: #14141c; border: 1px solid #27273a;
      border-radius: 14px; padding: 16px; margin-bottom: 14px;
    }
    .row { display: flex; flex-wrap: wrap; gap: 8px; align-items: center; margin-top: 10px; }
    button, a.btn {
      display: inline-block; padding: 9px 14px; border-radius: 10px;
      border: 0; cursor: pointer; font: 600 14px/1.2 system-ui, -apple-system, sans-serif;
      background: #7aa2f7; color: #0b0b0f; text-decoration: none;
    }
    button.sec, a.btn.sec { background: #27273a; color: #e4e4e7; }
    button.danger { background: #5a222b; color: #fecdd3; padding: 6px 10px; font-size: 12px; }
    button:disabled { opacity: 0.55; cursor: not-allowed; }
    input[type="text"] {
      width: 100%; box-sizing: border-box; padding: 10px 12px; border-radius: 10px;
      border: 1px solid #303048; background: #0f0f16; color: #fff; font-size: 16px;
      margin-top: 8px;
    }
    .muted { color: #a1a1aa; font-size: 13px; }
    .pill {
      display: inline-block; padding: 2px 8px; border-radius: 999px;
      font-size: 12px; background: #27273a; color: #e4e4e7; margin-right: 6px;
    }
    .pill.ok { background: rgba(34, 197, 94, 0.2); color: #86efac; }
    .pill.warn { background: rgba(245, 158, 11, 0.2); color: #fcd34d; }
    .pill.err { background: rgba(239, 68, 68, 0.2); color: #fca5a5; }
    .dev {
      display: flex; justify-content: space-between; align-items: center; gap: 10px;
      padding: 10px 0; border-top: 1px solid #232334;
    }
    .dev:first-child { border-top: 0; padding-top: 0; }
    .dev-title { font-weight: 600; font-size: 14px; }
    .msg { margin-top: 10px; font-size: 13px; white-space: pre-wrap; }
    @media (prefers-color-scheme: light) {
      body { background: #f8fafc; color: #18181b; }
      h1 { color: #09090b; }
      .card { background: #ffffff; border-color: #e4e4e7; }
      button.sec, a.btn.sec { background: #e4e4e7; color: #18181b; }
      input[type="text"] { background: #fff; color: #18181b; border-color: #d4d4d8; }
      .muted { color: #52525b; }
      .pill { background: #e4e4e7; color: #18181b; }
      .pill.ok { background: #dcfce7; color: #166534; }
      .pill.warn { background: #fef3c7; color: #92400e; }
      .pill.err { background: #fee2e2; color: #991b1b; }
      .dev { border-top-color: #e4e4e7; }
    }
  </style>
</head>
<body>
  <h1>Antigravity 多设备后台推送</h1>
  <div class="card">
    <strong>当前设备</strong>
    <div id="env-status" class="row"></div>
    <p id="ios-hint" class="muted" style="display:none">
      检测到 iOS 浏览器标签页模式：请先点底部分享按钮 → <strong>添加到主屏幕</strong>，然后从主屏幕图标打开再开启推送。
    </p>
    <label for="device-label" class="muted" style="display:block;margin-top:10px">设备名称（方便区分多台设备）</label>
    <input id="device-label" type="text" maxlength="64" placeholder="例如：主力 iPhone / 备用 Android" />
    <div class="row">
      <button id="btn-enable" type="button">开启 / 更新当前设备推送</button>
      <button id="btn-test" type="button" class="sec">发送测试推送（全部设备）</button>
      <button id="btn-disable" type="button" class="sec" style="display:none">取消当前设备</button>
    </div>
    <div id="action-msg" class="msg muted"></div>
  </div>
  <div class="card">
    <strong>已订阅设备（<span id="dev-count">0</span>）</strong>
    <div id="dev-list" style="margin-top:10px" class="muted">加载中…</div>
  </div>
  <div class="row">
    <a class="btn sec" href="/">返回 Antigravity</a>
    <a class="btn sec" href="/setup">证书与安装指引</a>
  </div>
  <script>
    const envEl = document.getElementById('env-status');
    const iosHintEl = document.getElementById('ios-hint');
    const labelInput = document.getElementById('device-label');
    const btnEnable = document.getElementById('btn-enable');
    const btnTest = document.getElementById('btn-test');
    const btnDisable = document.getElementById('btn-disable');
    const msgEl = document.getElementById('action-msg');
    const countEl = document.getElementById('dev-count');
    const listEl = document.getElementById('dev-list');

    function detectDefaultLabel() {
      const ua = navigator.userAgent || '';
      const os = /iPhone/.test(ua) ? 'iPhone' : /iPad/.test(ua) ? 'iPad' : /Android/.test(ua) ? 'Android' : /Mac/.test(ua) ? 'macOS' : /Windows/.test(ua) ? 'Windows' : 'Linux';
      const br = /Edg/.test(ua) ? 'Edge' : /Chrome|CriOS/.test(ua) ? 'Chrome' : /Firefox|FxiOS/.test(ua) ? 'Firefox' : /Safari/.test(ua) ? 'Safari' : '';
      const isPwa = window.matchMedia?.('(display-mode: standalone)')?.matches || navigator.standalone === true;
      return [os, br, isPwa ? 'PWA' : ''].filter(Boolean).join(' · ');
    }
    labelInput.value = detectDefaultLabel();

    function urlBase64ToUint8Array(base64String) {
      const padding = '='.repeat((4 - (base64String.length % 4)) % 4);
      const base64 = (base64String + padding).replace(/-/g, '+').replace(/_/g, '/');
      const raw = atob(base64);
      const out = new Uint8Array(raw.length);
      for (let i = 0; i < raw.length; i++) out[i] = raw.charCodeAt(i);
      return out;
    }

    function pill(text, cls) {
      const s = document.createElement('span');
      s.className = 'pill ' + (cls || '');
      s.textContent = text;
      return s;
    }

    function fmtTime(ts) {
      if (!ts) return '未推送过';
      return new Date(ts).toLocaleString();
    }

    function withTimeout(promise, ms, msg) {
      return Promise.race([
        promise,
        new Promise((_, reject) => setTimeout(() => reject(new Error(msg)), ms)),
      ]);
    }

    async function ensureSwReg() {
      const reg = await withTimeout(
        navigator.serviceWorker.register('/sw.js'),
        6000,
        'Service Worker 注册超时（请确认已安装并完全信任 CA 根证书）',
      );
      if (reg && reg.active) return reg;
      return withTimeout(
        navigator.serviceWorker.ready,
        6000,
        'Service Worker 未激活（请刷新页面后重试）',
      );
    }

    async function getCurrentSub() {
      if (!('serviceWorker' in navigator) || !('PushManager' in window)) return null;
      const reg = await ensureSwReg();
      return withTimeout(reg.pushManager.getSubscription(), 4000, '读取订阅超时');
    }

    async function refreshStatus() {
      envEl.innerHTML = '';
      const isSecure = window.isSecureContext;
      const hasSw = 'serviceWorker' in navigator;
      const hasPush = 'PushManager' in window;
      const hasNotif = typeof Notification !== 'undefined';
      const perm = hasNotif ? Notification.permission : 'unsupported';
      const isStandalone = window.matchMedia?.('(display-mode: standalone)')?.matches || navigator.standalone === true;
      const isIos = /iPhone|iPad|iPod/i.test(navigator.userAgent || '');

      envEl.append(
        pill(isSecure ? 'HTTPS 安全上下文' : '非安全上下文', isSecure ? 'ok' : 'err'),
        pill(hasSw && hasPush ? '支持 Web Push' : '不支持 Web Push', hasSw && hasPush ? 'ok' : 'warn'),
        pill('通知权限: ' + perm, perm === 'granted' ? 'ok' : perm === 'denied' ? 'err' : 'warn'),
      );
      if (isIos && !isStandalone) iosHintEl.style.display = 'block';

      let currentEndpoint = '';
      try {
        const sub = await getCurrentSub();
        currentEndpoint = sub?.endpoint || '';
        btnDisable.style.display = sub ? 'inline-block' : 'none';
      } catch {}

      const r = await fetch('/relay-push/status', {
        method: 'POST',
        credentials: 'same-origin',
        cache: 'no-store',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ endpoint: currentEndpoint }),
      });
      const data = await r.json();
      countEl.textContent = String(data.count || 0);
      listEl.innerHTML = '';
      if (!Array.isArray(data.devices) || data.devices.length === 0) {
        listEl.textContent = '暂无已订阅设备。';
        return;
      }
      for (const dev of data.devices) {
        const row = document.createElement('div');
        row.className = 'dev';
        const info = document.createElement('div');
        const title = document.createElement('div');
        title.className = 'dev-title';
        title.textContent = dev.deviceLabel + (dev.isCurrent ? '（当前设备）' : '');
        const meta = document.createElement('div');
        meta.className = 'muted';
        meta.textContent = 'ID: ' + dev.id + ' · 最近成功: ' + fmtTime(dev.lastSuccessAt) + (dev.lastError ? ' · 错误: ' + dev.lastError : '');
        info.append(title, meta);

        const rm = document.createElement('button');
        rm.type = 'button';
        rm.className = 'danger';
        rm.textContent = '移除';
        rm.addEventListener('click', async () => {
          rm.disabled = true;
          await fetch('/relay-push/unsubscribe', {
            method: 'POST',
            credentials: 'same-origin',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ id: dev.id }),
          });
          await refreshStatus();
        });
        row.append(info, rm);
        listEl.appendChild(row);
      }
    }

    btnEnable.addEventListener('click', async () => {
      msgEl.textContent = '1/5 正在请求通知权限…';
      btnEnable.disabled = true;
      try {
        if (!('serviceWorker' in navigator) || !('PushManager' in window) || typeof Notification === 'undefined') {
          throw new Error('当前浏览器/标签页不支持 Web Push');
        }
        const perm = await Notification.requestPermission();
        if (perm !== 'granted') throw new Error('通知权限状态: ' + perm);
        msgEl.textContent = '2/5 正在注册 Service Worker…';
        const reg = await ensureSwReg();
        let sub = await withTimeout(reg.pushManager.getSubscription(), 4000, '读取现有订阅超时');
        if (!sub) {
          msgEl.textContent = '3/5 正在获取 VAPID 公钥…';
          const kr = await withTimeout(
            fetch('/relay-push/vapid-public-key', { credentials: 'same-origin', cache: 'no-store' }),
            5000,
            '获取 VAPID 公钥超时',
          );
          const { publicKey } = await kr.json();
          msgEl.textContent = '4/5 正在向浏览器推送服务注册（FCM / APNs）…';
          sub = await withTimeout(
            reg.pushManager.subscribe({
              userVisibleOnly: true,
              applicationServerKey: urlBase64ToUint8Array(publicKey),
            }),
            12000,
            '向浏览器推送服务注册超时：Android/Chrome 需能连通 Google FCM，iOS 需用主屏幕 PWA 连通 Apple APNs',
          );
        }
        msgEl.textContent = '5/5 正在保存设备订阅…';
        const sr = await withTimeout(
          fetch('/relay-push/subscribe', {
            method: 'POST',
            credentials: 'same-origin',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ subscription: sub.toJSON(), deviceLabel: labelInput.value }),
          }),
          5000,
          '保存订阅到中继超时',
        );
        const res = await sr.json();
        if (!sr.ok) throw new Error(res.error || '订阅保存失败');
        msgEl.textContent = '已订阅当前设备（' + res.deviceLabel + '），当前共 ' + res.count + ' 台设备。';
        await refreshStatus();
      } catch (err) {
        msgEl.textContent = '开启失败: ' + (err?.message || err);
      } finally {
        btnEnable.disabled = false;
      }
    });

    btnDisable.addEventListener('click', async () => {
      msgEl.textContent = '';
      btnDisable.disabled = true;
      try {
        const sub = await getCurrentSub();
        if (sub) {
          const endpoint = sub.endpoint;
          await sub.unsubscribe().catch(() => {});
          await fetch('/relay-push/unsubscribe', {
            method: 'POST',
            credentials: 'same-origin',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ endpoint }),
          });
        }
        msgEl.textContent = '已取消当前设备订阅。';
        await refreshStatus();
      } catch (err) {
        msgEl.textContent = '取消失败: ' + (err?.message || err);
      } finally {
        btnDisable.disabled = false;
      }
    });

    btnTest.addEventListener('click', async () => {
      msgEl.textContent = '正在向所有已订阅设备发送测试推送…';
      btnTest.disabled = true;
      try {
        const r = await fetch('/relay-push/test', {
          method: 'POST',
          credentials: 'same-origin',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ title: 'Antigravity 测试通知', body: '后台静默 Web Push 通道正常' }),
        });
        const data = await r.json();
        const details = (data.results || []).map((x) => x.deviceLabel + ': ' + (x.ok ? '成功 (' + x.status + ')' : x.error)).join('\\n');
        msgEl.textContent = data.total === 0
          ? '没有已订阅设备，请先点击“开启当前设备推送”。'
          : '发送完成：成功 ' + data.sent + ' / ' + data.total + (data.pruned ? '（已自动清理 ' + data.pruned + ' 个失效订阅）' : '') + (details ? '\\n' + details : '');
        await refreshStatus();
      } catch (err) {
        msgEl.textContent = '测试发送失败: ' + (err?.message || err);
      } finally {
        btnTest.disabled = false;
      }
    });

    refreshStatus().catch((err) => {
      msgEl.textContent = '加载失败: ' + (err?.message || err);
    });
  </script>
</body>
</html>`;
}

export function renderFilesHtml() {
  return `<!doctype html>
<html lang="zh-CN">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover" />
  <title>Antigravity 项目文件收发</title>
  <link rel="manifest" href="/manifest.webmanifest" crossorigin="use-credentials" />
  <link rel="icon" type="image/png" sizes="192x192" href="/relay-icon-192.png" />
  <style>
    :root { color-scheme: dark light; }
    body {
      margin: 0;
      padding:
        calc(18px + env(safe-area-inset-top, 0px))
        calc(16px + env(safe-area-inset-right, 0px))
        calc(28px + env(safe-area-inset-bottom, 0px))
        calc(16px + env(safe-area-inset-left, 0px));
      background: #0b0b0f; color: #e4e4e7;
      font: 15px/1.55 system-ui, -apple-system, sans-serif;
      max-width: 680px; margin-inline: auto;
      box-sizing: border-box;
    }
    .topbar { display: flex; align-items: center; justify-content: space-between; gap: 10px; margin-bottom: 14px; }
    h1 { font-size: 19px; margin: 0; color: #fff; }
    .card {
      background: #14141c; border: 1px solid #27273a;
      border-radius: 14px; padding: 14px; margin-bottom: 12px;
    }
    .row { display: flex; flex-wrap: wrap; gap: 8px; align-items: center; }
    button, a.btn {
      display: inline-flex; align-items: center; justify-content: center; gap: 6px;
      padding: 9px 13px; border-radius: 10px; border: 0; cursor: pointer;
      font: 600 14px/1.2 system-ui, -apple-system, sans-serif;
      background: #7aa2f7; color: #0b0b0f; text-decoration: none;
      -webkit-tap-highlight-color: transparent;
    }
    button.sec, a.btn.sec { background: #27273a; color: #e4e4e7; }
    button.sm, a.btn.sm { padding: 6px 10px; font-size: 12px; border-radius: 8px; }
    button.danger { background: #5a222b; color: #fecdd3; }
    button:disabled { opacity: 0.5; cursor: not-allowed; }
    select {
      width: 100%; box-sizing: border-box; padding: 10px 12px; border-radius: 10px;
      border: 1px solid #303048; background: #0f0f16; color: #fff; font-size: 15px;
      margin-top: 6px;
    }
    .muted { color: #a1a1aa; font-size: 12.5px; }
    .pathbar {
      font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
      font-size: 12px; color: #a1a1aa; word-break: break-all; margin-top: 6px;
    }
    .progress-wrap {
      margin-top: 10px; background: #0f0f16; border: 1px solid #27273a;
      border-radius: 10px; padding: 10px; display: none;
    }
    .bar-bg { height: 7px; border-radius: 999px; background: #27273a; overflow: hidden; margin-top: 6px; }
    .bar-fg { height: 100%; width: 0%; background: #7aa2f7; transition: width 120ms linear; }
    .result-box {
      margin-top: 10px; padding: 10px; border-radius: 10px;
      background: rgba(34, 197, 94, 0.12); border: 1px solid rgba(34, 197, 94, 0.35);
      display: none; font-size: 13px;
    }
    .entry {
      display: flex; align-items: center; justify-content: space-between; gap: 10px;
      padding: 10px 0; border-top: 1px solid #232334;
    }
    .entry:first-child { border-top: 0; padding-top: 4px; }
    .entry-main { min-width: 0; flex: 1; }
    .entry-name {
      font-weight: 600; font-size: 14px; word-break: break-all;
      color: #fff; cursor: pointer;
    }
    .entry-meta { color: #a1a1aa; font-size: 12px; margin-top: 2px; }
    .entry-actions { display: flex; flex-wrap: wrap; gap: 6px; flex-shrink: 0; }
    .crumbs { display: flex; flex-wrap: wrap; gap: 6px; align-items: center; margin-top: 8px; }
    .crumb {
      background: #222232; color: #e4e4e7; border: 0; border-radius: 7px;
      padding: 4px 8px; font-size: 12px; cursor: pointer;
    }
    .toast {
      position: fixed; left: 50%; bottom: calc(20px + env(safe-area-inset-bottom, 0px));
      transform: translateX(-50%); background: #1e293b; color: #fff;
      padding: 8px 14px; border-radius: 999px; font-size: 13px;
      box-shadow: 0 8px 24px rgba(0,0,0,0.4); opacity: 0; pointer-events: none;
      transition: opacity 180ms ease; z-index: 999;
    }
    .toast.show { opacity: 1; }
    @media (prefers-color-scheme: light) {
      body { background: #f8fafc; color: #18181b; }
      h1, .entry-name { color: #09090b; }
      .card { background: #ffffff; border-color: #e4e4e7; }
      button.sec, a.btn.sec, .crumb { background: #e4e4e7; color: #18181b; }
      select, .progress-wrap { background: #f8fafc; color: #18181b; border-color: #d4d4d8; }
      .muted, .pathbar, .entry-meta { color: #52525b; }
      .entry { border-top-color: #e4e4e7; }
    }
  </style>
</head>
<body>
  <div class="topbar">
    <h1>项目文件收发</h1>
    <a class="btn sec sm" href="/">← 返回对话</a>
  </div>

  <div class="card">
    <div style="display:flex;justify-content:space-between;align-items:center;gap:8px;">
      <strong>目标项目目录</strong>
      <span id="scope-pill" class="muted"></span>
    </div>
    <select id="root-select" style="display:none"></select>
    <div id="root-single" style="margin-top:6px;font-weight:600;display:none"></div>
    <div id="full-dir" class="pathbar">加载中…</div>
  </div>

  <div class="card">
    <strong>批量 / 大文件上传（不限数量，单文件最高 500MB）</strong>
    <p class="muted" style="margin:4px 0 10px">直传到电脑项目目录，突破对话附件限制；传完一键复制路径发给 Agent 即可直接读取。</p>
    <div class="row">
      <button id="btn-pick-media" type="button">选照片 / 视频（多选）</button>
      <button id="btn-pick-files" type="button" class="sec">选文档 / 大文件（多选）</button>
    </div>
    <label class="muted" style="display:flex;align-items:center;gap:6px;margin-top:10px;cursor:pointer">
      <input id="chk-cur-dir" type="checkbox" />
      <span>上传到下方当前浏览目录（不勾选则自动归档到 uploads/今天日期/）</span>
    </label>
    <input id="inp-media" type="file" accept="image/*,video/*" multiple style="display:none" />
    <input id="inp-files" type="file" multiple style="display:none" />

    <div id="progress-wrap" class="progress-wrap">
      <div id="progress-text" style="font-size:13px;font-weight:600">准备上传…</div>
      <div class="bar-bg"><div id="progress-bar" class="bar-fg"></div></div>
    </div>

    <div id="result-box" class="result-box">
      <div id="result-summary" style="font-weight:600;margin-bottom:8px"></div>
      <div class="row">
        <button id="btn-copy-prompt" type="button" class="sm">复制给 Agent 的指令</button>
        <a class="btn sec sm" href="/">回对话粘贴发送</a>
      </div>
    </div>
  </div>

  <div class="card">
    <div style="display:flex;justify-content:space-between;align-items:center;gap:8px;flex-wrap:wrap">
      <strong>项目文件浏览与下载</strong>
      <div class="row">
        <button id="btn-mkdir" type="button" class="sec sm">+ 新建目录</button>
        <button id="btn-refresh" type="button" class="sec sm">刷新</button>
      </div>
    </div>
    <div id="crumbs" class="crumbs"></div>
    <div id="file-list" style="margin-top:8px" class="muted">加载中…</div>
  </div>

  <div id="toast" class="toast"></div>

  <script>
    const STORAGE_ROOT_KEY = 'agy_relay_files_root_v1';
    const rootSelect = document.getElementById('root-select');
    const rootSingle = document.getElementById('root-single');
    const scopePill = document.getElementById('scope-pill');
    const fullDirEl = document.getElementById('full-dir');
    const chkCurDir = document.getElementById('chk-cur-dir');
    const inpMedia = document.getElementById('inp-media');
    const inpFiles = document.getElementById('inp-files');
    const progressWrap = document.getElementById('progress-wrap');
    const progressText = document.getElementById('progress-text');
    const progressBar = document.getElementById('progress-bar');
    const resultBox = document.getElementById('result-box');
    const resultSummary = document.getElementById('result-summary');
    const btnCopyPrompt = document.getElementById('btn-copy-prompt');
    const crumbsEl = document.getElementById('crumbs');
    const fileListEl = document.getElementById('file-list');
    const toastEl = document.getElementById('toast');

    let roots = [];
    let currentRootId = '';
    let currentPath = '';
    let lastUploadedPrompt = '';
    let toastTimer = 0;

    function showToast(msg) {
      toastEl.textContent = msg;
      toastEl.classList.add('show');
      if (toastTimer) clearTimeout(toastTimer);
      toastTimer = setTimeout(() => toastEl.classList.remove('show'), 2200);
    }

    function fmtSize(n) {
      if (!Number.isFinite(n) || n < 0) return '';
      if (n < 1024) return n + ' B';
      if (n < 1024 * 1024) return (n / 1024).toFixed(1) + ' KB';
      if (n < 1024 * 1024 * 1024) return (n / (1024 * 1024)).toFixed(1) + ' MB';
      return (n / (1024 * 1024 * 1024)).toFixed(2) + ' GB';
    }

    function fmtTime(ms) {
      if (!ms) return '';
      const d = new Date(ms);
      const pad = (x) => String(x).padStart(2, '0');
      return (d.getMonth() + 1) + '-' + pad(d.getDate()) + ' ' + pad(d.getHours()) + ':' + pad(d.getMinutes());
    }

    async function copyText(text) {
      try {
        if (navigator.clipboard && navigator.clipboard.writeText) {
          await navigator.clipboard.writeText(text);
          showToast('已复制到剪贴板');
          return true;
        }
      } catch {}
      try {
        const ta = document.createElement('textarea');
        ta.value = text;
        ta.style.position = 'fixed';
        ta.style.opacity = '0';
        document.body.appendChild(ta);
        ta.focus();
        ta.select();
        document.execCommand('copy');
        ta.remove();
        showToast('已复制到剪贴板');
        return true;
      } catch {
        showToast('复制失败，请手动复制');
        return false;
      }
    }

    function buildPromptForUploads(uploaded) {
      if (!uploaded.length) return '';
      if (uploaded.length === 1) {
        const f = uploaded[0];
        return '我已上传文件到项目目录：' + f.fullPath + '（相对路径 ' + f.relPath + '），请查看并处理。';
      }
      const firstDir = uploaded[0].relPath.includes('/')
        ? uploaded[0].relPath.slice(0, uploaded[0].relPath.lastIndexOf('/'))
        : '';
      const lines = uploaded.slice(0, 20).map((f) => '- ' + f.relPath);
      if (uploaded.length > 20) lines.push('- ... 等共 ' + uploaded.length + ' 个文件');
      return '我已批量上传 ' + uploaded.length + ' 个文件到项目目录' + (firstDir ? '（' + firstDir + '/）' : '') + '：\\n' + lines.join('\\n') + '\\n请查看并处理。';
    }

    function uploadSingleFile(file, targetDir, onProgress) {
      return new Promise((resolve, reject) => {
        const xhr = new XMLHttpRequest();
        const url =
          '/relay-files/upload?root=' + encodeURIComponent(currentRootId) +
          '&dir=' + encodeURIComponent(targetDir) +
          '&filename=' + encodeURIComponent(file.name || 'file');
        xhr.open('POST', url, true);
        xhr.setRequestHeader('Content-Type', 'application/octet-stream');
        xhr.upload.onprogress = (ev) => {
          if (ev.lengthComputable && ev.total > 0) onProgress(ev.loaded / ev.total);
        };
        xhr.onload = () => {
          try {
            const data = JSON.parse(xhr.responseText || '{}');
            if (xhr.status >= 200 && xhr.status < 300 && data.ok) resolve(data.file);
            else reject(new Error(data.error || 'HTTP ' + xhr.status));
          } catch {
            reject(new Error('HTTP ' + xhr.status));
          }
        };
        xhr.onerror = () => reject(new Error('网络中断'));
        xhr.onabort = () => reject(new Error('已取消'));
        xhr.send(file);
      });
    }

    async function handleSelectedFiles(fileList) {
      const list = Array.from(fileList || []);
      if (!list.length || !currentRootId) return;
      const targetDir = chkCurDir.checked ? currentPath : 'auto';
      progressWrap.style.display = 'block';
      resultBox.style.display = 'none';
      const uploaded = [];
      const failed = [];

      for (let i = 0; i < list.length; i++) {
        const f = list[i];
        progressText.textContent = '上传中 (' + (i + 1) + '/' + list.length + ')：' + f.name;
        progressBar.style.width = Math.round((i / list.length) * 100) + '%';
        try {
          const saved = await uploadSingleFile(f, targetDir, (ratio) => {
            const overall = ((i + ratio) / list.length) * 100;
            progressBar.style.width = Math.round(overall) + '%';
          });
          uploaded.push(saved);
        } catch (err) {
          failed.push(f.name + ': ' + (err?.message || err));
        }
      }

      progressBar.style.width = '100%';
      progressText.textContent = '上传结束：成功 ' + uploaded.length + ' 个' + (failed.length ? '，失败 ' + failed.length + ' 个' : '');
      if (uploaded.length > 0) {
        lastUploadedPrompt = buildPromptForUploads(uploaded);
        resultSummary.textContent =
          '已上传 ' + uploaded.length + ' 个文件到项目目录' +
          (failed.length ? '（失败: ' + failed.join('；') + '）' : '，可直接复制路径发给 Agent。');
        resultBox.style.display = 'block';
      } else if (failed.length) {
        showToast('上传失败: ' + failed[0]);
      }
      await loadDirectory(currentPath);
    }

    function isPreviewable(ext) {
      return ['.png', '.jpg', '.jpeg', '.gif', '.webp', '.svg', '.pdf', '.txt', '.md', '.json', '.csv', '.log', '.mp4', '.mov'].includes(ext);
    }

    function renderCrumbs(relPath) {
      crumbsEl.innerHTML = '';
      const rootBtn = document.createElement('button');
      rootBtn.type = 'button';
      rootBtn.className = 'crumb';
      rootBtn.textContent = '根目录';
      rootBtn.onclick = () => loadDirectory('');
      crumbsEl.appendChild(rootBtn);

      if (!relPath) return;
      const parts = relPath.split('/').filter(Boolean);
      let acc = '';
      for (const p of parts) {
        acc = acc ? acc + '/' + p : p;
        const target = acc;
        const sep = document.createElement('span');
        sep.className = 'muted';
        sep.textContent = '/';
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = 'crumb';
        btn.textContent = p;
        btn.onclick = () => loadDirectory(target);
        crumbsEl.append(sep, btn);
      }
    }

    async function loadDirectory(relPath) {
      if (!currentRootId) return;
      currentPath = relPath || '';
      renderCrumbs(currentPath);
      fileListEl.textContent = '加载中…';
      try {
        const r = await fetch(
          '/relay-files/list?root=' + encodeURIComponent(currentRootId) + '&path=' + encodeURIComponent(currentPath),
          { credentials: 'same-origin', cache: 'no-store' },
        );
        const data = await r.json();
        if (!r.ok) throw new Error(data.error || 'HTTP ' + r.status);
        fullDirEl.textContent = data.fullDir || '';
        fileListEl.innerHTML = '';

        if (data.parentPath !== null) {
          const upRow = document.createElement('div');
          upRow.className = 'entry';
          const main = document.createElement('div');
          main.className = 'entry-main';
          const name = document.createElement('div');
          name.className = 'entry-name';
          name.textContent = '↩ 返回上一级';
          name.onclick = () => loadDirectory(data.parentPath);
          main.appendChild(name);
          upRow.appendChild(main);
          fileListEl.appendChild(upRow);
        }

        const entries = Array.isArray(data.entries) ? data.entries : [];
        if (entries.length === 0) {
          const empty = document.createElement('div');
          empty.className = 'muted';
          empty.style.padding = '12px 0';
          empty.textContent = '当前目录暂无文件，可点击上方按钮直接上传。';
          fileListEl.appendChild(empty);
          return;
        }

        for (const item of entries) {
          const row = document.createElement('div');
          row.className = 'entry';

          const main = document.createElement('div');
          main.className = 'entry-main';
          const name = document.createElement('div');
          name.className = 'entry-name';
          name.textContent = (item.isDir ? '📁 ' : '📄 ') + item.name;
          const meta = document.createElement('div');
          meta.className = 'entry-meta';
          meta.textContent = item.isDir ? ('文件夹 · ' + fmtTime(item.mtimeMs)) : (fmtSize(item.size) + ' · ' + fmtTime(item.mtimeMs));
          main.append(name, meta);

          const actions = document.createElement('div');
          actions.className = 'entry-actions';

          if (item.isDir) {
            name.onclick = () => loadDirectory(item.relPath);
            const openBtn = document.createElement('button');
            openBtn.type = 'button';
            openBtn.className = 'sec sm';
            openBtn.textContent = '打开';
            openBtn.onclick = () => loadDirectory(item.relPath);
            actions.appendChild(openBtn);
          } else {
            const dlUrl =
              '/relay-files/download?root=' + encodeURIComponent(currentRootId) +
              '&path=' + encodeURIComponent(item.relPath);
            name.onclick = () => { window.open(dlUrl + (isPreviewable(item.ext) ? '&inline=1' : ''), '_blank'); };

            if (isPreviewable(item.ext)) {
              const prevA = document.createElement('a');
              prevA.className = 'btn sec sm';
              prevA.href = dlUrl + '&inline=1';
              prevA.target = '_blank';
              prevA.textContent = '预览';
              actions.appendChild(prevA);
            }

            const dlA = document.createElement('a');
            dlA.className = 'btn sm';
            dlA.href = dlUrl;
            dlA.download = item.name;
            dlA.textContent = '下载';
            actions.appendChild(dlA);

            const cpBtn = document.createElement('button');
            cpBtn.type = 'button';
            cpBtn.className = 'sec sm';
            cpBtn.textContent = '复制路径';
            cpBtn.onclick = () => copyText(item.fullPath);
            actions.appendChild(cpBtn);
          }

          const delBtn = document.createElement('button');
          delBtn.type = 'button';
          delBtn.className = 'danger sm';
          delBtn.textContent = '删除';
          delBtn.onclick = async () => {
            if (!confirm('确定删除 ' + item.name + ' ？')) return;
            const dr = await fetch('/relay-files/delete', {
              method: 'POST',
              credentials: 'same-origin',
              headers: { 'content-type': 'application/json' },
              body: JSON.stringify({ root: currentRootId, path: item.relPath }),
            });
            const dres = await dr.json().catch(() => ({}));
            if (!dr.ok) showToast('删除失败: ' + (dres.error || dr.status));
            else {
              showToast('已删除');
              await loadDirectory(currentPath);
            }
          };
          actions.appendChild(delBtn);

          row.append(main, actions);
          fileListEl.appendChild(row);
        }
      } catch (err) {
        fileListEl.textContent = '加载失败: ' + (err?.message || err);
      }
    }

    async function init() {
      const r = await fetch('/relay-files/roots', { credentials: 'same-origin', cache: 'no-store' });
      const data = await r.json();
      roots = Array.isArray(data.roots) ? data.roots : [];
      scopePill.textContent = data.scoped ? '仅限当前绑定项目' : '全项目模式';
      if (roots.length === 0) {
        fullDirEl.textContent = '暂无可用项目目录（请先在电脑端确认项目已创建）';
        fileListEl.textContent = '';
        return;
      }
      let savedRoot = '';
      try { savedRoot = localStorage.getItem(STORAGE_ROOT_KEY) || ''; } catch {}
      currentRootId = roots.some((x) => x.id === savedRoot) ? savedRoot : roots[0].id;

      if (roots.length === 1) {
        rootSingle.style.display = 'block';
        rootSingle.textContent = roots[0].name;
        rootSelect.style.display = 'none';
      } else {
        rootSelect.style.display = 'block';
        rootSingle.style.display = 'none';
        rootSelect.innerHTML = '';
        for (const item of roots) {
          const opt = document.createElement('option');
          opt.value = item.id;
          opt.textContent = item.name + ' (' + item.dir + ')';
          rootSelect.appendChild(opt);
        }
        rootSelect.value = currentRootId;
      }
      await loadDirectory('');
    }

    rootSelect.addEventListener('change', () => {
      currentRootId = rootSelect.value;
      try { localStorage.setItem(STORAGE_ROOT_KEY, currentRootId); } catch {}
      loadDirectory('');
    });
    document.getElementById('btn-pick-media').addEventListener('click', () => { inpMedia.value = ''; inpMedia.click(); });
    document.getElementById('btn-pick-files').addEventListener('click', () => { inpFiles.value = ''; inpFiles.click(); });
    inpMedia.addEventListener('change', () => handleSelectedFiles(inpMedia.files));
    inpFiles.addEventListener('change', () => handleSelectedFiles(inpFiles.files));
    btnCopyPrompt.addEventListener('click', () => { if (lastUploadedPrompt) copyText(lastUploadedPrompt); });
    document.getElementById('btn-refresh').addEventListener('click', () => loadDirectory(currentPath));
    document.getElementById('btn-mkdir').addEventListener('click', async () => {
      const name = prompt('请输入新文件夹名称：');
      if (!name || !name.trim()) return;
      const r = await fetch('/relay-files/mkdir', {
        method: 'POST',
        credentials: 'same-origin',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ root: currentRootId, path: currentPath, name: name.trim() }),
      });
      const res = await r.json().catch(() => ({}));
      if (!r.ok) showToast('创建失败: ' + (res.error || r.status));
      else {
        showToast('已创建文件夹');
        await loadDirectory(currentPath);
      }
    });

    init().catch((err) => {
      fullDirEl.textContent = '初始化失败: ' + (err?.message || err);
    });
  </script>
</body>
</html>`;
}
