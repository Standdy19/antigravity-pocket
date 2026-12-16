  const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
  const $ = (id) => document.getElementById(id);

  // ===== Tiny Scoped IndexedDB Cache (Monotonic & Safe) =====
  const scopeKey = window.__AGY_SCOPE_PROJECT__?.scopeKey ? '-' + window.__AGY_SCOPE_PROJECT__.scopeKey : '';
  const IDB_NAME = 'agy-mobile-app-v1' + scopeKey;
  const IDB_STORE = 'kv';
  let idbPromise = null;

  function openIdb() {
    if (idbPromise) return idbPromise;
    if (typeof indexedDB === 'undefined') return Promise.resolve(null);
    idbPromise = new Promise((resolve) => {
      try {
        const req = indexedDB.open(IDB_NAME, 1);
        req.onupgradeneeded = () => {
          const db = req.result;
          if (!db.objectStoreNames.contains(IDB_STORE)) db.createObjectStore(IDB_STORE, { keyPath: 'k' });
        };
        req.onsuccess = () => resolve(req.result);
        req.onerror = () => resolve(null);
      } catch {
        resolve(null);
      }
    });
    return idbPromise;
  }

  async function idbGet(k) {
    const db = await openIdb();
    if (!db) return null;
    return new Promise((resolve) => {
      try {
        const tx = db.transaction(IDB_STORE, 'readonly');
        const req = tx.objectStore(IDB_STORE).get(k);
        req.onsuccess = () => resolve(req.result ? req.result.v : null);
        req.onerror = () => resolve(null);
      } catch {
        resolve(null);
      }
    });
  }

  const pendingIdbTimers = new Map();
  function idbSetDebounced(k, v, delay = 250) {
    const prev = pendingIdbTimers.get(k);
    if (prev) clearTimeout(prev);
    pendingIdbTimers.set(
      k,
      setTimeout(async () => {
        pendingIdbTimers.delete(k);
        const db = await openIdb();
        if (!db) return;
        try {
          const tx = db.transaction(IDB_STORE, 'readwrite');
          tx.objectStore(IDB_STORE).put({ k, v, t: Date.now() });
        } catch {}
      }, delay),
    );
  }

  // ===== Global App State (Single Source of Truth) =====
  const state = {
    boot: {
      loaded: false,
      user: null,
      plan: null,
      quotaSummary: null,
      quotaRefreshing: false,
      models: [],
      defaultModel: '',
      projects: [],
      scopeProject: window.__AGY_SCOPE_PROJECT__ || null,
    },
    openSheetKind: '',
    selectedModel: localStorage.getItem('agy_m_model') || '',
    activeFolder: '', // '' = home overview, '__all__' = all convos, or projectId
    folderSearchQuery: '',
    showAutoProjects: false,
    selectedNewChatProject: localStorage.getItem('agy_m_new_proj') || '',
    searchQuery: '',
    summaries: new Map(),
    summariesLoaded: false,
    view: 'list', // 'list' | 'folder' | 'chat'
    activeId: '', // '' = new chat draft
    draftsByConvo: new Map(), // cid ('__new__' or uuid) -> text
    mediaDraftsByConvo: new Map(), // cid ('__new__' or uuid) -> { images: [], audios: [] }
    convo: {
      id: '',
      trajectoryId: '',
      status: 'idle',
      totalSteps: 0,
      earliestIndex: null,
      stepsByIndex: new Map(),
      waitingInteractions: [],
      contextUsage: null,
      activeModel: '',
      artifacts: [],
      optimisticUserText: '',
      optimisticUserImages: 0,
      optimisticUserAudios: 0,
      optimisticAfterIndex: -1,
      localSendAt: 0,
      loadingOlder: false,
    },
    expandedCapsules: new Set(),
    pinnedToBottom: true,
    pendingImages: [], // { mimeType, dataBase64, previewUrl }
    pendingAudios: [], // { mimeType, dataBase64, durationSeconds }
    pendingMentions: [], // { kind: 'conversation'|'file', id?, title?, lastModifiedTime?, uri?, name, subkind? }
    processingImages: 0,
    queuedByConvo: new Map(), // cascadeId -> [{ id, text, images, audios, mentions }]
    sending: false,
    interactionDrafts: new Map(), // stepIndex -> { selections: { qIdx: Set }, writeIns: {} }
    swipedRowId: '',
    sse: {
      summaries: null,
      summariesLastAt: 0,
      summariesRetry: 0,
      summariesTimer: 0,
      convo: null,
      convoId: '',
      convoLastAt: 0,
      convoRetry: 0,
      convoTimer: 0,
    },
  };

  // ===== DOM Refs =====
  const viewList = $('view-list');
  const viewFolder = $('view-folder');
  const viewChat = $('view-chat');
  const listNav = $('list-nav');
  const btnListMenu = $('btn-list-menu');
  const listLargeTitle = $('list-large-title');
  const listCompactTitle = $('list-compact-title');
  const listScroll = $('list-scroll');
  const homeQuotaCard = $('home-quota-card');
  const listContainer = $('list-container');
  const searchInput = $('search-input');
  const searchClear = $('search-clear');
  const scopeTagEl = $('scope-tag');

  const folderNav = $('folder-nav');
  const folderLargeTitle = $('folder-large-title');
  const folderCompactTitle = $('folder-compact-title');
  const folderScroll = $('folder-scroll');
  const folderContainer = $('folder-container');
  const folderSearchInput = $('folder-search-input');
  const folderSearchClear = $('folder-search-clear');

  const statusPill = $('status-pill');
  const statusDot = $('status-dot');
  const statusText = $('status-text');

  const btnBackLabel = $('btn-back-label');
  const chatTitleEl = $('chat-title');
  const chatSubTextEl = $('chat-sub-text');
  const chatScroll = $('chat-scroll');
  const chatMessagesEl = $('chat-messages');
  const loadOlderWrap = $('load-older-wrap');
  const btnLoadOlder = $('btn-load-older');
  const btnJumpBottom = $('btn-jump-bottom');
  const liveVoiceDock = $('live-voice-dock');
  const lvOrb = $('lv-orb');
  const lvState = $('lv-state');
  const lvTimer = $('lv-timer');
  const lvUserLine = $('lv-user-line');
  const lvAiLine = $('lv-ai-line');
  const btnLvMute = $('btn-lv-mute');
  const btnLvEnd = $('btn-lv-end');
  const interactionDock = $('interaction-dock');
  const queueDock = $('queue-dock');
  const slashBar = $('slash-bar');
  const composerInput = $('composer-input');
  const composerPreviews = $('composer-previews');
  const composerPill = $('composer-pill');
  const recordingBar = $('recording-bar');
  const recTimerEl = $('rec-timer');
  const btnRecCancel = $('btn-rec-cancel');
  const btnRecDone = $('btn-rec-done');
  const btnMic = $('btn-mic');
  const btnLiveVoice = $('btn-live-voice');
  const btnSend = $('btn-send');
  const btnPlus = $('btn-plus');

  let liveVoiceActive = false;
  let liveVoiceConvId = '';
  let liveVoiceMuted = false;

  const drawerBackdrop = $('drawer-backdrop');
  const sideDrawer = $('side-drawer');
  const drawerBody = $('drawer-body');
  const drawerClose = $('drawer-close');
  const sheetBackdrop = $('sheet-backdrop');
  const sheetPanel = $('sheet-panel');
  const sheetTitle = $('sheet-title');
  const sheetBody = $('sheet-body');
  const readerModal = $('reader-modal');
  const readerTitle = $('reader-title');
  const readerContent = $('reader-content');
  const imgLightbox = $('img-lightbox');
  const lightboxImg = $('lightbox-img');
  const lightboxDl = $('lightbox-dl');
  const lightboxStage = $('lightbox-stage');
  const toastEl = $('toast');

  // ===== Utilities =====
  let toastTimer = 0;
  function showToast(msg, ms = 2000) {
    toastEl.textContent = msg;
    toastEl.classList.add('show');
    if (toastTimer) clearTimeout(toastTimer);
    toastTimer = setTimeout(() => toastEl.classList.remove('show'), ms);
  }

  function setStatusBanner(visible, text = '', kind = 'idle') {
    if (!visible) {
      statusPill.classList.remove('visible');
      return;
    }
    statusText.textContent = text;
    statusDot.className = 'dot ' + kind;
    statusPill.classList.add('visible');
  }

  function formatRelTime(iso) {
    if (!iso) return '';
    const ts = Date.parse(iso);
    if (!Number.isFinite(ts)) return '';
    const diff = Date.now() - ts;
    if (diff < 60_000) return '刚刚';
    if (diff < 3600_000) return Math.floor(diff / 60_000) + '分钟前';
    const d = new Date(ts);
    const now = new Date();
    const sameDay =
      d.getFullYear() === now.getFullYear() && d.getMonth() === now.getMonth() && d.getDate() === now.getDate();
    if (sameDay) {
      return String(d.getHours()).padStart(2, '0') + ':' + String(d.getMinutes()).padStart(2, '0');
    }
    const yest = new Date(now.getFullYear(), now.getMonth(), now.getDate() - 1);
    if (d.getFullYear() === yest.getFullYear() && d.getMonth() === yest.getMonth() && d.getDate() === yest.getDate()) {
      return '昨天';
    }
    return d.getMonth() + 1 + '月' + d.getDate() + '日';
  }

  function formatDuration(ms) {
    if (!Number.isFinite(ms) || ms <= 0) return '';
    if (ms < 1000) return Math.round(ms) + 'ms';
    if (ms < 60_000) return (ms / 1000).toFixed(1) + 's';
    const m = Math.floor(ms / 60_000);
    const s = Math.round((ms % 60_000) / 1000);
    return m + 'm ' + (s < 10 ? '0' : '') + s + 's';
  }

  function formatElapsedLive(ms) {
    if (!Number.isFinite(ms) || ms < 0) return '0s';
    const totalSec = Math.max(0, Math.floor(ms / 1000));
    if (totalSec < 60) return totalSec + 's';
    const m = Math.floor(totalSec / 60);
    const s = totalSec % 60;
    return m + 'm ' + (s < 10 ? '0' : '') + s + 's';
  }

  function getActiveTurnStartMs() {
    const c = state.convo;
    let latestUserTs = 0;
    let latestIdx = -1;
    for (const s of c.stepsByIndex.values()) {
      if (s.kind === 'user' && s.index > latestIdx) {
        latestIdx = s.index;
        const parsed = Date.parse(s.createdAt || '');
        if (Number.isFinite(parsed)) latestUserTs = parsed;
      }
    }
    if (c.localSendAt > latestUserTs) return c.localSendAt;
    return latestUserTs || Date.now();
  }

  function formatBytes(n) {
    if (!Number.isFinite(n) || n < 0) return '';
    if (n < 1024) return n + ' B';
    if (n < 1024 * 1024) return (n / 1024).toFixed(1) + ' KB';
    if (n < 1024 * 1024 * 1024) return (n / (1024 * 1024)).toFixed(1) + ' MB';
    return (n / (1024 * 1024 * 1024)).toFixed(2) + ' GB';
  }

  async function copyText(str) {
    try {
      if (navigator.clipboard && navigator.clipboard.writeText) {
        await navigator.clipboard.writeText(str);
        return true;
      }
    } catch {}
    try {
      const ta = document.createElement('textarea');
      ta.value = str;
      ta.style.cssText = 'position:fixed;opacity:0;left:-9999px';
      document.body.appendChild(ta);
      ta.select();
      const ok = document.execCommand('copy');
      ta.remove();
      return Boolean(ok);
    } catch {
      return false;
    }
  }

  async function apiJson(url, opts = {}) {
    const r = await fetch(url, { credentials: 'same-origin', cache: 'no-store', ...opts });
    const data = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error(data?.error || 'HTTP ' + r.status);
    return data;
  }

  function getProjectName(pid) {
    if (!pid || pid === 'outside-of-project') return '';
    const p = state.boot.projects.find((x) => x.id === pid);
    return p ? p.name : '';
  }

  function getActiveModelObj() {
    const mid = state.selectedModel || (state.activeId && state.convo.activeModel) || state.boot.defaultModel;
    if (!mid) return null;
    return state.boot.models.find((m) => m.id === mid || m.modelId === mid) || null;
  }

  function getActiveModelLabel() {
    const found = getActiveModelObj();
    if (found) return found.label;
    const mid = state.selectedModel || (state.activeId && state.convo.activeModel) || state.boot.defaultModel;
    return mid ? mid.replace(/^MODEL_PLACEHOLDER_/, 'Model ') : '默认模型';
  }

  // ===== Model Quota, Reset Countdown & Token Formatting Helpers =====
  function quotaToneClass(frac) {
    if (typeof frac !== 'number' || !Number.isFinite(frac)) return 'ok';
    if (frac < 0.2) return 'low';
    if (frac < 0.5) return 'warn';
    return 'ok';
  }

  function formatQuotaPct(frac, digits = 1) {
    if (typeof frac !== 'number' || !Number.isFinite(frac)) return '—';
    const v = Math.max(0, Math.min(100, frac * 100));
    return (digits > 0 ? v.toFixed(digits).replace(/\.0$/, '') : String(Math.round(v))) + '%';
  }

  function formatTokenCompact(n) {
    const num = Number(n);
    if (!Number.isFinite(num) || num <= 0) return '0';
    if (num >= 1_000_000) {
      return (num / 1_000_000).toFixed(num % 1_000_000 === 0 ? 0 : 1).replace(/\.0$/, '') + 'M';
    }
    if (num >= 1000) {
      return (num / 1000).toFixed(num >= 100_000 ? 0 : 1).replace(/\.0$/, '') + 'K';
    }
    return String(Math.round(num));
  }

  function formatClockPoint(ts) {
    const d = new Date(ts);
    const now = new Date();
    const hhmm = String(d.getHours()).padStart(2, '0') + ':' + String(d.getMinutes()).padStart(2, '0');
    const today0 = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
    const d0 = new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
    const dayDiff = Math.round((d0 - today0) / 86_400_000);
    if (dayDiff === 0) return '今日 ' + hhmm;
    if (dayDiff === 1) return '明日 ' + hhmm;
    return d.getMonth() + 1 + '月' + d.getDate() + '日 ' + hhmm;
  }

  function formatResetFull(isoStr) {
    if (!isoStr) return '满额未消耗（首次调用后开始计时）';
    const ts = Date.parse(isoStr);
    if (!Number.isFinite(ts)) return '';
    const clock = formatClockPoint(ts);
    const diff = ts - Date.now();
    if (diff <= 0) return '即将重置（' + clock + '）';
    const totalMins = Math.floor(diff / 60_000);
    const days = Math.floor(totalMins / 1440);
    const hours = Math.floor((totalMins % 1440) / 60);
    const mins = totalMins % 60;
    if (days > 0) {
      return days + '天' + (hours > 0 ? hours + '小时' : '') + '后重置 · ' + clock;
    }
    if (hours > 0) {
      return hours + '小时' + (mins > 0 ? mins + '分' : '') + '后重置 · ' + clock;
    }
    return Math.max(1, mins) + '分钟后重置 · ' + clock;
  }

  function formatResetShort(isoStr) {
    if (!isoStr) return '未消耗';
    const ts = Date.parse(isoStr);
    if (!Number.isFinite(ts)) return '';
    const diff = ts - Date.now();
    if (diff <= 0) return '即将重置';
    const totalMins = Math.floor(diff / 60_000);
    const days = Math.floor(totalMins / 1440);
    const hours = Math.floor((totalMins % 1440) / 60);
    const mins = totalMins % 60;
    if (days > 0) return days + 'd' + (hours > 0 ? hours + 'h' : '') + '重置';
    if (hours > 0) return hours + 'h' + (mins > 0 ? mins + 'm' : '') + '重置';
    return Math.max(1, mins) + 'm重置';
  }

  function translateGroupName(name) {
    const s = String(name || '');
    if (/^gemini models$/i.test(s)) return 'Gemini 模型组';
    if (/^claude and gpt models$/i.test(s)) return 'Claude & GPT 模型组';
    return s || '模型配额组';
  }

  function translateBucketName(bucket) {
    const w = String(bucket?.window || '').trim().toLowerCase();
    if (w === '5h') return '5小时限额';
    if (w === 'weekly') return '每周限额';
    if (w === 'daily') return '每日限额';
    if (/^\d+[smhd]$/.test(w)) return w + ' 限额';
    const dn = String(bucket?.name || '');
    if (/five hour/i.test(dn)) return '5小时限额';
    if (/weekly/i.test(dn)) return '每周限额';
    if (/daily/i.test(dn)) return '每日限额';
    return dn || '周期限额';
  }

  function translateTokenGroupName(name) {
    const map = {
      'Chat Messages': '对话消息 (Chat Messages)',
      Tools: '工具定义 (Tools)',
      Skills: '技能说明 (Skills)',
      'System Prompt': '系统提示词 (System Prompt)',
      Subagents: '子代理配置 (Subagents)',
      Plugins: '插件定义 (Plugins)',
      Rules: '个人规则 (Rules)',
      'Mcp Tools': 'MCP 工具 (MCP Tools)',
    };
    return map[name] || name || '其他';
  }

  function matchQuotaGroupForModel(modelObj) {
    if (!modelObj) return null;
    const groups = state.boot.quotaSummary?.groups;
    if (!Array.isArray(groups) || groups.length === 0) return null;
    const key = ((modelObj.label || '') + ' ' + (modelObj.modelId || '')).toLowerCase();
    const isGemini = /gemini|orchestrator|neon|carbon|hydrogen|argon/.test(key);
    const is3p = /claude|gpt|sonnet|opus|haiku/.test(key);
    for (const g of groups) {
      const gn = (g.name || '').toLowerCase();
      const gd = (g.description || '').toLowerCase();
      if (isGemini && gn.includes('gemini')) return g;
      if (is3p && (gn.includes('claude') || gn.includes('gpt'))) return g;
      if (modelObj.label && gd.includes(modelObj.label.split(' (')[0].toLowerCase())) return g;
    }
    return null;
  }

  function getModelQuotaSnapshot(modelObj) {
    if (!modelObj) return null;
    const grp = matchQuotaGroupForModel(modelObj);
    const buckets = Array.isArray(grp?.buckets) ? grp.buckets : [];
    const b5h = buckets.find((b) => String(b.window || '').toLowerCase() === '5h') || null;
    const bWeek = buckets.find((b) => String(b.window || '').toLowerCase() === 'weekly') || null;
    const directFrac = typeof modelObj.quota?.remainingFraction === 'number' ? modelObj.quota.remainingFraction : null;
    const directReset = modelObj.quota?.resetTime || '';
    return { grp, b5h, bWeek, directFrac, directReset };
  }

  // ===== iOS VisualViewport Keyboard Sync (Tracks BOTH height & offsetTop — Zero Float, Zero Scroll Fighting) =====
  function initViewportSync() {
    const vv = window.visualViewport;
    if (!vv) return;
    let raf = 0;
    let wasKbOpen = false;
    let settleTimers = [];

    const clearSettle = () => {
      for (const t of settleTimers) clearTimeout(t);
      settleTimers = [];
    };

    const isTextInputFocused = () => {
      const ae = document.activeElement;
      if (!ae) return false;
      const tag = ae.tagName;
      return tag === 'TEXTAREA' || (tag === 'INPUT' && ae.type !== 'file' && ae.type !== 'checkbox' && ae.type !== 'radio');
    };

    const sync = () => {
      raf = 0;
      const layoutH = window.innerHeight || document.documentElement.clientHeight || 0;
      const vvH = Math.round(vv.height || layoutH);
      const vvTop = Math.max(0, Math.round(vv.offsetTop || 0));
      const focused = isTextInputFocused();
      const kbOpen = layoutH - vvH > 90 || (focused && vvTop > 2);

      document.documentElement.classList.toggle('kb-open', kbOpen);
      if (kbOpen) {
        const h = Math.max(220, vvH);
        document.documentElement.style.setProperty('--vvh', h + 'px');
        document.documentElement.style.setProperty('--vvt', vvTop + 'px');
      } else {
        document.documentElement.style.removeProperty('--vvh');
        if (vvTop > 0) {
          document.documentElement.style.setProperty('--vvt', vvTop + 'px');
        } else {
          document.documentElement.style.removeProperty('--vvt');
        }
        if (!focused && (window.scrollY > 0 || vvTop > 1)) {
          try { window.scrollTo(0, 0); } catch {}
          if ((vv.offsetTop || 0) <= 1) {
            document.documentElement.style.removeProperty('--vvt');
          }
        }
      }
      if (kbOpen && !wasKbOpen && state.view === 'chat' && state.pinnedToBottom) {
        chatScroll.scrollTop = chatScroll.scrollHeight;
      }
      wasKbOpen = kbOpen;
    };

    const onChg = () => {
      if (!raf) raf = requestAnimationFrame(sync);
    };

    const scheduleSettle = (delays) => {
      clearSettle();
      for (const ms of delays) {
        settleTimers.push(setTimeout(onChg, ms));
      }
    };

    sync();
    vv.addEventListener('resize', onChg, { passive: true });
    vv.addEventListener('scroll', onChg, { passive: true });
    window.addEventListener('scroll', onChg, { passive: true });
    window.addEventListener('orientationchange', () => scheduleSettle([80, 260]), { passive: true });
    window.addEventListener('pageshow', () => scheduleSettle([40, 200]), { passive: true });
    document.addEventListener('visibilitychange', () => {
      if (!document.hidden) scheduleSettle([50, 220]);
    });
    document.addEventListener('focusin', () => {
      if (isTextInputFocused()) scheduleSettle([60, 180, 340, 520]);
    });
    document.addEventListener('focusout', () => {
      scheduleSettle([120, 280]);
    });
  }

  // ===== iPadOS Adaptive Persistent Dual-Pane Split View (Stage Manager >= 768px) =====
  const SPLIT_BREAKPOINT = 768;
  let splitMode = false;
  let sidebarCollapsed = false;

  function isSplitMode() {
    return splitMode;
  }

  function syncSplitActiveRow() {
    const activeId = state.activeId || '';
    for (const root of [listContainer, folderContainer]) {
      if (!root) continue;
      for (const el of root.querySelectorAll('.convo-row.active-split')) {
        if (el.dataset.openId !== activeId) el.classList.remove('active-split');
      }
      if (activeId) {
        for (const el of root.querySelectorAll('.convo-row[data-open-id="' + activeId.replace(/"/g, '') + '"]')) {
          el.classList.add('active-split');
        }
      }
    }
  }

  function toggleSidebarCollapsed(force) {
    if (!isSplitMode()) return;
    sidebarCollapsed = typeof force === 'boolean' ? force : !sidebarCollapsed;
    document.documentElement.classList.toggle('sidebar-collapsed', sidebarCollapsed);
    const btn = $('btn-split-toggle');
    if (btn) btn.setAttribute('aria-pressed', String(!sidebarCollapsed));
  }

  function syncLayoutMode() {
    const w = window.innerWidth || document.documentElement.clientWidth || 0;
    const nextSplit = w >= SPLIT_BREAKPOINT;
    const changed = nextSplit !== splitMode;
    splitMode = nextSplit;

    document.documentElement.classList.toggle('ipad-split', nextSplit);
    document.documentElement.classList.toggle('sidebar-collapsed', nextSplit && sidebarCollapsed);

    if (composerInput) {
      composerInput.placeholder = nextSplit
        ? '发消息，Enter 发送 · Shift+Enter 换行 · / 唤出指令…'
        : '发消息，输入 / 唤出快捷指令…';
    }

    if (!changed) return;

    if (nextSplit) {
      // Morphing narrow -> Stage Manager wide dual-pane
      viewList.classList.remove('pushed');
      viewFolder.classList.remove('pushed');
      viewChat.classList.remove('animating');
      if (listDirty) {
        listDirty = false;
        renderList();
      }
      renderChatHeader();
      scheduleChatRender();
      syncSplitActiveRow();
    } else {
      // Morphing Stage Manager wide -> narrow single-pane (iPhone mode)
      if (state.activeId && state.view === 'chat') {
        const underEl = getChatUnderView();
        underEl.classList.add('pushed');
        viewChat.classList.add('active');
      } else {
        viewChat.classList.remove('active', 'animating');
        viewList.classList.remove('pushed');
        viewFolder.classList.remove('pushed');
        state.view = state.activeFolder ? 'folder' : 'list';
      }
    }
  }

  function initLayoutModeSync() {
    let layoutRaf = 0;
    const onResize = () => {
      if (!layoutRaf) {
        layoutRaf = requestAnimationFrame(() => {
          layoutRaf = 0;
          syncLayoutMode();
        });
      }
    };
    syncLayoutMode();
    window.addEventListener('resize', onResize, { passive: true });
    window.addEventListener('orientationchange', () => setTimeout(syncLayoutMode, 120), { passive: true });
    if (window.visualViewport) {
      window.visualViewport.addEventListener('resize', onResize, { passive: true });
    }
  }

  // ===== Boot Data, Live Quota Refresh & Projects =====
  function persistBootCache() {
    idbSetDebounced('boot', {
      user: state.boot.user,
      plan: state.boot.plan,
      quotaSummary: state.boot.quotaSummary,
      models: state.boot.models,
      defaultModel: state.boot.defaultModel,
      projects: state.boot.projects,
      scopeProject: state.boot.scopeProject,
    });
  }

  function applyUserModelsAndQuota(data) {
    if (!data || typeof data !== 'object') return;
    if (data.user) state.boot.user = data.user;
    if (data.plan) state.boot.plan = data.plan;
    if (data.quotaSummary) state.boot.quotaSummary = data.quotaSummary;
    if (Array.isArray(data.models) && data.models.length > 0) state.boot.models = data.models;
    if (data.defaultModel) state.boot.defaultModel = data.defaultModel;
    if (!state.selectedModel && state.boot.defaultModel) {
      state.selectedModel = state.boot.defaultModel;
    }
  }

  function renderRingGaugeHtml({ frac, size = 48, stroke = 4.6, centerText = '', fontSize = 11.5, tone = '' }) {
    const val = typeof frac === 'number' && Number.isFinite(frac) ? Math.max(0, Math.min(1, frac)) : 1;
    const cls = tone || quotaToneClass(frac);
    const r = (size - stroke) / 2;
    const c = 2 * Math.PI * r;
    const offset = c * (1 - val);
    const half = size / 2;
    const txt = centerText || formatQuotaPct(frac, 0);
    return (
      '<div class="q-ring" style="width:' + size + 'px;height:' + size + 'px">' +
        '<svg viewBox="0 0 ' + size + ' ' + size + '" aria-hidden="true">' +
        '<circle class="q-ring-track" cx="' + half + '" cy="' + half + '" r="' + r.toFixed(2) + '" stroke-width="' + stroke + '"/>' +
        '<circle class="q-ring-arc ' + cls + '" cx="' + half + '" cy="' + half + '" r="' + r.toFixed(2) + '" stroke-width="' + stroke + '" stroke-dasharray="' + c.toFixed(2) + '" stroke-dashoffset="' + offset.toFixed(2) + '"/>' +
        '</svg>' +
        '<div class="q-ring-center q-fg-' + cls + '" style="font-size:' + fontSize + 'px">' + escapeHtml(txt) + '</div>' +
        '</div>'
    );
  }

  async function refreshQuota(force = true, silent = false) {
    if (state.boot.quotaRefreshing) return;
    state.boot.quotaRefreshing = true;
    if (state.openSheetKind === 'quota') renderQuotaDetailSheetBody();
    try {
      const data = await apiJson('/m/api/quota' + (force ? '?refresh=1' : ''));
      applyUserModelsAndQuota(data);
      persistBootCache();
      renderHomeQuotaCard();
      renderChatHeader();
      if (drawerBackdrop?.classList.contains('open')) renderSideDrawerBody();
      if (state.openSheetKind === 'quota') renderQuotaDetailSheetBody();
      else if (state.openSheetKind === 'models') renderModelAndProjectSheetBody();
      if (!silent) showToast('模型额度已同步最新状态');
    } catch (err) {
      if (!silent) showToast('刷新额度失败：' + err.message);
    } finally {
      state.boot.quotaRefreshing = false;
      if (state.openSheetKind === 'quota') renderQuotaDetailSheetBody();
    }
  }

  async function loadBoot(refresh = false) {
    try {
      const data = await apiJson('/m/api/boot' + (refresh ? '?refresh=1' : ''));
      state.boot.loaded = true;
      applyUserModelsAndQuota(data);
      state.boot.projects = Array.isArray(data.projects) ? data.projects : [];
      if (data.scopeProject) state.boot.scopeProject = data.scopeProject;
      if (state.boot.scopeProject?.id) {
        state.selectedNewChatProject = state.boot.scopeProject.id;
      }
      persistBootCache();
      renderProjectPills();
      renderHomeQuotaCard();
      renderChatHeader();
      renderList();
    } catch (err) {
      if (!state.boot.loaded) {
        setStatusBanner(true, err.message || '连接后端中…', 'error');
      }
    }
  }

  // ===== Resilient SSE: Summaries =====
  function closeSummariesSse() {
    if (state.sse.summariesTimer) {
      clearTimeout(state.sse.summariesTimer);
      state.sse.summariesTimer = 0;
    }
    if (state.sse.summaries) {
      try { state.sse.summaries.close(); } catch {}
      state.sse.summaries = null;
    }
  }

  // ===== Unread-Finished Spotlight Tracker (Retains Newly Completed Chats Until First View) =====
  const UNREAD_STORE_KEY = 'agy_m_unread_v1';
  const unreadTracker = (() => {
    const empty = { seeded: false, running: {}, unreadDone: {}, knownSteps: {}, readAt: {} };
    try {
      const raw = localStorage.getItem(UNREAD_STORE_KEY);
      if (!raw) return empty;
      const p = JSON.parse(raw);
      return {
        seeded: Boolean(p?.seeded),
        running: p?.running && typeof p.running === 'object' ? p.running : {},
        unreadDone: p?.unreadDone && typeof p.unreadDone === 'object' ? p.unreadDone : {},
        knownSteps: p?.knownSteps && typeof p.knownSteps === 'object' ? p.knownSteps : {},
        readAt: p?.readAt && typeof p.readAt === 'object' ? p.readAt : {},
      };
    } catch {
      return empty;
    }
  })();

  let unreadSaveTimer = 0;
  function persistUnreadTracker() {
    if (unreadSaveTimer) return;
    unreadSaveTimer = setTimeout(() => {
      unreadSaveTimer = 0;
      try {
        const prune = (obj, max) => {
          const keys = Object.keys(obj);
          if (keys.length <= max) return obj;
          const out = {};
          for (const k of keys.slice(-max)) out[k] = obj[k];
          return out;
        };
        unreadTracker.knownSteps = prune(unreadTracker.knownSteps, 250);
        unreadTracker.readAt = prune(unreadTracker.readAt, 250);
        unreadTracker.unreadDone = prune(unreadTracker.unreadDone, 60);
        localStorage.setItem(UNREAD_STORE_KEY, JSON.stringify(unreadTracker));
      } catch {}
    }, 300);
  }

  function isAutoProjectId(pid) {
    if (!pid || pid === 'outside-of-project') return false;
    const name = getProjectName(pid);
    return AUTO_PROJ_RE.test(name || '');
  }

  function isUnreadDone(sum) {
    if (!sum || !sum.id || sum.archived) return false;
    if (sum.status === 'running' || sum.status === 'waiting') return false;
    return Boolean(unreadTracker.unreadDone[sum.id]);
  }

  function markConvoRunningLocal(id) {
    if (!id) return;
    unreadTracker.running[id] = true;
    delete unreadTracker.unreadDone[id];
    persistUnreadTracker();
  }

  function markConvoViewed(id, updatedAtOverride = '') {
    if (!id) return;
    const sum = state.summaries.get(id);
    if (sum && (sum.status === 'running' || sum.status === 'waiting')) return;
    const hadUnread = Boolean(unreadTracker.unreadDone[id]);
    delete unreadTracker.unreadDone[id];
    delete unreadTracker.running[id];
    const stamp = updatedAtOverride || sum?.updatedAt || new Date().toISOString();
    unreadTracker.readAt[id] = stamp;
    if (sum && Number.isFinite(sum.stepCount)) unreadTracker.knownSteps[id] = sum.stepCount;
    persistUnreadTracker();
    if (hadUnread) {
      if (state.view === 'chat' && !isSplitMode()) listDirty = true;
      else renderList();
    }
  }

  function clearUnreadState(id) {
    if (!id) return;
    delete unreadTracker.unreadDone[id];
    delete unreadTracker.running[id];
    persistUnreadTracker();
  }

  function trackSummaryTransition(id, sum) {
    if (!id || !sum || sum.parentId) return;
    if (sum.archived) {
      delete unreadTracker.unreadDone[id];
      delete unreadTracker.running[id];
      return;
    }
    const viewingNow =
      state.view === 'chat' && state.activeId === id && document.visibilityState === 'visible';
    const steps = Number(sum.stepCount || 0);

    if (sum.status === 'running' || sum.status === 'waiting') {
      unreadTracker.running[id] = true;
      delete unreadTracker.unreadDone[id];
      unreadTracker.knownSteps[id] = steps;
      return;
    }

    // Status is now idle — check if it just finished running without being viewed yet!
    const wasRunning = Boolean(unreadTracker.running[id]);
    const prevSteps = Number(unreadTracker.knownSteps[id] || 0);
    const grewWhileAway =
      unreadTracker.seeded &&
      !isAutoProjectId(sum.projectId) &&
      prevSteps > 0 &&
      steps > prevSteps;
    const alreadyReadVer = Boolean(
      unreadTracker.readAt[id] && sum.updatedAt && unreadTracker.readAt[id] >= sum.updatedAt,
    );

    if (wasRunning || grewWhileAway) {
      delete unreadTracker.running[id];
      if (viewingNow) {
        delete unreadTracker.unreadDone[id];
        unreadTracker.readAt[id] = sum.updatedAt || new Date().toISOString();
      } else if (!alreadyReadVer) {
        unreadTracker.unreadDone[id] = sum.updatedAt || new Date().toISOString();
      }
    }
    unreadTracker.knownSteps[id] = steps;
  }

  function connectSummariesSse() {
    closeSummariesSse();
    const es = new EventSource('/m/api/stream/summaries');
    state.sse.summaries = es;
    state.sse.summariesLastAt = Date.now();

    es.addEventListener('open', () => {
      state.sse.summariesRetry = 0;
      state.sse.summariesLastAt = Date.now();
      setStatusBanner(false);
    });

    es.addEventListener('snapshot', (ev) => {
      state.sse.summariesLastAt = Date.now();
      try {
        const d = JSON.parse(ev.data);
        const nextMap = new Map();
        if (d.updates && typeof d.updates === 'object') {
          for (const [id, sum] of Object.entries(d.updates)) {
            if (sum && !sum.parentId) {
              nextMap.set(id, sum);
              trackSummaryTransition(id, sum);
            }
          }
        }
        if (nextMap.size > 0 || state.summaries.size === 0) {
          state.summaries = nextMap;
          if (nextMap.size > 0) unreadTracker.seeded = true;
        }
        // Prune unreadDone entries for deleted conversations
        if (nextMap.size > 0) {
          for (const id of Object.keys(unreadTracker.unreadDone)) {
            if (!nextMap.has(id)) delete unreadTracker.unreadDone[id];
          }
        }
        persistUnreadTracker();
        state.summariesLoaded = true;
        persistSummariesCache();
        if (state.view === 'chat' && !isSplitMode()) listDirty = true;
        else renderList();
        renderChatHeader();
      } catch {}
    });

    es.addEventListener('delta', (ev) => {
      state.sse.summariesLastAt = Date.now();
      try {
        const d = JSON.parse(ev.data);
        if (d.updates && typeof d.updates === 'object') {
          for (const [id, sum] of Object.entries(d.updates)) {
            if (sum && !sum.parentId) {
              state.summaries.set(id, sum);
              trackSummaryTransition(id, sum);
            }
          }
        }
        if (Array.isArray(d.deletes)) {
          for (const id of d.deletes) {
            state.summaries.delete(id);
            clearUnreadState(id);
          }
        }
        persistUnreadTracker();
        persistSummariesCache();
        if (state.view === 'chat' && !isSplitMode()) listDirty = true;
        else renderList();
        if (state.activeId && d.updates?.[state.activeId]) renderChatHeader();
      } catch {}
    });

    es.addEventListener('error', () => {
      if (state.sse.summaries !== es) return;
      closeSummariesSse();
      if (document.visibilityState === 'hidden') return;
      const delay = Math.min(8000, 1000 * Math.pow(2, state.sse.summariesRetry++));
      setStatusBanner(true, '正在重连历史记录…', 'waiting');
      state.sse.summariesTimer = setTimeout(connectSummariesSse, delay);
    });
  }

  function persistSummariesCache() {
    const arr = [...state.summaries.values()]
      .sort((a, b) => (b.updatedAt || '').localeCompare(a.updatedAt || ''))
      .slice(0, 150);
    idbSetDebounced('summaries_v2', arr, 2500);
  }

  // ===== Resilient SSE: Active Conversation =====
  function closeConvoSse() {
    if (state.sse.convoTimer) {
      clearTimeout(state.sse.convoTimer);
      state.sse.convoTimer = 0;
    }
    if (state.sse.convo) {
      try { state.sse.convo.close(); } catch {}
      state.sse.convo = null;
      state.sse.convoId = '';
    }
  }

  function applyConvoStateFrame(frame) {
    if (!frame || frame.conversationId !== state.activeId) return;
    const c = state.convo;
    const prevStatus = c.status;
    if (frame.trajectoryId) c.trajectoryId = frame.trajectoryId;
    if (frame.status) c.status = frame.status;
    if (Number.isFinite(frame.totalSteps) && frame.totalSteps >= c.totalSteps) {
      c.totalSteps = frame.totalSteps;
    }
    let headerChanged = false;
    if (frame.contextUsage) {
      c.contextUsage = frame.contextUsage;
      headerChanged = true;
    }
    if (frame.activeModel && frame.activeModel !== c.activeModel) {
      c.activeModel = frame.activeModel;
      headerChanged = true;
    }
    if (Array.isArray(frame.artifacts) && frame.artifacts.length > 0) c.artifacts = frame.artifacts;

    if (Array.isArray(frame.steps)) {
      for (const step of frame.steps) {
        if (!step || !Number.isInteger(step.index)) continue;
        c.stepsByIndex.set(step.index, step);
        if (c.earliestIndex === null || step.index < c.earliestIndex) {
          c.earliestIndex = step.index;
        }
        // Clear optimistic bubble ONLY once a NEW user step arrives after optimisticAfterIndex
        if (
          step.kind === 'user' &&
          step.index > c.optimisticAfterIndex &&
          (c.optimisticUserText || c.optimisticUserImages > 0 || c.optimisticUserAudios > 0)
        ) {
          c.optimisticUserText = '';
          c.optimisticUserImages = 0;
          c.optimisticUserAudios = 0;
        }
      }
    }

    // Derive waiting interactions from current steps monotonically
    const waiting = [];
    for (const s of c.stepsByIndex.values()) {
      if (s.kind === 'interaction' && s.waiting) waiting.push(s);
    }
    waiting.sort((a, b) => a.index - b.index);
    c.waitingInteractions = waiting;

    // Auto-dispatch next queued message + mark viewed if visible + silently refresh live quota when AI finishes a turn
    if (prevStatus === 'running' && c.status === 'idle' && waiting.length === 0) {
      if (document.visibilityState === 'visible' && state.view === 'chat' && state.activeId === c.id) {
        markConvoViewed(c.id);
      } else if (c.id) {
        unreadTracker.unreadDone[c.id] = new Date().toISOString();
        delete unreadTracker.running[c.id];
        persistUnreadTracker();
        listDirty = true;
      }
      const qList = state.queuedByConvo.get(c.id);
      if (qList && qList.length > 0 && !state.sending) {
        setTimeout(() => flushNextQueued(c.id), 120);
      }
      setTimeout(() => refreshQuota(true, true), 600);
    }

    if (headerChanged) renderChatHeader();

    // Persist clean monotonic snapshot (never save empty 0-step!)
    if (c.stepsByIndex.size > 0) {
      const tail = [...c.stepsByIndex.values()].sort((a, b) => a.index - b.index).slice(-60);
      idbSetDebounced(
        'convo:' + c.id,
        {
          id: c.id,
          trajectoryId: c.trajectoryId,
          totalSteps: c.totalSteps,
          earliestIndex: tail[0]?.index ?? c.earliestIndex,
          steps: tail,
          artifacts: c.artifacts,
        },
        450,
      );
    }

    scheduleChatRender();
  }

  function connectConvoSse(cid) {
    closeConvoSse();
    if (!cid || !UUID_RE.test(cid)) return;
    const es = new EventSource('/m/api/stream/convo/' + encodeURIComponent(cid));
    state.sse.convo = es;
    state.sse.convoId = cid;
    state.sse.convoLastAt = Date.now();

    es.addEventListener('open', () => {
      state.sse.convoRetry = 0;
      state.sse.convoLastAt = Date.now();
      setStatusBanner(false);
    });

    es.addEventListener('state', (ev) => {
      state.sse.convoLastAt = Date.now();
      if (state.activeId !== cid) return;
      try {
        const frame = JSON.parse(ev.data);
        applyConvoStateFrame(frame);
      } catch {}
    });

    es.addEventListener('err', (ev) => {
      try {
        const d = JSON.parse(ev.data);
        if (d?.message) setStatusBanner(true, d.message, 'error');
      } catch {}
    });

    es.addEventListener('error', () => {
      if (state.sse.convo !== es) return;
      closeConvoSse();
      if (state.activeId !== cid || document.visibilityState === 'hidden') return;
      const delay = Math.min(8000, 1000 * Math.pow(2, state.sse.convoRetry++));
      setStatusBanner(true, '连接波动，正在恢复对话…', 'waiting');
      state.sse.convoTimer = setTimeout(() => {
        if (state.activeId === cid) connectConvoSse(cid);
      }, delay);
    });
  }

  // ===== Render: Apple Folder Hierarchy & Multi-Layer Squircle Icons =====
  const AUTO_PROJ_RE = /^(daily-|weekly-|hourly-|cron-|swarm\/)/i;
  const FOLDER_COLORS = ['blue', 'indigo', 'rose', 'emerald', 'amber', 'teal'];
  const PROJ_FOLDER_SVG =
    '<svg viewBox="0 0 24 24" fill="none"><path d="M3 6.6A2.6 2.6 0 0 1 5.6 4h3.9c.7 0 1.36.32 1.8.86l1.05 1.3H18.4A2.6 2.6 0 0 1 21 8.76v8.64A2.6 2.6 0 0 1 18.4 20H5.6A2.6 2.6 0 0 1 3 17.4V6.6Z" fill="#fff" fill-opacity="0.34"/><rect x="5.4" y="7.6" width="13.2" height="4.2" rx="1.2" fill="#fff" fill-opacity="0.7"/><path d="M3 10.6c0-1.1.9-2 2-2h14c1.1 0 2 .9 2 2v6.8A2.6 2.6 0 0 1 18.4 20H5.6A2.6 2.6 0 0 1 3 17.4v-6.8Z" fill="#fff"/></svg>';
  const PROJ_WORK_SVG =
    '<svg viewBox="0 0 24 24" fill="none"><path d="M9 5.5A1.5 1.5 0 0 1 10.5 4h3A1.5 1.5 0 0 1 15 5.5V7h-1.8V5.8h-2.4V7H9V5.5Z" fill="#fff" fill-opacity="0.8"/><rect x="3" y="7" width="18" height="13" rx="2.8" fill="#fff" fill-opacity="0.34"/><path d="M3 9.6A2.6 2.6 0 0 1 5.6 7h12.8A2.6 2.6 0 0 1 21 9.6v2.2c0 .6-.44 1.1-1.03 1.2l-6.47 1.05a9.5 9.5 0 0 1-3 0L4.03 13A1.22 1.22 0 0 1 3 11.8V9.6Z" fill="#fff"/><rect x="10.6" y="11.8" width="2.8" height="2.4" rx="0.8" fill="currentColor" fill-opacity="0.45"/></svg>';
  const PROJ_STAR_SVG =
    '<svg viewBox="0 0 24 24" fill="none"><path d="M3 6.6A2.6 2.6 0 0 1 5.6 4h3.9c.7 0 1.36.32 1.8.86l1.05 1.3H18.4A2.6 2.6 0 0 1 21 8.76v8.64A2.6 2.6 0 0 1 18.4 20H5.6A2.6 2.6 0 0 1 3 17.4V6.6Z" fill="#fff" fill-opacity="0.32"/><path d="M12 8.2c.28 2.4 1.15 3.85 3.6 4.25-2.45.4-3.32 1.85-3.6 4.25-.28-2.4-1.15-3.85-3.6-4.25 2.45-.4 3.32-1.85 3.6-4.25Z" fill="#fff"/></svg>';
  const PROJ_BOOK_SVG =
    '<svg viewBox="0 0 24 24" fill="none"><rect x="4.5" y="3.5" width="15" height="17" rx="2.6" fill="#fff" fill-opacity="0.34"/><path d="M7.2 3.5h9.7A2.6 2.6 0 0 1 19.5 6.1v11.8a2.6 2.6 0 0 1-2.6 2.6H7.2V3.5Z" fill="#fff"/><rect x="9.6" y="7.2" width="6.5" height="1.8" rx="0.9" fill="#4b3be0" fill-opacity="0.55"/><rect x="9.6" y="10.6" width="4.6" height="1.8" rx="0.9" fill="#4b3be0" fill-opacity="0.4"/></svg>';
  const CHAT_SVG =
    '<svg viewBox="0 0 24 24" fill="none"><path d="M4 6.8A3.3 3.3 0 0 1 7.3 3.5h9.4A3.3 3.3 0 0 1 20 6.8v6.9a3.3 3.3 0 0 1-3.3 3.3H9.6l-4.2 3.1c-.65.48-1.4-.01-1.4-.82V6.8Z" fill="#fff" fill-opacity="0.92"/><path d="M12 7.2c.22 1.9.9 3.05 2.85 3.35-1.95.3-2.63 1.45-2.85 3.35-.22-1.9-.9-3.05-2.85-3.35 1.95-.3 2.63-1.45 2.85-3.35Z" fill="#3b3f4a"/></svg>';
  const CLOCK_SVG =
    '<svg viewBox="0 0 24 24" fill="none"><circle cx="12" cy="12" r="8.8" fill="#fff" fill-opacity="0.28"/><path d="M12.8 6.8a.9.9 0 0 0-1.8 0v5.1c0 .32.17.62.45.78l3.4 1.96a.9.9 0 0 0 .9-1.56L12.8 11.4V6.8Z" fill="#fff"/></svg>';
  const CHEVRON_SVG =
    '<svg class="convo-chevron" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><polyline points="9 18 15 12 9 6"/></svg>';

  function resolveProjectVisual(folder, idx = 0) {
    if (!folder || folder.id === 'outside-of-project') {
      return { color: 'slate', svg: CHAT_SVG };
    }
    if (folder.isAuto) {
      return { color: 'teal', svg: CLOCK_SVG };
    }
    const nm = String(folder.name || '').toLowerCase();
    if (/family|personal|love|star|家庭|生活/.test(nm)) return { color: 'rose', svg: PROJ_STAR_SVG };
    if (/work|office|project|工作|汇报|业务/.test(nm)) return { color: 'indigo', svg: PROJ_WORK_SVG };
    if (/obsidian|note|笔记|知识|doc|book/.test(nm)) return { color: 'emerald', svg: PROJ_BOOK_SVG };
    return { color: FOLDER_COLORS[idx % FOLDER_COLORS.length], svg: PROJ_FOLDER_SVG };
  }

  function getFolderDisplayName(fid) {
    if (!fid) return 'Antigravity';
    if (fid === '__all__') return '全部对话';
    if (fid === '__archived__') return '已归档';
    if (fid === 'outside-of-project') return '独立对话';
    return getProjectName(fid) || fid;
  }

  function renderProjectPills() {
    const scope = state.boot.scopeProject;
    if (listCompactTitle) listCompactTitle.textContent = 'Antigravity';
    if (scope && scope.name) {
      scopeTagEl.textContent = scope.name;
      scopeTagEl.style.display = 'inline-flex';
      btnListMenu.style.display = 'inline-flex';
      if (listLargeTitle) listLargeTitle.textContent = scope.name;
      searchInput.placeholder = '在 ' + scope.name + ' 中搜索';
      return;
    }
    scopeTagEl.style.display = 'none';
    btnListMenu.style.display = 'inline-flex';
    if (listLargeTitle) listLargeTitle.textContent = 'Antigravity';
    searchInput.placeholder = '搜索全部对话';
  }

  let folderCleanupTimer = 0;

  function openFolder(fid) {
    if (!fid) {
      closeFolder();
      return;
    }
    if (folderCleanupTimer) {
      clearTimeout(folderCleanupTimer);
      folderCleanupTimer = 0;
    }
    state.activeFolder = fid;
    state.folderSearchQuery = '';
    folderSearchInput.value = '';
    folderSearchClear.classList.remove('show');
    state.swipedRowId = '';
    const title = getFolderDisplayName(fid);
    folderLargeTitle.textContent = title;
    folderCompactTitle.textContent = title;
    folderSearchInput.placeholder = '在 ' + title + ' 中搜索';
    const fabFolder = $('fab-folder-new-chat');
    if (fabFolder) fabFolder.style.display = fid === '__archived__' ? 'none' : '';
    renderFolderView();
    folderScroll.scrollTop = 0;
    folderNav.classList.remove('scrolled');

    if (state.view === 'list') state.view = 'folder';
    if (!isSplitMode()) viewList.classList.add('pushed');
    viewFolder.classList.add('animating', 'active');
  }

  function closeFolder({ fromSwipe = false } = {}) {
    if (!state.activeFolder) return;
    if (document.activeElement === folderSearchInput) folderSearchInput.blur();
    state.swipedRowId = '';
    if (state.view === 'folder') state.view = 'list';
    if (folderCleanupTimer) {
      clearTimeout(folderCleanupTimer);
      folderCleanupTimer = 0;
    }
    if (fromSwipe) {
      viewFolder.classList.remove('active', 'animating');
      viewList.classList.remove('pushed');
      state.activeFolder = '';
      state.folderSearchQuery = '';
      return;
    }
    viewFolder.classList.add('animating');
    viewFolder.classList.remove('active');
    viewList.classList.remove('pushed');
    folderCleanupTimer = setTimeout(() => {
      folderCleanupTimer = 0;
      if (!viewFolder.classList.contains('active')) {
        viewFolder.classList.remove('animating');
        state.activeFolder = '';
        state.folderSearchQuery = '';
      }
    }, 270);
  }

  // ===== Persisted Unsent Drafts (Auto-Pins Conversations With Unsent Input to Top Spotlight!) =====
  const DRAFTS_STORE_KEY = 'agy_m_drafts_v1';
  (() => {
    try {
      const raw = localStorage.getItem(DRAFTS_STORE_KEY);
      if (!raw) return;
      const obj = JSON.parse(raw);
      if (obj && typeof obj === 'object') {
        for (const [k, v] of Object.entries(obj)) {
          if (typeof v === 'string' && v.trim()) state.draftsByConvo.set(k, v);
        }
      }
    } catch {}
  })();

  let draftsSaveTimer = 0;
  function persistDraftsToStorage() {
    if (draftsSaveTimer) clearTimeout(draftsSaveTimer);
    draftsSaveTimer = setTimeout(() => {
      draftsSaveTimer = 0;
      try {
        const entries = [...state.draftsByConvo.entries()]
          .filter(([, v]) => typeof v === 'string' && v.trim())
          .slice(-50);
        const obj = {};
        for (const [k, v] of entries) obj[k] = v.slice(0, 4000);
        localStorage.setItem(DRAFTS_STORE_KEY, JSON.stringify(obj));
      } catch {}
    }, 220);
  }

  let draftListRenderTimer = 0;
  function notifyDraftListChange(immediate = false) {
    if (isSplitMode()) {
      if (draftListRenderTimer) clearTimeout(draftListRenderTimer);
      if (immediate) {
        draftListRenderTimer = 0;
        renderList();
      } else {
        draftListRenderTimer = setTimeout(() => {
          draftListRenderTimer = 0;
          renderList();
        }, 200);
      }
    } else if (state.view === 'chat') {
      listDirty = true;
    } else {
      renderList();
    }
  }

  function getDraftSummaryFor(cid) {
    const key = draftKeyFor(cid);
    const saved = (state.draftsByConvo.get(key) || '').trim();
    if (saved) return saved.replace(/\s+/g, ' ').slice(0, 40);
    const media =
      key === draftKeyFor(state.activeId)
        ? { images: state.pendingImages, audios: state.pendingAudios, mentions: state.pendingMentions }
        : state.mediaDraftsByConvo.get(key);
    if (media?.images?.length > 0) return '待发 ' + media.images.length + ' 张图片';
    if (media?.audios?.length > 0) return '待发语音消息';
    if (media?.mentions?.length > 0) return '@' + (media.mentions[0].name || '引用');
    if (cid) {
      const q = state.queuedByConvo.get(cid);
      if (q && q.length > 0) return '待发送 ' + q.length + ' 条';
    }
    return '';
  }

  function hasUnsentDraft(sum) {
    if (!sum || !sum.id || sum.archived) return false;
    return Boolean(getDraftSummaryFor(sum.id));
  }

  function clearConvoDraft(cid) {
    const key = draftKeyFor(cid);
    const existedText = state.draftsByConvo.delete(key);
    const existedMedia = state.mediaDraftsByConvo.delete(key);
    if (key === draftKeyFor(state.activeId)) {
      state.pendingImages = [];
      state.pendingAudios = [];
      state.pendingMentions = [];
    }
    if (existedText) persistDraftsToStorage();
    if (existedText || existedMedia) {
      notifyDraftListChange(true);
    }
  }

  function bucketNameForSummary(sum, nowMs, todayStart, yestStart, weekStart) {
    if (sum.pinned) return '置顶';
    if (sum.status === 'running' || sum.status === 'waiting' || isUnreadDone(sum) || hasUnsentDraft(sum)) return '进行中与新完成';
    const ts = Date.parse(sum.updatedAt || sum.createdAt || '');
    if (!Number.isFinite(ts)) return '更早';
    if (ts >= todayStart) return '今天';
    if (ts >= yestStart) return '昨天';
    if (ts >= weekStart) return '最近 7 天';
    return '更早';
  }

  const ROW_PIN_SVG = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polygon points="12 2 15.09 8.26 22 9.27 17 14.14 18.18 21.02 12 17.77 5.82 21.02 7 14.14 2 9.27 8.91 8.26 12 2"/></svg>';
  const ROW_ARCHIVE_SVG = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="2" y="4" width="20" height="5" rx="1.5"/><path d="M4 9v9a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V9"/><path d="M10 13h4"/></svg>';
  const ROW_UNARCHIVE_SVG = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="2" y="4" width="20" height="5" rx="1.5"/><path d="M4 9v9a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V9"/><polyline points="9 14 12 11 15 14"/><line x1="12" y1="11" x2="12" y2="17"/></svg>';
  const ROW_DEL_SVG = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polyline points="3 6 5 6 21 6"/><path d="M19 6l-1 14a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2L5 6"/><path d="M10 11v6"/><path d="M14 11v6"/><path d="M9 6V4a1 1 0 0 1 1-1h4a1 1 0 0 1 1 1v2"/></svg>';

  function renderConvoRowHtml(s, showProjBadge) {
    const pName = showProjBadge ? getProjectName(s.projectId) : '';
    const unreadDone = isUnreadDone(s);
    const draftPreview = !s.archived ? getDraftSummaryFor(s.id) : '';
    const statusBadge =
      s.status === 'waiting'
        ? '<span class="convo-badge waiting"><span class="dot waiting" style="width:6px;height:6px"></span>等待确认</span>'
        : s.status === 'running'
          ? '<span class="convo-badge running"><span class="dot running" style="width:6px;height:6px"></span>运行中</span>'
          : unreadDone
            ? '<span class="convo-badge unread-done"><span class="dot unread-done" style="width:6px;height:6px"></span>新完成</span>'
            : '';
    const draftBadge = draftPreview ? '<span class="convo-badge draft">草稿</span>' : '';
    const pinIcon = s.pinned ? '<span style="color:var(--amber);font-size:12px">★</span>' : '';
    const isRowSwiped = state.swipedRowId === s.id;
    const activeSplitCls = state.activeId && state.activeId === s.id ? ' active-split' : '';
    const swipedCls = (isRowSwiped ? ' swiped' : '') + (s.archived ? ' archived-row' : '') + activeSplitCls;
    const sid = escapeHtml(s.id);
    const actionsHtml = s.archived
      ? '<button type="button" class="row-act unarchive" data-row-archive="' + sid + '">' + ROW_UNARCHIVE_SVG + '<span>恢复</span></button>' +
        '<button type="button" class="row-act del" data-row-del="' + sid + '">' + ROW_DEL_SVG + '<span>删除</span></button>'
      : '<button type="button" class="row-act pin" data-row-pin="' + sid + '">' + ROW_PIN_SVG + '<span>' + (s.pinned ? '取消' : '置顶') + '</span></button>' +
        '<button type="button" class="row-act archive" data-row-archive="' + sid + '">' + ROW_ARCHIVE_SVG + '<span>归档</span></button>' +
        '<button type="button" class="row-act del" data-row-del="' + sid + '">' + ROW_DEL_SVG + '<span>删除</span></button>';
    return (
      '<div class="convo-row-wrap' + (isRowSwiped ? ' is-swiped' : '') + '" data-wrap-id="' + sid + '">' +
        '<div class="convo-actions-bg">' +
        actionsHtml +
        '</div>' +
        '<button type="button" class="convo-row' + swipedCls + '" data-open-id="' + sid + '">' +
        '<div class="convo-main">' +
        '<div class="convo-top">' +
        pinIcon +
        '<span class="convo-title">' + escapeHtml(s.title) + '</span>' +
        '<span class="convo-time">' + escapeHtml(formatRelTime(s.updatedAt || s.createdAt)) + '</span>' +
        '</div>' +
        '<div class="convo-meta">' +
        statusBadge +
        draftBadge +
        (draftPreview
          ? '<span class="convo-draft-preview">' + escapeHtml(draftPreview) + '</span>'
          : (pName ? '<span class="convo-badge proj">' + escapeHtml(pName) + '</span>' : '') +
            (s.stepCount > 0 ? '<span>' + s.stepCount + ' 步</span>' : '')) +
        '</div>' +
        '</div>' +
        CHEVRON_SVG +
        '</button>' +
        '</div>'
    );
  }

  function renderNewDraftRowHtml(previewText) {
    const activeCls = !state.activeId && isSplitMode() ? ' active-split' : '';
    return (
      '<div class="convo-row-wrap">' +
        '<button type="button" class="convo-row' + activeCls + '" data-open-new-draft="1">' +
        '<div class="convo-main">' +
        '<div class="convo-top">' +
        '<span class="convo-title">新对话（未发送）</span>' +
        '<span class="convo-time">草稿</span>' +
        '</div>' +
        '<div class="convo-meta">' +
        '<span class="convo-badge draft">草稿</span>' +
        '<span class="convo-draft-preview">' + escapeHtml(previewText) + '</span>' +
        '</div>' +
        '</div>' +
        CHEVRON_SVG +
        '</button>' +
        '</div>'
    );
  }

  function renderFolderRowHtml(folder, colorCls, iconSvg) {
    const statusDot = folder.hasWaiting
      ? '<span class="dot waiting" style="width:7px;height:7px"></span>'
      : folder.hasRunning
        ? '<span class="dot running" style="width:7px;height:7px"></span>'
        : folder.hasUnreadDone
          ? '<span class="dot unread-done" style="width:7px;height:7px"></span>'
          : folder.hasDraft
            ? '<span class="dot draft" style="width:7px;height:7px"></span>'
            : '';
    const sub = folder.latestTitle
      ? escapeHtml(folder.latestTitle) + (folder.latestAt ? ' · ' + escapeHtml(formatRelTime(folder.latestAt)) : '')
      : '暂无对话';
    return (
      '<button type="button" class="proj-folder-row" data-open-folder="' + escapeHtml(folder.id) + '">' +
        '<span class="proj-icon ' + colorCls + '">' + iconSvg + '</span>' +
        '<div class="proj-info">' +
        '<div class="proj-name">' + escapeHtml(folder.name) + '</div>' +
        '<div class="proj-sub">' + sub + '</div>' +
        '</div>' +
        '<div class="proj-right">' +
        statusDot +
        '<span class="proj-count">' + folder.count + '</span>' +
        CHEVRON_SVG +
        '</div>' +
        '</button>'
    );
  }

  function renderGroupedConversationsHtml(filtered, showProjBadge, emptyTitle, emptySub) {
    if (filtered.length === 0) {
      return (
        '<div class="empty-state"><h3>' +
        escapeHtml(emptyTitle) +
        '</h3><p>' +
        escapeHtml(emptySub) +
        '</p></div>'
      );
    }
    const now = new Date();
    const todayStart = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
    const yestStart = todayStart - 86_400_000;
    const weekStart = todayStart - 7 * 86_400_000;
    const order = ['置顶', '进行中与新完成', '今天', '昨天', '最近 7 天', '更早'];
    const groups = new Map(order.map((k) => [k, []]));
    for (const s of filtered) {
      const b = bucketNameForSummary(s, now.getTime(), todayStart, yestStart, weekStart);
      groups.get(b).push(s);
    }
    const htmlParts = [];
    for (const label of order) {
      const rows = groups.get(label);
      if (!rows || rows.length === 0) continue;
      let displayLabel = label;
      if (label === '进行中与新完成') {
        const parts = [];
        if (rows.some((r) => r.status === 'running' || r.status === 'waiting')) parts.push('进行中');
        if (rows.some((r) => isUnreadDone(r))) parts.push('新完成');
        if (rows.some((r) => hasUnsentDraft(r))) parts.push('草稿');
        displayLabel = parts.join(' · ') || '进行中';
      }
      htmlParts.push('<div class="list-section">');
      htmlParts.push('<div class="section-label"><span>' + displayLabel + '</span><span>' + rows.length + '</span></div>');
      htmlParts.push('<div class="inset-group">' + rows.map((s) => renderConvoRowHtml(s, showProjBadge)).join('') + '</div>');
      htmlParts.push('</div>');
    }
    return htmlParts.join('');
  }

  function renderFolderView() {
    if (!state.activeFolder) return;
    const q = state.folderSearchQuery.trim().toLowerCase();
    const fid = state.activeFolder;
    const isArchivedView = fid === '__archived__';
    const filtered = [];
    for (const s of state.summaries.values()) {
      if (isArchivedView) {
        if (!s.archived) continue;
      } else {
        if (s.archived) continue;
        if (fid !== '__all__') {
          const effPid = s.projectId || 'outside-of-project';
          if (effPid !== fid) continue;
        }
      }
      if (q) {
        const pname = getProjectName(s.projectId).toLowerCase();
        if (!s.title.toLowerCase().includes(q) && !pname.includes(q)) continue;
      }
      filtered.push(s);
    }
    filtered.sort((a, b) => {
      if (!isArchivedView && a.pinned !== b.pinned) return a.pinned ? -1 : 1;
      return (b.updatedAt || b.createdAt || '').localeCompare(a.updatedAt || a.createdAt || '');
    });
    folderContainer.innerHTML = renderGroupedConversationsHtml(
      filtered,
      fid === '__all__' || (isArchivedView && !state.boot.scopeProject),
      q ? '未找到匹配对话' : isArchivedView ? '暂无已归档对话' : '该项目暂无对话',
      q ? '换个关键词试试' : isArchivedView ? '在对话列表左滑点击「归档」即可收纳到这里' : '点击右下角「新对话」即可在此项目下开始',
    );
  }

  function renderHomeQuotaCard() {
    if (!homeQuotaCard) return;
    if (state.searchQuery.trim()) {
      homeQuotaCard.innerHTML = '';
      return;
    }
    const groups = Array.isArray(state.boot.quotaSummary?.groups) ? state.boot.quotaSummary.groups : [];
    const tierName = state.boot.plan?.tierName || state.boot.user?.tier || '';

    let groupsHtml = '';
    if (groups.length > 0) {
      groupsHtml = groups
        .map((g) => {
          const buckets = Array.isArray(g.buckets) ? g.buckets : [];
          // Put 5h first, weekly second for intuitive quick scan
          const ordered = [...buckets].sort((a, b) => (String(a.window).toLowerCase() === '5h' ? -1 : String(b.window).toLowerCase() === '5h' ? 1 : 0));
          const ringsHtml = ordered
            .map((b) => {
              const shortWin =
                String(b.window || '').toLowerCase() === '5h'
                  ? '5小时'
                  : String(b.window || '').toLowerCase() === 'weekly'
                    ? '每周'
                    : translateBucketName(b);
              const rst = b.resetTime ? formatResetShort(b.resetTime) : '满额';
              return (
                '<div class="hq-ring-col">' +
                  renderRingGaugeHtml({ frac: b.remainingFraction, size: 46, stroke: 4.5, fontSize: 11 }) +
                  '<span class="hq-ring-win">' + escapeHtml(shortWin) + '</span>' +
                  '<span class="hq-ring-rst">' + escapeHtml(rst) + '</span>' +
                  '</div>'
              );
            })
            .join('');
          return (
            '<div class="hq-ring-group">' +
              '<div class="hq-group-name">' + escapeHtml(translateGroupName(g.name)) + '</div>' +
              '<div class="hq-pair-rings">' + ringsHtml + '</div>' +
              '</div>'
          );
        })
        .join('');
    } else if (state.boot.models.some((m) => m.quota && typeof m.quota.remainingFraction === 'number')) {
      const gem = state.boot.models.find((m) => /gemini/i.test(m.label) && m.quota);
      const cld = state.boot.models.find((m) => /claude/i.test(m.label) && m.quota);
      const pair = [
        gem ? { title: 'Gemini 模型组', q: gem.quota } : null,
        cld ? { title: 'Claude & GPT 模型组', q: cld.quota } : null,
      ].filter(Boolean);
      groupsHtml = pair
        .map(
          (item) =>
            '<div class="hq-ring-group">' +
            '<div class="hq-group-name">' + escapeHtml(item.title) + '</div>' +
            '<div class="hq-pair-rings"><div class="hq-ring-col">' +
            renderRingGaugeHtml({ frac: item.q.remainingFraction, size: 46, stroke: 4.5, fontSize: 11 }) +
            '<span class="hq-ring-win">实时余量</span>' +
            '<span class="hq-ring-rst">' + escapeHtml(item.q.resetTime ? formatResetShort(item.q.resetTime) : '满额') + '</span>' +
            '</div></div></div>',
        )
        .join('');
    } else {
      homeQuotaCard.innerHTML = '';
      return;
    }

    homeQuotaCard.innerHTML =
      '<div class="home-quota-wrap">' +
        '<button type="button" class="home-quota-btn" id="btn-home-quota-open">' +
        '<div class="hq-head">' +
        '<div class="hq-title-wrap">' +
        '<span class="hq-title">模型额度实时圆环</span>' +
        (tierName ? '<span class="hq-tier-pill">' + escapeHtml(tierName) + '</span>' : '') +
        '</div>' +
        '<span class="hq-more">详情 ›</span>' +
        '</div>' +
        '<div class="hq-rings-grid">' + groupsHtml + '</div>' +
        '</button>' +
        '</div>';
  }

  function renderList() {
    renderProjectPills();
    renderHomeQuotaCard();
    if (state.activeFolder) renderFolderView();

    if (!state.summariesLoaded && state.summaries.size === 0) {
      listContainer.innerHTML =
        '<div class="inset-group">' +
        Array.from({ length: 6 })
          .map(
            () =>
              '<div class="skeleton-row"><div class="skel-bar" style="width:72%"></div><div class="skel-bar" style="width:38%;height:11px"></div></div>',
          )
          .join('') +
        '</div>';
      return;
    }

    const q = state.searchQuery.trim().toLowerCase();
    const isScoped = Boolean(state.boot.scopeProject);

    const allUnarchived = [];
    for (const s of state.summaries.values()) {
      if (!s.archived) allUnarchived.push(s);
    }
    allUnarchived.sort((a, b) => (b.updatedAt || b.createdAt || '').localeCompare(a.updatedAt || a.createdAt || ''));

    // Level 1: Clean Apple Folder Home Overview (Multi-project mode, no search)
    if (!isScoped && !q) {
      const htmlParts = [];

      // 1. Pinned, Active (Running/Waiting), Unread Newly-Finished, & Unsent Drafts!
      const spotRank = (s) => {
        if (s.status === 'waiting') return 0;
        if (s.status === 'running') return 1;
        if (isUnreadDone(s)) return 2;
        if (hasUnsentDraft(s)) return 3;
        if (s.pinned) return 4;
        return 5;
      };
      const spotlight = allUnarchived
        .filter((s) => s.pinned || s.status === 'running' || s.status === 'waiting' || isUnreadDone(s) || hasUnsentDraft(s))
        .sort((a, b) => {
          const ra = spotRank(a);
          const rb = spotRank(b);
          if (ra !== rb) return ra - rb;
          return (b.updatedAt || '').localeCompare(a.updatedAt || '');
        })
        .slice(0, 12);
      const newDraftPreview = getDraftSummaryFor('');
      const totalSpotCount = spotlight.length + (newDraftPreview ? 1 : 0);
      if (totalSpotCount > 0) {
        const hasUnread = spotlight.some((s) => isUnreadDone(s));
        const hasDraft = Boolean(newDraftPreview) || spotlight.some((s) => hasUnsentDraft(s));
        const titleParts = ['置顶与进行中'];
        if (hasUnread) titleParts.push('新完成');
        if (hasDraft) titleParts.push('草稿');
        const secTitle = titleParts.join(' · ');
        const rowsHtml =
          (newDraftPreview ? renderNewDraftRowHtml(newDraftPreview) : '') +
          spotlight.map((s) => renderConvoRowHtml(s, true)).join('');
        htmlParts.push('<div class="list-section">');
        htmlParts.push('<div class="section-label"><span>' + secTitle + '</span><span>' + totalSpotCount + '</span></div>');
        htmlParts.push('<div class="inset-group">' + rowsHtml + '</div>');
        htmlParts.push('</div>');
      }

      // 2. Project Folders — separate primary workspaces from automated cron/swarm projects
      const statsMap = new Map();
      for (const p of state.boot.projects) {
        statsMap.set(p.id, {
          id: p.id,
          name: p.id === 'outside-of-project' ? '独立对话' : p.name,
          count: 0,
          latestAt: '',
          latestTitle: '',
          hasRunning: false,
          hasWaiting: false,
          hasUnreadDone: false,
          hasDraft: false,
          isAuto: AUTO_PROJ_RE.test(p.name || ''),
        });
      }
      if (!statsMap.has('outside-of-project')) {
        statsMap.set('outside-of-project', {
          id: 'outside-of-project',
          name: '独立对话',
          count: 0,
          latestAt: '',
          latestTitle: '',
          hasRunning: false,
          hasWaiting: false,
          hasUnreadDone: false,
          hasDraft: false,
          isAuto: false,
        });
      }
      for (const s of allUnarchived) {
        const pid = s.projectId && statsMap.has(s.projectId) ? s.projectId : 'outside-of-project';
        const st = statsMap.get(pid);
        st.count++;
        if (s.status === 'running') st.hasRunning = true;
        if (s.status === 'waiting') st.hasWaiting = true;
        if (isUnreadDone(s)) st.hasUnreadDone = true;
        if (hasUnsentDraft(s)) st.hasDraft = true;
        const ts = s.updatedAt || s.createdAt || '';
        if (!st.latestAt || ts > st.latestAt) {
          st.latestAt = ts;
          st.latestTitle = s.title;
        }
      }

      const allFolders = [...statsMap.values()];
      const primaryFolders = allFolders
        .filter((f) => !f.isAuto && (f.count > 0 || f.id !== 'outside-of-project'))
        .sort((a, b) => {
          if (a.id === 'outside-of-project') return 1;
          if (b.id === 'outside-of-project') return -1;
          return (b.latestAt || '').localeCompare(a.latestAt || '');
        });
      const autoFolders = allFolders
        .filter((f) => f.isAuto)
        .sort((a, b) => (b.latestAt || '').localeCompare(a.latestAt || ''));

      if (primaryFolders.length > 0) {
        htmlParts.push('<div class="list-section">');
        htmlParts.push('<div class="section-label"><span>我的项目</span><span>' + primaryFolders.length + '</span></div>');
        htmlParts.push('<div class="inset-group">');
        primaryFolders.forEach((f, idx) => {
          const vis = resolveProjectVisual(f, idx);
          htmlParts.push(renderFolderRowHtml(f, vis.color, vis.svg));
        });
        htmlParts.push('</div></div>');
      }

      if (autoFolders.length > 0) {
        const autoTotal = autoFolders.reduce((acc, f) => acc + f.count, 0);
        htmlParts.push('<div class="list-section">');
        htmlParts.push(
          '<div class="section-label"><span>定时与自动化</span>' +
            '<button type="button" class="list-section-action" data-toggle-auto="1">' +
            (state.showAutoProjects ? '收起' : '展开 ' + autoFolders.length + ' 个') +
            '</button></div>',
        );
        htmlParts.push('<div class="inset-group">');
        if (!state.showAutoProjects) {
          htmlParts.push(
            '<button type="button" class="proj-folder-row" data-toggle-auto="1">' +
              '<span class="proj-icon teal">' + CLOCK_SVG + '</span>' +
              '<div class="proj-info">' +
              '<div class="proj-name">定时与后台任务</div>' +
              '<div class="proj-sub">' + autoFolders.map((f) => f.name).join('、') + '</div>' +
              '</div>' +
              '<div class="proj-right"><span class="proj-count">' + autoTotal + '</span>' + CHEVRON_SVG + '</div>' +
              '</button>',
          );
        } else {
          autoFolders.forEach((f) => {
            htmlParts.push(renderFolderRowHtml(f, 'teal', CLOCK_SVG));
          });
        }
        htmlParts.push('</div></div>');
      }

      // 3. Recent non-automated conversations (Top 3 quick jump) + "View All"
      const autoIds = new Set(autoFolders.map((f) => f.id));
      const spotlightIds = new Set(spotlight.map((s) => s.id));
      const recent = allUnarchived
        .filter((s) => !autoIds.has(s.projectId) && !spotlightIds.has(s.id))
        .slice(0, 4);
      if (recent.length > 0 || allUnarchived.length > 0) {
        htmlParts.push('<div class="list-section">');
        htmlParts.push('<div class="section-label"><span>最近对话</span><span>共 ' + allUnarchived.length + ' 条</span></div>');
        htmlParts.push('<div class="inset-group">');
        htmlParts.push(recent.map((s) => renderConvoRowHtml(s, true)).join(''));
        htmlParts.push(
          '<button type="button" class="list-more-btn" data-open-folder="__all__">查看全部对话（' + allUnarchived.length + '）›</button>',
        );
        htmlParts.push('</div></div>');
      }

      listContainer.innerHTML = htmlParts.join('');
      return;
    }

    // Scoped Mode (Phone B) or Global Search Results on Home View
    const filtered = [];
    for (const s of allUnarchived) {
      if (q) {
        const pname = getProjectName(s.projectId).toLowerCase();
        if (!s.title.toLowerCase().includes(q) && !pname.includes(q)) continue;
      }
      filtered.push(s);
    }
    filtered.sort((a, b) => {
      if (a.pinned !== b.pinned) return a.pinned ? -1 : 1;
      return (b.updatedAt || b.createdAt || '').localeCompare(a.updatedAt || a.createdAt || '');
    });
    const newDraftTop =
      isScoped && !q && getDraftSummaryFor('')
        ? '<div class="list-section"><div class="section-label"><span>草稿 · 未发送</span><span>1</span></div><div class="inset-group">' +
          renderNewDraftRowHtml(getDraftSummaryFor('')) +
          '</div></div>'
        : '';
    listContainer.innerHTML =
      newDraftTop +
      renderGroupedConversationsHtml(
        filtered,
        !isScoped,
        q ? '未找到匹配对话' : '暂无对话记录',
        q ? '换个关键词试试' : '点击右下角「新对话」即可开始',
      );
  }

  // ===== Render: Chat Header, Grouped Timeline, Live Elapsed Timer, Interactions & Composer =====
  function renderChatHeader() {
    const sum = state.activeId ? state.summaries.get(state.activeId) : null;
    chatTitleEl.textContent = state.activeId ? sum?.title || '对话' : '新对话';
    const modelObj = getActiveModelObj();
    const modelLabel = getActiveModelLabel();
    const projName = state.boot.scopeProject?.name
      ? state.boot.scopeProject.name
      : state.activeId
        ? getProjectName(sum?.projectId)
        : getProjectName(state.selectedNewChatProject) || '独立对话';

    // Quota snippet for active model (5h / weekly or direct remaining %)
    let quotaPart = '';
    const qSnap = getModelQuotaSnapshot(modelObj);
    if (qSnap) {
      if (qSnap.b5h && qSnap.bWeek) {
        quotaPart = formatQuotaPct(qSnap.b5h.remainingFraction, 0) + '/' + formatQuotaPct(qSnap.bWeek.remainingFraction, 0);
      } else if (qSnap.b5h) {
        quotaPart = formatQuotaPct(qSnap.b5h.remainingFraction, 0);
      } else if (typeof qSnap.directFrac === 'number') {
        quotaPart = formatQuotaPct(qSnap.directFrac, 0);
      }
    }

    // Context window usage snippet (compact so full model + quota + context fits cleanly)
    const cu = state.convo.contextUsage;
    const ctxPart =
      cu && cu.max > 0 ? '上下文' + Math.round((cu.used / cu.max) * 100) + '%' : '';

    const subParts = [modelLabel];
    if (quotaPart) subParts.push(quotaPart);
    if (ctxPart) subParts.push(ctxPart);
    else if (projName) subParts.push(projName);

    chatSubTextEl.textContent = subParts.join(' · ');
    const backTarget = state.boot.scopeProject
      ? '列表'
      : state.activeFolder
        ? getFolderDisplayName(state.activeFolder)
        : '项目';
    const btnBackEl = $('btn-back');
    if (btnBackEl) btnBackEl.setAttribute('aria-label', '返回 ' + backTarget);
    if (btnBackLabel) btnBackLabel.textContent = backTarget.slice(0, 8);
  }

  function groupTimelineSteps(steps) {
    const groups = [];
    let toolBuf = [];
    const flushTools = () => {
      if (toolBuf.length > 0) {
        groups.push({ kind: 'tool-group', key: 'tg-' + toolBuf[0].index, items: toolBuf });
        toolBuf = [];
      }
    };
    for (const s of steps) {
      if (s.kind === 'tool') {
        toolBuf.push(s);
      } else {
        flushTools();
        groups.push(s);
      }
    }
    flushTools();
    return groups;
  }

  function renderToolGroupHtml(group) {
    const items = group.items;
    const isRunning = items.some((x) => x.status === 'running');
    const isOpen = state.expandedCapsules.has(group.key);
    const totalMs = items.reduce((acc, x) => acc + (x.durationMs || 0), 0);
    const last = items[items.length - 1];

    let label = '';
    const firstStartMs = Date.parse(items[0]?.createdAt || '') || 0;
    if (isRunning) {
      label = last.title + (last.subtitle ? ' · ' + last.subtitle : '');
    } else if (items.length === 1) {
      const dStr = items[0].durationMs > 0 ? ' · ' + formatDuration(items[0].durationMs) : '';
      label = items[0].title + (items[0].subtitle ? ' · ' + items[0].subtitle : dStr);
    } else {
      const dur = totalMs > 0 ? ' · ' + formatDuration(totalMs) : '';
      label = '已完成 ' + items.length + ' 步操作' + dur;
    }
    const liveStepSpan = isRunning && firstStartMs > 0
      ? '<span class="running-step-elapsed" data-start-ms="' + firstStartMs + '" style="font-size:12px;color:var(--green);font-weight:600;flex-shrink:0;font-variant-numeric:tabular-nums">' + formatElapsedLive(Date.now() - firstStartMs) + '</span>'
      : '';

    const bodyItemsHtml = items
      .map((item) => {
        const dur = item.durationMs > 0 ? formatDuration(item.durationMs) : '';
        const sub = [item.subtitle, dur].filter(Boolean).join(' · ');
        let extra = '';
        if (item.command) {
          extra += '<pre class="tool-item-pre">$ ' + escapeHtml(item.command) + (item.output ? '\n\n' + escapeHtml(item.output) : '') + '</pre>';
        } else if (item.markdown) {
          extra += '<div class="tool-item-pre" style="font-family:var(--font-sans)">' + renderMarkdown(item.markdown) + '</div>';
        } else if (item.detail) {
          extra += '<pre class="tool-item-pre">' + escapeHtml(item.detail) + '</pre>';
        }
        if (item.isArtifact && item.artifactUri) {
          extra +=
            '<button type="button" class="artifact-btn" data-artifact-uri="' +
            escapeHtml(item.artifactUri) +
            '">📄 全屏阅读文档 ›</button>';
        }
        return (
          '<div class="tool-item">' +
            '<div class="tool-item-head">' +
            '<span class="tool-item-title">' + escapeHtml(item.title) + '</span>' +
            (sub ? '<span class="tool-item-sub">' + escapeHtml(sub) + '</span>' : '') +
            '</div>' +
            extra +
            '</div>'
        );
      })
      .join('');

    return (
      '<div class="tool-capsule' + (isRunning ? ' running' : '') + (isOpen ? ' open' : '') + '" data-capsule-key="' + escapeHtml(group.key) + '">' +
        '<button type="button" class="tool-capsule-head" data-toggle-capsule="' + escapeHtml(group.key) + '">' +
        '<span class="dot ' + (isRunning ? 'running' : 'idle') + '"></span>' +
        '<span class="tool-capsule-label">' + escapeHtml(label) + '</span>' +
        liveStepSpan +
        '<svg class="tool-capsule-chev" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><polyline points="9 18 15 12 9 6"/></svg>' +
        '</button>' +
        '<div class="tool-capsule-body-wrap"><div class="tool-capsule-body"><div class="tool-list">' +
        bodyItemsHtml +
        '</div></div></div>' +
        '</div>'
    );
  }

  let chatRenderTimer = 0;
  let lastChatRenderAt = 0;
  let userTouchingChat = false;
  let listDirty = false;
  let navAnimatingUntil = 0;
  let programmaticScrollUntil = 0;
  let needsInitialScroll = false;
  let lastChatScrollTop = 0;

  function scrollToBottomNow() {
    programmaticScrollUntil = Date.now() + 260;
    chatScroll.scrollTop = chatScroll.scrollHeight;
    lastChatScrollTop = chatScroll.scrollTop;
    btnJumpBottom.classList.remove('visible');
  }
  function scheduleChatRender() {
    if (chatRenderTimer) return;
    const now = Date.now();
    const animWait = navAnimatingUntil > now ? navAnimatingUntil - now : 0;
    const throttleWait = now - lastChatRenderAt >= 55 ? 0 : 55 - (now - lastChatRenderAt);
    const delay = Math.max(animWait, throttleWait);
    chatRenderTimer = setTimeout(() => {
      chatRenderTimer = 0;
      requestAnimationFrame(() => {
        lastChatRenderAt = Date.now();
        renderChat();
      });
    }, delay);
  }

  function reconcileChatSlots(slots) {
    const existing = new Map();
    for (const child of Array.from(chatMessagesEl.children)) {
      const k = child.dataset?.rkey;
      if (k) existing.set(k, child);
      else child.remove();
    }
    const wantedKeys = new Set(slots.map((s) => s.key));
    let mutated = false;
    for (const [k, el] of existing) {
      if (!wantedKeys.has(k)) {
        el.remove();
        existing.delete(k);
        mutated = true;
      }
    }
    for (let i = 0; i < slots.length; i++) {
      const slot = slots[i];
      let el = existing.get(slot.key);
      if (!el) {
        el = document.createElement('div');
        el.className = 'timeline-slot';
        el.dataset.rkey = slot.key;
        el.dataset.rsig = slot.sig;
        el.innerHTML = slot.renderHtml();
        mutated = true;
      } else if (el.dataset.rsig !== slot.sig) {
        el.dataset.rsig = slot.sig;
        el.innerHTML = slot.renderHtml();
        mutated = true;
      }
      const curAtIdx = chatMessagesEl.children[i];
      if (curAtIdx !== el) {
        chatMessagesEl.insertBefore(el, curAtIdx || null);
        mutated = true;
      }
    }
    return mutated;
  }

  function renderChat() {
    const c = state.convo;
    const sorted = [...c.stepsByIndex.values()].sort((a, b) => a.index - b.index);

    // Load older messages button
    const hasOlder = Boolean(state.activeId && c.earliestIndex !== null && c.earliestIndex > 0);
    loadOlderWrap.classList.toggle('show', hasOlder);
    btnLoadOlder.textContent = c.loadingOlder ? '正在加载更早消息…' : '加载更早消息（前 ' + (c.earliestIndex || 0) + ' 步）';
    btnLoadOlder.disabled = c.loadingOlder;

    if (!state.activeId && !c.optimisticUserText) {
      const scopeName =
        state.boot.scopeProject?.name || getProjectName(state.selectedNewChatProject) || '独立对话';
      const label = getActiveModelLabel();
      reconcileChatSlots([
        {
          key: 'welcome',
          sig: label + '|' + scopeName,
          renderHtml: () =>
            '<div class="chat-welcome">' +
              '<div class="welcome-orb"><svg width="28" height="28" viewBox="0 0 24 24" fill="none"><path d="M12 2.4c.44 4.5 1.95 7.2 6.5 8-4.55.8-6.06 3.5-6.5 8-.44-4.5-1.95-7.2-6.5-8 4.55-.8 6.06-3.5 6.5-8Z" fill="#ffffff"/><circle cx="18.6" cy="5.6" r="1.5" fill="#fff" fill-opacity="0.72"/></svg></div>' +
              '<h2>有什么可以帮你？</h2>' +
              '<div class="welcome-meta-pills">' +
              '<button type="button" class="welcome-pill" data-welcome-open-models="1">✦ ' + escapeHtml(label) + ' ▾</button>' +
              '<button type="button" class="welcome-pill" data-welcome-open-models="1">📁 ' + escapeHtml(scopeName) + '</button>' +
              '</div>' +
              '<div class="welcome-chips">' +
              '<button type="button" class="welcome-chip" data-welcome-prompt="/plan ">📋 先制定方案</button>' +
              '<button type="button" class="welcome-chip" data-welcome-prompt="/boost ">⚡ 深度思考增强</button>' +
              '<button type="button" class="welcome-chip" data-welcome-prompt="帮我梳理并优化下面这段内容：\n">📝 润色与梳理</button>' +
              '<button type="button" class="welcome-chip" data-welcome-prompt="帮我全面排查以下问题并直接修复：\n">🔍 排查与修复</button>' +
              '</div>' +
              '</div>',
        },
      ]);
      renderInteractionDock();
      updateSendButton();
      return;
    }

    const grouped = groupTimelineSteps(sorted);
    const slots = [];

    for (const item of grouped) {
      if (item.kind === 'user') {
        const imgSig = (item.images || []).map((im) => im?.uri || '').join(',');
        const audSig = (item.audios || []).map((a) => a?.durationSeconds || 0).join(',');
        const attSig = (item.attachments || []).map((a) => a.name).join(',');
        slots.push({
          key: 'u-' + item.index,
          sig: (item.text || '') + '|' + imgSig + '|' + audSig + '|' + attSig,
          renderHtml: () => {
            const imgTags = [];
            const chips = [];
            if (item.images?.length) {
              let fallbackCount = 0;
              for (const im of item.images) {
                if (im?.uri && state.activeId) {
                  const src =
                    '/m/api/media?uri=' + encodeURIComponent(im.uri) + '&cascadeId=' + encodeURIComponent(state.activeId);
                  imgTags.push(
                    '<img class="msg-user-img" src="' + src + '" decoding="async" alt="图片" data-preview-img="' + src + '" />',
                  );
                } else {
                  fallbackCount++;
                }
              }
              if (fallbackCount > 0) chips.push('<span class="attach-chip">🖼 ' + fallbackCount + ' 张图片</span>');
            }
            if (item.audios?.length) {
              for (const aud of item.audios) {
                const sec = Math.max(1, Math.round(aud.durationSeconds || 0));
                chips.push('<span class="attach-chip">🎤 语音消息 ' + (aud.durationSeconds ? sec + 's' : '') + '</span>');
              }
            }
            if (item.attachments?.length) {
              for (const a of item.attachments) {
                if (a.kind === 'conversation') {
                  chips.push('<span class="attach-chip">💬 @' + escapeHtml(a.name) + '</span>');
                  continue;
                }
                const readable =
                  a.uri &&
                  /\.(?:md|markdown|mdx|txt|json|csv|log|ya?ml|html|js|mjs|ts|py|sql|docx?|xlsx?|pptx?|pdf)$/i.test(a.name || '');
                if (readable) {
                  const ic = /\.docx?$/i.test(a.name || '')
                    ? '📘 '
                    : /\.xlsx?$/i.test(a.name || '')
                      ? '📗 '
                      : /\.pptx?$/i.test(a.name || '')
                        ? '📙 '
                        : /\.pdf$/i.test(a.name || '')
                          ? '📕 '
                          : '📄 ';
                  chips.push('<button type="button" class="attach-chip clickable" data-artifact-uri="' + escapeHtml(a.uri) + '">' + ic + escapeHtml(a.name) + ' ›</button>');
                } else {
                  chips.push('<span class="attach-chip">📎 ' + escapeHtml(a.name) + '</span>');
                }
              }
            }
            return (
              '<div class="msg-user-wrap">' +
                (imgTags.length ? '<div class="msg-user-imgs">' + imgTags.join('') + '</div>' : '') +
                (item.text ? '<div class="msg-user-bubble">' + escapeHtml(item.text) + '</div>' : '') +
                (chips.length ? '<div class="msg-user-meta">' + chips.join('') + '</div>' : '') +
                '</div>'
            );
          },
        });
      } else if (item.kind === 'tool-group') {
        const isOpen = state.expandedCapsules.has(item.key) ? '1' : '0';
        const sig =
          isOpen +
          '|' +
          item.items
            .map((x) => x.index + ':' + x.status + ':' + (x.durationMs || 0) + ':' + (x.output?.length || 0) + ':' + (x.detail?.length || 0))
            .join(',');
        slots.push({
          key: item.key,
          sig,
          renderHtml: () => renderToolGroupHtml(item),
        });
      } else if (item.kind === 'assistant') {
        const thOpen = state.expandedCapsules.has('th-' + item.index) ? '1' : '0';
        const txt = item.text || '';
        const sig =
          item.status +
          '|' +
          txt.length +
          '|' +
          txt.slice(-48) +
          '|' +
          (item.thinking?.length || 0) +
          '|' +
          thOpen;
        slots.push({
          key: 'a-' + item.index,
          sig,
          renderHtml: () => {
            const thinkingHtml = item.thinking
              ? renderToolGroupHtml({
                  key: 'th-' + item.index,
                  items: [
                    {
                      index: item.index,
                      kind: 'tool',
                      toolType: 'thinking',
                      status: 'done',
                      durationMs: 0,
                      title: '思考过程',
                      subtitle: item.thinkingDuration || '',
                      detail: item.thinking,
                    },
                  ],
                })
              : '';
            const encodedMd = encodeURIComponent(txt);
            const durText = item.durationMs > 0 ? '耗时 ' + formatDuration(item.durationMs) : '';
            const relText = item.createdAt ? formatRelTime(item.createdAt) : '';
            const metaFoot = [durText, relText].filter(Boolean).join(' · ');
            return (
              '<div class="msg-ai">' +
                thinkingHtml +
                '<div class="msg-ai-body">' + renderMarkdown(txt) + '</div>' +
                '<div class="msg-ai-foot">' +
                '<button type="button" class="msg-foot-btn" data-copy-code="' + encodedMd + '">复制全文</button>' +
                (txt.length > 500
                  ? '<button type="button" class="msg-foot-btn" data-expand-md="' + encodedMd + '">全屏精读</button>'
                  : '') +
                (metaFoot ? '<span class="msg-ai-time">' + escapeHtml(metaFoot) + '</span>' : '') +
                '</div>' +
                '</div>'
            );
          },
        });
      } else if (item.kind === 'system') {
        slots.push({
          key: 'sys-' + item.index,
          sig: item.text || '',
          renderHtml: () => '<div class="msg-system">' + escapeHtml(item.text) + '</div>',
        });
      } else if (item.kind === 'interaction' && !item.waiting) {
        let summaryText = item.title || '已确认交互';
        if (item.interactionType === 'askQuestion' && Array.isArray(item.questions)) {
          const picked = item.questions
            .map((q) => {
              const sel = (q.selectedOptionIds || [])
                .map((sid) => q.options.find((o) => o.id === sid)?.text || sid)
                .join('、');
              return sel || q.writeInResponse || '';
            })
            .filter(Boolean);
          if (picked.length) summaryText = '已选择：' + picked.join(' / ');
        }
        slots.push({
          key: 'id-' + item.index,
          sig: summaryText,
          renderHtml: () => '<div class="msg-interact-done">✓ ' + escapeHtml(summaryText) + '</div>',
        });
      }
    }

    if (c.optimisticUserText || c.optimisticUserImages > 0 || c.optimisticUserAudios > 0) {
      slots.push({
        key: 'opt-user',
        sig: (c.optimisticUserText || '') + '|' + c.optimisticUserImages + '|' + c.optimisticUserAudios,
        renderHtml: () =>
          '<div class="msg-user-wrap">' +
            (c.optimisticUserText ? '<div class="msg-user-bubble">' + escapeHtml(c.optimisticUserText) + '</div>' : '') +
            (c.optimisticUserImages > 0 || c.optimisticUserAudios > 0
              ? '<div class="msg-user-meta">' +
                (c.optimisticUserImages > 0 ? '<span class="attach-chip">🖼 ' + c.optimisticUserImages + ' 张图片</span>' : '') +
                (c.optimisticUserAudios > 0 ? '<span class="attach-chip">🎤 语音消息</span>' : '') +
                '</div>'
              : '') +
            '</div>',
      });
    }

    if (c.status === 'running' || state.sending) {
      const startMs = getActiveTurnStartMs();
      slots.push({
        key: 'typing',
        sig: String(startMs),
        renderHtml: () =>
          '<div class="live-elapsed-row">' +
            '<div class="typing-dots"><span></span><span></span><span></span></div>' +
            '<span id="live-elapsed-label" data-start-ms="' + startMs + '">正在处理 · ' + formatElapsedLive(Date.now() - startMs) + '</span>' +
            '</div>',
      });
    }

    const didMutate = reconcileChatSlots(slots);
    renderInteractionDock();
    renderQueueDock();
    updateSendButton();

    if ((didMutate || needsInitialScroll) && state.pinnedToBottom && !userTouchingChat) {
      needsInitialScroll = false;
      scrollToBottomNow();
      requestAnimationFrame(() => {
        if (state.view === 'chat' && state.pinnedToBottom && !userTouchingChat) {
          scrollToBottomNow();
        }
      });
    }
  }

  let lastInteractionDockSig = '';
  function renderInteractionDock() {
    const waiting = state.convo.waitingInteractions;
    if (!waiting || waiting.length === 0) {
      if (lastInteractionDockSig !== '') {
        lastInteractionDockSig = '';
        interactionDock.classList.remove('show');
        interactionDock.innerHTML = '';
      }
      return;
    }
    const cur = waiting[0];
    const draft = state.interactionDrafts.get(cur.index);
    const selSig = draft
      ? Object.entries(draft.selections || {})
          .map(([k, v]) => k + ':' + [...v].sort().join(','))
          .join(';')
      : '';
    const sig = cur.index + '|' + cur.interactionType + '|' + (cur.command || '') + '|' + selSig;
    if (sig === lastInteractionDockSig) return;
    lastInteractionDockSig = sig;
    interactionDock.classList.add('show');

    if (cur.interactionType === 'askQuestion') {
      let draft = state.interactionDrafts.get(cur.index);
      if (!draft) {
        draft = { selections: {}, writeIns: {} };
        state.interactionDrafts.set(cur.index, draft);
      }
      const qHtml = (cur.questions || [])
        .map((q, qi) => {
          const selSet = draft.selections[qi] || new Set();
          const optsHtml = (q.options || [])
            .map(
              (o) =>
                '<button type="button" class="interact-opt' +
                (selSet.has(o.id) ? ' selected' : '') +
                '" data-aq-step="' + cur.index + '" data-aq-q="' + qi + '" data-aq-opt="' + escapeHtml(o.id) + '" data-aq-multi="' + (q.isMultiSelect ? '1' : '0') + '">' +
                escapeHtml(o.text) +
                '</button>',
            )
            .join('');
          const writeVal = draft.writeIns[qi] || '';
          return (
            '<div class="interact-q-block">' +
              '<div class="interact-q-title">' + escapeHtml(q.question) + (q.isMultiSelect ? '（可多选）' : '') + '</div>' +
              '<div class="interact-opts">' + optsHtml + '</div>' +
              '<input type="text" class="interact-writein" placeholder="或直接输入其他补充要求（选填）…" value="' + escapeHtml(writeVal) + '" data-aq-writein="' + cur.index + '" data-aq-wq="' + qi + '" />' +
              '</div>'
          );
        })
        .join('');

      interactionDock.innerHTML =
        '<div class="interact-card">' +
          '<div class="interact-head"><span class="dot waiting"></span><span class="interact-title">需要你的确认</span></div>' +
          qHtml +
          '<div class="interact-btns">' +
          '<button type="button" class="btn-pill secondary" data-aq-cancel="' + cur.index + '">取消</button>' +
          '<button type="button" class="btn-pill primary" data-aq-submit="' + cur.index + '">提交选择</button>' +
          '</div>' +
          '</div>';
      return;
    }

    // Permission / Run Command approval card
    interactionDock.innerHTML =
      '<div class="interact-card">' +
        '<div class="interact-head"><span class="dot waiting"></span><span class="interact-title">' + escapeHtml(cur.title || '等待授权') + '</span></div>' +
        (cur.command ? '<pre class="interact-cmd">' + escapeHtml(cur.command) + '</pre>' : '') +
        (cur.detail ? '<div style="font-size:13px;color:var(--label-2);margin-bottom:10px;word-break:break-all">' + escapeHtml(cur.detail) + '</div>' : '') +
        '<div class="interact-btns">' +
        '<button type="button" class="btn-pill danger" data-perm-act="deny" data-perm-step="' + cur.index + '">拒绝</button>' +
        '<button type="button" class="btn-pill allow" data-perm-act="allow" data-perm-step="' + cur.index + '">允许执行</button>' +
        '</div>' +
        '</div>';
  }

  let lastQueueDockSig = '';
  function renderQueueDock() {
    const qList = state.activeId ? state.queuedByConvo.get(state.activeId) || [] : [];
    const sig = qList.map((q) => q.id + ':' + q.text.length + ':' + q.images.length + ':' + q.audios.length).join('|');
    if (sig === lastQueueDockSig) return;
    lastQueueDockSig = sig;
    if (qList.length === 0) {
      queueDock.classList.remove('show');
      queueDock.innerHTML = '';
      return;
    }
    queueDock.classList.add('show');
    const itemsHtml = qList
      .map((item) => {
        const labelParts = [];
        if (item.text) labelParts.push(item.text);
        if (item.images.length) labelParts.push('[' + item.images.length + '张图]');
        if (item.audios.length) labelParts.push('[语音]');
        const summary = labelParts.join(' ') || '附件消息';
        return (
          '<div class="queue-item">' +
            '<span class="queue-text">' + escapeHtml(summary) + '</span>' +
            '<div class="queue-acts">' +
            '<button type="button" class="queue-btn now" data-q-now="' + item.id + '">立即发</button>' +
            '<button type="button" class="queue-btn" data-q-edit="' + item.id + '">编辑</button>' +
            '<button type="button" class="queue-btn del" data-q-del="' + item.id + '">×</button>' +
            '</div>' +
            '</div>'
        );
      })
      .join('');
    queueDock.innerHTML =
      '<div class="queue-card">' +
        '<div class="queue-head"><span>待发送队列（' + qList.length + ' 条 · 回复完成后自动发出）</span></div>' +
        itemsHtml +
        '</div>';
  }

  function updateSendButton() {
    const isRunning = state.convo.status === 'running';
    const hasInput =
      composerInput.value.trim().length > 0 ||
      state.pendingImages.length > 0 ||
      state.pendingAudios.length > 0 ||
      state.pendingMentions.length > 0;
    const showLiveBtn = !isRunning && !hasInput && !state.sending;
    if (btnLiveVoice) {
      btnLiveVoice.style.display = showLiveBtn ? 'inline-flex' : 'none';
      btnLiveVoice.classList.toggle('active', liveVoiceActive);
    }
    btnSend.style.display = showLiveBtn ? 'none' : 'inline-flex';
    if (isRunning && !hasInput) {
      btnSend.className = 'stop';
      btnSend.setAttribute('aria-label', '停止生成');
      btnSend.innerHTML = '<svg width="14" height="14" viewBox="0 0 24 24" fill="currentColor"><rect x="4" y="4" width="16" height="16" rx="3"/></svg>';
    } else if (isRunning && hasInput && state.activeId) {
      btnSend.className = 'queue';
      btnSend.setAttribute('aria-label', '加入待发送队列');
      btnSend.innerHTML = '<svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.3" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="9"/><polyline points="12 7 12 12 15 15"/></svg>';
    } else {
      btnSend.className = hasInput && !state.sending ? 'ready' : '';
      btnSend.setAttribute('aria-label', '发送');
      btnSend.innerHTML = '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"><line x1="12" y1="19" x2="12" y2="5"/><polyline points="5 12 12 5 19 12"/></svg>';
    }
  }

  // ===== Per-Conversation Input Drafts =====
  function draftKeyFor(cid) {
    return cid || '__new__';
  }

  function saveCurrentDraft() {
    const k = draftKeyFor(state.activeId);
    const val = composerInput.value || '';
    const prev = (state.draftsByConvo.get(k) || '').trim();
    const next = val.trim();
    if (next) state.draftsByConvo.set(k, val);
    else state.draftsByConvo.delete(k);

    const prevMedia = state.mediaDraftsByConvo.get(k);
    const prevMediaSig = prevMedia ? `${prevMedia.images.length}:${prevMedia.audios.length}:${(prevMedia.mentions || []).length}` : '0:0:0';
    const nextMediaSig = `${state.pendingImages.length}:${state.pendingAudios.length}:${state.pendingMentions.length}`;
    if (state.pendingImages.length > 0 || state.pendingAudios.length > 0 || state.pendingMentions.length > 0) {
      state.mediaDraftsByConvo.set(k, {
        images: state.pendingImages.slice(),
        audios: state.pendingAudios.slice(),
        mentions: state.pendingMentions.slice(),
      });
    } else {
      state.mediaDraftsByConvo.delete(k);
    }

    if (prev !== next) persistDraftsToStorage();
    if (prev !== next || prevMediaSig !== nextMediaSig) {
      notifyDraftListChange(Boolean(prev) !== Boolean(next) || (prevMediaSig === '0:0:0') !== (nextMediaSig === '0:0:0'));
    }
  }

  function restoreCurrentDraft(cid) {
    const k = draftKeyFor(cid);
    composerInput.value = state.draftsByConvo.get(k) || '';
    const media = state.mediaDraftsByConvo.get(k);
    state.pendingImages = media ? (media.images || []).slice() : [];
    state.pendingAudios = media ? (media.audios || []).slice() : [];
    state.pendingMentions = media ? (media.mentions || []).slice() : [];
    autoResizeComposer();
    renderSlashBar();
    renderComposerPreviews();
  }

  // ===== Navigation (3-Layer Push / Pop + Deep Links) =====
  function resetActiveConvo(cid) {
    state.activeId = cid;
    state.convo = {
      id: cid,
      trajectoryId: '',
      status: 'idle',
      totalSteps: 0,
      earliestIndex: null,
      stepsByIndex: new Map(),
      waitingInteractions: [],
      contextUsage: null,
      activeModel: '',
      artifacts: [],
      optimisticUserText: '',
      optimisticUserImages: 0,
      optimisticUserAudios: 0,
      optimisticAfterIndex: -1,
      localSendAt: 0,
      loadingOlder: false,
    };
    state.expandedCapsules.clear();
    state.interactionDrafts.clear();
    state.pinnedToBottom = true;
    btnJumpBottom.classList.remove('visible');
  }

  function getChatUnderView() {
    return state.activeFolder && viewFolder.classList.contains('active') ? viewFolder : viewList;
  }

  let closeCleanupTimer = 0;

  async function openConversation(cid, { pushHistory = true, projectId = '' } = {}) {
    if (closeCleanupTimer) {
      clearTimeout(closeCleanupTimer);
      closeCleanupTimer = 0;
    }
    closeSideDrawer();
    if (state.view === 'chat' || isSplitMode()) saveCurrentDraft();
    if (liveVoiceActive && liveVoiceConvId !== cid) stopLiveVoiceCall();

    if (!cid) {
      if (state.boot.scopeProject?.id) {
        state.selectedNewChatProject = state.boot.scopeProject.id;
      } else if (projectId) {
        state.selectedNewChatProject = projectId;
      } else if (state.view === 'folder' && state.activeFolder && state.activeFolder !== '__all__') {
        state.selectedNewChatProject = state.activeFolder;
      } else {
        state.selectedNewChatProject = 'outside-of-project';
      }
    }

    state.swipedRowId = '';
    const isSame = state.activeId === cid && Boolean(cid) && state.convo.stepsByIndex.size > 0;
    if (!isSame) {
      resetActiveConvo(cid);
      chatMessagesEl.innerHTML = '';
      lastInteractionDockSig = '';
      interactionDock.classList.remove('show');
      interactionDock.innerHTML = '';
      loadOlderWrap.classList.remove('show');
    }
    restoreCurrentDraft(cid);
    state.view = 'chat';
    if (cid) markConvoViewed(cid);
    state.pinnedToBottom = true;
    needsInitialScroll = true;
    lastQueueDockSig = '__reset__';
    renderChatHeader();
    renderQueueDock();
    updateSendButton();
    syncSplitActiveRow();

    if (isSplitMode()) {
      viewChat.classList.add('active');
      if (isSame) {
        scrollToBottomNow();
        scheduleChatRender();
      }
      if (!cid && composerInput) {
        setTimeout(() => { try { composerInput.focus(); } catch {} }, 40);
      }
    } else {
      const underEl = getChatUnderView();
      navAnimatingUntil = Date.now() + 255;
      underEl.classList.add('pushed');
      viewChat.classList.add('animating', 'active');
      if (isSame) {
        scrollToBottomNow();
        scheduleChatRender();
      }
    }

    if (pushHistory) {
      const targetPath = cid ? '/m/c/' + encodeURIComponent(cid) : '/m';
      if (location.pathname !== targetPath) {
        setTimeout(() => {
          if (state.view === 'chat' && state.activeId === cid && location.pathname !== targetPath) {
            try { history.replaceState({ view: 'chat', cid }, '', targetPath); } catch {}
          }
        }, 270);
      }
    }

    if (cid) {
      connectConvoSse(cid);
      const cached = await idbGet('convo:' + cid);
      if (cached && state.activeId === cid && state.convo.stepsByIndex.size === 0 && Array.isArray(cached.steps)) {
        state.convo.trajectoryId = cached.trajectoryId || '';
        state.convo.totalSteps = cached.totalSteps || 0;
        state.convo.earliestIndex = cached.earliestIndex ?? null;
        state.convo.artifacts = cached.artifacts || [];
        for (const s of cached.steps) {
          if (s && Number.isInteger(s.index)) state.convo.stepsByIndex.set(s.index, s);
        }
        scheduleChatRender();
      }
    } else {
      closeConvoSse();
      scheduleChatRender();
    }
  }

  function closeConversation({ pushHistory = true, fromSwipe = false } = {}) {
    saveCurrentDraft();
    if (document.activeElement === composerInput) composerInput.blur();
    stopVoiceRecording(true);
    if (liveVoiceActive) stopLiveVoiceCall();
    closeConvoSse();

    const underEl = getChatUnderView();
    state.view = underEl === viewFolder ? 'folder' : 'list';
    setStatusBanner(false);

    if (closeCleanupTimer) {
      clearTimeout(closeCleanupTimer);
      closeCleanupTimer = 0;
    }

    if (fromSwipe) {
      viewChat.classList.remove('active', 'animating');
      underEl.classList.remove('pushed');
      if (pushHistory && location.pathname !== '/m') {
        try { history.replaceState({ view: state.view }, '', '/m'); } catch {}
      }
      if (listDirty) {
        listDirty = false;
        renderList();
      }
      return;
    }

    navAnimatingUntil = Date.now() + 255;
    viewChat.classList.add('animating');
    viewChat.classList.remove('active');
    underEl.classList.remove('pushed');

    closeCleanupTimer = setTimeout(() => {
      closeCleanupTimer = 0;
      if (state.view === 'chat') return;
      viewChat.classList.remove('animating');
      if (pushHistory && location.pathname !== '/m') {
        try { history.replaceState({ view: state.view }, '', '/m'); } catch {}
      }
      if (listDirty) {
        listDirty = false;
        renderList();
      }
    }, 265);
  }

  // ===== 120Hz Interactive Swipe-Back with Parallax & Velocity-Matched Springs =====
  function attachInteractiveSwipeBack({ topEl, getUnderEl, canStart, onPop }) {
    let tracking = false;
    let locked = false;
    let startX = 0;
    let startY = 0;
    let prevX = 0;
    let prevT = 0;
    let lastDx = 0;
    let instVel = 0;
    let rafId = 0;
    let underEl = null;

    const applyDragFrame = () => {
      rafId = 0;
      if (!locked) return;
      const w = Math.max(1, window.innerWidth);
      const p = lastDx / w;
      topEl.style.transform = 'translate3d(' + lastDx + 'px, 0, 0)';
      if (underEl) underEl.style.transform = 'translate3d(' + (-24 * (1 - p)).toFixed(2) + '%, 0, 0)';
    };

    topEl.addEventListener(
      'touchstart',
      (e) => {
        if (!canStart() || e.touches.length !== 1) return;
        if (sheetBackdrop.classList.contains('open') || readerModal.classList.contains('open') || imgLightbox.classList.contains('open')) return;
        const t = e.touches[0];
        // Generous 0..76px left thumb zone; ignore horizontal scrollables & form controls
        if (t.clientX > 76) return;
        if (e.target.closest('input, textarea, select, .md-code-pre, .md-table-scroll, .slash-bar, .convo-actions-bg')) return;
        tracking = true;
        locked = false;
        startX = t.clientX;
        startY = t.clientY;
        prevX = startX;
        prevT = performance.now();
        lastDx = 0;
        instVel = 0;
        underEl = getUnderEl();
      },
      { passive: true },
    );

    topEl.addEventListener(
      'touchmove',
      (e) => {
        if (!tracking || e.touches.length !== 1) return;
        const t = e.touches[0];
        const dx = t.clientX - startX;
        const dy = Math.abs(t.clientY - startY);
        if (!locked) {
          if (dy > 12 && dy > dx * 0.85) {
            tracking = false;
            return;
          }
          if (dx > 8 && dx > dy * 1.15) {
            locked = true;
            topEl.classList.add('dragging');
            if (underEl) underEl.classList.add('dragging');
          } else {
            return;
          }
        }
        const now = performance.now();
        const dt = Math.max(1, now - prevT);
        const stepVel = (t.clientX - prevX) / dt;
        instVel = instVel * 0.35 + stepVel * 0.65;
        prevX = t.clientX;
        prevT = now;

        const w = Math.max(1, window.innerWidth);
        lastDx = Math.max(0, Math.min(w, dx));
        if (!rafId) rafId = requestAnimationFrame(applyDragFrame);
      },
      { passive: true },
    );

    const finishSwipe = () => {
      if (!tracking) return;
      tracking = false;
      if (rafId) {
        cancelAnimationFrame(rafId);
        rafId = 0;
      }
      if (!locked) return;

      // Flush final drag delta before unlocking so even sub-frame 8ms flicks start from exact finger position
      applyDragFrame();
      void topEl.offsetWidth;
      locked = false;

      const w = Math.max(1, window.innerWidth);
      const shouldPop = (lastDx > w * 0.25 && instVel >= -0.12) || (lastDx > 22 && instVel > 0.28);
      const remPx = shouldPop ? w - lastDx : lastDx;
      const speed = Math.max(Math.abs(instVel), 0.9);
      const durMs = Math.max(130, Math.min(250, Math.round(remPx / speed)));
      const curve = 'transform ' + durMs + 'ms cubic-bezier(0.22, 1, 0.36, 1)';
      const capturedUnder = underEl;

      topEl.classList.remove('dragging');
      if (capturedUnder) capturedUnder.classList.remove('dragging');
      if (shouldPop) topEl.style.pointerEvents = 'none';
      topEl.style.transition = curve;
      if (capturedUnder) capturedUnder.style.transition = curve;

      // Animate directly from finger release position to target with matched velocity!
      topEl.style.transform = shouldPop ? 'translate3d(100%, 0, 0)' : 'translate3d(0, 0, 0)';
      if (capturedUnder) {
        capturedUnder.style.transform = shouldPop ? 'translate3d(0, 0, 0)' : 'translate3d(-24%, 0, 0)';
      }

      setTimeout(() => {
        if (shouldPop) onPop();
        topEl.style.transition = '';
        topEl.style.transform = '';
        topEl.style.pointerEvents = '';
        if (capturedUnder) {
          capturedUnder.style.transition = '';
          capturedUnder.style.transform = '';
        }
      }, durMs + 12);
    };

    topEl.addEventListener('touchend', finishSwipe, { passive: true });
    topEl.addEventListener('touchcancel', finishSwipe, { passive: true });
  }

  function initSideDrawerSwipe() {
    if (!sideDrawer || !drawerBackdrop) return;
    let tracking = false;
    let locked = false;
    let mode = ''; // 'open' | 'close'
    let startX = 0;
    let startY = 0;
    let prevX = 0;
    let prevT = 0;
    let curX = 0; // drawer offset in [-W, 0]
    let instVel = 0;
    let drawerW = 300;
    let rafId = 0;

    const applyFrame = () => {
      rafId = 0;
      if (!locked) return;
      const p = Math.max(0, Math.min(1, (drawerW + curX) / drawerW));
      sideDrawer.style.transform = 'translate3d(' + curX.toFixed(1) + 'px, 0, 0)';
      drawerBackdrop.style.opacity = p.toFixed(3);
    };

    document.addEventListener(
      'touchstart',
      (e) => {
        if (e.touches.length !== 1) return;
        if (sheetBackdrop.classList.contains('open') || readerModal.classList.contains('open') || imgLightbox.classList.contains('open')) return;
        const t = e.touches[0];
        const isOpen = drawerBackdrop.classList.contains('open');
        if (!isOpen) {
          if (state.view !== 'list' || t.clientX > 60) return;
          if (e.target.closest('input, textarea, select, .convo-actions-bg')) return;
          mode = 'open';
        } else {
          mode = 'close';
        }
        drawerW = Math.max(220, sideDrawer.offsetWidth || Math.min(window.innerWidth * 0.81, 316));
        tracking = true;
        locked = false;
        startX = t.clientX;
        startY = t.clientY;
        prevX = startX;
        prevT = performance.now();
        curX = mode === 'open' ? -drawerW : 0;
        instVel = 0;
      },
      { passive: true },
    );

    document.addEventListener(
      'touchmove',
      (e) => {
        if (!tracking || e.touches.length !== 1) return;
        const t = e.touches[0];
        const dx = t.clientX - startX;
        const dy = Math.abs(t.clientY - startY);
        if (!locked) {
          if (dy > 12 && dy > Math.abs(dx) * 0.85) {
            tracking = false;
            return;
          }
          if (mode === 'open' && dx > 9 && dx > dy * 1.15) {
            locked = true;
            renderSideDrawerBody();
            drawerBackdrop.classList.add('dragging');
            sideDrawer.classList.add('dragging');
          } else if (mode === 'close' && dx < -9 && Math.abs(dx) > dy * 1.15) {
            locked = true;
            drawerBackdrop.classList.add('dragging');
            sideDrawer.classList.add('dragging');
          } else {
            return;
          }
        }
        const now = performance.now();
        const dt = Math.max(1, now - prevT);
        const stepVel = (t.clientX - prevX) / dt;
        instVel = instVel * 0.35 + stepVel * 0.65;
        prevX = t.clientX;
        prevT = now;

        curX = mode === 'open' ? Math.max(-drawerW, Math.min(0, -drawerW + dx)) : Math.max(-drawerW, Math.min(0, dx));
        if (!rafId) rafId = requestAnimationFrame(applyFrame);
      },
      { passive: true },
    );

    const finishDrawerSwipe = () => {
      if (!tracking) return;
      tracking = false;
      if (rafId) {
        cancelAnimationFrame(rafId);
        rafId = 0;
      }
      if (!locked) return;
      applyFrame();
      void sideDrawer.offsetWidth;
      locked = false;

      const openRatio = (drawerW + curX) / drawerW;
      const shouldOpen =
        mode === 'open'
          ? (openRatio > 0.26 && instVel >= -0.1) || instVel > 0.25
          : !((openRatio < 0.76 && instVel <= 0.1) || instVel < -0.25);

      const remPx = shouldOpen ? Math.abs(curX) : drawerW + curX;
      const speed = Math.max(Math.abs(instVel), 0.9);
      const durMs = Math.max(130, Math.min(240, Math.round(remPx / speed)));

      drawerBackdrop.classList.remove('dragging');
      sideDrawer.classList.remove('dragging');
      sideDrawer.style.transition = 'transform ' + durMs + 'ms cubic-bezier(0.22, 1, 0.36, 1)';
      drawerBackdrop.style.transition = 'opacity ' + durMs + 'ms ease';
      sideDrawer.style.transform = shouldOpen ? 'translate3d(0, 0, 0)' : 'translate3d(-102%, 0, 0)';
      drawerBackdrop.style.opacity = shouldOpen ? '1' : '0';

      setTimeout(() => {
        if (shouldOpen) drawerBackdrop.classList.add('open');
        else drawerBackdrop.classList.remove('open');
        sideDrawer.style.transition = '';
        sideDrawer.style.transform = '';
        drawerBackdrop.style.transition = '';
        drawerBackdrop.style.opacity = '';
      }, durMs + 12);
    };

    document.addEventListener('touchend', finishDrawerSwipe, { passive: true });
    document.addEventListener('touchcancel', finishDrawerSwipe, { passive: true });
  }

  function initEdgeSwipeBack() {
    attachInteractiveSwipeBack({
      topEl: viewChat,
      getUnderEl: getChatUnderView,
      canStart: () => !isSplitMode() && state.view === 'chat',
      onPop: () => closeConversation({ pushHistory: true, fromSwipe: true }),
    });
    attachInteractiveSwipeBack({
      topEl: viewFolder,
      getUnderEl: () => viewList,
      canStart: () => Boolean(state.activeFolder) && !state.boot.scopeProject && (isSplitMode() || state.view === 'folder'),
      onPop: () => closeFolder({ fromSwipe: true }),
    });
    initSideDrawerSwipe();
  }

  // ===== Send / Queue / Cancel / Interact / Load Older =====
  async function dispatchMessagePayload({ text, images = [], audios = [], mentions = [], targetId = '' }) {
    if ((!text && images.length === 0 && audios.length === 0 && mentions.length === 0) || state.sending) return false;
    state.sending = true;
    const cid = targetId || state.activeId;
    if (cid === state.activeId) {
      let maxIdx = -1;
      for (const idx of state.convo.stepsByIndex.keys()) {
        if (idx > maxIdx) maxIdx = idx;
      }
      state.convo.optimisticAfterIndex = maxIdx;
      state.convo.localSendAt = Date.now();
      state.convo.optimisticUserText = text || (mentions.length ? mentions.map((m) => '@' + (m.name || m.title || '')).join(' ') : '');
      state.convo.optimisticUserImages = images.length;
      state.convo.optimisticUserAudios = audios.length;
      state.pinnedToBottom = true;
      renderChat();
    }
    try {
      const payloadBody = JSON.stringify({
        cascadeId: cid || undefined,
        projectId: cid ? undefined : state.selectedNewChatProject || undefined,
        text,
        model: state.selectedModel || state.boot.defaultModel || undefined,
        images: images.map((i) => ({ mimeType: i.mimeType, dataBase64: i.dataBase64 })),
        audios: audios.map((a) => ({
          mimeType: a.mimeType,
          dataBase64: a.dataBase64,
          durationSeconds: a.durationSeconds,
        })),
        mentions: mentions.map((m) =>
          m.kind === 'conversation'
            ? { kind: 'conversation', id: m.id, title: m.title || m.name, lastModifiedTime: m.lastModifiedTime || '' }
            : { kind: 'file', uri: m.uri, name: m.name },
        ),
      });
      const sendOnce = async () => {
        const ctrl = typeof AbortController === 'function' ? new AbortController() : null;
        const timer = ctrl ? setTimeout(() => ctrl.abort(), 45_000) : 0;
        try {
          return await apiJson('/m/api/send', {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: payloadBody,
            ...(ctrl ? { signal: ctrl.signal } : {}),
          });
        } finally {
          if (timer) clearTimeout(timer);
        }
      };
      let resp;
      const t0 = Date.now();
      try {
        resp = await sendOnce();
      } catch (firstErr) {
        // iOS Safari/PWA often drops idle HTTP/2 keep-alive sockets after opening the system Photos picker;
        // safely retry once if a fast client-side network error occurred before transmission.
        if (firstErr && firstErr.name === 'TypeError' && Date.now() - t0 < 2500) {
          await new Promise((r) => setTimeout(r, 250));
          resp = await sendOnce();
        } else {
          throw firstErr;
        }
      }
      if (!state.activeId && resp.cascadeId) {
        state.activeId = resp.cascadeId;
        state.convo.id = resp.cascadeId;
        try { history.replaceState({ view: 'chat', cid: resp.cascadeId }, '', '/m/c/' + encodeURIComponent(resp.cascadeId)); } catch {}
        connectConvoSse(resp.cascadeId);
        syncSplitActiveRow();
      }
      const sentId = cid || resp.cascadeId;
      if (sentId) markConvoRunningLocal(sentId);
      if (state.activeId === sentId) {
        state.convo.status = 'running';
      }
      return true;
    } catch (err) {
      if (cid === state.activeId) {
        state.convo.optimisticUserText = '';
        state.convo.optimisticUserImages = 0;
        state.convo.optimisticUserAudios = 0;
      }
      showToast('发送失败：' + err.message, 3000);
      return false;
    } finally {
      state.sending = false;
      renderChat();
    }
  }

  async function flushNextQueued(cid) {
    if (!cid || state.sending || state.activeId !== cid || state.convo.status === 'running') return;
    const qList = state.queuedByConvo.get(cid);
    if (!qList || qList.length === 0) return;
    const next = qList.shift();
    if (qList.length === 0) state.queuedByConvo.delete(cid);
    renderQueueDock();
    const ok = await dispatchMessagePayload({
      text: next.text,
      images: next.images,
      audios: next.audios,
      mentions: next.mentions || [],
      targetId: cid,
    });
    if (!ok) {
      const rest = state.queuedByConvo.get(cid) || [];
      rest.unshift(next);
      state.queuedByConvo.set(cid, rest);
      renderQueueDock();
    }
  }

  async function handleSendOrStop() {
    const isRunning = state.convo.status === 'running';
    const text = composerInput.value.trim();
    const images = state.pendingImages.slice();
    const audios = state.pendingAudios.slice();
    const mentions = state.pendingMentions.slice();
    const hasPayload = Boolean(text || images.length > 0 || audios.length > 0 || mentions.length > 0);

    if (isRunning && !hasPayload) {
      if (!state.activeId) return;
      try {
        await apiJson('/m/api/cancel', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ cascadeId: state.activeId, killBackgroundTasks: true }),
        });
        showToast('已发送停止请求');
      } catch (err) {
        showToast('停止失败：' + err.message);
      }
      return;
    }

    if (state.processingImages > 0) {
      showToast('图片正在压缩处理中，请稍候…');
      return;
    }

    if (!hasPayload) return;

    const originId = state.activeId;
    const originKey = draftKeyFor(originId);

    // Clear composer & saved draft right away
    composerInput.value = '';
    clearConvoDraft(originId);
    autoResizeComposer();
    renderSlashBar();
    state.pendingImages = [];
    state.pendingAudios = [];
    state.pendingMentions = [];
    renderComposerPreviews();

    // If AI is currently running in an existing conversation -> queue into Pending / 待发送!
    if (isRunning && originId) {
      const qList = state.queuedByConvo.get(originId) || [];
      qList.push({
        id: 'q-' + Date.now() + '-' + Math.random().toString(36).slice(2, 6),
        text,
        images,
        audios,
        mentions,
      });
      state.queuedByConvo.set(originId, qList);
      renderQueueDock();
      updateSendButton();
      showToast('已加入待发送，回复完成后自动发出');
      return;
    }

    const ok = await dispatchMessagePayload({ text, images, audios, mentions, targetId: originId });
    if (!ok) {
      if (draftKeyFor(state.activeId) === originKey) {
        composerInput.value = text;
        state.pendingImages = images;
        state.pendingAudios = audios;
        state.pendingMentions = mentions;
        saveCurrentDraft();
        autoResizeComposer();
        renderComposerPreviews();
      } else {
        if (text) {
          state.draftsByConvo.set(originKey, text);
          persistDraftsToStorage();
        }
        if (images.length > 0 || audios.length > 0 || mentions.length > 0) {
          state.mediaDraftsByConvo.set(originKey, { images, audios, mentions });
        }
        notifyDraftListChange(true);
      }
    }
  }

  async function loadOlderMessages() {
    const c = state.convo;
    if (!state.activeId || c.loadingOlder || !c.earliestIndex || c.earliestIndex <= 0) return;
    c.loadingOlder = true;
    renderChat();
    const prevScrollHeight = chatScroll.scrollHeight;
    const prevScrollTop = chatScroll.scrollTop;
    try {
      const page = await apiJson(
        '/m/api/convo/' + encodeURIComponent(state.activeId) + '/older?endIndex=' + c.earliestIndex + '&count=50',
      );
      if (Array.isArray(page.steps)) {
        for (const s of page.steps) {
          if (s && Number.isInteger(s.index)) c.stepsByIndex.set(s.index, s);
        }
      }
      c.earliestIndex = Number.isFinite(page.startIndex) ? Math.min(c.earliestIndex, page.startIndex) : Math.max(0, c.earliestIndex - 50);
      c.loadingOlder = false;
      state.pinnedToBottom = false;
      renderChat();
      const deltaH = chatScroll.scrollHeight - prevScrollHeight;
      chatScroll.scrollTop = prevScrollTop + deltaH;
    } catch (err) {
      c.loadingOlder = false;
      renderChat();
      showToast('加载失败：' + err.message);
    }
  }

  async function submitAskQuestion(stepIdx, cancelled = false) {
    const cur = state.convo.waitingInteractions.find((w) => w.index === stepIdx);
    if (!cur || !state.activeId) return;
    const draft = state.interactionDrafts.get(stepIdx) || { selections: {}, writeIns: {} };
    const responses = (cur.questions || []).map((q, qi) => ({
      question: q.question,
      options: q.options,
      selectedOptionIds: [...(draft.selections[qi] || [])],
      writeInResponse: draft.writeIns[qi] || '',
      skipped: cancelled,
    }));
    try {
      await apiJson('/m/api/interact', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          cascadeId: state.activeId,
          interaction: {
            trajectoryId: cur.trajectoryId || state.convo.trajectoryId,
            stepIndex: cur.index,
            askQuestion: { responses, cancelled },
          },
        }),
      });
      showToast(cancelled ? '已取消' : '已提交选择');
    } catch (err) {
      showToast('提交失败：' + err.message, 3000);
    }
  }

  async function submitPermission(stepIdx, allow) {
    const cur = state.convo.waitingInteractions.find((w) => w.index === stepIdx);
    if (!cur || !state.activeId) return;
    const interaction = {
      trajectoryId: cur.trajectoryId || state.convo.trajectoryId,
      stepIndex: cur.index,
    };
    if (cur.interactionType === 'runCommand') {
      interaction.runCommand = { confirm: allow, proposedCommandLine: cur.command || '' };
    } else {
      interaction.permission = { allow, scope: 'PERMISSION_SCOPE_ONCE' };
    }
    try {
      await apiJson('/m/api/interact', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ cascadeId: state.activeId, interaction }),
      });
      showToast(allow ? '已允许' : '已拒绝');
    } catch (err) {
      showToast('操作失败：' + err.message, 3000);
    }
  }

  // ===== Image Compression for Direct Chat Attachment (iOS Memory-Safe + Raw Fallback) =====
  function readBlobAsDataUrl(blob) {
    return new Promise((resolve, reject) => {
      const r = new FileReader();
      r.onerror = () => reject(new Error('读取图片数据失败'));
      r.onload = () => resolve(String(r.result || ''));
      r.readAsDataURL(blob);
    });
  }

  async function compressImageFile(file) {
    const readRawFallback = async () => {
      if (file.size > 10 * 1024 * 1024) {
        throw new Error('单张图片过大（>10MB），请改用「项目文件直传」');
      }
      const dataUrl = await readBlobAsDataUrl(file);
      const comma = dataUrl.indexOf(',');
      const base64 = comma >= 0 ? dataUrl.slice(comma + 1) : '';
      if (base64.length < 64) throw new Error('图片数据为空');
      const mime = (file.type && file.type.startsWith('image/')) ? file.type : 'image/jpeg';
      return { mimeType: mime, dataBase64: base64, previewUrl: dataUrl };
    };

    const drawAndExport = async (source, origW, origH) => {
      const maxDim = 1600;
      let w = origW;
      let h = origH;
      if (!w || !h) throw new Error('无效图片尺寸');
      if (w > maxDim || h > maxDim) {
        const ratio = Math.min(maxDim / w, maxDim / h);
        w = Math.max(1, Math.round(w * ratio));
        h = Math.max(1, Math.round(h * ratio));
      }
      const canvas = document.createElement('canvas');
      canvas.width = w;
      canvas.height = h;
      try {
        const ctx = canvas.getContext('2d');
        if (!ctx) throw new Error('Canvas 不可用');
        ctx.fillStyle = '#ffffff';
        ctx.fillRect(0, 0, w, h);
        ctx.drawImage(source, 0, 0, w, h);
        let dataUrl = '';
        if (typeof canvas.toBlob === 'function') {
          const blob = await new Promise((res) => canvas.toBlob(res, 'image/jpeg', 0.84));
          if (blob && blob.size > 64) {
            dataUrl = await readBlobAsDataUrl(blob);
          }
        }
        if (!dataUrl) {
          dataUrl = canvas.toDataURL('image/jpeg', 0.84);
        }
        const comma = dataUrl.indexOf(',');
        const base64 = comma >= 0 ? dataUrl.slice(comma + 1) : '';
        if (base64.length < 64) throw new Error('Canvas 导出为空');
        return { mimeType: 'image/jpeg', dataBase64: base64, previewUrl: dataUrl };
      } finally {
        // Reclaim iOS WebKit GPU canvas pool immediately!
        canvas.width = 0;
        canvas.height = 0;
      }
    };

    try {
      if (typeof createImageBitmap === 'function') {
        let bmp = null;
        try {
          bmp = await createImageBitmap(file);
          return await drawAndExport(bmp, bmp.width, bmp.height);
        } finally {
          if (bmp && typeof bmp.close === 'function') bmp.close();
        }
      }
    } catch {}

    let objUrl = '';
    try {
      objUrl = URL.createObjectURL(file);
      const img = await new Promise((resolve, reject) => {
        const el = new Image();
        el.onload = () => resolve(el);
        el.onerror = () => reject(new Error('解析图片失败'));
        el.src = objUrl;
      });
      return await drawAndExport(img, img.naturalWidth || img.width, img.naturalHeight || img.height);
    } catch {
      return await readRawFallback();
    } finally {
      if (objUrl) {
        try { URL.revokeObjectURL(objUrl); } catch {}
      }
    }
  }

  function renderComposerPreviews() {
    if (state.pendingImages.length === 0 && state.pendingAudios.length === 0 && state.pendingMentions.length === 0) {
      composerPreviews.classList.remove('show');
      composerPreviews.innerHTML = '';
      updateSendButton();
      notifyDraftListChange(true);
      return;
    }
    composerPreviews.classList.add('show');
    const mentionsHtml = state.pendingMentions
      .map((m, idx) => {
        const ico = m.kind === 'conversation' ? '💬' : m.subkind === 'rule' ? '📏' : m.subkind === 'skill' ? '✨' : '📄';
        return (
          '<div class="mention-chip-wrap"><span>' +
          ico +
          ' @' +
          escapeHtml(m.name || m.title || '引用') +
          '</span><button type="button" class="mention-chip-rm" data-rm-mention="' +
          idx +
          '">×</button></div>'
        );
      })
      .join('');
    const imgsHtml = state.pendingImages
      .map(
        (img, idx) =>
          '<div class="img-thumb-wrap"><img src="' +
          img.previewUrl +
          '" alt="" /><button type="button" class="img-thumb-rm" data-rm-img="' +
          idx +
          '">×</button></div>',
      )
      .join('');
    const audsHtml = state.pendingAudios
      .map(
        (aud, idx) =>
          '<div class="audio-chip-wrap"><span>🎤 语音 ' +
          Math.max(1, Math.round(aud.durationSeconds || 1)) +
          's</span><button type="button" class="audio-chip-rm" data-rm-aud="' +
          idx +
          '">×</button></div>',
      )
      .join('');
    composerPreviews.innerHTML = mentionsHtml + imgsHtml + audsHtml;
    updateSendButton();
    notifyDraftListChange(true);
  }

  // ===== Native Voice Recording (MediaRecorder -> Antigravity Audio Media) =====
  let voiceRec = null;
  let voiceStream = null;
  let voiceChunks = [];
  let voiceStartAt = 0;
  let voiceTickTimer = 0;
  let voiceCancelled = false;

  function cleanupVoiceUi() {
    if (voiceTickTimer) {
      clearInterval(voiceTickTimer);
      voiceTickTimer = 0;
    }
    if (voiceStream) {
      for (const tr of voiceStream.getTracks()) tr.stop();
      voiceStream = null;
    }
    voiceRec = null;
    voiceChunks = [];
    recordingBar.classList.remove('show');
    composerPill.classList.remove('hidden');
  }

  async function startVoiceRecording() {
    if (voiceRec && voiceRec.state !== 'inactive') return;
    if (!navigator.mediaDevices?.getUserMedia || typeof MediaRecorder === 'undefined') {
      showToast('当前浏览器不支持麦克风录音，可直接用系统键盘语音输入', 3000);
      return;
    }
    try {
      voiceCancelled = false;
      voiceChunks = [];
      voiceStream = await navigator.mediaDevices.getUserMedia({ audio: true });
      const opts = { audioBitsPerSecond: 64000 };
      let rec;
      try {
        rec = new MediaRecorder(voiceStream, opts);
      } catch {
        rec = new MediaRecorder(voiceStream);
      }
      const voiceOriginKey = draftKeyFor(state.activeId);
      voiceRec = rec;
      voiceStartAt = Date.now();
      rec.ondataavailable = (ev) => {
        if (ev.data && ev.data.size > 0) voiceChunks.push(ev.data);
      };
      rec.onstop = () => {
        const wasCancelled = voiceCancelled;
        const durationSeconds = voiceStartAt ? (Date.now() - voiceStartAt) / 1000 : 1;
        const mime = rec.mimeType || 'audio/mp4';
        const blob = new Blob(voiceChunks, { type: mime });
        cleanupVoiceUi();
        if (wasCancelled || blob.size === 0) return;
        if (blob.size > 15 * 1024 * 1024) {
          showToast('录音超过 15MB 上限', 3000);
          return;
        }
        const reader = new FileReader();
        reader.onload = () => {
          const dataUrl = String(reader.result || '');
          const base64 = dataUrl.includes(',') ? dataUrl.split(',')[1] : '';
          if (!base64) return;
          const audItem = { mimeType: mime, dataBase64: base64, durationSeconds };
          if (draftKeyFor(state.activeId) === voiceOriginKey) {
            state.pendingAudios.push(audItem);
            saveCurrentDraft();
            renderComposerPreviews();
            handleSendOrStop();
          } else {
            const entry = state.mediaDraftsByConvo.get(voiceOriginKey) || { images: [], audios: [] };
            entry.audios.push(audItem);
            state.mediaDraftsByConvo.set(voiceOriginKey, entry);
            notifyDraftListChange(true);
          }
        };
        reader.readAsDataURL(blob);
      };
      rec.start();
      recTimerEl.textContent = '0:00';
      composerPill.classList.add('hidden');
      recordingBar.classList.add('show');
      voiceTickTimer = setInterval(() => {
        const sec = Math.floor((Date.now() - voiceStartAt) / 1000);
        const m = Math.floor(sec / 60);
        const s = String(sec % 60).padStart(2, '0');
        recTimerEl.textContent = m + ':' + s;
        if (sec >= 300) stopVoiceRecording(false);
      }, 250);
    } catch (err) {
      cleanupVoiceUi();
      showToast('无法打开麦克风：' + (err?.message || '请检查权限'), 3000);
    }
  }

  function stopVoiceRecording(cancel = false) {
    voiceCancelled = cancel;
    if (voiceRec && voiceRec.state !== 'inactive') {
      try { voiceRec.stop(); } catch { cleanupVoiceUi(); }
    } else {
      cleanupVoiceUi();
    }
  }

  // ===== Real-Time Bidirectional Live Voice Mode (/voice/ws, jetski-voice-proto) =====
  const utf8Dec = new TextDecoder();

  function encodeVoiceMicFrame(pcmUint8) {
    // VoiceClientMessage { bytes mic_audio = 2; } -> wire tag (2 << 3) | 2 = 0x12
    let len = pcmUint8.byteLength;
    const varint = [];
    while (len > 0x7f) {
      varint.push((len & 0x7f) | 0x80);
      len >>>= 7;
    }
    varint.push(len & 0x7f);
    const out = new Uint8Array(1 + varint.length + pcmUint8.byteLength);
    out[0] = 0x12;
    for (let i = 0; i < varint.length; i++) out[1 + i] = varint[i];
    out.set(pcmUint8, 1 + varint.length);
    return out;
  }

  function readVarint(buf, pos) {
    let val = 0;
    let shift = 0;
    let i = pos;
    while (i < buf.length) {
      const b = buf[i++];
      val += (b & 0x7f) * Math.pow(2, shift);
      if ((b & 0x80) === 0) return [val, i];
      shift += 7;
      if (shift > 49) break;
    }
    return [val, i];
  }

  function skipProtoField(buf, pos, wireType) {
    if (wireType === 0) return readVarint(buf, pos)[1];
    if (wireType === 1) return Math.min(buf.length, pos + 8);
    if (wireType === 2) {
      const [len, next] = readVarint(buf, pos);
      return Math.min(buf.length, next + len);
    }
    if (wireType === 5) return Math.min(buf.length, pos + 4);
    return buf.length;
  }

  function decodeSubMessage(buf) {
    const fields = [];
    let pos = 0;
    while (pos < buf.length) {
      const [tag, p1] = readVarint(buf, pos);
      if (p1 <= pos) break;
      const fn = tag >>> 3;
      const wt = tag & 7;
      if (wt === 0) {
        const [v, p2] = readVarint(buf, p1);
        fields.push({ fn, wt, v });
        pos = p2;
      } else if (wt === 2) {
        const [len, p2] = readVarint(buf, p1);
        const end = Math.min(buf.length, p2 + len);
        fields.push({ fn, wt, bytes: buf.subarray(p2, end) });
        pos = end;
      } else {
        pos = skipProtoField(buf, p1, wt);
      }
    }
    return fields;
  }

  function decodeVoiceServerFrame(uint8) {
    for (const f of decodeSubMessage(uint8)) {
      if (f.fn === 1 && f.bytes) {
        return { kind: 'voiceAudio', pcm24k: f.bytes };
      }
      if (f.fn === 2 && f.bytes) {
        let st = 0;
        let fail = 0;
        let msg = '';
        let cid = '';
        for (const sf of decodeSubMessage(f.bytes)) {
          if (sf.fn === 1) st = sf.v || 0;
          else if (sf.fn === 2) fail = sf.v || 0;
          else if (sf.fn === 3 && sf.bytes) msg = utf8Dec.decode(sf.bytes);
          else if (sf.fn === 6 && sf.bytes) cid = utf8Dec.decode(sf.bytes);
        }
        return { kind: 'status', state: st, failureReason: fail, message: msg, cascadeId: cid };
      }
      if (f.fn === 7 && f.bytes) {
        let text = '';
        let seq = 0;
        for (const sf of decodeSubMessage(f.bytes)) {
          if (sf.fn === 1 && sf.bytes) text = utf8Dec.decode(sf.bytes);
          else if (sf.fn === 2) seq = sf.v || 0;
        }
        return { kind: 'voiceTranscript', text, seq };
      }
      if (f.fn === 8 && f.bytes) {
        let text = '';
        let seq = 0;
        let interim = false;
        for (const sf of decodeSubMessage(f.bytes)) {
          if (sf.fn === 1 && sf.bytes) text = utf8Dec.decode(sf.bytes);
          else if (sf.fn === 2) seq = sf.v || 0;
          else if (sf.fn === 3) interim = Boolean(sf.v);
        }
        return { kind: 'userSpeech', text, seq, interim };
      }
      if (f.fn === 9) {
        return { kind: 'clearAudio' };
      }
    }
    return null;
  }

  let lvWs = null;
  let lvMicStream = null;
  let lvMicCtx = null;
  let lvMicProc = null;
  let lvSpkCtx = null;
  let lvSpkGain = null;
  let lvSpkScheduledEnd = 0;
  let lvSpkSources = new Set();
  let lvSpkClearTimer = 0;
  let lvTickTimer = 0;
  let lvStartedAt = 0;
  let lvWakeLock = null;
  let lvAiTranscriptSeq = -1;
  let lvAiTranscriptAcc = '';

  function createSpeaker24k() {
    const AudioCtx = window.AudioContext || window.webkitAudioContext;
    const ctx = new AudioCtx({ latencyHint: 'playback' });
    const gain = ctx.createGain();
    gain.gain.setValueAtTime(1, ctx.currentTime);
    gain.connect(ctx.destination);
    if (ctx.state === 'suspended') ctx.resume().catch(() => {});
    lvSpkCtx = ctx;
    lvSpkGain = gain;
    lvSpkScheduledEnd = 0;
    lvSpkSources = new Set();
  }

  function enqueueSpeakerPcm24k(pcmBytes) {
    if (!lvSpkCtx || !lvSpkGain || pcmBytes.byteLength < 2) return;
    if (lvSpkCtx.state === 'suspended') lvSpkCtx.resume().catch(() => {});
    if (lvSpkClearTimer) {
      clearTimeout(lvSpkClearTimer);
      lvSpkClearTimer = 0;
      lvSpkSources.forEach((s) => { try { s.stop(); } catch {} });
      lvSpkSources.clear();
      lvSpkGain.gain.cancelScheduledValues(lvSpkCtx.currentTime);
      lvSpkGain.gain.setValueAtTime(1, lvSpkCtx.currentTime);
    }
    const sampleCount = Math.floor(pcmBytes.byteLength / 2);
    const view = new DataView(pcmBytes.buffer, pcmBytes.byteOffset, sampleCount * 2);
    const floats = new Float32Array(sampleCount);
    for (let i = 0; i < sampleCount; i++) {
      floats[i] = view.getInt16(i * 2, true) / 32768;
    }
    const audioBuf = lvSpkCtx.createBuffer(1, sampleCount, 24000);
    audioBuf.getChannelData(0).set(floats);
    const src = lvSpkCtx.createBufferSource();
    src.buffer = audioBuf;
    src.connect(lvSpkGain);
    lvSpkSources.add(src);
    src.onended = () => lvSpkSources.delete(src);
    const startAt = Math.max(lvSpkCtx.currentTime, lvSpkScheduledEnd);
    src.start(startAt);
    lvSpkScheduledEnd = startAt + sampleCount / 24000;
    if (!liveVoiceMuted) lvOrb.className = 'lv-orb speaking';
  }

  function clearSpeakerWithRamp() {
    if (!lvSpkCtx || !lvSpkGain || lvSpkSources.size === 0) return;
    const now = lvSpkCtx.currentTime;
    lvSpkScheduledEnd = now + 0.02;
    lvSpkGain.gain.cancelScheduledValues(now);
    lvSpkGain.gain.setValueAtTime(lvSpkGain.gain.value, now);
    lvSpkGain.gain.linearRampToValueAtTime(0, now + 0.02);
    if (lvSpkClearTimer) clearTimeout(lvSpkClearTimer);
    lvSpkClearTimer = setTimeout(() => {
      lvSpkClearTimer = 0;
      lvSpkSources.forEach((s) => { try { s.stop(); } catch {} });
      lvSpkSources.clear();
      lvSpkScheduledEnd = 0;
      if (lvSpkCtx && lvSpkGain) {
        lvSpkGain.gain.cancelScheduledValues(lvSpkCtx.currentTime);
        lvSpkGain.gain.setValueAtTime(1, lvSpkCtx.currentTime);
      }
      if (liveVoiceActive && !liveVoiceMuted) lvOrb.className = 'lv-orb';
    }, 26);
  }

  async function startMic16kCapture(onPcmFrame) {
    const stream = await navigator.mediaDevices.getUserMedia({
      audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: false },
    });
    lvMicStream = stream;
    const AudioCtx = window.AudioContext || window.webkitAudioContext;
    let ctx;
    try {
      ctx = new AudioCtx({ sampleRate: 16000 });
    } catch {
      ctx = new AudioCtx();
    }
    if (ctx.state === 'suspended') await ctx.resume();
    lvMicCtx = ctx;
    const inRate = ctx.sampleRate || 48000;
    const source = ctx.createMediaStreamSource(stream);
    const proc = ctx.createScriptProcessor(2048, 1, 1);
    const silent = ctx.createGain();
    silent.gain.value = 0;

    let outBuf = new Int16Array(640);
    let outIdx = 0;
    let accSum = 0;
    let accCnt = 0;
    let phase = 0;
    const pushSample = (f32) => {
      const clamped = Math.max(-1, Math.min(1, f32));
      outBuf[outIdx++] = clamped < 0 ? Math.round(clamped * 32768) : Math.round(clamped * 32767);
      if (outIdx >= 640) {
        onPcmFrame(outBuf);
        outBuf = new Int16Array(640);
        outIdx = 0;
      }
    };

    proc.onaudioprocess = (ev) => {
      const ch = ev.inputBuffer.getChannelData(0);
      if (inRate === 16000) {
        for (let i = 0; i < ch.length; i++) pushSample(ch[i]);
      } else {
        for (let i = 0; i < ch.length; i++) {
          accSum += ch[i];
          accCnt++;
          phase += 16000;
          if (phase >= inRate) {
            phase -= inRate;
            pushSample(accSum / accCnt);
            accSum = 0;
            accCnt = 0;
          }
        }
      }
    };

    source.connect(proc);
    proc.connect(silent);
    silent.connect(ctx.destination);
    lvMicProc = { source, proc, silent };
  }

  function stopLiveVoiceCall(toastMsg = '') {
    liveVoiceActive = false;
    liveVoiceConvId = '';
    liveVoiceMuted = false;
    if (lvTickTimer) {
      clearInterval(lvTickTimer);
      lvTickTimer = 0;
    }
    if (lvSpkClearTimer) {
      clearTimeout(lvSpkClearTimer);
      lvSpkClearTimer = 0;
    }
    if (lvWs) {
      lvWs.onopen = null;
      lvWs.onmessage = null;
      lvWs.onerror = null;
      lvWs.onclose = null;
      try { lvWs.close(); } catch {}
      lvWs = null;
    }
    if (lvMicProc) {
      try { lvMicProc.proc.onaudioprocess = null; } catch {}
      try { lvMicProc.source.disconnect(); } catch {}
      try { lvMicProc.proc.disconnect(); } catch {}
      try { lvMicProc.silent.disconnect(); } catch {}
      lvMicProc = null;
    }
    if (lvMicStream) {
      for (const t of lvMicStream.getTracks()) t.stop();
      lvMicStream = null;
    }
    if (lvMicCtx) {
      lvMicCtx.close().catch(() => {});
      lvMicCtx = null;
    }
    if (lvSpkCtx) {
      lvSpkSources.forEach((s) => { try { s.stop(); } catch {} });
      lvSpkSources.clear();
      lvSpkCtx.close().catch(() => {});
      lvSpkCtx = null;
      lvSpkGain = null;
    }
    if (lvWakeLock) {
      lvWakeLock.release?.().catch?.(() => {});
      lvWakeLock = null;
    }
    liveVoiceDock.classList.remove('show');
    lvUserLine.style.display = 'none';
    lvAiLine.style.display = 'none';
    updateSendButton();
    if (toastMsg) showToast(toastMsg, 2600);
  }

  function toggleLiveVoiceMute() {
    if (!liveVoiceActive) return;
    liveVoiceMuted = !liveVoiceMuted;
    btnLvMute.textContent = liveVoiceMuted ? '已静音' : '麦克风开';
    btnLvMute.classList.toggle('muted', liveVoiceMuted);
    lvOrb.className = liveVoiceMuted ? 'lv-orb muted' : 'lv-orb';
    lvState.textContent = liveVoiceMuted ? '麦克风已静音' : '正在聆听，随时开口…';
  }

  async function startLiveVoiceCall() {
    if (liveVoiceActive) {
      stopLiveVoiceCall('实时语音已结束');
      return;
    }
    if (!navigator.mediaDevices?.getUserMedia) {
      showToast('当前环境不支持麦克风权限', 3000);
      return;
    }
    stopVoiceRecording(true);

    try {
      liveVoiceActive = true;
      liveVoiceMuted = false;
      lvAiTranscriptSeq = -1;
      lvAiTranscriptAcc = '';
      btnLvMute.textContent = '麦克风开';
      btnLvMute.classList.remove('muted');
      lvOrb.className = 'lv-orb connecting';
      lvState.textContent = '正在准备实时语音…';
      lvTimer.textContent = '00:00';
      lvUserLine.style.display = 'none';
      lvAiLine.style.display = 'none';
      liveVoiceDock.classList.add('show');
      updateSendButton();

      // Create speaker AudioContext directly inside user tap gesture (required by iOS Safari!)
      createSpeaker24k();

      // Ensure we have a valid scoped cascadeId first (critical for Phone B isolation!)
      let cid = state.activeId;
      if (!cid) {
        const started = await apiJson('/m/api/start', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({
            model: state.selectedModel || state.boot.defaultModel || undefined,
            projectId: state.selectedNewChatProject || undefined,
          }),
        });
        cid = started.cascadeId || '';
        if (!cid) throw new Error('未能创建对话');
        state.activeId = cid;
        state.convo.id = cid;
        try { history.replaceState({ view: 'chat', cid }, '', '/m/c/' + encodeURIComponent(cid)); } catch {}
        connectConvoSse(cid);
        renderChatHeader();
      }
      liveVoiceConvId = cid;

      let loudStreak = 0;
      await startMic16kCapture((int16Frame) => {
        if (!liveVoiceActive) return;
        if (!liveVoiceMuted) {
          let sumSq = 0;
          for (let i = 0; i < int16Frame.length; i++) sumSq += int16Frame[i] * int16Frame[i];
          const rms = Math.sqrt(sumSq / int16Frame.length);
          if (rms >= 950) {
            loudStreak++;
            if (loudStreak >= 3) clearSpeakerWithRamp();
          } else {
            loudStreak = 0;
          }
        } else {
          loudStreak = 0;
        }
        if (lvWs && lvWs.readyState === WebSocket.OPEN) {
          const pcmBytes = liveVoiceMuted
            ? new Uint8Array(int16Frame.byteLength)
            : new Uint8Array(int16Frame.buffer, int16Frame.byteOffset, int16Frame.byteLength);
          lvWs.send(encodeVoiceMicFrame(pcmBytes));
        }
      });

      if (!liveVoiceActive) return;

      const wsProto = location.protocol === 'https:' ? 'wss:' : 'ws:';
      const qs = new URLSearchParams({
        conversation_id: cid,
        plan_model: '0',
        sample_rate: '16000',
      });
      const ws = new WebSocket(wsProto + '//' + location.host + '/voice/ws?' + qs.toString(), ['jetski-voice-proto']);
      ws.binaryType = 'arraybuffer';
      lvWs = ws;
      lvStartedAt = Date.now();

      if (navigator.wakeLock?.request) {
        navigator.wakeLock.request('screen').then((wl) => {
          if (liveVoiceActive) lvWakeLock = wl;
          else wl.release?.().catch?.(() => {});
        }).catch(() => {});
      }

      lvTickTimer = setInterval(() => {
        const sec = Math.max(0, Math.floor((Date.now() - lvStartedAt) / 1000));
        const mm = String(Math.floor(sec / 60)).padStart(2, '0');
        const ss = String(sec % 60).padStart(2, '0');
        lvTimer.textContent = mm + ':' + ss;
        if (
          lvSpkCtx &&
          lvSpkScheduledEnd > 0 &&
          lvSpkCtx.currentTime >= lvSpkScheduledEnd &&
          !liveVoiceMuted &&
          lvOrb.classList.contains('speaking')
        ) {
          lvOrb.className = 'lv-orb';
          lvState.textContent = '正在聆听，随时开口…';
        }
      }, 400);

      ws.onopen = () => {
        if (lvWs !== ws) return;
        lvState.textContent = '已连接 · 随时开口对话';
        lvOrb.className = 'lv-orb';
      };

      ws.onmessage = (ev) => {
        if (lvWs !== ws || !(ev.data instanceof ArrayBuffer)) return;
        const msg = decodeVoiceServerFrame(new Uint8Array(ev.data));
        if (!msg) return;
        if (msg.kind === 'voiceAudio') {
          lvState.textContent = 'Antigravity 正在说话（开口可随时打断）';
          enqueueSpeakerPcm24k(msg.pcm24k);
        } else if (msg.kind === 'clearAudio') {
          clearSpeakerWithRamp();
        } else if (msg.kind === 'userSpeech') {
          const t = (msg.text || '').trim();
          if (t) {
            clearSpeakerWithRamp();
            lvUserLine.style.display = 'block';
            lvUserLine.textContent = '你：' + t;
          }
        } else if (msg.kind === 'voiceTranscript') {
          if (msg.text) {
            if (msg.seq && msg.seq !== lvAiTranscriptSeq) {
              lvAiTranscriptSeq = msg.seq;
              lvAiTranscriptAcc = msg.text;
            } else {
              lvAiTranscriptAcc += msg.text;
            }
            lvAiLine.style.display = 'block';
            lvAiLine.textContent = 'AI：' + lvAiTranscriptAcc.trim();
          }
        } else if (msg.kind === 'status') {
          if (msg.cascadeId && msg.cascadeId !== state.activeId) {
            state.activeId = msg.cascadeId;
            liveVoiceConvId = msg.cascadeId;
            connectConvoSse(msg.cascadeId);
          }
          if (msg.state === 2) {
            lvState.textContent = liveVoiceMuted ? '麦克风已静音' : '正在聆听，随时开口…';
            if (!liveVoiceMuted) lvOrb.className = 'lv-orb';
          } else if (msg.state === 3) {
            lvState.textContent = '网络波动，正在重连语音…';
            lvOrb.className = 'lv-orb connecting';
          } else if (msg.state === 4) {
            stopLiveVoiceCall('实时语音已结束');
          } else if (msg.state === 5) {
            stopLiveVoiceCall('实时语音断开：' + (msg.message || '连接失败'));
          }
        }
      };

      ws.onerror = () => {
        if (lvWs === ws) stopLiveVoiceCall('实时语音连接失败');
      };

      ws.onclose = () => {
        if (lvWs === ws && liveVoiceActive) stopLiveVoiceCall('实时语音已断开');
      };
    } catch (err) {
      stopLiveVoiceCall('无法开启实时语音：' + (err?.message || '请检查麦克风权限'));
    }
  }

  // ===== Quick Slash Commands (/) & @ Mention Picker =====
  const DEFAULT_SLASH_COMMANDS = [
    { cmd: '/plan', desc: '先出详细计划' },
    { cmd: '/boost', desc: '深度思考增强' },
    { cmd: '/goal', desc: '彻底执行到底' },
    { cmd: '/grill-me', desc: '提问对齐细节' },
    { cmd: '/compact', desc: '压缩上下文' },
    { cmd: '/learn', desc: '记住此次经验' },
    { cmd: '/swarm', desc: '多 AI 蜂群协作' },
    { cmd: '/teamwork', desc: '团队多智能体协同' },
    { cmd: '/schedule', desc: '定时与周期任务' },
    { cmd: '/browser', desc: '浏览器网页操作' },
    { cmd: '/automation', desc: '后台自动化' },
    { cmd: '/plugin', desc: '插件管理' },
  ];
  let cachedSlashCommands = DEFAULT_SLASH_COMMANDS;
  let slashCommandsLoaded = false;
  let mentionFetchTimer = 0;
  let mentionFetchSeq = 0;
  let mentionRemoteCache = { key: '', files: [], rules: [], loading: false };
  let activePickerToken = null; // { mode: 'slash'|'mention', start, end, query }
  let activeMentionCandidates = [];

  function getActiveProjectIdForMentions() {
    if (state.boot.scopeProject?.id) return state.boot.scopeProject.id;
    if (state.activeId) {
      const s = state.summaries.get(state.activeId);
      if (s?.projectId && s.projectId !== 'outside-of-project') return s.projectId;
    }
    if (state.selectedNewChatProject && state.selectedNewChatProject !== 'outside-of-project') {
      return state.selectedNewChatProject;
    }
    return '';
  }

  function detectComposerTrigger() {
    const raw = composerInput.value || '';
    const pos = typeof composerInput.selectionStart === 'number' ? composerInput.selectionStart : raw.length;
    const before = raw.slice(0, pos);
    const slashM = before.match(/(^|[\s])([/／])([a-zA-Z0-9_-]*)$/);
    if (slashM) {
      const start = pos - slashM[2].length - slashM[3].length;
      return { mode: 'slash', start, end: pos, query: slashM[3].toLowerCase() };
    }
    const atM = before.match(/(^|[\s])([@＠])([^\s@＠]*)$/);
    if (atM) {
      const start = pos - atM[2].length - atM[3].length;
      return { mode: 'mention', start, end: pos, query: atM[3].toLowerCase() };
    }
    return null;
  }

  function ensureSlashCommandsLoaded() {
    if (slashCommandsLoaded) return;
    slashCommandsLoaded = true;
    apiJson('/m/api/mentions')
      .then((res) => {
        if (Array.isArray(res?.commands) && res.commands.length > 0) {
          cachedSlashCommands = res.commands;
          if (slashBar?.classList.contains('show') && !slashBar.classList.contains('mention-mode')) {
            renderSlashBar(false);
          }
        }
      })
      .catch(() => {
        slashCommandsLoaded = false;
      });
  }

  function fetchRemoteMentions(query, projId) {
    const key = `${projId}|${query}`;
    if (mentionRemoteCache.key === key && !mentionRemoteCache.loading) return;
    if (mentionFetchTimer) clearTimeout(mentionFetchTimer);
    mentionRemoteCache = { key, files: mentionRemoteCache.files, rules: mentionRemoteCache.rules, loading: true };
    const seq = ++mentionFetchSeq;
    mentionFetchTimer = setTimeout(async () => {
      mentionFetchTimer = 0;
      try {
        const res = await apiJson(
          '/m/api/mentions?q=' + encodeURIComponent(query) + (projId ? '&projectId=' + encodeURIComponent(projId) : ''),
        );
        if (seq !== mentionFetchSeq) return;
        if (Array.isArray(res?.commands) && res.commands.length > 0) {
          cachedSlashCommands = res.commands;
          slashCommandsLoaded = true;
        }
        mentionRemoteCache = {
          key,
          files: Array.isArray(res?.files) ? res.files : [],
          rules: Array.isArray(res?.rules) ? res.rules : [],
          loading: false,
        };
        if (activePickerToken?.mode === 'mention' && slashBar?.classList.contains('show')) {
          renderMentionPickerList(activePickerToken.query);
        }
      } catch {
        if (seq === mentionFetchSeq) mentionRemoteCache.loading = false;
      }
    }, 110);
  }

  function renderMentionPickerList(q) {
    activeMentionCandidates = [];
    const sections = [];
    const addCandidate = (obj) => {
      const idx = activeMentionCandidates.length;
      activeMentionCandidates.push(obj);
      return idx;
    };

    // 1. Instant 0ms local conversations
    const convos = [...state.summaries.values()]
      .filter((s) => !s.archived && s.id && s.id !== state.activeId)
      .filter((s) => !q || String(s.title || '').toLowerCase().includes(q) || getProjectName(s.projectId).toLowerCase().includes(q))
      .sort((a, b) => (b.updatedMs || 0) - (a.updatedMs || 0))
      .slice(0, 8);
    if (convos.length > 0) {
      sections.push(
        '<div class="mention-sec-lbl">💬 历史对话</div>' +
          convos
            .map((c) => {
              const idx = addCandidate({
                kind: 'conversation',
                id: c.id,
                title: c.title || '未命名对话',
                name: c.title || '未命名对话',
                lastModifiedTime: c.updatedAt || '',
              });
              const pName = c.projectId && c.projectId !== 'outside-of-project' ? getProjectName(c.projectId) : '独立对话';
              return (
                '<button type="button" class="mention-row" data-mention-idx="' +
                idx +
                '"><span class="mention-ico">💬</span><span class="mention-txt"><span class="mention-name">' +
                escapeHtml(c.title || '未命名对话') +
                '</span><span class="mention-sub">' +
                escapeHtml(pName) +
                (c.updatedAt ? ' · ' + escapeHtml(relTime(c.updatedAt)) : '') +
                '</span></span></button>'
              );
            })
            .join(''),
      );
    }

    // 2. Project files from /m/api/mentions
    const files = (mentionRemoteCache.files || []).slice(0, 12);
    if (files.length > 0) {
      sections.push(
        '<div class="mention-sec-lbl">📄 项目文件</div>' +
          files
            .map((f) => {
              const idx = addCandidate({ kind: 'file', subkind: 'file', name: f.name, uri: f.uri });
              return (
                '<button type="button" class="mention-row" data-mention-idx="' +
                idx +
                '"><span class="mention-ico">📄</span><span class="mention-txt"><span class="mention-name">' +
                escapeHtml(f.name) +
                '</span><span class="mention-sub">' +
                escapeHtml((f.rootName ? f.rootName + ' / ' : '') + (f.relPath || '')) +
                '</span></span></button>'
              );
            })
            .join(''),
      );
    }

    // 3. Rules & skills (unscoped)
    const rules = (mentionRemoteCache.rules || []).slice(0, 8);
    if (rules.length > 0) {
      sections.push(
        '<div class="mention-sec-lbl">📏 规则与技能</div>' +
          rules
            .map((r) => {
              const idx = addCandidate({ kind: 'file', subkind: r.subkind || 'rule', name: r.name, uri: r.uri });
              return (
                '<button type="button" class="mention-row" data-mention-idx="' +
                idx +
                '"><span class="mention-ico">' +
                (r.subkind === 'skill' ? '✨' : '📏') +
                '</span><span class="mention-txt"><span class="mention-name">' +
                escapeHtml(r.name) +
                '</span><span class="mention-sub">' +
                escapeHtml(r.desc || '') +
                '</span></span></button>'
              );
            })
            .join(''),
      );
    }

    if (sections.length === 0) {
      slashBar.innerHTML = '<div class="mention-empty">' + (mentionRemoteCache.loading ? '正在检索文件与规则…' : '没有匹配的对话或文件') + '</div>';
    } else {
      slashBar.innerHTML = sections.join('');
    }
    slashBar.classList.add('mention-mode', 'show');
  }

  function renderSlashBar(forceMode = false) {
    if (!slashBar) return;
    let tok = detectComposerTrigger();
    if (!tok && forceMode) {
      const pos = typeof composerInput.selectionStart === 'number' ? composerInput.selectionStart : (composerInput.value || '').length;
      tok = { mode: forceMode === 'mention' ? 'mention' : 'slash', start: pos, end: pos, query: '' };
    }
    if (!tok) {
      activePickerToken = null;
      slashBar.classList.remove('show', 'mention-mode');
      return;
    }
    activePickerToken = tok;

    if (tok.mode === 'mention') {
      fetchRemoteMentions(tok.query, getActiveProjectIdForMentions());
      renderMentionPickerList(tok.query);
      return;
    }

    ensureSlashCommandsLoaded();
    const q = tok.query;
    const matches = cachedSlashCommands.filter(
      (c) => !q || c.cmd.slice(1).toLowerCase().includes(q) || String(c.desc || '').toLowerCase().includes(q),
    );
    if (matches.length === 0) {
      slashBar.classList.remove('show', 'mention-mode');
      return;
    }
    slashBar.classList.remove('mention-mode');
    slashBar.innerHTML = matches
      .map(
        (c) =>
          '<button type="button" class="slash-chip" data-slash-cmd="' +
          escapeHtml(c.cmd) +
          '"><strong>' +
          escapeHtml(c.cmd) +
          '</strong><span>' +
          escapeHtml(c.desc || '') +
          '</span></button>',
      )
      .join('');
    slashBar.classList.add('show');
  }

  let pendingPickerDraftKey = '';

  async function handlePickedChatFiles(fileList) {
    const targetKey = pendingPickerDraftKey || draftKeyFor(state.activeId);
    pendingPickerDraftKey = '';
    const existingCount =
      draftKeyFor(state.activeId) === targetKey
        ? state.pendingImages.length
        : (state.mediaDraftsByConvo.get(targetKey)?.images?.length || 0);
    const remainingSlots = Math.max(0, 8 - existingCount);
    const files = Array.from(fileList || []).slice(0, remainingSlots);
    if (files.length === 0) {
      if ((fileList?.length || 0) > 0) showToast('最多一次附加 8 张图片，大图/多图请用「项目文件直传」');
      return;
    }
    state.processingImages += files.length;
    showToast('正在处理 ' + files.length + ' 张图片…', 2000);
    let okCount = 0;
    let lastErr = '';
    for (const f of files) {
      try {
        const compressed = await compressImageFile(f);
        if (draftKeyFor(state.activeId) === targetKey) {
          state.pendingImages.push(compressed);
          saveCurrentDraft();
          renderComposerPreviews();
        } else {
          const entry = state.mediaDraftsByConvo.get(targetKey) || { images: [], audios: [] };
          entry.images.push(compressed);
          state.mediaDraftsByConvo.set(targetKey, entry);
          notifyDraftListChange(true);
        }
        okCount++;
      } catch (err) {
        lastErr = err?.message || '未知错误';
      } finally {
        state.processingImages = Math.max(0, state.processingImages - 1);
      }
    }
    if (draftKeyFor(state.activeId) === targetKey) renderComposerPreviews();
    if (okCount === files.length) {
      showToast('已添加 ' + okCount + ' 张图片', 1800);
    } else if (okCount > 0) {
      showToast('已添加 ' + okCount + '/' + files.length + ' 张（失败：' + lastErr + '）', 3200);
    } else {
      showToast('图片处理失败：' + (lastErr || '请重试或使用项目文件直传'), 3500);
    }
  }

  function pickChatImages(capture = false) {
    const inp = $(capture ? 'chat-camera-input' : 'chat-photo-input');
    if (!inp) return;
    pendingPickerDraftKey = draftKeyFor(state.activeId);
    inp.value = '';
    inp.click();
  }

  // ===== Apple Bottom Sheets (Models, Full Quota & Token Breakdown, Menus) =====
  function openSheet(title, bodyHtml, kind = '') {
    state.openSheetKind = kind;
    sheetTitle.textContent = title;
    sheetBody.innerHTML = bodyHtml;
    sheetBackdrop.classList.add('open');
  }

  function closeSheet() {
    state.openSheetKind = '';
    sheetBackdrop.classList.remove('open');
  }

  function renderCompactQuotaGroupsCardHtml() {
    const groups = Array.isArray(state.boot.quotaSummary?.groups) ? state.boot.quotaSummary.groups : [];
    const refreshing = state.boot.quotaRefreshing;
    const tierName = state.boot.plan?.tierName || state.boot.user?.tier || '';
    if (groups.length === 0) {
      return (
        '<div class="q-card">' +
          '<div class="q-card-head">' +
          '<span class="q-card-title">实时模型圆环配额' + (tierName ? ' · ' + escapeHtml(tierName) : '') + '</span>' +
          '<button type="button" class="q-refresh-btn" data-act="refresh-quota">' + (refreshing ? '刷新中…' : '↻ 刷新额度') + '</button>' +
          '</div>' +
          '<div style="font-size:12.5px;color:var(--label-2)">点击右侧刷新或查看完整额度详情</div>' +
          '<button type="button" class="list-more-btn" style="margin-top:8px;padding:8px 0 2px" data-act="open-quota-detail">查看全部额度、积分与上下文明细 ›</button>' +
          '</div>'
      );
    }

    const groupsHtml = groups
      .map((g) => {
        const buckets = Array.isArray(g.buckets) ? g.buckets : [];
        const ordered = [...buckets].sort((a, b) => (String(a.window).toLowerCase() === '5h' ? -1 : String(b.window).toLowerCase() === '5h' ? 1 : 0));
        const ringsHtml = ordered
          .map((b) => {
            const shortWin =
              String(b.window || '').toLowerCase() === '5h'
                ? '5小时'
                : String(b.window || '').toLowerCase() === 'weekly'
                  ? '每周'
                  : translateBucketName(b);
            const rst = b.resetTime ? formatResetShort(b.resetTime) : '满额';
            return (
              '<div class="hq-ring-col">' +
                renderRingGaugeHtml({ frac: b.remainingFraction, size: 48, stroke: 4.6, fontSize: 11 }) +
                '<span class="hq-ring-win">' + escapeHtml(shortWin) + '</span>' +
                '<span class="hq-ring-rst">' + escapeHtml(rst) + '</span>' +
                '</div>'
            );
          })
          .join('');
        return (
          '<div class="hq-ring-group" style="background:var(--surface)">' +
            '<div class="hq-group-name">' + escapeHtml(translateGroupName(g.name)) + '</div>' +
            '<div class="hq-pair-rings">' + ringsHtml + '</div>' +
            '</div>'
        );
      })
      .join('');

    return (
      '<div class="q-card">' +
        '<div class="q-card-head">' +
        '<div style="display:flex;align-items:center;gap:6px">' +
        '<span class="q-card-title">分组共享周期圆环</span>' +
        (tierName ? '<span class="hq-tier-pill">' + escapeHtml(tierName) + '</span>' : '') +
        '</div>' +
        '<button type="button" class="q-refresh-btn" data-act="refresh-quota">' + (refreshing ? '刷新中…' : '↻ 实时刷新') + '</button>' +
        '</div>' +
        '<div class="hq-rings-grid" style="margin-top:6px">' + groupsHtml + '</div>' +
        '<button type="button" class="list-more-btn" style="margin-top:8px;padding:8px 0 0;background:transparent" data-act="open-quota-detail">查看全部额度、套餐积分与上下文构成 ›</button>' +
        '</div>'
    );
  }

  const EFFORT_RANK = {
    xhigh: 50,
    'extra high': 50,
    max: 50,
    high: 40,
    medium: 30,
    low: 20,
    minimal: 10,
    neon: 40,
    carbon: 30,
    argon: 20,
  };

  function translateModelDesc(desc) {
    const s = String(desc || '').trim();
    if (!s) return '';
    if (/deep reasoning/i.test(s)) return '深度推理与复杂问题首选';
    if (/long-horizon/i.test(s)) return '超长周期与极高难度任务';
    return s;
  }

  function groupModelsByFamily(models) {
    const famMap = new Map();
    const families = [];
    for (const m of models || []) {
      if (!m || !m.id || !m.label) continue;
      const match = /^(.+?)\s*\(([^()]+)\)$/.exec(m.label.trim());
      const famName = match ? match[1].trim() : m.label.trim();
      const effortRaw = match ? match[2].trim() : '';
      const effortKey = effortRaw.toLowerCase();
      const rank = EFFORT_RANK[effortKey] ?? 0;

      let fam = famMap.get(famName);
      if (!fam) {
        fam = {
          name: famName,
          tag: m.tag || '',
          desc: translateModelDesc(m.tagDescription),
          maxTokens: m.maxTokens || 0,
          maxOutputTokens: m.maxOutputTokens || 0,
          repModel: m,
          variants: [],
        };
        famMap.set(famName, fam);
        families.push(fam);
      } else {
        if (!fam.tag && m.tag) fam.tag = m.tag;
        if (!fam.desc && m.tagDescription) fam.desc = translateModelDesc(m.tagDescription);
        if (m.maxTokens > fam.maxTokens) fam.maxTokens = m.maxTokens;
        if (m.maxOutputTokens > fam.maxOutputTokens) fam.maxOutputTokens = m.maxOutputTokens;
      }
      fam.variants.push({
        model: m,
        effortLabel: effortRaw || '默认',
        rank,
      });
    }
    // Sort each family's effort tiers strictly from HIGHEST to LOWEST (XHigh -> High -> Medium -> Low)
    for (const fam of families) {
      fam.variants.sort((a, b) => b.rank - a.rank);
    }
    return families;
  }

  function renderGroupedModelCardsHtml(curModel, { showSpecs = false } = {}) {
    const families = groupModelsByFamily(state.boot.models);
    if (families.length === 0) {
      return '<div style="padding:12px;color:var(--label-2);font-size:14px">暂无可用模型列表</div>';
    }
    return (
      '<div class="model-fam-list">' +
      families
        .map((fam) => {
          const activeVar = fam.variants.find((v) => v.model.id === curModel) || null;
          const isFamSel = Boolean(activeVar);
          const defaultPick = activeVar ? activeVar.model.id : fam.variants[0].model.id;
          const qSnap = getModelQuotaSnapshot(fam.repModel);

          let pctText = '';
          let resetText = '';
          let ringFrac = 1;
          let hasQuota = false;

          if (qSnap?.b5h && qSnap?.bWeek) {
            hasQuota = true;
            ringFrac = Math.min(
              typeof qSnap.b5h.remainingFraction === 'number' ? qSnap.b5h.remainingFraction : 1,
              typeof qSnap.bWeek.remainingFraction === 'number' ? qSnap.bWeek.remainingFraction : 1,
            );
            pctText = '5h ' + formatQuotaPct(qSnap.b5h.remainingFraction, 0) + ' · 周 ' + formatQuotaPct(qSnap.bWeek.remainingFraction, 0);
            resetText = qSnap.b5h.resetTime ? '5h: ' + formatResetShort(qSnap.b5h.resetTime) : '满额';
          } else if (typeof qSnap?.directFrac === 'number') {
            hasQuota = true;
            ringFrac = qSnap.directFrac;
            pctText = '剩余 ' + formatQuotaPct(qSnap.directFrac, 1);
            resetText = qSnap.directReset ? formatResetShort(qSnap.directReset) : '';
          }
          const tone = quotaToneClass(ringFrac);

          const badges = [];
          if (fam.tag) badges.push('<span class="sheet-tag">' + escapeHtml(fam.tag) + '</span>');
          if (fam.maxTokens > 0) badges.push('<span class="sheet-tag">' + escapeHtml(formatTokenCompact(fam.maxTokens) + ' 上下文') + '</span>');
          if (showSpecs && fam.maxOutputTokens > 0) badges.push('<span class="sheet-tag">' + escapeHtml(formatTokenCompact(fam.maxOutputTokens) + ' 输出') + '</span>');
          if (isFamSel) badges.push('<span class="sheet-tag" style="color:var(--accent)">当前 ✓</span>');

          const segHtml =
            fam.variants.length > 1
              ? '<div class="model-effort-seg">' +
                fam.variants
                  .map((v) => {
                    const active = v.model.id === curModel;
                    return (
                      '<button type="button" class="model-effort-btn' +
                      (active ? ' active' : '') +
                      '" data-pick-model="' +
                      escapeHtml(v.model.id) +
                      '">' +
                      escapeHtml(v.effortLabel) +
                      '</button>'
                    );
                  })
                  .join('') +
                '</div>'
              : '';

          return (
            '<div class="model-fam-card' + (isFamSel ? ' selected' : '') + '">' +
              '<button type="button" class="model-fam-head" data-pick-model="' + escapeHtml(defaultPick) + '">' +
              '<div class="model-row-main">' +
              '<div class="model-row-top">' +
              '<span class="model-row-name">' + escapeHtml(fam.name) + '</span>' +
              badges.join('') +
              '</div>' +
              (fam.desc ? '<div class="model-row-sub">' + escapeHtml(fam.desc) + '</div>' : '') +
              '</div>' +
              '<div class="model-row-right">' +
              (pctText
                ? '<div class="model-row-meta"><span class="model-quota-pill q-fg-' + tone + '">' + escapeHtml(pctText) + '</span>' +
                  (resetText ? '<span class="model-reset-mini">' + escapeHtml(resetText) + '</span>' : '') +
                  '</div>'
                : '') +
              (hasQuota ? renderRingGaugeHtml({ frac: ringFrac, size: 32, stroke: 3.4, fontSize: 9.5 }) : '') +
              '</div>' +
              '</button>' +
              segHtml +
              '</div>'
          );
        })
        .join('') +
      '</div>'
    );
  }

  function buildModelAndProjectSheetHtml() {
    const curModel = state.selectedModel || state.boot.defaultModel;
    const quotaHeaderHtml = renderCompactQuotaGroupsCardHtml();
    const modelHtml = renderGroupedModelCardsHtml(curModel, { showSpecs: false });

    let projHtml = '';
    if (!state.activeId && !state.boot.scopeProject && state.boot.projects.length > 0) {
      const hasOutside = state.boot.projects.some((p) => p.id === 'outside-of-project');
      const projList = hasOutside
        ? state.boot.projects
        : [{ id: 'outside-of-project', name: '独立对话' }, ...state.boot.projects];
      projHtml =
        '<div class="sheet-sep"></div>' +
        '<div style="font-size:12.5px;font-weight:600;color:var(--label-2);padding:4px 4px 6px">本次新对话所属项目</div>' +
        projList
          .map(
            (p) =>
              '<button type="button" class="sheet-item' +
              ((state.selectedNewChatProject || 'outside-of-project') === p.id ? ' selected' : '') +
              '" data-pick-new-proj="' +
              escapeHtml(p.id) +
              '"><span>' +
              escapeHtml(p.id === 'outside-of-project' ? '独立对话' : p.name) +
              '</span>' +
              ((state.selectedNewChatProject || 'outside-of-project') === p.id ? '<span>✓</span>' : '') +
              '</button>',
          )
          .join('');
    }
    return quotaHeaderHtml + modelHtml + projHtml;
  }

  function renderModelAndProjectSheetBody() {
    if (state.openSheetKind !== 'models') return;
    sheetBody.innerHTML = buildModelAndProjectSheetHtml();
  }

  function openModelAndProjectSheet() {
    const hasProj = !state.activeId && !state.boot.scopeProject && state.boot.projects.length > 0;
    openSheet('选择模型与实时圆环额度' + (hasProj ? ' · 项目' : ''), buildModelAndProjectSheetHtml(), 'models');
    refreshQuota(false, true);
  }

  function buildQuotaDetailSheetHtml() {
    const qs = state.boot.quotaSummary;
    const plan = state.boot.plan || {};
    const user = state.boot.user || {};
    const refreshing = state.boot.quotaRefreshing;
    const fetchedStr = qs?.fetchedAt ? '更新于 ' + formatRelTime(qs.fetchedAt) : '实时同步';

    const toolbarHtml =
      '<div class="q-toolbar">' +
        '<span class="q-updated">' + escapeHtml(fetchedStr) + '</span>' +
        '<button type="button" class="q-refresh-btn" data-act="refresh-quota">' +
        (refreshing ? '正在同步实时额度…' : '↻ 立即刷新实时额度') +
        '</button>' +
        '</div>';

    // 1. Account Plan & Credits Section
    const kvItems = [];
    const tierDisplay = plan.tierName || user.tier || plan.planName || '已登录';
    kvItems.push({ lbl: '当前订阅套餐', val: tierDisplay + (plan.planName && plan.planName !== tierDisplay ? ' (' + plan.planName + ')' : '') });
    if (user.email) {
      kvItems.push({ lbl: '登录账号', val: user.email });
    }
    if (plan.aiCreditsAvailable !== null && plan.aiCreditsAvailable !== undefined) {
      kvItems.push({
        lbl: 'AI 额外积分余量',
        val: String(plan.aiCreditsAvailable) + (plan.aiCreditsMinUsage ? '（满 ' + plan.aiCreditsMinUsage + ' 可用）' : ''),
      });
    } else if (plan.aiCreditsMinUsage) {
      kvItems.push({ lbl: 'Google One AI 积分门槛', val: '最低 ' + plan.aiCreditsMinUsage + ' 积分起用' });
    }
    if (plan.availablePromptCredits !== null && plan.monthlyPromptCredits !== null) {
      kvItems.push({
        lbl: 'Prompt 积分 (可用 / 月度)',
        val: plan.availablePromptCredits.toLocaleString() + ' / ' + plan.monthlyPromptCredits.toLocaleString(),
      });
    }
    if (plan.availableFlowCredits !== null && plan.monthlyFlowCredits !== null) {
      kvItems.push({
        lbl: 'Flow 积分 (可用 / 月度)',
        val: plan.availableFlowCredits.toLocaleString() + ' / ' + plan.monthlyFlowCredits.toLocaleString(),
      });
    }
    if (plan.maxChatInputTokens) {
      kvItems.push({ lbl: '单次输入上限', val: plan.maxChatInputTokens.toLocaleString() + ' tokens' });
    }

    const planCardHtml =
      '<div class="q-card">' +
        '<div class="q-card-head"><span class="q-card-title">套餐与积分总览</span>' +
        (user.name ? '<span style="font-size:12px;color:var(--label-2)">' + escapeHtml(user.name) + '</span>' : '') +
        '</div>' +
        '<div class="q-kv-grid">' +
        kvItems
          .map(
            (it) =>
              '<div class="q-kv-box"><div class="q-kv-lbl">' +
              escapeHtml(it.lbl) +
              '</div><div class="q-kv-val" style="word-break:break-all">' +
              escapeHtml(it.val) +
              '</div></div>',
          )
          .join('') +
        '</div>' +
        '</div>';

    // 2. Shared Group Circular Ring Showcase (5h Ring + Weekly Ring!)
    const groups = Array.isArray(qs?.groups) ? qs.groups : [];
    const groupsHtml =
      groups.length > 0
        ? groups
            .map((g) => {
              const buckets = Array.isArray(g.buckets) ? g.buckets : [];
              const ordered = [...buckets].sort((a, b) => (String(a.window).toLowerCase() === '5h' ? -1 : String(b.window).toLowerCase() === '5h' ? 1 : 0));
              const tilesHtml = ordered
                .map((b) => {
                  const frac = b.remainingFraction;
                  const usedPct = typeof frac === 'number' ? formatQuotaPct(Math.max(0, 1 - frac), 1) : '0%';
                  return (
                    '<div class="q-ring-tile">' +
                      renderRingGaugeHtml({
                        frac,
                        size: 68,
                        stroke: 6.2,
                        centerText: formatQuotaPct(frac, 1),
                        fontSize: 13.5,
                      }) +
                      '<div class="q-ring-tile-title">' + escapeHtml(translateBucketName(b)) + '</div>' +
                      '<div class="q-ring-tile-sub">已用 ' + escapeHtml(usedPct) + '<br />' + escapeHtml(formatResetFull(b.resetTime)) + '</div>' +
                      '</div>'
                  );
                })
                .join('');
              return (
                '<div class="q-card">' +
                  '<div class="q-card-head"><span class="q-card-title">' + escapeHtml(translateGroupName(g.name)) + '</span></div>' +
                  (g.description ? '<div class="q-card-sub">' + escapeHtml(g.description) + '</div>' : '') +
                  '<div class="q-rings-showcase">' + tilesHtml + '</div>' +
                  '</div>'
              );
            })
            .join('')
        : '<div class="q-card"><div style="font-size:13px;color:var(--label-2)">正在获取分组周期配额，可点击右上角「立即刷新实时额度」重试。</div></div>';

    // 3. Active Conversation Context Window Circular Ring & Token Breakdown
    const cu = state.convo.contextUsage;
    let ctxCardHtml = '';
    if (cu && cu.max > 0) {
      const usedFrac = Math.min(1, Math.max(0, cu.used / cu.max));
      const remFrac = 1 - usedFrac;
      const ctxTone = quotaToneClass(remFrac);
      const tGroups = Array.isArray(cu.groups)
        ? [...cu.groups].sort((a, b) => (b.tokens || 0) - (a.tokens || 0))
        : [];
      const rowsHtml = tGroups
        .map((tg) => {
          const share = cu.used > 0 ? ((tg.tokens / cu.used) * 100).toFixed(1) + '%' : '';
          return (
            '<div class="q-token-row">' +
              '<span style="color:var(--label-2)">' + escapeHtml(translateTokenGroupName(tg.name)) + '</span>' +
              '<span style="font-weight:600">' +
              escapeHtml(tg.tokens.toLocaleString() + ' (' + share + ')') +
              '</span>' +
              '</div>'
          );
        })
        .join('');
      ctxCardHtml =
        '<div class="q-card">' +
          '<div class="q-card-head">' +
          '<span class="q-card-title">当前对话上下文圆环</span>' +
          '<span class="q-fg-' + ctxTone + '" style="font-size:13px;font-weight:700">剩余 ' + (remFrac * 100).toFixed(1) + '%</span>' +
          '</div>' +
          '<div class="q-ctx-hero">' +
          renderRingGaugeHtml({
            frac: usedFrac,
            size: 62,
            stroke: 5.8,
            centerText: Math.round(usedFrac * 100) + '%',
            fontSize: 13,
            tone: 'accent',
          }) +
          '<div style="font-size:12.5px;color:var(--label-2);line-height:1.5">' +
          '<div>已用 <strong style="color:var(--label)">' + escapeHtml(cu.used.toLocaleString()) + '</strong> tokens</div>' +
          '<div>上限 ' + escapeHtml(cu.max.toLocaleString()) + ' · 剩余 ' + escapeHtml(Math.max(0, cu.max - cu.used).toLocaleString()) + '</div>' +
          '</div>' +
          '</div>' +
          rowsHtml +
          '</div>';
    }

    // 4. Grouped Models with High-to-Low Effort Selector & Spec Table
    const curModel = state.selectedModel || state.boot.defaultModel;
    const famCount = groupModelsByFamily(state.boot.models).length;
    const allModelsCardHtml =
      state.boot.models.length > 0
        ? '<div class="q-card">' +
          '<div class="q-card-head"><span class="q-card-title">全部模型家族与档位切换（' + famCount + ' 个系列 · 从高到低）</span></div>' +
          '<div class="q-card-sub">同组模型共享 5 小时与每周双窗口额度；点击任意档位即可直接切换。</div>' +
          renderGroupedModelCardsHtml(curModel, { showSpecs: true }) +
          '</div>'
        : '';

    return toolbarHtml + ctxCardHtml + groupsHtml + planCardHtml + allModelsCardHtml;
  }

  function renderQuotaDetailSheetBody() {
    if (state.openSheetKind !== 'quota') return;
    sheetBody.innerHTML = buildQuotaDetailSheetHtml();
  }

  function openQuotaDetailSheet() {
    closeSideDrawer();
    openSheet('模型额度与用量全览', buildQuotaDetailSheetHtml(), 'quota');
    refreshQuota(true, true);
  }

  // ===== Left Half-Page Slide-Out Side Drawer =====
  function renderSideDrawerBody() {
    if (!drawerBody) return;
    const tierName = state.boot.plan?.tierName || state.boot.user?.tier || '';
    const userEmail = state.boot.user?.email || '';
    const scopeName = state.boot.scopeProject?.name || '';
    const groups = Array.isArray(state.boot.quotaSummary?.groups) ? state.boot.quotaSummary.groups : [];

    // 1. Mini Circular Rings Block inside Side Drawer
    let ringsBlock = '';
    if (groups.length > 0) {
      const miniGroups = groups
        .map((g) => {
          const ordered = [...(g.buckets || [])].sort((a, b) =>
            String(a.window).toLowerCase() === '5h' ? -1 : String(b.window).toLowerCase() === '5h' ? 1 : 0,
          );
          const cols = ordered
            .map((b) => {
              const sw = String(b.window).toLowerCase() === '5h' ? '5h' : String(b.window).toLowerCase() === 'weekly' ? '每周' : b.window;
              return (
                '<div class="hq-ring-col">' +
                renderRingGaugeHtml({ frac: b.remainingFraction, size: 40, stroke: 4, fontSize: 10 }) +
                '<span class="hq-ring-win" style="font-size:10.5px">' + escapeHtml(sw) + '</span>' +
                '</div>'
              );
            })
            .join('');
          return (
            '<div class="hq-ring-group" style="padding:7px 6px">' +
            '<div class="hq-group-name" style="font-size:11px">' + escapeHtml(translateGroupName(g.name)) + '</div>' +
            '<div class="hq-pair-rings">' + cols + '</div>' +
            '</div>'
          );
        })
        .join('');
      ringsBlock =
        '<div>' +
        '<div class="drawer-sec-lbl" style="display:flex;justify-content:space-between;align-items:center">' +
        '<span>实时配额圆环</span>' +
        (tierName ? '<span class="hq-tier-pill">' + escapeHtml(tierName) + '</span>' : '') +
        '</div>' +
        '<button type="button" class="home-quota-btn" style="padding:10px" data-drawer-act="open-quota">' +
        '<div class="hq-rings-grid">' + miniGroups + '</div>' +
        '</button>' +
        '</div>';
    }

    // 2. Quick Actions & Projects inside Side Drawer
    let projJumpBlock = '';
    if (!state.boot.scopeProject && state.boot.projects.length > 0) {
      const counts = new Map();
      for (const s of state.summaries.values()) {
        if (s.archived) continue;
        const pid = s.projectId || 'outside-of-project';
        counts.set(pid, (counts.get(pid) || 0) + 1);
      }
      const primary = state.boot.projects
        .filter((p) => p.id !== 'outside-of-project' && !AUTO_PROJ_RE.test(p.name || ''))
        .slice(0, 6);
      const rows = [
        ...primary.map((p, idx) => {
          const vis = resolveProjectVisual({ id: p.id, name: p.name, isAuto: false }, idx);
          return (
            '<button type="button" class="drawer-item" data-drawer-folder="' + escapeHtml(p.id) + '">' +
            '<span class="drawer-item-left"><span class="drawer-mini-icon proj-icon ' + vis.color + '">' + vis.svg + '</span><span>' + escapeHtml(p.name) + '</span></span>' +
            '<span style="font-size:12.5px;color:var(--label-3)">' + (counts.get(p.id) || 0) + '</span>' +
            '</button>'
          );
        }),
        '<button type="button" class="drawer-item" data-drawer-folder="outside-of-project">' +
          '<span class="drawer-item-left"><span class="drawer-mini-icon proj-icon slate">' + CHAT_SVG + '</span><span>独立对话</span></span>' +
          '<span style="font-size:12.5px;color:var(--label-3)">' + (counts.get('outside-of-project') || 0) + '</span>' +
          '</button>',
        '<button type="button" class="drawer-item" data-drawer-folder="__all__">' +
          '<span class="drawer-item-left"><span class="drawer-mini-icon proj-icon blue">' + PROJ_FOLDER_SVG + '</span><span>查看全部对话</span></span>' +
          CHEVRON_SVG +
          '</button>',
      ].join('');
      projJumpBlock = '<div><div class="drawer-sec-lbl">快速进入项目</div><div class="drawer-card">' + rows + '</div></div>';
    }

    const acctHint = scopeName
      ? '<div style="font-size:12px;color:var(--label-2);padding:0 6px">当前空间：<strong>' + escapeHtml(scopeName) + '</strong></div>'
      : userEmail
        ? '<div style="font-size:12px;color:var(--label-3);padding:0 6px;word-break:break-all">' + escapeHtml(userEmail) + '</div>'
        : '';

    let archivedCount = 0;
    for (const s of state.summaries.values()) {
      if (s.archived) archivedCount++;
    }

    const toolsBlock =
      '<div>' +
      '<div class="drawer-sec-lbl">快捷功能与设置</div>' +
      '<div class="drawer-card">' +
      '<button type="button" class="drawer-item" data-drawer-act="new-indep-chat"><span>＋ 新建对话' + (scopeName ? '（' + escapeHtml(scopeName) + '）' : '（独立对话）') + '</span>' + CHEVRON_SVG + '</button>' +
      '<button type="button" class="drawer-item" data-drawer-act="open-models"><span>✦ 默认模型（' + escapeHtml(getActiveModelLabel()) + '）</span>' + CHEVRON_SVG + '</button>' +
      '<button type="button" class="drawer-item" data-drawer-act="open-quota"><span>◎ 模型额度与套餐详情</span>' + CHEVRON_SVG + '</button>' +
      '<button type="button" class="drawer-item" data-drawer-act="open-files"><span>📁 项目文件直传与浏览</span>' + CHEVRON_SVG + '</button>' +
      '<button type="button" class="drawer-item" data-drawer-folder="__archived__"><span>📦 已归档对话</span><span style="font-size:12.5px;color:var(--label-3)">' + archivedCount + '</span></button>' +
      '<button type="button" class="drawer-item" data-drawer-act="refresh-all"><span>↻ 立即刷新额度与历史</span></button>' +
      '</div></div>' +
      '<div>' +
      '<div class="drawer-sec-lbl">页面与通知</div>' +
      '<div class="drawer-card">' +
      '<a class="drawer-item" href="/push"><span>🔔 后台推送通知管理</span><span style="color:var(--label-3)">↗</span></a>' +
      '<a class="drawer-item" href="/files"><span>🗂 独立文件管理页</span><span style="color:var(--label-3)">↗</span></a>' +
      '<a class="drawer-item" href="/"><span>🖥 切回电脑完整原版</span><span style="color:var(--label-3)">↗</span></a>' +
      '</div></div>';

    drawerBody.innerHTML = ringsBlock + projJumpBlock + toolsBlock + acctHint;
  }

  function openSideDrawer() {
    if (!drawerBackdrop) return;
    renderSideDrawerBody();
    drawerBackdrop.classList.add('open');
    refreshQuota(false, true);
  }

  function closeSideDrawer() {
    if (!drawerBackdrop) return;
    drawerBackdrop.classList.remove('open');
  }

  function openPlusActionSheet() {
    if (document.activeElement === composerInput) composerInput.blur();
    openSheet(
      '添加附件与功能',
      '<button type="button" class="sheet-item" data-act="start-live-voice"><span class="sheet-item-left"><svg viewBox="0 -960 960 960" fill="currentColor"><g transform="translate(34, -48)"><rect x="167.8" y="-575.2" width="82" height="350" rx="41"/><rect x="359.8" y="-662.7" width="82" height="525" rx="41"/><rect x="551.8" y="-512.7" width="82" height="225" rx="41"/><g transform="translate(724, -718) scale(0.96) translate(-729.61, 729.61)"><path d="M729.61-557.69q-6,0-8-6Q706.38-622 664.19-664.19t-100.5-57.42q-6-2-6-8q0-7 6-8q58.31-15.23 100.5-57.42t57.42-100.5q2-6 8-6q7,0 8,6q15.85,58.31 57.8,100.53t100.12,57.4q6,1 6,8q0,6-6,8q-58.31,15.23-100.5,57.42t-57.42,100.5q-1,6-8,6Z"/></g></g></svg><span>开启实时语音对话（边说边听，随时打断）</span></span></button>' +
        '<button type="button" class="sheet-item" data-act="show-mention"><span class="sheet-item-left"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="4"/><path d="M16 8v5a3 3 0 0 0 6 0v-1a10 10 0 1 0-3.92 7.94"/></svg><span>@ 引用历史对话、项目文件或规则</span></span></button>' +
        '<button type="button" class="sheet-item" data-act="show-slash"><span class="sheet-item-left"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><line x1="16" y1="4" x2="8" y2="20"/></svg><span>/ 插入斜杠指令与技能（/plan、/swarm 等）</span></span></button>' +
        '<div class="sheet-sep"></div>' +
        '<label for="chat-photo-input" class="sheet-item" data-file-label="chat-photo-input"><span class="sheet-item-left"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8"><rect x="3" y="3" width="18" height="18" rx="3"/><circle cx="9" cy="9" r="2"/><path d="m21 15-3.1-3.1a2 2 0 0 0-2.8 0L6 21"/></svg><span>相册发图（自动压缩直发）</span></span></label>' +
        '<label for="chat-camera-input" class="sheet-item" data-file-label="chat-camera-input"><span class="sheet-item-left"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8"><path d="M14.5 4h-5L7 7H4a2 2 0 0 0-2 2v9a2 2 0 0 0 2 2h16a2 2 0 0 0 2-2V9a2 2 0 0 0-2-2h-3z"/><circle cx="12" cy="13" r="3"/></svg><span>拍照直发</span></span></label>' +
        '<div class="sheet-sep"></div>' +
        '<button type="button" class="sheet-item" data-act="files-upload"><span class="sheet-item-left"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8"><path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/><polyline points="17 8 12 3 7 8"/><line x1="12" y1="3" x2="12" y2="15"/></svg><span>批量 / 大文件直传到项目（最大 500MB）</span></span></button>' +
        '<button type="button" class="sheet-item" data-act="files-browse"><span class="sheet-item-left"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8"><path d="M22 19a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h5l2 3h9a2 2 0 0 1 2 2z"/></svg><span>项目文件浏览、下载与 @引用</span></span></button>',
    );
  }

  function openChatMenuSheet() {
    const sum = state.activeId ? state.summaries.get(state.activeId) : null;
    const classicUrl = state.activeId ? '/c/' + encodeURIComponent(state.activeId) : '/';
    const cu = state.convo.contextUsage;
    const ctxHtml =
      cu && cu.max > 0
        ? '<div style="font-size:12.5px;color:var(--label-2);padding:2px 6px 8px">当前上下文占用：<strong>' +
          Math.round((cu.used / cu.max) * 100) +
          '%</strong>（' +
          Math.round(cu.used / 1000) +
          'K / ' +
          Math.round(cu.max / 1000) +
          'K tokens）</div>'
        : '';
    let html =
      ctxHtml +
      '<button type="button" class="sheet-item" data-act="open-quota-detail"><span>📊 模型额度、套餐积分与上下文构成</span></button>' +
      '<button type="button" class="sheet-item" data-act="open-models"><span>切换模型（' + escapeHtml(getActiveModelLabel()) + '）</span></button>' +
      '<button type="button" class="sheet-item" data-act="start-live-voice"><span>' + (liveVoiceActive ? '结束实时语音对话' : '开启实时语音对话') + '</span></button>' +
      '<button type="button" class="sheet-item" data-act="files-browse"><span>项目文件浏览与上传</span></button>';
    if (state.activeId) {
      html +=
        '<button type="button" class="sheet-item" data-act="toggle-pin"><span>' + (sum?.pinned ? '取消置顶' : '置顶对话') + '</span></button>' +
        '<button type="button" class="sheet-item" data-act="rename-convo"><span>重命名对话</span></button>' +
        '<button type="button" class="sheet-item" data-act="archive-convo"><span>' + (sum?.archived ? '取消归档' : '归档此对话') + '</span></button>';
    }
    html +=
      '<div class="sheet-sep"></div>' +
      '<a class="sheet-item" style="text-decoration:none" href="' + classicUrl + '"><span>切回完整原版界面</span><span style="color:var(--label-3)">↗</span></a>' +
      '<a class="sheet-item" style="text-decoration:none" href="/push"><span>后台推送通知管理</span><span style="color:var(--label-3)">↗</span></a>';
    if (state.activeId) {
      html +=
        '<div class="sheet-sep"></div>' +
        '<button type="button" class="sheet-item danger" data-act="delete-convo"><span>删除此对话</span></button>';
    }
    openSheet('对话选项', html);
  }

  function openListMenuSheet() {
    openSheet(
      'Antigravity 极速版',
      '<button type="button" class="sheet-item" data-act="open-quota-detail"><span>📊 模型额度、套餐积分与重置时间</span></button>' +
        '<button type="button" class="sheet-item" data-act="open-models"><span>切换默认模型（' + escapeHtml(getActiveModelLabel()) + '）</span></button>' +
        '<button type="button" class="sheet-item" data-act="files-browse"><span>项目文件管理与上传</span></button>' +
        '<button type="button" class="sheet-item" data-act="refresh-all"><span>立即刷新额度、历史与项目</span></button>' +
        '<div class="sheet-sep"></div>' +
        '<a class="sheet-item" style="text-decoration:none" href="/"><span>切回完整原版界面</span><span style="color:var(--label-3)">↗</span></a>' +
        '<a class="sheet-item" style="text-decoration:none" href="/push"><span>后台推送通知管理</span><span style="color:var(--label-3)">↗</span></a>' +
        '<a class="sheet-item" style="text-decoration:none" href="/files"><span>独立文件管理页</span><span style="color:var(--label-3)">↗</span></a>',
    );
  }

  // ===== Integrated Apple-Style Project Files Drawer (Reuses /relay-files/*) =====
  let pfRoots = [];
  let pfRootId = '';
  let pfRelPath = '';
  let pfTab = 'upload';
  let pfUploadedBatch = [];

  function buildUploadedFilesPrompt(list) {
    if (!Array.isArray(list) || list.length === 0) return '';
    if (list.length === 1) {
      const f = list[0];
      return '我已上传文件到项目目录：' + (f.fullPath || f.relPath) + '（相对路径 ' + f.relPath + '），请查看并处理。';
    }
    return (
      '我已批量上传 ' +
      list.length +
      ' 个文件到项目目录：\n' +
      list
        .slice(0, 30)
        .map((u) => '- ' + (u.fullPath || u.relPath))
        .join('\n') +
      '\n请查看并处理。'
    );
  }

  function renderPfResultBox() {
    const resBox = $('pf-result-box');
    if (!resBox) return;
    if (pfUploadedBatch.length === 0) {
      resBox.style.display = 'none';
      resBox.innerHTML = '';
      return;
    }
    const inChat = state.view === 'chat';
    resBox.style.display = 'block';
    resBox.innerHTML =
      '<div style="font-size:13px;font-weight:600;color:var(--green);margin-bottom:8px">✓ 已上传 ' +
      pfUploadedBatch.length +
      ' 个文件到项目目录</div>' +
      '<div class="interact-btns">' +
      (inChat
        ? '<button type="button" class="btn-pill primary" data-pf-fill-all="1">一键填入对话框</button>' +
          '<button type="button" class="btn-pill secondary" data-pf-copy-all="1">复制路径指令</button>'
        : '<button type="button" class="btn-pill primary" data-pf-copy-all="1">一键复制路径指令</button>') +
      '</div>';
  }

  async function openProjectFilesSheet(initialTab = 'upload') {
    pfTab = initialTab;
    pfUploadedBatch = [];
    openSheet('项目文件直传与管理', '<div style="padding:20px;text-align:center;color:var(--label-2)">正在加载项目目录…</div>');
    try {
      const data = await apiJson('/relay-files/roots');
      pfRoots = Array.isArray(data.roots) ? data.roots : [];
      // Smartly match active conversation project or active folder first!
      const activeProjId =
        (state.view === 'chat' && state.activeId ? state.summaries.get(state.activeId)?.projectId : '') ||
        (state.activeFolder && state.activeFolder !== '__all__' ? state.activeFolder : '') ||
        state.selectedNewChatProject;
      const activeProjName = getProjectName(activeProjId);
      const matched = activeProjName
        ? pfRoots.find((r) => r.name === activeProjName || r.name.startsWith(activeProjName + ' '))
        : null;
      if (matched) {
        pfRootId = matched.id;
      } else if (!pfRootId || !pfRoots.some((r) => r.id === pfRootId)) {
        pfRootId = pfRoots[0]?.id || '';
      }
      pfRelPath = '';
      renderProjectFilesSheet();
    } catch (err) {
      sheetBody.innerHTML = '<div style="padding:16px;color:var(--red)">加载失败：' + escapeHtml(err.message) + '</div>';
    }
  }

  async function renderProjectFilesSheet() {
    const curRoot = pfRoots.find((r) => r.id === pfRootId) || pfRoots[0];
    const rootOpts = pfRoots
      .map((r) => '<option value="' + escapeHtml(r.id) + '"' + (r.id === curRoot?.id ? ' selected' : '') + '>' + escapeHtml(r.name) + '</option>')
      .join('');
    const rootPicker =
      pfRoots.length > 1
        ? '<select id="pf-root-sel" class="pf-select">' + rootOpts + '</select>'
        : '<div style="font-size:12.5px;color:var(--label-2);margin-bottom:8px">当前目录：' + escapeHtml(curRoot?.name || '') + '</div>';

    let paneHtml = '';
    if (pfTab === 'upload') {
      paneHtml =
        '<div style="font-size:13px;color:var(--label-2);margin-bottom:10px;line-height:1.5">单文件最高 500 MB，不限数量，直接写入电脑项目目录；上传完点击下方按钮即可一键填入对话框或复制路径。</div>' +
        '<div class="interact-btns">' +
        '<label for="pf-files-input" class="btn-pill primary" id="pf-pick-files" data-pf-label="pf-files-input" style="display:inline-flex;align-items:center;justify-content:center;cursor:pointer">选择多文件上传</label>' +
        '<label for="pf-media-input" class="btn-pill secondary" id="pf-pick-media" data-pf-label="pf-media-input" style="display:inline-flex;align-items:center;justify-content:center;cursor:pointer">选择多张照片/视频</label>' +
        '</div>' +
        '<div id="pf-prog-box" style="display:none" class="pf-prog"><div id="pf-prog-txt" style="font-size:13px">准备上传…</div><div class="pf-prog-track"><div id="pf-prog-fill" class="pf-prog-fill"></div></div></div>' +
        '<div id="pf-result-box" style="display:none;margin-top:10px;padding:10px 12px;border-radius:12px;background:var(--surface-2);border:0.5px solid var(--border-subtle)"></div>' +
        '<div id="pf-done-list" style="margin-top:10px;display:flex;flex-direction:column;gap:6px"></div>';
    } else {
      paneHtml = '<div id="pf-browse-box" style="padding:12px 0;text-align:center;color:var(--label-2)">加载目录中…</div>';
    }

    sheetBody.innerHTML =
      rootPicker +
      '<div class="pf-tabs">' +
      '<button type="button" class="pf-tab' + (pfTab === 'upload' ? ' active' : '') + '" data-pf-tab="upload">上传到项目</button>' +
      '<button type="button" class="pf-tab' + (pfTab === 'browse' ? ' active' : '') + '" data-pf-tab="browse">浏览与下载</button>' +
      '</div>' +
      paneHtml;

    const sel = $('pf-root-sel');
    if (sel) {
      sel.onchange = () => {
        pfRootId = sel.value;
        pfRelPath = '';
        pfUploadedBatch = [];
        renderProjectFilesSheet();
      };
    }

    if (pfTab === 'upload') {
      const bindReset = (labelId, inputId) => {
        const el = $(labelId);
        const inp = $(inputId);
        if (!el || !inp) return;
        el.addEventListener('click', () => {
          inp.value = '';
        });
      };
      bindReset('pf-pick-files', 'pf-files-input');
      bindReset('pf-pick-media', 'pf-media-input');
      renderPfResultBox();
    } else {
      loadProjectFilesList();
    }
  }

  async function runDirectUploads(files) {
    if (!files.length || !pfRootId) return;
    const progBox = $('pf-prog-box');
    const progTxt = $('pf-prog-txt');
    const progFill = $('pf-prog-fill');
    const doneList = $('pf-done-list');
    progBox.style.display = 'block';
    const uploaded = [];

    for (let i = 0; i < files.length; i++) {
      const f = files[i];
      progTxt.textContent = '正在上传 (' + (i + 1) + '/' + files.length + ')：' + f.name;
      progFill.style.width = '0%';
      try {
        const uploadOne = () =>
          new Promise((resolve, reject) => {
            const xhr = new XMLHttpRequest();
            xhr.open(
              'POST',
              '/relay-files/upload?root=' + encodeURIComponent(pfRootId) + '&dir=auto&filename=' + encodeURIComponent(f.name),
            );
            xhr.withCredentials = true;
            xhr.upload.onprogress = (ev) => {
              if (ev.lengthComputable) progFill.style.width = Math.round((ev.loaded / ev.total) * 100) + '%';
            };
            xhr.onload = () => {
              try {
                const j = JSON.parse(xhr.responseText || '{}');
                if (xhr.status >= 200 && xhr.status < 300) resolve(j);
                else reject(new Error(j.error || 'HTTP ' + xhr.status));
              } catch {
                reject(new Error('HTTP ' + xhr.status));
              }
            };
            xhr.onerror = () => {
              const e = new Error('网络中断');
              e.isNetErr = true;
              reject(e);
            };
            xhr.send(f);
          });
        let res;
        try {
          res = await uploadOne();
        } catch (firstErr) {
          if (firstErr?.isNetErr) {
            await new Promise((r) => setTimeout(r, 300));
            res = await uploadOne();
          } else {
            throw firstErr;
          }
        }
        if (res?.file) {
          uploaded.push(res.file);
          pfUploadedBatch.push(res.file);
          const row = document.createElement('div');
          row.className = 'pf-row';
          row.style.padding = '8px 10px';
          const info = document.createElement('div');
          info.style.cssText = 'min-width:0;flex:1;font-size:12.5px;color:var(--green);word-break:break-all';
          info.textContent = '✓ ' + res.file.relPath + ' (' + formatBytes(res.file.size) + ')';
          const acts = document.createElement('div');
          acts.style.cssText = 'display:flex;gap:5px;flex-shrink:0';
          if (/\.(?:md|markdown|mdx|txt|json|csv|log|ya?ml|docx?|xlsx?|pptx?|pdf)$/i.test(res.file.relPath || '')) {
            const rdBtn = document.createElement('button');
            rdBtn.type = 'button';
            rdBtn.className = 'md-mini-btn';
            rdBtn.style.color = 'var(--accent)';
            rdBtn.dataset.pfRead = res.file.relPath;
            rdBtn.dataset.pfReadName = res.file.name || res.file.relPath.split('/').pop();
            rdBtn.textContent = /\.(?:docx?|xlsx?|pptx?|pdf)$/i.test(res.file.relPath || '') ? '预览' : '阅读';
            acts.appendChild(rdBtn);
          }
          const cpBtn = document.createElement('button');
          cpBtn.type = 'button';
          cpBtn.className = 'md-mini-btn';
          cpBtn.dataset.pfCopyPath = res.file.fullPath || res.file.relPath;
          cpBtn.textContent = '复制';
          acts.appendChild(cpBtn);
          if (state.view === 'chat') {
            const fillBtn = document.createElement('button');
            fillBtn.type = 'button';
            fillBtn.className = 'md-mini-btn';
            fillBtn.dataset.pfInsert = res.file.fullPath || res.file.relPath;
            fillBtn.textContent = '填入';
            acts.appendChild(fillBtn);
          }
          row.append(info, acts);
          doneList.appendChild(row);
        }
      } catch (err) {
        const row = document.createElement('div');
        row.style.cssText = 'font-size:12.5px;color:var(--red);word-break:break-all';
        row.textContent = '✕ ' + f.name + '：' + err.message;
        doneList.appendChild(row);
      }
    }

    progFill.style.width = '100%';
    progTxt.textContent = '上传完成：成功 ' + uploaded.length + '/' + files.length + ' 个文件';
    renderPfResultBox();
    if (uploaded.length > 0) {
      showToast('上传完成，点击「一键填入对话框」即可引用');
    }
  }

  async function loadProjectFilesList() {
    const box = $('pf-browse-box');
    if (!box || !pfRootId) return;
    try {
      const data = await apiJson(
        '/relay-files/list?root=' + encodeURIComponent(pfRootId) + '&path=' + encodeURIComponent(pfRelPath),
      );
      const entries = Array.isArray(data.entries) ? data.entries : [];
      const upHtml = pfRelPath
        ? '<button type="button" class="sheet-item" style="margin-bottom:6px" data-pf-up="1">← 返回上一级（' + escapeHtml(pfRelPath) + '）</button>'
        : '';
      const rowsHtml =
        entries.length === 0
          ? '<div style="padding:20px;text-align:center;color:var(--label-3);font-size:14px">当前目录为空</div>'
          : entries
              .map((en) => {
                if (en.isDir || en.type === 'dir') {
                  return (
                    '<div class="pf-row">' +
                      '<button type="button" style="flex:1;border:0;background:transparent;text-align:left;padding:0" data-pf-dir="' + escapeHtml(en.relPath) + '">' +
                      '<div class="pf-row-name">📁 ' + escapeHtml(en.name) + '</div>' +
                      '</button>' +
                      '</div>'
                  );
                }
                const dlUrl =
                  '/relay-files/download?root=' + encodeURIComponent(pfRootId) + '&path=' + encodeURIComponent(en.relPath);
                const canRead = /\.(?:md|markdown|mdx|txt|json|jsonl|csv|log|ya?ml|xml|html|css|js|mjs|ts|py|sql|sh|ps1)$/i.test(en.name || '') && (en.size || 0) <= 2 * 1024 * 1024;
                const canOffice = /\.(?:docx?|xlsx?|pptx?|pdf)$/i.test(en.name || '') && (en.size || 0) <= 512 * 1024 * 1024;
                const isImgFile = /\.(?:png|jpe?g|webp|gif)$/i.test(en.name || '') && (en.size || 0) <= 20 * 1024 * 1024;
                return (
                  '<div class="pf-row">' +
                    '<div style="min-width:0;flex:1">' +
                    '<div class="pf-row-name">' + escapeHtml(en.name) + '</div>' +
                    '<div class="pf-row-sub">' + formatBytes(en.size) + '</div>' +
                    '</div>' +
                    '<div style="display:flex;gap:5px;flex-shrink:0">' +
                    (canRead || canOffice
                      ? '<button type="button" class="md-mini-btn" style="color:var(--accent)" data-pf-read="' + escapeHtml(en.relPath) + '" data-pf-read-name="' + escapeHtml(en.name) + '">' + (canOffice ? '预览' : '阅读') + '</button>'
                      : isImgFile
                        ? '<button type="button" class="md-mini-btn" style="color:var(--accent)" data-pf-preview-img="' + escapeHtml(dlUrl) + '" data-pf-preview-name="' + escapeHtml(en.name) + '">预览</button>'
                        : '') +
                    '<button type="button" class="md-mini-btn" data-pf-dl="' + escapeHtml(dlUrl) + '" data-pf-dl-name="' + escapeHtml(en.name) + '" data-pf-dl-size="' + (en.size || 0) + '">下载</button>' +
                    '<button type="button" class="md-mini-btn" data-pf-insert="' + escapeHtml(en.relPath) + '">引用</button>' +
                    '</div>' +
                    '</div>'
                );
              })
              .join('');
      box.style.textAlign = 'left';
      box.innerHTML = upHtml + rowsHtml;
    } catch (err) {
      box.innerHTML = '<div style="color:var(--red)">读取目录失败：' + escapeHtml(err.message) + '</div>';
    }
  }

  // ===== Fullscreen Reader Modal =====
  function openReader(title, bodyHtml, rawCopyText = '') {
    readerTitle.textContent = title || '全文阅读';
    readerContent.innerHTML = bodyHtml;
    readerContent.dataset.copyText = rawCopyText || '';
    $('reader-copy').style.display = rawCopyText ? 'inline-flex' : 'none';
    readerModal.classList.add('open');
  }

  function closeReader() {
    readerModal.classList.remove('open');
  }

  function renderReadableDocHtml(name, content, isMarkdown) {
    const text = String(content || '');
    if (isMarkdown || /\.(?:md|markdown|mdx)$/i.test(name || '')) {
      return '<div class="msg-ai"><div class="msg-ai-body">' + renderMarkdown(text) + '</div></div>';
    }
    const ext = (String(name || '').split('.').pop() || 'text').toLowerCase();
    const isPlain = /^(txt|text|log|csv|tsv)$/i.test(ext);
    return (
      '<pre class="md-code-pre' + (isPlain ? ' prose-block' : '') + '" style="margin:0;border-radius:12px;border:0.5px solid var(--border-subtle);background:var(--surface)"><code>' +
      highlightCode(text, isPlain ? 'text' : ext) +
      '</code></pre>'
    );
  }

  function renderOfficeBarHtml(metaText, data, btnText = '打开 / 下载') {
    const dl = data.downloadUrl || data.inlineUrl || '';
    return (
      '<div class="office-bar"><span class="office-meta">' +
      escapeHtml(metaText) +
      '</span>' +
      (dl
        ? '<button type="button" class="office-dl-btn" data-office-dl="' +
          escapeHtml(dl) +
          '" data-office-name="' +
          escapeHtml(data.name || 'file') +
          '" data-office-size="' +
          (data.size || 0) +
          '">' +
          escapeHtml(btnText) +
          '</button>'
        : '') +
      '</div>'
    );
  }

  function renderOfficeTableHtml(rows, isWord = false) {
    if (!rows || !rows.length) return '<div class="office-empty">空工作表</div>';
    const cellHtml = (c, tag) => {
      const txt = isWord ? c.text || '' : c ?? '';
      const cs = isWord && c.colspan > 1 ? ' colspan="' + c.colspan + '"' : '';
      return '<' + tag + cs + '>' + escapeHtml(String(txt)).replace(/\n/g, '<br>') + '</' + tag + '>';
    };
    const head = '<thead><tr>' + rows[0].map((c) => cellHtml(c, 'th')).join('') + '</tr></thead>';
    const body =
      rows.length > 1
        ? '<tbody>' + rows.slice(1).map((r) => '<tr>' + r.map((c) => cellHtml(c, 'td')).join('') + '</tr>').join('') + '</tbody>'
        : '';
    return '<div class="office-table-wrap"><table class="office-table">' + head + body + '</table></div>';
  }

  function renderArtifactDataHtml(data) {
    const kind = data?.kind || 'text';
    const sizeStr = data?.size ? ' · ' + formatBytes(data.size) : '';
    if (kind === 'docx') {
      const blocks = Array.isArray(data.blocks) ? data.blocks : [];
      const body = blocks.length
        ? blocks
            .map((b) => {
              if (b.type === 'heading') {
                const lv = Math.min(4, Math.max(1, Number(b.level) || 2));
                return '<h' + lv + ' class="office-h">' + escapeHtml(b.text || '') + '</h' + lv + '>';
              }
              if (b.type === 'list') return '<div class="office-li">• ' + escapeHtml(b.text || '').replace(/\n/g, '<br>') + '</div>';
              if (b.type === 'table') return renderOfficeTableHtml(b.rows, true);
              return '<p class="office-p' + (b.bold ? ' bold' : '') + '">' + escapeHtml(b.text || '').replace(/\n/g, '<br>') + '</p>';
            })
            .join('')
        : '<div class="office-empty">未检测到正文文字内容（可能是纯图片文档，请点右上角打开原文件查看）</div>';
      return (
        renderOfficeBarHtml('📘 Word 文档' + sizeStr, data) +
        '<div class="office-docx">' +
        body +
        (data.truncated ? '<div class="office-trunc">文档较长，仅展示前 600 段，完整内容请点上方「打开 / 下载」</div>' : '') +
        '</div>'
      );
    }
    if (kind === 'xlsx') {
      const sheets = Array.isArray(data.sheets) ? data.sheets : [];
      const tabs =
        sheets.length > 1
          ? '<div class="office-sheet-tabs">' +
            sheets
              .map(
                (s, i) =>
                  '<button type="button" class="office-sheet-tab' +
                  (i === 0 ? ' active' : '') +
                  '" data-sheet-idx="' +
                  i +
                  '">' +
                  escapeHtml(s.name || 'Sheet' + (i + 1)) +
                  '</button>',
              )
              .join('') +
            '</div>'
          : '';
      const panes = sheets
        .map(
          (s, i) =>
            '<div class="office-sheet-pane' +
            (i === 0 ? ' active' : '') +
            '" data-sheet-pane="' +
            i +
            '">' +
            renderOfficeTableHtml(s.rows, false) +
            (s.truncated
              ? '<div class="office-trunc">共 ' + s.totalRows + ' 行，当前展示前 ' + s.rows.length + ' 行；完整表格请点上方「打开 / 下载」</div>'
              : '') +
            '</div>',
        )
        .join('');
      return renderOfficeBarHtml('📗 Excel 表格 · ' + sheets.length + ' 个工作表' + sizeStr, data) + tabs + panes;
    }
    if (kind === 'pptx') {
      const slides = Array.isArray(data.slides) ? data.slides : [];
      const cards = slides
        .map((sl) => {
          const paras = (sl.paragraphs || []).map((p) => '<div class="office-li">• ' + escapeHtml(p) + '</div>').join('');
          const tbls = (sl.tables || []).map((t) => renderOfficeTableHtml(t, false)).join('');
          const notes = sl.notes ? '<div class="office-notes">备注：' + escapeHtml(sl.notes).replace(/\n/g, '<br>') + '</div>' : '';
          return (
            '<div class="office-slide-card">' +
            '<div class="office-slide-head"><span class="office-slide-num">P' +
            sl.index +
            '</span><span class="office-slide-title">' +
            escapeHtml(sl.title || '第 ' + sl.index + ' 页') +
            '</span></div>' +
            (paras || tbls ? paras + tbls : '<div class="office-empty">本页以图形/视觉排版为主</div>') +
            notes +
            '</div>'
          );
        })
        .join('');
      return (
        renderOfficeBarHtml('📙 PPT 演示文稿 · ' + (data.totalSlides || slides.length) + ' 页' + sizeStr, data) +
        cards +
        (data.truncated ? '<div class="office-trunc">仅展示前 ' + slides.length + ' 页，完整版请点上方「打开 / 下载」</div>' : '')
      );
    }
    if (kind === 'pdf') {
      const src = data.inlineUrl || data.downloadUrl || '';
      return (
        renderOfficeBarHtml('📕 PDF 文档' + sizeStr, data, 'iOS 快速查看 / 下载') +
        '<div class="office-pdf-tip">提示：如手机端内嵌仅显示首页，点右上角「iOS 快速查看 / 下载」即可原生多页缩放翻阅</div>' +
        (src ? '<iframe class="office-pdf-frame" src="' + escapeHtml(src) + '" title="PDF"></iframe>' : '')
      );
    }
    if (kind === 'legacy-office') {
      const dl = data.downloadUrl || data.inlineUrl || '';
      const msg = data.parseError
        ? '该文档可能已加密或含特殊封装（' + data.parseError + '），暂不支持直接网页拆解。'
        : '该文件为旧版二进制 Office 格式（' + (data.ext || '') + '），点下方按钮直接调用系统原生预览或保存查看。';
      return (
        '<div class="office-legacy-card">' +
        '<div class="office-legacy-title">📂 ' +
        escapeHtml(data.name || 'Office 文档') +
        '</div>' +
        '<div class="office-legacy-desc">' +
        escapeHtml(msg) +
        '</div>' +
        (dl
          ? '<button type="button" class="office-dl-btn primary" data-office-dl="' +
            escapeHtml(dl) +
            '" data-office-name="' +
            escapeHtml(data.name || 'file') +
            '" data-office-size="' +
            (data.size || 0) +
            '">用系统原生预览 / 下载原文件</button>'
          : '') +
        '</div>'
      );
    }
    return renderReadableDocHtml(data?.name || '', data?.content || '', Boolean(data?.isMarkdown));
  }

  async function openArtifactReader(uri) {
    if (!uri) return;
    openReader('正在加载文档…', '<div style="padding:24px;text-align:center;color:var(--label-2)">读取中…</div>');
    try {
      const qs =
        '/m/api/artifact?uri=' +
        encodeURIComponent(uri) +
        (state.activeId ? '&cascadeId=' + encodeURIComponent(state.activeId) : '');
      const data = await apiJson(qs);
      const name = data.name || '文档阅读';
      openReader(name, renderArtifactDataHtml(data), data.plainText || data.content || '');
    } catch (err) {
      readerContent.innerHTML = '<div style="color:var(--red);padding:16px">无法打开文档：' + escapeHtml(err.message) + '</div>';
    }
  }

  async function openProjectFileReader(relPath, fileName) {
    if (!pfRootId || !relPath) return;
    const name = fileName || relPath.split('/').pop() || '文档阅读';
    openReader(name, '<div style="padding:24px;text-align:center;color:var(--label-2)">读取中…</div>');
    try {
      const data = await apiJson(
        '/m/api/artifact?root=' + encodeURIComponent(pfRootId) + '&path=' + encodeURIComponent(relPath),
      );
      openReader(data.name || name, renderArtifactDataHtml(data), data.plainText || data.content || '');
    } catch (err) {
      readerContent.innerHTML = '<div style="color:var(--red);padding:16px">读取失败：' + escapeHtml(err.message) + '</div>';
    }
  }

  let currentLightboxSrc = '';
  let currentLightboxName = 'image.jpg';

  function extractFilenameFromUrl(url, fallback = 'image.jpg') {
    try {
      const u = new URL(url, location.origin);
      const uriParam = u.searchParams.get('uri') || u.searchParams.get('path') || '';
      const raw = uriParam || u.pathname;
      const decoded = decodeURIComponent(raw).replace(/\\/g, '/');
      const base = decoded.split('/').filter(Boolean).pop();
      if (base && /\.[a-z0-9]{2,6}$/i.test(base)) return base;
    } catch {}
    return fallback;
  }

  function openLightbox(src, fileName = '') {
    if (!src) return;
    currentLightboxSrc = src;
    currentLightboxName = fileName || extractFilenameFromUrl(src, 'image.jpg');
    lightboxImg.style.transform = '';
    lightboxImg.src = src;
    imgLightbox.classList.add('open');
  }

  function isIosStandalonePwa() {
    return (
      window.navigator?.standalone === true ||
      (window.matchMedia && window.matchMedia('(display-mode: standalone)').matches && /iPad|iPhone|iPod/i.test(navigator.userAgent))
    );
  }

  async function saveFileSafeForPwa(url, fileName = '', knownSize = 0) {
    if (!url) return;
    const name = fileName || extractFilenameFromUrl(url, 'file');
    const isStandalone = isIosStandalonePwa();

    // Never navigate the standalone iOS PWA WebView directly to a binary file (causes dead-end Preview with no back arrow!)
    if (!knownSize || knownSize <= 30 * 1024 * 1024) {
      try {
        showToast('正在准备文件…', 1500);
        const r = await fetch(url, { credentials: 'same-origin', cache: 'force-cache' });
        if (!r.ok) throw new Error('HTTP ' + r.status);
        const blob = await r.blob();
        const ext = (name.split('.').pop() || '').toLowerCase();
        const fallbackMime = ext === 'png' ? 'image/png' : ext === 'jpg' || ext === 'jpeg' ? 'image/jpeg' : 'application/octet-stream';
        const fileObj = typeof File === 'function' ? new File([blob], name, { type: blob.type || fallbackMime }) : null;
        if (fileObj && navigator.canShare && navigator.canShare({ files: [fileObj] })) {
          try {
            await navigator.share({ files: [fileObj], title: name });
            return;
          } catch (shareErr) {
            if (shareErr?.name === 'AbortError') return;
          }
        }
        if (!isStandalone) {
          const objUrl = URL.createObjectURL(blob);
          const a = document.createElement('a');
          a.href = objUrl;
          a.download = name;
          document.body.appendChild(a);
          a.click();
          a.remove();
          setTimeout(() => { try { URL.revokeObjectURL(objUrl); } catch {} }, 15000);
          showToast('已开始下载：' + name);
          return;
        }
        if (blob.type.startsWith('image/')) {
          showToast('长按上方图片即可选择「存储到“照片”」', 3200);
          return;
        }
      } catch (err) {
        if (!isStandalone) {
          showToast('下载失败：' + (err?.message || '请重试'));
          return;
        }
      }
    }
    // Large file or fallback in iOS Standalone PWA: open in SFSafariViewController overlay (which HAS a native top-left Done button!)
    window.open(url, '_blank', 'noopener');
  }

  // ===== Composer Auto-Resize =====
  function autoResizeComposer() {
    composerInput.style.height = 'auto';
    composerInput.style.height = Math.min(140, Math.max(36, composerInput.scrollHeight)) + 'px';
  }

  // ===== Event Wiring =====
  function bindEvents() {
    // List & Folder scroll compact title
    listScroll.addEventListener(
      'scroll',
      () => { listNav.classList.toggle('scrolled', listScroll.scrollTop > 26); },
      { passive: true },
    );
    folderScroll.addEventListener(
      'scroll',
      () => { folderNav.classList.toggle('scrolled', folderScroll.scrollTop > 26); },
      { passive: true },
    );

    // Home Search & Folder Search
    searchInput.addEventListener('input', () => {
      state.searchQuery = searchInput.value;
      searchClear.classList.toggle('show', state.searchQuery.length > 0);
      renderList();
    });
    searchClear.addEventListener('click', () => {
      searchInput.value = '';
      state.searchQuery = '';
      searchClear.classList.remove('show');
      renderList();
      searchInput.focus();
    });
    folderSearchInput.addEventListener('input', () => {
      state.folderSearchQuery = folderSearchInput.value;
      folderSearchClear.classList.toggle('show', state.folderSearchQuery.length > 0);
      renderFolderView();
    });
    folderSearchClear.addEventListener('click', () => {
      folderSearchInput.value = '';
      state.folderSearchQuery = '';
      folderSearchClear.classList.remove('show');
      renderFolderView();
      folderSearchInput.focus();
    });

    // Folder header buttons (New Chat inside folder defaults to THAT folder's project!)
    $('btn-folder-back').addEventListener('click', () => closeFolder());
    $('btn-folder-files').addEventListener('click', () => openProjectFilesSheet('upload'));
    $('fab-folder-new-chat').addEventListener('click', () => {
      const pid = state.activeFolder && state.activeFolder !== '__all__' ? state.activeFolder : 'outside-of-project';
      openConversation('', { projectId: pid });
    });

    // Shared row click + swipe-left to reveal Pin/Delete on BOTH Home & Folder containers
    const bindConvoListInteractions = (containerEl, rerenderFn) => {
      let rowSwipeStartX = 0;
      let rowSwipeStartY = 0;
      let rowSwipeId = '';
      containerEl.addEventListener(
        'touchstart',
        (e) => {
          const row = e.target.closest('[data-open-id]');
          if (!row || e.touches.length !== 1) return;
          rowSwipeStartX = e.touches[0].clientX;
          rowSwipeStartY = e.touches[0].clientY;
          rowSwipeId = row.dataset.openId;
        },
        { passive: true },
      );
      containerEl.addEventListener(
        'touchend',
        (e) => {
          if (!rowSwipeId || !e.changedTouches.length) return;
          const dx = e.changedTouches[0].clientX - rowSwipeStartX;
          const dy = Math.abs(e.changedTouches[0].clientY - rowSwipeStartY);
          if (dy < 30 && dx < -48) {
            state.swipedRowId = rowSwipeId;
            rerenderFn();
          } else if (dy < 30 && dx > 36 && state.swipedRowId === rowSwipeId) {
            state.swipedRowId = '';
            rerenderFn();
          }
          rowSwipeId = '';
        },
        { passive: true },
      );

      containerEl.addEventListener('click', async (e) => {
        const pinBtn = e.target.closest('[data-row-pin]');
        if (pinBtn) {
          const id = pinBtn.dataset.rowPin;
          const sum = state.summaries.get(id);
          const nextPinned = !sum?.pinned;
          state.swipedRowId = '';
          try {
            await apiJson('/m/api/annotate', {
              method: 'POST',
              headers: { 'content-type': 'application/json' },
              body: JSON.stringify({ cascadeId: id, annotations: { pinned: nextPinned } }),
            });
            if (sum) sum.pinned = nextPinned;
            renderList();
            showToast(nextPinned ? '已置顶' : '已取消置顶');
          } catch (err) {
            rerenderFn();
            showToast('操作失败：' + err.message);
          }
          return;
        }

        const archBtn = e.target.closest('[data-row-archive]');
        if (archBtn) {
          const id = archBtn.dataset.rowArchive;
          const sum = state.summaries.get(id);
          const nextArchived = !sum?.archived;
          state.swipedRowId = '';
          try {
            await apiJson('/m/api/annotate', {
              method: 'POST',
              headers: { 'content-type': 'application/json' },
              body: JSON.stringify({ cascadeId: id, annotations: { archived: nextArchived } }),
            });
            if (sum) sum.archived = nextArchived;
            if (nextArchived) {
              clearUnreadState(id);
              clearConvoDraft(id);
            }
            renderList();
            showToast(nextArchived ? '已归档，可在侧边栏「已归档对话」查看' : '已恢复到对话列表');
          } catch (err) {
            rerenderFn();
            showToast((nextArchived ? '归档' : '恢复') + '失败：' + err.message);
          }
          return;
        }

        const delBtn = e.target.closest('[data-row-del]');
        if (delBtn) {
          const id = delBtn.dataset.rowDel;
          state.swipedRowId = '';
          if (!confirm('确定要删除这条对话吗？删除后无法恢复。')) {
            rerenderFn();
            return;
          }
          try {
            await apiJson('/m/api/delete', {
              method: 'POST',
              headers: { 'content-type': 'application/json' },
              body: JSON.stringify({ cascadeId: id }),
            });
            state.summaries.delete(id);
            clearUnreadState(id);
            clearConvoDraft(id);
            renderList();
            showToast('已删除');
          } catch (err) {
            showToast('删除失败：' + err.message);
          }
          return;
        }

        const toggleAuto = e.target.closest('[data-toggle-auto]');
        if (toggleAuto) {
          state.showAutoProjects = !state.showAutoProjects;
          renderList();
          return;
        }

        const folderBtn = e.target.closest('[data-open-folder]');
        if (folderBtn) {
          openFolder(folderBtn.dataset.openFolder);
          return;
        }

        const newDraftBtn = e.target.closest('[data-open-new-draft]');
        if (newDraftBtn) {
          openConversation('', { projectId: state.boot.scopeProject?.id || 'outside-of-project' });
          return;
        }

        const openBtn = e.target.closest('[data-open-id]');
        if (openBtn) {
          if (state.swipedRowId) {
            state.swipedRowId = '';
            rerenderFn();
            return;
          }
          openConversation(openBtn.dataset.openId);
        }
      });

      // Right-click context menu for external mouse / trackpad on iPadOS & Desktop
      containerEl.addEventListener('contextmenu', (e) => {
        const openBtn = e.target.closest('[data-open-id]');
        if (!openBtn) return;
        e.preventDefault();
        const id = openBtn.dataset.openId;
        const sum = state.summaries.get(id);
        if (!sum) return;
        const sid = escapeHtml(id);
        openSheet(
          sum.title || '对话操作',
          '<button type="button" class="sheet-item" data-ctx-pin="' + sid + '"><span>' + (sum.pinned ? '取消置顶' : '置顶对话') + '</span></button>' +
            '<button type="button" class="sheet-item" data-ctx-archive="' + sid + '"><span>' + (sum.archived ? '取消归档（恢复）' : '归档此对话') + '</span></button>' +
            '<button type="button" class="sheet-item" data-ctx-rename="' + sid + '"><span>重命名对话</span></button>' +
            '<div class="sheet-sep"></div>' +
            '<button type="button" class="sheet-item danger" data-ctx-del="' + sid + '"><span>删除此对话</span></button>',
        );
      });
    };

    bindConvoListInteractions(listContainer, renderList);
    bindConvoListInteractions(folderContainer, renderFolderView);

    // Top-level, Side Drawer & Live Voice buttons (Home New Chat defaults to outside-of-project!)
    $('btn-list-menu').addEventListener('click', openSideDrawer);
    $('btn-list-quota')?.addEventListener('click', openQuotaDetailSheet);
    homeQuotaCard?.addEventListener('click', () => openQuotaDetailSheet());
    $('btn-list-files').addEventListener('click', () => openProjectFilesSheet('upload'));
    $('fab-new-chat').addEventListener('click', () => openConversation('', { projectId: 'outside-of-project' }));

    drawerClose?.addEventListener('click', closeSideDrawer);
    drawerBackdrop?.addEventListener('click', (e) => {
      if (e.target === drawerBackdrop) closeSideDrawer();
    });
    drawerBody?.addEventListener('click', (e) => {
      const fBtn = e.target.closest('[data-drawer-folder]');
      if (fBtn) {
        closeSideDrawer();
        openFolder(fBtn.dataset.drawerFolder);
        return;
      }
      const actBtn = e.target.closest('[data-drawer-act]');
      if (!actBtn) return;
      const act = actBtn.dataset.drawerAct;
      closeSideDrawer();
      if (act === 'new-indep-chat') {
        openConversation('', { projectId: 'outside-of-project' });
      } else if (act === 'open-models') {
        openModelAndProjectSheet();
      } else if (act === 'open-quota') {
        openQuotaDetailSheet();
      } else if (act === 'open-files') {
        openProjectFilesSheet('browse');
      } else if (act === 'refresh-all') {
        loadBoot(true);
        refreshQuota(true, false);
        connectSummariesSse();
      }
    });
    $('btn-back').addEventListener('click', () => closeConversation({ pushHistory: true }));
    $('btn-split-toggle')?.addEventListener('click', () => toggleSidebarCollapsed());
    $('btn-chat-sub').addEventListener('click', openModelAndProjectSheet);
    $('btn-chat-menu').addEventListener('click', openChatMenuSheet);
    btnPlus.addEventListener('click', openPlusActionSheet);
    btnMic.addEventListener('click', startVoiceRecording);
    btnLiveVoice.addEventListener('click', startLiveVoiceCall);
    btnLvMute.addEventListener('click', toggleLiveVoiceMute);
    btnLvEnd.addEventListener('click', () => stopLiveVoiceCall('实时语音已结束'));
    btnRecCancel.addEventListener('click', () => stopVoiceRecording(true));
    btnRecDone.addEventListener('click', () => stopVoiceRecording(false));
    btnSend.addEventListener('click', handleSendOrStop);
    btnLoadOlder.addEventListener('click', loadOlderMessages);

    // Slash Command & @ Mention Picker click
    slashBar.addEventListener('click', (e) => {
      const mBtn = e.target.closest('[data-mention-idx]');
      if (mBtn) {
        const item = activeMentionCandidates[Number(mBtn.dataset.mentionIdx)];
        if (!item) return;
        const val = composerInput.value || '';
        const tok = activePickerToken || detectComposerTrigger();
        if (tok && tok.mode === 'mention' && tok.end >= tok.start) {
          const before = val.slice(0, tok.start);
          const after = val.slice(tok.end);
          composerInput.value = before + after;
          const nextPos = before.length;
          try { composerInput.setSelectionRange(nextPos, nextPos); } catch {}
        }
        const dup = state.pendingMentions.some(
          (x) => x.kind === item.kind && (item.kind === 'conversation' ? x.id === item.id : x.uri === item.uri),
        );
        if (!dup && state.pendingMentions.length < 12) {
          state.pendingMentions.push(item);
        }
        activePickerToken = null;
        slashBar.classList.remove('show', 'mention-mode');
        saveCurrentDraft();
        autoResizeComposer();
        renderComposerPreviews();
        composerInput.focus();
        return;
      }

      const chip = e.target.closest('[data-slash-cmd]');
      if (!chip) return;
      const cmd = chip.dataset.slashCmd;
      const val = composerInput.value || '';
      const tok = activePickerToken || detectComposerTrigger();
      if (tok && tok.mode === 'slash' && tok.end >= tok.start) {
        const before = val.slice(0, tok.start);
        const after = val.slice(tok.end);
        const insert = cmd + (after.startsWith(' ') ? '' : ' ');
        composerInput.value = before + insert + after;
        const nextPos = before.length + insert.length;
        try { composerInput.setSelectionRange(nextPos, nextPos); } catch {}
      } else {
        const cur = val.trim();
        composerInput.value = cur ? cmd + ' ' + cur : cmd + ' ';
      }
      activePickerToken = null;
      saveCurrentDraft();
      autoResizeComposer();
      renderSlashBar(false);
      updateSendButton();
      composerInput.focus();
    });

    // Pending / Queued messages actions (Send Now / Edit / Remove)
    queueDock.addEventListener('click', async (e) => {
      if (!state.activeId) return;
      const qList = state.queuedByConvo.get(state.activeId);
      if (!qList || qList.length === 0) return;

      const nowBtn = e.target.closest('[data-q-now]');
      if (nowBtn) {
        const idx = qList.findIndex((x) => x.id === nowBtn.dataset.qNow);
        if (idx < 0) return;
        const [item] = qList.splice(idx, 1);
        if (qList.length === 0) state.queuedByConvo.delete(state.activeId);
        renderQueueDock();
        await dispatchMessagePayload({
          text: item.text,
          images: item.images,
          audios: item.audios,
          mentions: item.mentions || [],
          targetId: state.activeId,
        });
        return;
      }

      const editBtn = e.target.closest('[data-q-edit]');
      if (editBtn) {
        const idx = qList.findIndex((x) => x.id === editBtn.dataset.qEdit);
        if (idx < 0) return;
        const [item] = qList.splice(idx, 1);
        if (qList.length === 0) state.queuedByConvo.delete(state.activeId);
        renderQueueDock();
        composerInput.value = composerInput.value ? item.text + '\n' + composerInput.value : item.text;
        state.pendingImages.push(...item.images);
        state.pendingAudios.push(...item.audios);
        if (Array.isArray(item.mentions)) state.pendingMentions.push(...item.mentions);
        saveCurrentDraft();
        autoResizeComposer();
        renderComposerPreviews();
        composerInput.focus();
        return;
      }

      const delBtn = e.target.closest('[data-q-del]');
      if (delBtn) {
        const idx = qList.findIndex((x) => x.id === delBtn.dataset.qDel);
        if (idx < 0) return;
        qList.splice(idx, 1);
        if (qList.length === 0) state.queuedByConvo.delete(state.activeId);
        renderQueueDock();
      }
    });

    // Composer input (CJK-IME-safe Enter to Send in iPad external keyboard / Split mode; Shift+Enter for newline)
    let isComposing = false;
    let lastCompEndAt = 0;
    composerInput.addEventListener('compositionstart', () => { isComposing = true; });
    composerInput.addEventListener('compositionend', () => {
      isComposing = false;
      lastCompEndAt = Date.now();
      renderSlashBar(false);
    });
    composerInput.addEventListener('input', () => {
      saveCurrentDraft();
      autoResizeComposer();
      renderSlashBar(false);
      updateSendButton();
    });
    composerInput.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) {
        e.preventDefault();
        handleSendOrStop();
        return;
      }
      if (
        isSplitMode() &&
        e.key === 'Enter' &&
        !e.shiftKey &&
        !e.altKey &&
        !e.metaKey &&
        !e.ctrlKey &&
        !e.isComposing &&
        e.keyCode !== 229 &&
        !isComposing &&
        Date.now() - lastCompEndAt > 80
      ) {
        e.preventDefault();
        handleSendOrStop();
      }
    });

    // Global External Keyboard Shortcuts for iPad Magic Keyboard & Desktop (⌘K, ⌘N, ⌘\, Esc)
    document.addEventListener('keydown', (e) => {
      const mod = e.metaKey || e.ctrlKey;
      if (e.key === 'Escape') {
        if (imgLightbox.classList.contains('open')) {
          closeLightbox();
          return;
        }
        if (readerModal.classList.contains('open')) {
          closeReader();
          return;
        }
        if (sheetBackdrop.classList.contains('open')) {
          closeSheet();
          return;
        }
        if (drawerBackdrop?.classList.contains('open')) {
          closeSideDrawer();
          return;
        }
        if (slashBar.classList.contains('show')) {
          slashBar.classList.remove('show');
          return;
        }
        return;
      }
      if (!mod) return;
      const k = String(e.key || '').toLowerCase();
      if (k === 'k') {
        e.preventDefault();
        if (isSplitMode() && sidebarCollapsed) toggleSidebarCollapsed(false);
        const inp = state.activeFolder ? folderSearchInput : searchInput;
        if (inp) {
          inp.focus();
          inp.select?.();
        }
      } else if (k === 'n') {
        e.preventDefault();
        const pid = state.boot.scopeProject?.id
          ? state.boot.scopeProject.id
          : state.activeFolder && state.activeFolder !== '__all__' && state.activeFolder !== '__archived__'
            ? state.activeFolder
            : 'outside-of-project';
        openConversation('', { projectId: pid });
      } else if (k === '\\' && isSplitMode()) {
        e.preventDefault();
        toggleSidebarCollapsed();
      }
    });
    composerPreviews.addEventListener('click', (e) => {
      const rmMention = e.target.closest('[data-rm-mention]');
      if (rmMention) {
        state.pendingMentions.splice(Number(rmMention.dataset.rmMention), 1);
        saveCurrentDraft();
        renderComposerPreviews();
        return;
      }
      const rmImg = e.target.closest('[data-rm-img]');
      if (rmImg) {
        state.pendingImages.splice(Number(rmImg.dataset.rmImg), 1);
        saveCurrentDraft();
        renderComposerPreviews();
        return;
      }
      const rmAud = e.target.closest('[data-rm-aud]');
      if (rmAud) {
        state.pendingAudios.splice(Number(rmAud.dataset.rmAud), 1);
        saveCurrentDraft();
        renderComposerPreviews();
      }
    });

    // Smart non-fighting scroll tracking
    let touchY = 0;
    chatScroll.addEventListener(
      'touchstart',
      (e) => {
        userTouchingChat = true;
        if (e.touches.length === 1) touchY = e.touches[0].clientY;
      },
      { passive: true },
    );
    chatScroll.addEventListener(
      'touchmove',
      (e) => {
        if (e.touches.length === 1 && e.touches[0].clientY - touchY > 10) {
          state.pinnedToBottom = false;
        }
      },
      { passive: true },
    );
    const clearTouch = () => { userTouchingChat = false; };
    chatScroll.addEventListener('touchend', clearTouch, { passive: true });
    chatScroll.addEventListener('touchcancel', clearTouch, { passive: true });
    chatScroll.addEventListener(
      'scroll',
      () => {
        const curTop = chatScroll.scrollTop;
        const dist = chatScroll.scrollHeight - curTop - chatScroll.clientHeight;
        if (Date.now() < programmaticScrollUntil) {
          lastChatScrollTop = curTop;
          btnJumpBottom.classList.toggle('visible', dist > 180);
          return;
        }
        if (dist < 72) {
          state.pinnedToBottom = true;
        } else if (userTouchingChat || curTop < lastChatScrollTop - 4) {
          state.pinnedToBottom = false;
        }
        lastChatScrollTop = curTop;
        btnJumpBottom.classList.toggle('visible', dist > 180);
      },
      { passive: true },
    );
    // Keep pinned to bottom when chat images finish decoding/loading
    chatMessagesEl.addEventListener(
      'load',
      (e) => {
        if (e.target && e.target.tagName === 'IMG' && state.view === 'chat' && state.pinnedToBottom && !userTouchingChat) {
          scrollToBottomNow();
        }
      },
      true,
    );
    btnJumpBottom.addEventListener('click', () => {
      state.pinnedToBottom = true;
      programmaticScrollUntil = Date.now() + 450;
      chatScroll.scrollTo({ top: chatScroll.scrollHeight, behavior: 'smooth' });
    });

    // Delegated clicks inside chat messages & reader modal
    const handleRichClicks = async (e) => {
      const toggleBtn = e.target.closest('[data-toggle-capsule]');
      if (toggleBtn) {
        const key = toggleBtn.dataset.toggleCapsule;
        const cap = toggleBtn.closest('.tool-capsule');
        if (state.expandedCapsules.has(key)) {
          state.expandedCapsules.delete(key);
          cap?.classList.remove('open');
        } else {
          state.expandedCapsules.add(key);
          cap?.classList.add('open');
        }
        return;
      }

      const wrapBtn = e.target.closest('[data-toggle-wrap]');
      if (wrapBtn) {
        const pre = wrapBtn.closest('.md-code-wrap')?.querySelector('.md-code-pre');
        if (pre) {
          const isNowrap = pre.classList.toggle('nowrap');
          wrapBtn.textContent = isNowrap ? '自动换行' : '不换行';
        }
        return;
      }

      const copyBtn = e.target.closest('[data-copy-code]');
      if (copyBtn) {
        const txt = decodeURIComponent(copyBtn.dataset.copyCode || '');
        const ok = await copyText(txt);
        const orig = copyBtn.textContent;
        copyBtn.textContent = ok ? '✓ 已复制' : '复制失败';
        setTimeout(() => { copyBtn.textContent = orig; }, 1400);
        return;
      }

      const expCode = e.target.closest('[data-expand-code]');
      if (expCode) {
        const raw = decodeURIComponent(expCode.dataset.expandCode || '');
        const lang = expCode.dataset.expandLang || 'text';
        openReader('代码 · ' + lang, '<pre class="md-code-pre" style="border-radius:12px;background:var(--code-bg)"><code>' + highlightCode(raw, lang) + '</code></pre>', raw);
        return;
      }

      const expHtml = e.target.closest('[data-expand-html]');
      if (expHtml) {
        openReader(expHtml.dataset.expandTitle || '预览', '<div class="md-table-scroll">' + decodeURIComponent(expHtml.dataset.expandHtml || '') + '</div>');
        return;
      }

      const expMd = e.target.closest('[data-expand-md]');
      if (expMd) {
        const raw = decodeURIComponent(expMd.dataset.expandMd || '');
        openReader('全文精读', '<div class="msg-ai"><div class="msg-ai-body">' + renderMarkdown(raw) + '</div></div>', raw);
        return;
      }

      const previewImg = e.target.closest('[data-preview-img]');
      if (previewImg) {
        e.preventDefault();
        const src = previewImg.dataset.previewImg;
        if (src) openLightbox(src, previewImg.dataset.previewName || '');
        return;
      }

      const previewLocal = e.target.closest('[data-preview-local]');
      if (previewLocal) {
        e.preventDefault();
        const uri = previewLocal.dataset.previewLocal;
        if (uri) {
          const src =
            '/m/api/media?uri=' +
            encodeURIComponent(uri) +
            (state.activeId ? '&cascadeId=' + encodeURIComponent(state.activeId) : '');
          openLightbox(src, previewLocal.dataset.previewName || '');
        }
        return;
      }

      const artBtn = e.target.closest('[data-artifact-uri]');
      if (artBtn) {
        e.preventDefault();
        openArtifactReader(artBtn.dataset.artifactUri);
        return;
      }

      if (e.target.closest('[data-welcome-open-models]')) {
        openModelAndProjectSheet();
        return;
      }

      const wChip = e.target.closest('[data-welcome-prompt]');
      if (wChip) {
        composerInput.value = wChip.dataset.welcomePrompt || '';
        saveCurrentDraft();
        autoResizeComposer();
        renderSlashBar(false);
        updateSendButton();
        composerInput.focus();
      }
    };
    chatMessagesEl.addEventListener('click', handleRichClicks);
    readerContent.addEventListener('click', handleRichClicks);

    // Interaction dock write-in input + clicks (ask_question & permission)
    interactionDock.addEventListener('input', (e) => {
      const inp = e.target.closest('[data-aq-writein]');
      if (!inp) return;
      const stepIdx = Number(inp.dataset.aqWritein);
      const qi = Number(inp.dataset.aqWq);
      let draft = state.interactionDrafts.get(stepIdx);
      if (!draft) {
        draft = { selections: {}, writeIns: {} };
        state.interactionDrafts.set(stepIdx, draft);
      }
      draft.writeIns[qi] = inp.value;
    });
    interactionDock.addEventListener('click', (e) => {
      const optBtn = e.target.closest('[data-aq-opt]');
      if (optBtn) {
        const stepIdx = Number(optBtn.dataset.aqStep);
        const qi = Number(optBtn.dataset.aqQ);
        const optId = optBtn.dataset.aqOpt;
        const multi = optBtn.dataset.aqMulti === '1';
        let draft = state.interactionDrafts.get(stepIdx);
        if (!draft) {
          draft = { selections: {}, writeIns: {} };
          state.interactionDrafts.set(stepIdx, draft);
        }
        if (!draft.selections[qi]) draft.selections[qi] = new Set();
        const set = draft.selections[qi];
        if (multi) {
          if (set.has(optId)) set.delete(optId);
          else set.add(optId);
        } else {
          set.clear();
          set.add(optId);
        }
        renderInteractionDock();
        return;
      }

      const subBtn = e.target.closest('[data-aq-submit]');
      if (subBtn) {
        submitAskQuestion(Number(subBtn.dataset.aqSubmit), false);
        return;
      }
      const canBtn = e.target.closest('[data-aq-cancel]');
      if (canBtn) {
        submitAskQuestion(Number(canBtn.dataset.aqCancel), true);
        return;
      }
      const permBtn = e.target.closest('[data-perm-act]');
      if (permBtn) {
        submitPermission(Number(permBtn.dataset.permStep), permBtn.dataset.permAct === 'allow');
      }
    });

    // Bottom sheet backdrop & actions
    sheetBackdrop.addEventListener('click', (e) => {
      if (e.target === sheetBackdrop) closeSheet();
    });
    $('sheet-close').addEventListener('click', closeSheet);

    // Drag-down-to-dismiss on sheet grabber
    let shY = 0;
    let shDy = 0;
    const grabber = sheetPanel.querySelector('.sheet-grabber');
    grabber.addEventListener('touchstart', (e) => {
      if (e.touches.length !== 1) return;
      shY = e.touches[0].clientY;
      shDy = 0;
      sheetPanel.style.transition = 'none';
    }, { passive: true });
    grabber.addEventListener('touchmove', (e) => {
      if (!shY || e.touches.length !== 1) return;
      shDy = Math.max(0, e.touches[0].clientY - shY);
      sheetPanel.style.transform = 'translate3d(0,' + shDy + 'px,0)';
    }, { passive: true });
    const shEnd = () => {
      if (!shY) return;
      shY = 0;
      sheetPanel.style.transition = '';
      sheetPanel.style.transform = '';
      if (shDy > 72) closeSheet();
      shDy = 0;
    };
    grabber.addEventListener('touchend', shEnd, { passive: true });
    grabber.addEventListener('touchcancel', shEnd, { passive: true });

    sheetBody.addEventListener('click', async (e) => {
      const mBtn = e.target.closest('[data-pick-model]');
      if (mBtn) {
        state.selectedModel = mBtn.dataset.pickModel;
        try { localStorage.setItem('agy_m_model', state.selectedModel); } catch {}
        renderChatHeader();
        if (!state.activeId) renderChat();
        closeSheet();
        showToast('已切换模型：' + getActiveModelLabel());
        return;
      }

      const npBtn = e.target.closest('[data-pick-new-proj]');
      if (npBtn) {
        state.selectedNewChatProject = npBtn.dataset.pickNewProj;
        try { localStorage.setItem('agy_m_new_proj', state.selectedNewChatProject); } catch {}
        renderChatHeader();
        if (!state.activeId) renderChat();
        closeSheet();
        return;
      }

      const pfTabBtn = e.target.closest('[data-pf-tab]');
      if (pfTabBtn) {
        pfTab = pfTabBtn.dataset.pfTab;
        renderProjectFilesSheet();
        return;
      }
      if (e.target.closest('[data-pf-up]')) {
        const parts = pfRelPath.split('/').filter(Boolean);
        parts.pop();
        pfRelPath = parts.join('/');
        loadProjectFilesList();
        return;
      }
      const pfDir = e.target.closest('[data-pf-dir]');
      if (pfDir) {
        pfRelPath = pfDir.dataset.pfDir;
        loadProjectFilesList();
        return;
      }
      if (e.target.closest('[data-pf-fill-all]')) {
        const prompt = buildUploadedFilesPrompt(pfUploadedBatch);
        if (prompt && state.view === 'chat') {
          composerInput.value = composerInput.value ? composerInput.value + '\n' + prompt : prompt;
          saveCurrentDraft();
          autoResizeComposer();
          updateSendButton();
          closeSheet();
          showToast('已一键填入对话框');
        }
        return;
      }
      if (e.target.closest('[data-pf-copy-all]')) {
        const prompt = buildUploadedFilesPrompt(pfUploadedBatch);
        if (prompt) {
          await copyText(prompt);
          showToast('路径指令已复制');
        }
        return;
      }
      const pfReadBtn = e.target.closest('[data-pf-read]');
      if (pfReadBtn) {
        openProjectFileReader(pfReadBtn.dataset.pfRead, pfReadBtn.dataset.pfReadName);
        return;
      }
      const pfPrevImg = e.target.closest('[data-pf-preview-img]');
      if (pfPrevImg) {
        openLightbox(pfPrevImg.dataset.pfPreviewImg, pfPrevImg.dataset.pfPreviewName || '');
        return;
      }
      const pfDlBtn = e.target.closest('[data-pf-dl]');
      if (pfDlBtn) {
        saveFileSafeForPwa(pfDlBtn.dataset.pfDl, pfDlBtn.dataset.pfDlName || '', Number(pfDlBtn.dataset.pfDlSize || 0));
        return;
      }
      const pfCopyOne = e.target.closest('[data-pf-copy-path]');
      if (pfCopyOne) {
        await copyText(pfCopyOne.dataset.pfCopyPath || '');
        showToast('文件路径已复制');
        return;
      }
      const pfIns = e.target.closest('[data-pf-insert]');
      if (pfIns) {
        const rel = pfIns.dataset.pfInsert;
        const snippet = '请查看项目文件：' + rel;
        if (state.view === 'chat') {
          composerInput.value = composerInput.value ? composerInput.value + '\n' + snippet : snippet;
          saveCurrentDraft();
          autoResizeComposer();
          updateSendButton();
          closeSheet();
          showToast('已填入对话框');
        } else {
          await copyText(rel);
          showToast('路径已复制');
        }
        return;
      }

      const ctxPin = e.target.closest('[data-ctx-pin]');
      if (ctxPin) {
        const id = ctxPin.dataset.ctxPin;
        const sum = state.summaries.get(id);
        const nextPinned = !sum?.pinned;
        closeSheet();
        try {
          await apiJson('/m/api/annotate', {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ cascadeId: id, annotations: { pinned: nextPinned } }),
          });
          if (sum) sum.pinned = nextPinned;
          renderList();
          showToast(nextPinned ? '已置顶' : '已取消置顶');
        } catch (err) {
          showToast('操作失败：' + err.message);
        }
        return;
      }
      const ctxArch = e.target.closest('[data-ctx-archive]');
      if (ctxArch) {
        const id = ctxArch.dataset.ctxArchive;
        const sum = state.summaries.get(id);
        const nextArchived = !sum?.archived;
        closeSheet();
        try {
          await apiJson('/m/api/annotate', {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ cascadeId: id, annotations: { archived: nextArchived } }),
          });
          if (sum) sum.archived = nextArchived;
          if (nextArchived) clearUnreadState(id);
          renderList();
          showToast(nextArchived ? '已归档，可在侧边栏「已归档对话」查看' : '已恢复到对话列表');
        } catch (err) {
          showToast('操作失败：' + err.message);
        }
        return;
      }
      const ctxRen = e.target.closest('[data-ctx-rename]');
      if (ctxRen) {
        const id = ctxRen.dataset.ctxRename;
        const sum = state.summaries.get(id);
        const nextTitle = prompt('输入新的对话标题：', sum?.title || '');
        closeSheet();
        if (nextTitle && nextTitle.trim()) {
          try {
            await apiJson('/m/api/annotate', {
              method: 'POST',
              headers: { 'content-type': 'application/json' },
              body: JSON.stringify({ cascadeId: id, annotations: { title: nextTitle.trim() } }),
            });
            if (sum) sum.title = nextTitle.trim();
            renderList();
            if (state.activeId === id) renderChatHeader();
            showToast('标题已更新');
          } catch (err) {
            showToast('重命名失败：' + err.message);
          }
        }
        return;
      }
      const ctxDel = e.target.closest('[data-ctx-del]');
      if (ctxDel) {
        const id = ctxDel.dataset.ctxDel;
        closeSheet();
        if (!confirm('确定要删除这条对话吗？删除后无法恢复。')) return;
        try {
          await apiJson('/m/api/delete', {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ cascadeId: id }),
          });
          state.summaries.delete(id);
          clearUnreadState(id);
          clearConvoDraft(id);
          if (state.activeId === id) {
            resetActiveConvo('');
            restoreCurrentDraft('');
            renderChatHeader();
            renderChat();
          }
          renderList();
          showToast('已删除');
        } catch (err) {
          showToast('删除失败：' + err.message);
        }
        return;
      }

      const fileLbl = e.target.closest('[data-file-label]');
      if (fileLbl) {
        const lblTarget = fileLbl.dataset.fileLabel;
        if (lblTarget === 'chat-photo-input' || lblTarget === 'chat-camera-input') {
          pendingPickerDraftKey = draftKeyFor(state.activeId);
        }
        const targetInp = $(lblTarget);
        if (targetInp) targetInp.value = '';
        // Delay closing sheet slightly so iOS WebKit completes native <label for="..."> picker activation
        setTimeout(closeSheet, 160);
        return;
      }

      const actBtn = e.target.closest('[data-act]');
      if (!actBtn) return;
      const act = actBtn.dataset.act;
      if (act === 'start-live-voice') {
        closeSheet();
        startLiveVoiceCall();
      } else if (act === 'show-mention') {
        closeSheet();
        renderSlashBar('mention');
        composerInput.focus();
      } else if (act === 'show-slash') {
        closeSheet();
        renderSlashBar('slash');
        composerInput.focus();
      } else if (act === 'pick-photo') {
        closeSheet();
        pickChatImages(false);
      } else if (act === 'pick-camera') {
        closeSheet();
        pickChatImages(true);
      } else if (act === 'files-upload') {
        openProjectFilesSheet('upload');
      } else if (act === 'files-browse') {
        openProjectFilesSheet('browse');
      } else if (act === 'open-models') {
        openModelAndProjectSheet();
      } else if (act === 'open-quota-detail') {
        openQuotaDetailSheet();
      } else if (act === 'refresh-quota') {
        refreshQuota(true, false);
      } else if (act === 'refresh-all') {
        closeSheet();
        loadBoot(true);
        connectSummariesSse();
        showToast('正在刷新…');
      } else if (act === 'toggle-pin' && state.activeId) {
        const sum = state.summaries.get(state.activeId);
        closeSheet();
        try {
          await apiJson('/m/api/annotate', {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ cascadeId: state.activeId, annotations: { pinned: !sum?.pinned } }),
          });
          showToast(sum?.pinned ? '已取消置顶' : '已置顶');
        } catch (err) {
          showToast('操作失败：' + err.message);
        }
      } else if (act === 'archive-convo' && state.activeId) {
        const id = state.activeId;
        const sum = state.summaries.get(id);
        const nextArchived = !sum?.archived;
        closeSheet();
        try {
          await apiJson('/m/api/annotate', {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ cascadeId: id, annotations: { archived: nextArchived } }),
          });
          if (sum) sum.archived = nextArchived;
          renderList();
          if (nextArchived) {
            closeConversation({ pushHistory: true });
            showToast('已归档，可在侧边栏「已归档对话」查看');
          } else {
            showToast('已恢复到对话列表');
          }
        } catch (err) {
          showToast((nextArchived ? '归档' : '恢复') + '失败：' + err.message);
        }
      } else if (act === 'rename-convo' && state.activeId) {
        const curTitle = state.summaries.get(state.activeId)?.title || '';
        const nextTitle = prompt('输入新的对话标题：', curTitle);
        closeSheet();
        if (nextTitle && nextTitle.trim()) {
          try {
            await apiJson('/m/api/annotate', {
              method: 'POST',
              headers: { 'content-type': 'application/json' },
              body: JSON.stringify({ cascadeId: state.activeId, annotations: { title: nextTitle.trim() } }),
            });
            showToast('标题已更新');
          } catch (err) {
            showToast('重命名失败：' + err.message);
          }
        }
      } else if (act === 'delete-convo' && state.activeId) {
        const id = state.activeId;
        closeSheet();
        if (!confirm('确定要删除这条对话吗？')) return;
        try {
          await apiJson('/m/api/delete', {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ cascadeId: id }),
          });
          state.summaries.delete(id);
          renderList();
          closeConversation({ pushHistory: true });
          showToast('已删除');
        } catch (err) {
          showToast('删除失败：' + err.message);
        }
      }
    });

    // Reader modal & Image Lightbox controls
    $('reader-close').addEventListener('click', closeReader);
    $('reader-copy').addEventListener('click', async () => {
      const ok = await copyText(readerContent.dataset.copyText || '');
      showToast(ok ? '已复制全文' : '复制失败');
    });
    readerContent.addEventListener('click', (e) => {
      const tab = e.target.closest('[data-sheet-idx]');
      if (tab) {
        const idx = tab.dataset.sheetIdx;
        readerContent.querySelectorAll('.office-sheet-tab').forEach((el) => el.classList.toggle('active', el.dataset.sheetIdx === idx));
        readerContent.querySelectorAll('.office-sheet-pane').forEach((el) => el.classList.toggle('active', el.dataset.sheetPane === idx));
        return;
      }
      const dlBtn = e.target.closest('[data-office-dl]');
      if (dlBtn) {
        saveFileSafeForPwa(dlBtn.dataset.officeDl, dlBtn.dataset.officeName || '', Number(dlBtn.dataset.officeSize || 0));
      }
    });
    const closeLightbox = () => {
      imgLightbox.classList.remove('open');
      lightboxImg.style.transform = '';
    };
    $('lightbox-close').addEventListener('click', closeLightbox);
    lightboxDl?.addEventListener('click', (e) => {
      e.preventDefault();
      if (currentLightboxSrc) saveFileSafeForPwa(currentLightboxSrc, currentLightboxName);
    });
    lightboxStage.addEventListener('click', (e) => {
      if (e.target === lightboxStage) closeLightbox();
    });
    let lbStartY = 0;
    let lbDy = 0;
    lightboxStage.addEventListener(
      'touchstart',
      (e) => {
        if (e.touches.length === 1) {
          lbStartY = e.touches[0].clientY;
          lbDy = 0;
        }
      },
      { passive: true },
    );
    lightboxStage.addEventListener(
      'touchmove',
      (e) => {
        if (e.touches.length === 1) {
          lbDy = e.touches[0].clientY - lbStartY;
          if (lbDy > 0) lightboxImg.style.transform = 'translate3d(0,' + lbDy + 'px,0)';
        }
      },
      { passive: true },
    );
    lightboxStage.addEventListener(
      'touchend',
      () => {
        if (lbDy > 72) closeLightbox();
        else lightboxImg.style.transform = '';
        lbDy = 0;
      },
      { passive: true },
    );

    // Browser Back/Forward
    window.addEventListener('popstate', () => {
      const m = /^\/m\/c\/([^/?#]+)/.exec(location.pathname);
      if (m && UUID_RE.test(m[1])) {
        openConversation(m[1], { pushHistory: false });
      } else if (state.view === 'chat') {
        closeConversation({ pushHistory: false });
      }
    });

    // Resilient background/foreground & network recovery (NEVER blanks content!)
    let hiddenAt = 0;
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'hidden') {
        hiddenAt = Date.now();
        return;
      }
      const hiddenMs = hiddenAt ? Date.now() - hiddenAt : 0;
      hiddenAt = 0;
      const now = Date.now();
      if (!state.sse.summaries || state.sse.summaries.readyState === 2 || hiddenMs > 12_000 || now - state.sse.summariesLastAt > 25_000) {
        connectSummariesSse();
      }
      if (state.view === 'chat' && state.activeId) {
        if (state.convo.status !== 'running' && state.convo.status !== 'waiting') {
          markConvoViewed(state.activeId);
        }
        if (!state.sse.convo || state.sse.convo.readyState === 2 || hiddenMs > 12_000 || now - state.sse.convoLastAt > 25_000) {
          connectConvoSse(state.activeId);
        }
      }
    });

    window.addEventListener('online', () => {
      state.sse.summariesRetry = 0;
      state.sse.convoRetry = 0;
      connectSummariesSse();
      if (state.view === 'chat' && state.activeId) connectConvoSse(state.activeId);
      loadBoot(false);
    });

    // Persistent DOM file input listeners (zero iOS WebKit detached-input GC drops)
    for (const id of ['chat-photo-input', 'chat-camera-input']) {
      const inp = $(id);
      if (!inp) continue;
      inp.addEventListener('change', () => {
        const picked = Array.from(inp.files || []);
        inp.value = '';
        if (picked.length > 0) handlePickedChatFiles(picked);
      });
    }
    for (const id of ['pf-files-input', 'pf-media-input']) {
      const inp = $(id);
      if (!inp) continue;
      inp.addEventListener('change', () => {
        const picked = Array.from(inp.files || []);
        inp.value = '';
        if (picked.length > 0) runDirectUploads(picked);
      });
    }

    window.addEventListener('offline', () => {
      setStatusBanner(true, '网络已断开，等待恢复…', 'error');
    });
  }

  // ===== Startup (Instant Cache Hydration + Live SSE) =====
  async function init() {
    initViewportSync();
    initLayoutModeSync();
    initEdgeSwipeBack();
    bindEvents();

    // Register SW for instant cold boot + auto-reload once when SW upgrades
    if ('serviceWorker' in navigator) {
      let swReloading = false;
      navigator.serviceWorker.addEventListener('controllerchange', () => {
        if (swReloading) return;
        swReloading = true;
        location.reload();
      });
      navigator.serviceWorker.register('/sw.js').catch(() => {});
      navigator.serviceWorker.addEventListener('message', (ev) => {
        if (ev?.data?.type === 'AGY_OPEN_CASCADE' && ev.data.cascadeId && UUID_RE.test(ev.data.cascadeId)) {
          openConversation(ev.data.cascadeId);
        }
      });
    }

    // 1-Second Live Task Elapsed Timer (zero DOM rebuilds, zero flicker!)
    setInterval(() => {
      if (state.view !== 'chat' || document.visibilityState === 'hidden') return;
      const now = Date.now();
      const elLabel = $('live-elapsed-label');
      if (elLabel) {
        const startMs = Number(elLabel.dataset.startMs) || now;
        elLabel.textContent = '正在处理 · ' + formatElapsedLive(now - startMs);
      }
      const stepSpans = chatMessagesEl.querySelectorAll('.running-step-elapsed[data-start-ms]');
      for (const sp of stepSpans) {
        const st = Number(sp.dataset.startMs) || now;
        sp.textContent = formatElapsedLive(now - st);
      }
    }, 1000);

    // Hydrate cached boot + summaries in < 30ms before network responds
    const [cachedBoot, cachedSums] = await Promise.all([idbGet('boot'), idbGet('summaries_v2')]);
    if (cachedBoot) {
      applyUserModelsAndQuota(cachedBoot);
      state.boot.projects = cachedBoot.projects || [];
      if (cachedBoot.scopeProject) state.boot.scopeProject = cachedBoot.scopeProject;
      renderProjectPills();
    }
    if (Array.isArray(cachedSums) && cachedSums.length > 0) {
      for (const s of cachedSums) {
        if (s?.id && !s.parentId) state.summaries.set(s.id, s);
      }
      state.summariesLoaded = true;
    }
    renderList();

    // Check deep link /m/c/<uuid>
    const m = /^\/m\/c\/([^/?#]+)/.exec(location.pathname);
    if (m && UUID_RE.test(m[1])) {
      openConversation(m[1], { pushHistory: false });
    } else if (isSplitMode()) {
      renderChatHeader();
      renderChat();
      syncSplitActiveRow();
    }

    // Start live boot + summaries SSE
    loadBoot(false);
    connectSummariesSse();
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init, { once: true });
  } else {
    init();
  }
