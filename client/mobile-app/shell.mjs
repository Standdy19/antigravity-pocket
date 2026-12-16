export function renderMobileManifest() {
  return JSON.stringify(
    {
      name: 'Antigravity 极速版',
      short_name: 'Antigravity',
      description: 'Antigravity Ultra-Fast Native-Feel Mobile PWA',
      start_url: '/m',
      scope: '/',
      display: 'standalone',
      background_color: '#000000',
      theme_color: '#000000',
      icons: [
        { src: '/relay-icon-192.png', sizes: '192x192', type: 'image/png', purpose: 'any' },
        { src: '/relay-icon-192.png', sizes: '192x192', type: 'image/png', purpose: 'maskable' },
        { src: '/relay-icon-512.png', sizes: '512x512', type: 'image/png', purpose: 'any' },
        { src: '/relay-icon-512.png', sizes: '512x512', type: 'image/png', purpose: 'maskable' },
      ],
    },
    null,
    2,
  );
}

export function renderMobileAppHtml({ cssUrl = '/m/app.css', jsUrl = '/m/app.js', scopeInfo = null } = {}) {
  const scopeScript = scopeInfo
    ? `<script>window.__AGY_SCOPE_PROJECT__=${JSON.stringify(scopeInfo).replace(/</g, '\\u003c')};</script>`
    : '';
  return `<!doctype html>
<html lang="zh-CN">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1, maximum-scale=1, viewport-fit=cover, interactive-widget=resizes-content" />
  <title>Antigravity</title>
  <link rel="manifest" href="/m/manifest.webmanifest" crossorigin="use-credentials" />
  <link rel="icon" type="image/png" sizes="192x192" href="/relay-icon-192.png" />
  <link rel="apple-touch-icon" sizes="192x192" href="/relay-icon-192.png" />
  <meta name="theme-color" content="#000000" media="(prefers-color-scheme: dark)" />
  <meta name="theme-color" content="#f2f2f7" media="(prefers-color-scheme: light)" />
  <meta name="mobile-web-app-capable" content="yes" />
  <meta name="apple-mobile-web-app-capable" content="yes" />
  <meta name="apple-mobile-web-app-status-bar-style" content="default" />
  ${scopeScript}
  <link rel="stylesheet" href="${cssUrl}" />
</head>
<body>
  <div id="app-shell">
    <!-- Connection Status Pill -->
    <div id="status-pill" role="status" aria-live="polite">
      <span id="status-dot" class="dot idle"></span>
      <span id="status-text"></span>
    </div>

    <!-- View 1: iOS Home Overview (Projects & Spotlight) -->
    <section id="view-list" class="view" aria-label="项目主页">
      <header id="list-nav" class="nav-bar list-nav">
        <div class="nav-left">
          <button id="btn-list-menu" type="button" class="icon-btn" aria-label="侧边菜单">
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.1" stroke-linecap="round"><line x1="4.5" y1="7" x2="19.5" y2="7"/><line x1="4.5" y1="12" x2="16.5" y2="12"/><line x1="4.5" y1="17" x2="19.5" y2="17"/></svg>
          </button>
        </div>
        <div class="nav-center">
          <div class="brand-lockup">
            <span class="brand-mark" aria-hidden="true">
              <svg viewBox="0 0 24 24" fill="none"><path d="M11.5 2.5c.42 4.35 1.88 6.98 6.25 7.7-4.37.72-5.83 3.35-6.25 7.7-.42-4.35-1.88-6.98-6.25-7.7 4.37-.72 5.83-3.35 6.25-7.7Z" fill="url(#agBrandG)"/><circle cx="18.6" cy="5.4" r="1.55" fill="#7cb8ff"/><defs><linearGradient id="agBrandG" x1="5" y1="3" x2="18" y2="18" gradientUnits="userSpaceOnUse"><stop stop-color="#4facfe"/><stop offset="0.52" stop-color="#7b68ff"/><stop offset="1" stop-color="#c46bff"/></linearGradient></defs></svg>
            </span>
            <span id="list-compact-title" class="brand-wordmark">Antigravity</span>
          </div>
          <span id="scope-tag" class="scope-tag" style="display:none"></span>
          <span id="list-large-title" style="display:none">Antigravity</span>
        </div>
        <div class="nav-right">
          <button id="btn-list-quota" type="button" class="icon-btn" aria-label="模型额度">
            <svg viewBox="0 0 24 24" fill="none"><circle cx="12" cy="12" r="8.2" stroke="currentColor" stroke-opacity="0.24" stroke-width="2.3"/><path d="M12 3.8a8.2 8.2 0 1 1-6.95 3.85" stroke="currentColor" stroke-width="2.3" stroke-linecap="round"/><circle cx="12" cy="12" r="3.2" stroke="currentColor" stroke-width="2"/></svg>
          </button>
          <button id="btn-list-files" type="button" class="icon-btn" aria-label="项目文件">
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.95" stroke-linecap="round" stroke-linejoin="round"><path d="M22 19a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h5l2 3h9a2 2 0 0 1 2 2z"/></svg>
          </button>
        </div>
      </header>

      <div id="list-scroll" class="list-scroll-pane home-scroll-pane">
        <div class="search-wrap">
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><circle cx="11" cy="11" r="8"/><line x1="21" y1="21" x2="16.65" y2="16.65"/></svg>
          <input id="search-input" type="search" class="search-field" placeholder="搜索全部对话" autocomplete="off" />
          <button id="search-clear" type="button" class="search-clear-btn" aria-label="清空">×</button>
        </div>

        <div id="home-quota-card"></div>
        <div id="list-container"></div>
      </div>

      <button id="fab-new-chat" type="button" class="fab-new">
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.3" stroke-linecap="round" stroke-linejoin="round"><path d="M12 5v14"/><path d="M5 12h14"/></svg>
        <span>新对话</span>
      </button>
    </section>

    <!-- View 2: iOS Project Folder Conversation List (Independent GPU Slide Layer!) -->
    <section id="view-folder" class="view" aria-label="项目内对话">
      <header id="folder-nav" class="nav-bar list-nav">
        <div class="nav-left">
          <button id="btn-folder-back" type="button" class="icon-btn nav-back-circle" aria-label="返回项目主页">
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.35" stroke-linecap="round" stroke-linejoin="round"><polyline points="15 18 9 12 15 6"/></svg>
          </button>
        </div>
        <div class="nav-center">
          <div id="folder-compact-title" class="nav-title list-compact-title">项目</div>
        </div>
        <div class="nav-right">
          <button id="btn-folder-files" type="button" class="icon-btn" aria-label="项目文件">
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><path d="M22 19a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h5l2 3h9a2 2 0 0 1 2 2z"/></svg>
          </button>
        </div>
      </header>

      <div id="folder-scroll" class="list-scroll-pane">
        <div class="large-title-wrap">
          <h1 id="folder-large-title" class="large-title">项目</h1>
        </div>

        <div class="search-wrap">
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><circle cx="11" cy="11" r="8"/><line x1="21" y1="21" x2="16.65" y2="16.65"/></svg>
          <input id="folder-search-input" type="search" class="search-field" placeholder="在此项目中搜索" autocomplete="off" />
          <button id="folder-search-clear" type="button" class="search-clear-btn" aria-label="清空">×</button>
        </div>

        <div id="folder-container"></div>
      </div>

      <button id="fab-folder-new-chat" type="button" class="fab-new">
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.3" stroke-linecap="round" stroke-linejoin="round"><path d="M12 5v14"/><path d="M5 12h14"/></svg>
        <span>新对话</span>
      </button>
    </section>

    <!-- View 3: iOS Chat View (Pure GPU 120Hz Interactive Slide / iPadOS Right Split Pane) -->
    <section id="view-chat" class="view" aria-label="对话详情">
      <header class="nav-bar">
        <div class="nav-left">
          <button id="btn-back" type="button" class="icon-btn nav-back-circle" aria-label="返回列表">
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.35" stroke-linecap="round" stroke-linejoin="round"><polyline points="15 18 9 12 15 6"/></svg>
          </button>
          <button id="btn-split-toggle" type="button" class="icon-btn split-only-btn" aria-label="展开或收起左侧栏" title="切换左侧栏 (⌘\)">
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="3.5" y="4.5" width="17" height="15" rx="3.2"/><line x1="9.5" y1="4.8" x2="9.5" y2="19.2"/></svg>
          </button>
        </div>
        <div class="nav-center">
          <div id="chat-title" class="nav-title">新对话</div>
          <button id="btn-chat-sub" type="button" class="nav-sub-btn">
            <span id="chat-sub-text">加载中…</span>
            <svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"><polyline points="6 9 12 15 18 9"/></svg>
          </button>
        </div>
        <div class="nav-right">
          <button id="btn-chat-menu" type="button" class="icon-btn" aria-label="对话选项">
            <svg viewBox="0 0 24 24" fill="currentColor"><circle cx="5" cy="12" r="1.8"/><circle cx="12" cy="12" r="1.8"/><circle cx="19" cy="12" r="1.8"/></svg>
          </button>
        </div>
      </header>

      <div id="chat-scroll">
        <div id="load-older-wrap">
          <button id="btn-load-older" type="button">加载更早消息</button>
        </div>
        <div id="chat-messages"></div>
      </div>

      <button id="btn-jump-bottom" type="button" aria-label="回到底部">
        <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"><line x1="12" y1="5" x2="12" y2="19"/><polyline points="19 12 12 19 5 12"/></svg>
      </button>

      <!-- Real-Time Live Voice Call Card (/voice/ws Bidirectional Live Chat) -->
      <div id="live-voice-dock" class="live-voice-dock" aria-live="polite">
        <div class="lv-card">
          <div class="lv-top">
            <div class="lv-orb-wrap">
              <div id="lv-orb" class="lv-orb connecting"></div>
              <div class="lv-meta">
                <div id="lv-state" class="lv-state">正在连接实时语音…</div>
                <div id="lv-timer" class="lv-timer">00:00</div>
              </div>
            </div>
            <div class="lv-controls">
              <button id="btn-lv-mute" type="button" class="lv-btn" aria-label="静音">麦克风开</button>
              <button id="btn-lv-end" type="button" class="lv-btn end" aria-label="挂断实时语音">结束通话</button>
            </div>
          </div>
          <div id="lv-captions" class="lv-captions">
            <div id="lv-user-line" class="lv-line user" style="display:none"></div>
            <div id="lv-ai-line" class="lv-line ai" style="display:none"></div>
          </div>
        </div>
      </div>

      <div id="interaction-dock"></div>
      <div id="queue-dock"></div>
      <div id="slash-bar" class="slash-bar"></div>

      <div class="composer-dock">
        <div id="composer-previews"></div>
        <div id="recording-bar" class="recording-bar">
          <div class="rec-left">
            <span class="rec-dot"></span>
            <span id="rec-timer" class="rec-timer">0:00</span>
            <span class="rec-hint">录音发送…</span>
          </div>
          <div class="rec-acts">
            <button id="btn-rec-cancel" type="button" class="rec-btn cancel">取消</button>
            <button id="btn-rec-done" type="button" class="rec-btn send">发送</button>
          </div>
        </div>
        <div id="composer-pill" class="composer-pill">
          <button id="btn-plus" type="button" aria-label="添加附件或文件">
            <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.3" stroke-linecap="round"><line x1="12" y1="5" x2="12" y2="19"/><line x1="5" y1="12" x2="19" y2="12"/></svg>
          </button>
          <textarea id="composer-input" rows="1" placeholder="发消息，输入 @ 引用 或 / 指令…"></textarea>
          <button id="btn-mic" type="button" aria-label="录音发送">
            <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round"><path d="M12 1a3 3 0 0 0-3 3v8a3 3 0 0 0 6 0V4a3 3 0 0 0-3-3z"/><path d="M19 10v2a7 7 0 0 1-14 0v-2"/><line x1="12" y1="19" x2="12" y2="23"/><line x1="8" y1="23" x2="16" y2="23"/></svg>
          </button>
          <button id="btn-live-voice" type="button" class="live-voice-btn" aria-label="开启实时语音对话">
            <svg width="18" height="18" viewBox="0 -960 960 960" fill="currentColor" aria-hidden="true"><g transform="translate(34, -48)"><rect x="167.8" y="-575.2" width="82" height="350" rx="41"/><rect x="359.8" y="-662.7" width="82" height="525" rx="41"/><rect x="551.8" y="-512.7" width="82" height="225" rx="41"/><g transform="translate(724, -718) scale(0.96) translate(-729.61, 729.61)"><path d="M729.61-557.69q-6,0-8-6Q706.38-622 664.19-664.19t-100.5-57.42q-6-2-6-8q0-7 6-8q58.31-15.23 100.5-57.42t57.42-100.5q2-6 8-6q7,0 8,6q15.85,58.31 57.8,100.53t100.12,57.4q6,1 6,8q0,6-6,8q-58.31,15.23-100.5,57.42t-57.42,100.5q-1,6-8,6Z"/></g></g></svg>
          </button>
          <button id="btn-send" type="button" style="display:none" aria-label="发送">
            <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"><line x1="12" y1="19" x2="12" y2="5"/><polyline points="5 12 12 5 19 12"/></svg>
          </button>
        </div>
      </div>
    </section>
  </div>

  <!-- Left Half-Page Slide-Out Side Drawer (Tap Top-Left or Swipe Right from Left Edge) -->
  <div id="drawer-backdrop" class="drawer-backdrop" role="dialog" aria-modal="true" aria-label="侧边菜单">
    <aside id="side-drawer" class="side-drawer">
      <div class="drawer-head">
        <div class="brand-lockup">
          <span class="brand-mark" aria-hidden="true">
            <svg viewBox="0 0 24 24" fill="none"><path d="M11.5 2.5c.42 4.35 1.88 6.98 6.25 7.7-4.37.72-5.83 3.35-6.25 7.7-.42-4.35-1.88-6.98-6.25-7.7 4.37-.72 5.83-3.35 6.25-7.7Z" fill="#6b8aff"/><circle cx="18.6" cy="5.4" r="1.55" fill="#a9c4ff"/></svg>
          </span>
          <span class="brand-wordmark">Antigravity</span>
        </div>
        <button id="drawer-close" type="button" class="icon-btn" aria-label="收起侧边栏">
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><polyline points="15 18 9 12 15 6"/></svg>
        </button>
      </div>
      <div id="drawer-body" class="drawer-body"></div>
    </aside>
  </div>

  <!-- Apple Bottom Sheet -->
  <div id="sheet-backdrop" class="sheet-backdrop" role="dialog" aria-modal="true">
    <div id="sheet-panel" class="sheet-panel">
      <div class="sheet-grabber"></div>
      <div class="sheet-header">
        <div id="sheet-title" class="sheet-title"></div>
        <button id="sheet-close" type="button" class="icon-btn" aria-label="关闭">
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.3" stroke-linecap="round"><line x1="18" y1="6" x2="6" y2="18"/><line x1="6" y1="6" x2="18" y2="18"/></svg>
        </button>
      </div>
      <div id="sheet-body" class="sheet-body"></div>
    </div>
  </div>

  <!-- Fullscreen Reader Modal -->
  <div id="reader-modal" role="dialog" aria-modal="true">
    <header class="nav-bar">
      <div class="nav-left">
        <button id="reader-close" type="button" class="back-btn">关闭</button>
      </div>
      <div class="nav-center">
        <div id="reader-title" class="nav-title">全文阅读</div>
      </div>
      <div class="nav-right">
        <button id="reader-copy" type="button" class="md-mini-btn" style="padding:6px 12px;font-size:13px">复制</button>
      </div>
    </header>
    <div id="reader-content"></div>
  </div>

  <!-- iOS-Safe Image Lightbox (Native Share-to-Photos Save, Zero Standalone PWA Navigation Trap) -->
  <div id="img-lightbox" role="dialog" aria-modal="true">
    <div class="lightbox-bar">
      <button id="lightbox-close" type="button" class="lightbox-pill">‹ 返回</button>
      <button id="lightbox-dl" type="button" class="lightbox-pill">保存 / 分享</button>
    </div>
    <div id="lightbox-stage" class="lightbox-stage">
      <img id="lightbox-img" alt="预览图片" />
    </div>
    <div class="lightbox-hint">下滑或点空白处返回 · 长按图片可直接存相册</div>
  </div>

  <!-- Persistent DOM File Inputs (Prevents iOS Safari/PWA Detached-Input GC Drops) -->
  <input id="chat-photo-input" type="file" accept="image/*" multiple class="sr-file-input" tabindex="-1" aria-hidden="true" />
  <input id="chat-camera-input" type="file" accept="image/*" capture="environment" class="sr-file-input" tabindex="-1" aria-hidden="true" />
  <input id="pf-files-input" type="file" multiple class="sr-file-input" tabindex="-1" aria-hidden="true" />
  <input id="pf-media-input" type="file" accept="image/*,video/*" multiple class="sr-file-input" tabindex="-1" aria-hidden="true" />

  <div id="toast" role="status" aria-live="polite"></div>

  <script defer src="${jsUrl}"></script>
</body>
</html>`;
}
