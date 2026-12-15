  // Bypass same-origin no-cors priming fetch before WebSocket dial
  if (typeof window.fetch === 'function') {
    const origFetch = window.fetch.bind(window);
    window.fetch = function(input, init) {
      if (init && init.mode === 'no-cors') {
        try {
          const rawUrl = typeof input === 'string' ? input : input?.url;
          if (rawUrl) {
            const u = new URL(rawUrl, location.href);
            if (u.origin === location.origin && u.pathname === '/connect-websocket') {
              return Promise.resolve(new Response(null, { status: 200 }));
            }
          }
        } catch {}
      }
      return origFetch(input, init);
    };
  }

  // Overlap /connect-websocket (WebTransport over HTTP/3 QUIC + wss:// fallback) with /main.js download & parse
  let triggerSocketProbe = null;
  let triggerConvoPrefetch = null;
  let prewarmStandbyControlSocket = null;
  let prepareNotificationCascade = null;
  let wakeControlBackoff = null;
  let onRelayCsrfUpdated = null;
  if (
    window === window.top &&
    typeof window.WebSocket === 'function' &&
    (location.protocol === 'https:' || location.protocol === 'http:')
  ) {
    const NativeWebSocket = window.WebSocket;
    const nativeSetTimeout = window.setTimeout.bind(window);
    const nativeClearTimeout = window.clearTimeout.bind(window);
    const earlyWsUrl = (location.protocol === 'https:' ? 'wss://' : 'ws://') + location.host + '/connect-websocket';
    const wtUrl = 'https://' + location.host + '/wt-websocket';
    const serverHasH3 =
      typeof window.__AGY_RELAY_CFG__ === 'object' && window.__AGY_RELAY_CFG__ !== null
        ? window.__AGY_RELAY_CFG__.hasH3 !== false
        : true;
    const canUseWT =
      serverHasH3 &&
      location.protocol === 'https:' &&
      typeof window.WebTransport === 'function' &&
      typeof window.DecompressionStream === 'function' &&
      !/[?&]no-wt=1(?:&|$)/.test(location.search);

    const WT_FAIL_KEY = 'agy_relay_wt_fail_until';
    if (/[?&]wt=1(?:&|$)/.test(location.search)) {
      try { localStorage.removeItem(WT_FAIL_KEY); } catch {}
    } else {
      try {
        if (Number(localStorage.getItem(WT_FAIL_KEY) || 0) > Date.now()) {
          window.__agyWtDisabled = true;
        }
      } catch {}
    }

    const CONVO_UUID_RE = /^\/c\/([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})(?:$|[/?#])/i;
    const bootMatch = CONVO_UUID_RE.exec(location.pathname || '');
    const bootCascadeId = bootMatch ? bootMatch[1] : '';
    agyIdbCache.preloadBootKeys(bootCascadeId);

    const CONVO_CACHE_MAX = 12;
    const CONVO_CACHE_TTL_MS = 10 * 60 * 1000;
    const convoSnapshotCache = new Map();
    const convoHighWaterSteps = new Map();
    const activeStateStreams = new Map();
    const openStateStreams = new Map();
    const openControlStreams = new Map();
    const liveSummaryStreams = new Map();
    const prefetchStreams = new Map();
    let preSeq = 0;
    let bootUserStatus = null;
    let bootSumState = null;
    const streamAliases = new Map();
    const reverseAliases = new Map();

    const textDecoder = new TextDecoder();
    const textEncoder = new TextEncoder();

    const WebTransportWebSocket = createWebTransportWebSocketClass({ NativeWebSocket, WT_FAIL_KEY, textDecoder, textEncoder });

    let activeControlSocket = null;
    let standbySocket = null;
    let standbyTimer = 0;
    let lastInboundAt = 0;
    let lastSocketCloseAt = 0;
    let probeTimer = 0;
    let probeSeq = 0;

    const BACKOFF_DELAYS = new Set([1000, 2000, 4000, 8000, 16000, 30000]);
    const trackedBackoffTimers = new Map();

    const wakeBackoffTimers = () => {
      if (trackedBackoffTimers.size === 0) return;
      const snapshot = [...trackedBackoffTimers.entries()];
      trackedBackoffTimers.clear();
      for (const [id, entry] of snapshot) {
        try { nativeClearTimeout(id); } catch {}
        queueMicrotask(() => {
          try { entry.fn(...entry.args); } catch {}
        });
      }
    };
    wakeControlBackoff = wakeBackoffTimers;

    window.setTimeout = function(fn, delay, ...args) {
      const ms = Number(delay);
      const trackable =
        typeof fn === 'function' &&
        fn.length === 0 &&
        BACKOFF_DELAYS.has(ms) &&
        (!activeControlSocket || activeControlSocket.readyState !== 1 || Date.now() - lastSocketCloseAt < 150);
      if (!trackable) {
        return nativeSetTimeout(fn, delay, ...args);
      }
      let timerId = 0;
      const wrapped = (...cbArgs) => {
        trackedBackoffTimers.delete(timerId);
        return fn(...cbArgs);
      };
      timerId = nativeSetTimeout(wrapped, delay, ...args);
      trackedBackoffTimers.set(timerId, { fn, args });
      return timerId;
    };

    window.clearTimeout = function(id) {
      trackedBackoffTimers.delete(id);
      return nativeClearTimeout(id);
    };

    const clearStandby = (closeUnused = false) => {
      if (standbyTimer) {
        nativeClearTimeout(standbyTimer);
        standbyTimer = 0;
      }
      if (closeUnused && standbySocket && !standbySocket._claimed) {
        const stale = standbySocket;
        standbySocket = null;
        try { stale.close(); } catch {}
      }
    };

    const extractConvoStepMeta = (payload) => {
      if (!payload || typeof payload !== 'object') {
        return { isEmpty: true, isFullSnapshot: false, totalSteps: null, pageBounds: null };
      }
      if (payload.update && typeof payload.update === 'object') {
        const u = payload.update;
        const su = u.mainTrajectoryUpdate?.stepsUpdate;
        const hasTotal = su && su.totalLength !== undefined && su.totalLength !== null && Number.isFinite(Number(su.totalLength));
        const totalSteps = hasTotal ? Number(su.totalLength) : null;
        const stepsCount = Array.isArray(su?.steps) ? su.steps.length : 0;
        const turnsTotal = Number.isFinite(Number(u.turnsUpdate?.totalLength)) ? Number(u.turnsUpdate.totalLength) : null;
        const hasTurns = u.turnsUpdate !== undefined && u.turnsUpdate !== null;
        const pageBounds = su?.pageBounds && typeof su.pageBounds === 'object' ? su.pageBounds : null;
        const isEmpty = totalSteps === 0 || (stepsCount === 0 && !turnsTotal);
        const isFullSnapshot = Boolean(
          !isEmpty &&
          su &&
          stepsCount > 0 &&
          (hasTurns || (totalSteps !== null && stepsCount >= Math.min(totalSteps, 50))),
        );
        return { isEmpty, isFullSnapshot, totalSteps, pageBounds };
      }
      if (Array.isArray(payload.steps)) {
        const len = payload.steps.length;
        return { isEmpty: len === 0, isFullSnapshot: len > 0, totalSteps: len, pageBounds: null };
      }
      return { isEmpty: false, isFullSnapshot: true, totalSteps: null, pageBounds: null };
    };

    const noteConvoSteps = (cascadeId, totalSteps) => {
      if (!cascadeId || totalSteps === null || totalSteps === undefined || !Number.isFinite(totalSteps)) return;
      const prev = convoHighWaterSteps.get(cascadeId) ?? -1;
      if (totalSteps > prev) convoHighWaterSteps.set(cascadeId, totalSteps);
    };

    const invalidateConvoSnapshot = (cascadeId) => {
      if (!cascadeId) return;
      convoSnapshotCache.delete(cascadeId);
      agyIdbCache.deleteKey('convo:' + cascadeId);
    };

    const cacheConvoSnapshot = (cascadeId, payload) => {
      if (!cascadeId || !payload) return;
      const meta = extractConvoStepMeta(payload);
      if (meta.isEmpty || !meta.isFullSnapshot) return;
      if (convoSnapshotCache.has(cascadeId)) convoSnapshotCache.delete(cascadeId);
      else if (convoSnapshotCache.size >= CONVO_CACHE_MAX) {
        const oldestKey = convoSnapshotCache.keys().next().value;
        if (oldestKey !== undefined) convoSnapshotCache.delete(oldestKey);
      }
      convoSnapshotCache.set(cascadeId, { payload, at: Date.now(), totalSteps: meta.totalSteps });
      agyIdbCache.putDebounced('convo:' + cascadeId, payload, 250);
    };

    const cancelPrefetchEntry = (sock, preId) => {
      const info = prefetchStreams.get(preId);
      if (!info) return;
      if (info.timer) nativeClearTimeout(info.timer);
      prefetchStreams.delete(preId);
      if (sock && sock.readyState === 1) {
        try { sock._rawSend(JSON.stringify({ streamId: preId, type: 'cancel' })); } catch {}
      }
    };

    let deferredSumTimer = 0;
    let deferredSumSock = null;

    const sendSummariesPrefetch = (sock) => {
      if (!sock || sock.readyState !== 1 || bootSumState) return;
      const csrf = window.__APP_CONFIG__?.csrfToken || '';
      if (!csrf) return;
      const preId = '__agy_pre_sum';
      const timer = nativeSetTimeout(() => {
        if (bootSumState && bootSumState.sock === sock && !bootSumState.adoptedId) {
          bootSumState = null;
          if (sock.readyState === 1) {
            try { sock._rawSend(JSON.stringify({ streamId: preId, type: 'cancel' })); } catch {}
          }
        }
      }, 15000);
      bootSumState = {
        preId,
        sock,
        adoptedId: null,
        mergedUpdates: Object.create(null),
        mergedDeletes: new Set(),
        extraPayloads: [],
        hasData: false,
        ended: false,
        timer,
        persistUpdates: Object.create(null),
        persistFrames: 0,
      };
      try {
        sock._rawSend(JSON.stringify({
          streamId: preId,
          type: 'start',
          procedure: '/exa.language_server_pb.LanguageServerService/JetboxSubscribeToSummaries',
          stream: true,
          headers: {
            'x-codeium-csrf-token': [csrf],
            'content-type': ['application/connect+json'],
            'connect-protocol-version': ['1'],
          },
          payload: {},
        }));
      } catch {
        nativeClearTimeout(timer);
        bootSumState = null;
      }
    };

    const flushDeferredSummaries = () => {
      if (deferredSumTimer) {
        nativeClearTimeout(deferredSumTimer);
        deferredSumTimer = 0;
      }
      const targetSock = deferredSumSock;
      deferredSumSock = null;
      if (targetSock && targetSock.readyState === 1) {
        sendSummariesPrefetch(targetSock);
      }
    };

    const clearPrefetchAndAliasTracking = (sock) => {
      if (deferredSumSock === sock) {
        if (deferredSumTimer) {
          nativeClearTimeout(deferredSumTimer);
          deferredSumTimer = 0;
        }
        deferredSumSock = null;
      }
      for (const [sid, entry] of activeStateStreams.entries()) {
        if (entry.sock === sock) activeStateStreams.delete(sid);
      }
      for (const [pid, info] of prefetchStreams.entries()) {
        if (info.sock === sock) {
          if (info.timer) nativeClearTimeout(info.timer);
          if (info.adoptedId) reverseAliases.delete(info.adoptedId);
          streamAliases.delete(pid);
          prefetchStreams.delete(pid);
        }
      }
      if (bootSumState && bootSumState.sock === sock) {
        if (bootSumState.timer) nativeClearTimeout(bootSumState.timer);
        if (bootSumState.deferredTimer) nativeClearTimeout(bootSumState.deferredTimer);
        if (bootSumState.adoptedId) reverseAliases.delete(bootSumState.adoptedId);
        streamAliases.delete('__agy_pre_sum');
        bootSumState = null;
      }
    };

    const clearSocketTracking = (sock) => {
      clearPrefetchAndAliasTracking(sock);
      for (const [sid, entry] of openStateStreams.entries()) {
        if (entry.sock === sock) openStateStreams.delete(sid);
      }
      for (const [sid, entry] of openControlStreams.entries()) {
        if (entry.sock === sock) openControlStreams.delete(sid);
      }
      for (const [sid, entry] of liveSummaryStreams.entries()) {
        if (entry.sock === sock) liveSummaryStreams.delete(sid);
      }
    };

    onRelayCsrfUpdated = () => {
      if (bootSumState && bootSumState.ended && !bootSumState.adoptedId) {
        if (bootSumState.timer) nativeClearTimeout(bootSumState.timer);
        if (bootSumState.deferredTimer) nativeClearTimeout(bootSumState.deferredTimer);
        bootSumState = null;
      }
    };

    const startBootPrefetches = (sock, bootOpts = {}) => {
      if (!sock || sock.readyState !== 1) return;
      const csrf = window.__APP_CONFIG__?.csrfToken || '';
      if (!csrf) return;
      if (!bootUserStatus) {
        try {
          sock._rawSend(JSON.stringify({
            streamId: '__agy_pre_user',
            type: 'start',
            procedure: '/exa.language_server_pb.LanguageServerService/GetUserStatus',
            stream: false,
            headers: {
              'x-codeium-csrf-token': [csrf],
              'content-type': ['application/json'],
            },
            payload: {},
          }));
        } catch {}
      }
      if (!bootSumState) {
        const deferMs = Number(bootOpts.deferSummariesMs || 0);
        if (deferMs > 0) {
          if (deferredSumTimer) nativeClearTimeout(deferredSumTimer);
          deferredSumSock = sock;
          deferredSumTimer = nativeSetTimeout(flushDeferredSummaries, deferMs);
        } else {
          sendSummariesPrefetch(sock);
        }
      }
    };

    const startConvoPrefetch = (sock, cascadeId) => {
      if (!sock || sock.readyState !== 1 || !cascadeId) return;
      const csrf = window.__APP_CONFIG__?.csrfToken || '';
      if (!csrf) return;
      for (const info of prefetchStreams.values()) {
        if (info.cascadeId === cascadeId) return;
      }
      const existing = convoSnapshotCache.get(cascadeId);
      if (existing && Date.now() - existing.at < 3000) return;
      for (const [pid, info] of prefetchStreams.entries()) {
        if (info.sock === sock && !info.adoptedId) cancelPrefetchEntry(sock, pid);
      }
      const preId = '__agy_pre_' + (++preSeq);
      const timer = nativeSetTimeout(() => cancelPrefetchEntry(sock, preId), 4000);
      prefetchStreams.set(preId, { cascadeId, sock, timer, adoptedId: null, cached: false });
      try {
        sock._rawSend(JSON.stringify({
          streamId: preId,
          type: 'start',
          procedure: '/exa.language_server_pb.LanguageServerService/StreamAgentStateUpdates',
          stream: true,
          headers: {
            'x-codeium-csrf-token': [csrf],
            'content-type': ['application/connect+json'],
            'connect-protocol-version': ['1'],
          },
          payload: {
            conversationId: cascadeId,
            subscriberId: preId,
            initialStepsPageBounds: { startIndex: -50 },
            initialGeneratorMetadatasPageBounds: { startIndex: -1 },
            initialExecutorMetadatasPageBounds: { startIndex: 0, endIndexExclusive: 0 },
            trajectoryVerbosity: 'CLIENT_TRAJECTORY_VERBOSITY_PROD_UI',
          },
        }));
      } catch {
        clearTimeout(timer);
        prefetchStreams.delete(preId);
      }
    };

    const mergeSummaryPayload = (targetMap, targetDeletes, payload) => {
      if (!payload || typeof payload !== 'object') return;
      if (payload.updates && typeof payload.updates === 'object') {
        for (const [k, v] of Object.entries(payload.updates)) {
          targetMap[k] = v;
          if (targetDeletes) targetDeletes.delete(k);
        }
      }
      if (Array.isArray(payload.deletes)) {
        for (const id of payload.deletes) {
          delete targetMap[id];
          if (targetDeletes) targetDeletes.add(id);
        }
      }
    };

    const splitPrioritySummaries = (updatesMap, priorityCascadeId, maxFirst = 50) => {
      const keys = Object.keys(updatesMap);
      if (keys.length <= 80) {
        return { immediate: updatesMap, deferred: null };
      }
      const immediate = Object.create(null);
      const deferred = Object.create(null);
      const picked = new Set();

      if (priorityCascadeId && Object.prototype.hasOwnProperty.call(updatesMap, priorityCascadeId)) {
        immediate[priorityCascadeId] = updatesMap[priorityCascadeId];
        picked.add(priorityCascadeId);
      }

      const recentTopLevel = [];
      for (const key of keys) {
        if (picked.has(key)) continue;
        const sum = updatesMap[key];
        if (!sum) continue;
        const isActiveOrWaiting = sum.notFullyIdle || (Array.isArray(sum.waitingSteps) && sum.waitingSteps.length > 0);
        const parentId = sum.trajectoryMetadata?.parentConversationId;
        if (isActiveOrWaiting || (priorityCascadeId && parentId === priorityCascadeId)) {
          immediate[key] = sum;
          picked.add(key);
        } else if (!parentId) {
          recentTopLevel.push([key, sum, sum.lastModifiedTime || sum.createdTime || '']);
        }
      }

      recentTopLevel.sort((a, b) => (b[2] < a[2] ? -1 : b[2] > a[2] ? 1 : 0));
      let added = 0;
      for (const [key, sum] of recentTopLevel) {
        if (added >= maxFirst) break;
        immediate[key] = sum;
        picked.add(key);
        added++;
      }

      let deferredCount = 0;
      for (const key of keys) {
        if (picked.has(key)) continue;
        deferred[key] = updatesMap[key];
        deferredCount++;
      }

      return deferredCount > 0 ? { immediate, deferred } : { immediate: updatesMap, deferred: null };
    };

    const scheduleDeferredSummaryChunks = (state, sock, streamId) => {
      if (!state || !state.deferredUpdates || sock.readyState !== 1) return;
      const deferredKeys = Object.keys(state.deferredUpdates);
      if (deferredKeys.length === 0) {
        state.deferredUpdates = null;
        return;
      }
      let offset = 0;
      const pumpChunk = () => {
        state.deferredTimer = 0;
        if (bootSumState !== state || state.adoptedId !== streamId || sock.readyState !== 1 || !state.deferredUpdates) {
          return;
        }
        const chunk = Object.create(null);
        let taken = 0;
        while (offset < deferredKeys.length && taken < 250) {
          const k = deferredKeys[offset++];
          if (Object.prototype.hasOwnProperty.call(state.deferredUpdates, k)) {
            chunk[k] = state.deferredUpdates[k];
            delete state.deferredUpdates[k];
            taken++;
          }
        }
        if (taken > 0) {
          sock._dispatchDirectMessage(JSON.stringify({ streamId, type: 'data', payload: { updates: chunk } }));
        }
        if (offset < deferredKeys.length && bootSumState === state && state.adoptedId === streamId && sock.readyState === 1) {
          state.deferredTimer = nativeSetTimeout(pumpChunk, 16);
        } else {
          state.deferredUpdates = null;
        }
      };
      state.deferredTimer = nativeSetTimeout(pumpChunk, 80);
    };

    const attachControlHandlers = (sock) => {
      if (!sock || sock.__agyControlHandlers) return sock;
      sock.__agyControlHandlers = true;
      sock._onInboundMessage = (ev) => {
        if (activeControlSocket === sock) {
          lastInboundAt = Date.now();
          if (probeTimer) {
            nativeClearTimeout(probeTimer);
            probeTimer = 0;
          }
          clearStandby(true);
        }
        const raw = ev?.data;
        if (typeof raw !== 'string') return true;
        if (raw.includes('"__agy_pre_user"')) {
          try {
            const parsed = JSON.parse(raw);
            if (parsed?.streamId === '__agy_pre_user') {
              if (parsed.type === 'data' && parsed.payload) {
                bootUserStatus = { payload: parsed.payload, at: Date.now() };
                agyIdbCache.putDebounced('boot:userStatus', parsed.payload, 150);
              }
              return false;
            }
          } catch {}
        }
        if (bootSumState && bootSumState.sock === sock && raw.includes('"__agy_pre_sum"')) {
          if (bootSumState.adoptedId) {
            const targetId = bootSumState.adoptedId;
            try {
              const parsed = JSON.parse(raw);
              if (parsed?.streamId !== '__agy_pre_sum') return true;
              if (parsed.type === 'end') {
                const st = bootSumState;
                if (st.timer) nativeClearTimeout(st.timer);
                if (st.deferredTimer) nativeClearTimeout(st.deferredTimer);
                bootSumState = null;
                streamAliases.delete('__agy_pre_sum');
                reverseAliases.delete(targetId);
                openControlStreams.delete(targetId);
                parsed.streamId = targetId;
                sock._dispatchDirectMessage(JSON.stringify(parsed));
                return false;
              }
              if (parsed.type === 'data' && parsed.payload) {
                if (bootSumState.deferredUpdates) {
                  if (parsed.payload.updates) {
                    for (const k of Object.keys(parsed.payload.updates)) {
                      delete bootSumState.deferredUpdates[k];
                    }
                  }
                  if (Array.isArray(parsed.payload.deletes)) {
                    for (const id of parsed.payload.deletes) {
                      delete bootSumState.deferredUpdates[id];
                    }
                  }
                }
                const wasFirstPostAdopt = bootSumState.persistFrames === 0 && !bootSumState.hasData;
                if (bootSumState.persistFrames < 32) {
                  bootSumState.persistFrames++;
                  mergeSummaryPayload(bootSumState.persistUpdates, null, parsed.payload);
                  if (Object.keys(bootSumState.persistUpdates).length > 0) {
                    agyIdbCache.putDebounced(
                      'boot:summaries',
                      agyIdbCache.compactSummaries(bootSumState.persistUpdates),
                      1500,
                    );
                  }
                }
                if (
                  wasFirstPostAdopt &&
                  !bootSumState.deferredUpdates &&
                  parsed.payload.updates &&
                  Object.keys(parsed.payload.updates).length > 80
                ) {
                  const { immediate, deferred } = splitPrioritySummaries(parsed.payload.updates, bootCascadeId, 50);
                  if (deferred) {
                    const sumRef = bootSumState;
                    sumRef.deferredUpdates = deferred;
                    const firstPayload = { ...parsed.payload, updates: immediate };
                    sock._dispatchDirectMessage(JSON.stringify({ streamId: targetId, type: 'data', payload: firstPayload }));
                    scheduleDeferredSummaryChunks(sumRef, sock, targetId);
                    return false;
                  }
                }
              }
              parsed.streamId = targetId;
              sock._dispatchDirectMessage(JSON.stringify(parsed));
            } catch {
              if (raw.includes('"streamId":"__agy_pre_sum"')) {
                sock._dispatchDirectMessage(raw.replace('"streamId":"__agy_pre_sum"', '"streamId":' + JSON.stringify(targetId)));
              }
            }
            return false;
          }
          try {
            const parsed = JSON.parse(raw);
            if (parsed?.streamId === '__agy_pre_sum') {
              if (parsed.type === 'data' && parsed.payload) {
                bootSumState.hasData = true;
                const p = parsed.payload;
                mergeSummaryPayload(bootSumState.mergedUpdates, bootSumState.mergedDeletes, p);
                for (const k of Object.keys(p)) {
                  if (k !== 'updates' && k !== 'deletes') {
                    bootSumState.extraPayloads.push(p);
                    break;
                  }
                }
              } else if (parsed.type === 'end') {
                bootSumState.ended = true;
                if (bootSumState.timer) {
                  nativeClearTimeout(bootSumState.timer);
                  bootSumState.timer = 0;
                }
              }
              return false;
            }
          } catch {}
        }
        if (prefetchStreams.size > 0 && raw.includes('"__agy_pre_')) {
          try {
            const parsed = JSON.parse(raw);
            const info = parsed?.streamId ? prefetchStreams.get(parsed.streamId) : null;
            if (info) {
              if (info.adoptedId) {
                if (parsed.type === 'data' && parsed.payload) {
                  const openEntry = openStateStreams.get(info.adoptedId);
                  const meta = extractConvoStepMeta(parsed.payload);
                  if (openEntry) {
                    if (meta.totalSteps !== null && meta.totalSteps > openEntry.maxTotalSteps) {
                      openEntry.maxTotalSteps = meta.totalSteps;
                    }
                    noteConvoSteps(info.cascadeId, meta.totalSteps);
                    openEntry.lastDataAt = Date.now();
                    if (meta.pageBounds) openEntry.pageBounds = meta.pageBounds;
                    openEntry.hasReceivedData = true;
                  }
                  if (!info.cached) {
                    info.cached = true;
                    cacheConvoSnapshot(info.cascadeId, parsed.payload);
                    activeStateStreams.delete(info.adoptedId);
                    if (info.cascadeId === bootCascadeId) flushDeferredSummaries();
                  } else {
                    invalidateConvoSnapshot(info.cascadeId);
                  }
                } else if (parsed.type === 'end') {
                  prefetchStreams.delete(parsed.streamId);
                  streamAliases.delete(parsed.streamId);
                  reverseAliases.delete(info.adoptedId);
                  openStateStreams.delete(info.adoptedId);
                  openControlStreams.delete(info.adoptedId);
                  activeStateStreams.delete(info.adoptedId);
                }
                parsed.streamId = info.adoptedId;
                sock._dispatchDirectMessage(JSON.stringify(parsed));
                return false;
              }
              if (parsed.type === 'data' && parsed.payload) {
                info.cached = true;
                cacheConvoSnapshot(info.cascadeId, parsed.payload);
                if (info.cascadeId === bootCascadeId) flushDeferredSummaries();
                const meta = extractConvoStepMeta(parsed.payload);
                if (!meta.isEmpty && meta.isFullSnapshot) {
                  for (const [sid, entry] of activeStateStreams.entries()) {
                    if (entry.sock === sock && entry.cascadeId === info.cascadeId && entry.stdBounds && !entry.captured) {
                      entry.captured = true;
                      sock._dispatchDirectMessage(JSON.stringify({ streamId: sid, type: 'data', payload: parsed.payload }));
                    }
                  }
                }
                cancelPrefetchEntry(info.sock, parsed.streamId);
              } else if (parsed.type === 'end') {
                if (info.timer) nativeClearTimeout(info.timer);
                prefetchStreams.delete(parsed.streamId);
              }
              return false;
            }
          } catch {}
        }
        if ((activeStateStreams.size > 0 || openControlStreams.size > 0 || openStateStreams.size > 0 || liveSummaryStreams.size > 0) && raw.includes('"type":"')) {
          try {
            const parsed = JSON.parse(raw);
            if (parsed?.type === 'data' && parsed.streamId && parsed.payload) {
              const openEntry = openStateStreams.get(parsed.streamId);
              if (openEntry) {
                const meta = extractConvoStepMeta(parsed.payload);
                if (meta.totalSteps !== null && meta.totalSteps > openEntry.maxTotalSteps) {
                  openEntry.maxTotalSteps = meta.totalSteps;
                }
                noteConvoSteps(openEntry.cascadeId, meta.totalSteps);
                openEntry.lastDataAt = Date.now();
                if (meta.pageBounds) openEntry.pageBounds = meta.pageBounds;
                if (!openEntry.hasReceivedData) {
                  openEntry.hasReceivedData = true;
                  if (openEntry.stdBounds) {
                    cacheConvoSnapshot(openEntry.cascadeId, parsed.payload);
                  }
                  const activeEntry = activeStateStreams.get(parsed.streamId);
                  if (activeEntry) {
                    activeEntry.captured = true;
                    activeStateStreams.delete(parsed.streamId);
                  }
                } else {
                  invalidateConvoSnapshot(openEntry.cascadeId);
                }
              } else {
                const entry = activeStateStreams.get(parsed.streamId);
                if (entry && !entry.captured) {
                  entry.captured = true;
                  if (entry.stdBounds) cacheConvoSnapshot(entry.cascadeId, parsed.payload);
                  activeStateStreams.delete(parsed.streamId);
                }
              }
              const sumEntry = liveSummaryStreams.get(parsed.streamId);
              if (sumEntry && sumEntry.frames < 32) {
                sumEntry.frames++;
                mergeSummaryPayload(sumEntry.updates, null, parsed.payload);
                if (Object.keys(sumEntry.updates).length > 0) {
                  agyIdbCache.putDebounced(
                    'boot:summaries',
                    agyIdbCache.compactSummaries(sumEntry.updates),
                    1500,
                  );
                }
              }
            } else if (parsed?.type === 'end' && parsed.streamId) {
              openControlStreams.delete(parsed.streamId);
              openStateStreams.delete(parsed.streamId);
              activeStateStreams.delete(parsed.streamId);
              liveSummaryStreams.delete(parsed.streamId);
            }
          } catch {}
        }
        return true;
      };
      sock.addEventListener('close', () => {
        clearSocketTracking(sock);
        if (standbySocket === sock) {
          standbySocket = null;
          clearStandby(false);
        }
        if (activeControlSocket === sock) {
          activeControlSocket = null;
          lastSocketCloseAt = Date.now();
          if (probeTimer) {
            nativeClearTimeout(probeTimer);
            probeTimer = 0;
          }
        }
      }, { once: true });
      return sock;
    };

    const createControlSocket = (preferWT = canUseWT && !window.__agyWtDisabled) =>
      attachControlHandlers(new WebTransportWebSocket(wtUrl, earlyWsUrl, undefined, preferWT));

    const prewarmStandbySocket = (cascadeId = '') => {
      if (standbySocket || earlyWt) return;
      const fb = createControlSocket(canUseWT && !window.__agyWtDisabled);
      fb.addEventListener('open', () => {
        if (cascadeId) startConvoPrefetch(fb, cascadeId);
        if (!activeControlSocket || activeControlSocket.readyState !== 1) {
          wakeBackoffTimers();
        }
      }, { once: true });
      standbySocket = fb;
      standbyTimer = nativeSetTimeout(() => {
        standbyTimer = 0;
        if (standbySocket === fb && !fb._claimed) {
          standbySocket = null;
          try { fb.close(); } catch {}
        }
      }, 15000);
    };
    prewarmStandbyControlSocket = prewarmStandbySocket;

    const buildReplayStartPayload = (sid, entry) => {
      const raw = entry?.rawStart;
      if (typeof raw !== 'string') return raw;
      try {
        const parsed = JSON.parse(raw);
        let changed = false;
        const csrf = window.__APP_CONFIG__?.csrfToken || '';
        if (csrf && parsed?.headers && typeof parsed.headers === 'object') {
          for (const k of Object.keys(parsed.headers)) {
            if (k.toLowerCase() === 'x-codeium-csrf-token' || k.toLowerCase() === 'x-antigravity-csrf-token') {
              const prev = parsed.headers[k];
              if (Array.isArray(prev) ? prev[0] !== csrf : prev !== csrf) {
                parsed.headers[k] = Array.isArray(prev) ? [csrf] : csrf;
                changed = true;
              }
            }
          }
        }
        const openState = openStateStreams.get(sid);
        if (
          openState?.pageBounds &&
          typeof parsed?.procedure === 'string' &&
          parsed.procedure.includes('StreamAgentStateUpdates') &&
          parsed.payload &&
          typeof parsed.payload === 'object'
        ) {
          parsed.payload.initialStepsPageBounds = openState.pageBounds;
          changed = true;
        }
        if (changed) {
          const next = JSON.stringify(parsed);
          entry.rawStart = next;
          return next;
        }
      } catch {}
      return raw;
    };

    const probeActiveSocket = (minIdleMs, opts = {}) => {
      const sock = activeControlSocket;
      if (!sock || sock.readyState !== 1) {
        if (opts.prewarmStandby) prewarmStandbySocket(opts.cascadeId || '');
        return;
      }
      if (probeTimer || Date.now() - lastInboundAt < minIdleMs) return;
      if (opts.prewarmStandby) prewarmStandbySocket(opts.cascadeId || '');
      try {
        sock._rawSend(JSON.stringify({ streamId: '__agy_probe_' + (++probeSeq), type: 'ping' }));
      } catch {
        return;
      }
      const timeoutMs = typeof opts.timeoutMs === 'number' ? opts.timeoutMs : 1500;
      probeTimer = nativeSetTimeout(() => {
        probeTimer = 0;
        if (activeControlSocket !== sock || sock.readyState !== 1) return;
        if (standbySocket && standbySocket.readyState === 1 && typeof sock._hotSwapTransport === 'function') {
          const donor = standbySocket;
          standbySocket = null;
          clearStandby(false);
          for (const [pid, info] of prefetchStreams.entries()) {
            if (info.sock === donor && !info.adoptedId) cancelPrefetchEntry(donor, pid);
          }
          clearPrefetchAndAliasTracking(sock);
          if (sock._hotSwapTransport(donor)) {
            lastInboundAt = Date.now();
            for (const [sid, entry] of openControlStreams.entries()) {
              if (entry.sock === sock) {
                try { sock._rawSend(buildReplayStartPayload(sid, entry)); } catch {}
              }
            }
            return;
          }
        }
        try { sock.close(4000, 'stale-probe-timeout'); } catch {}
        if (typeof sock._finishClose === 'function') {
          try { sock._finishClose(1006, 'stale-probe-timeout', false); } catch {}
        }
      }, timeoutMs);
    };
    triggerSocketProbe = probeActiveSocket;

    triggerConvoPrefetch = (cascadeId) => {
      if (!cascadeId) return;
      const sock =
        (activeControlSocket && activeControlSocket.readyState === 1 ? activeControlSocket : null) ||
        (earlyWt && earlyWt.readyState === 1 ? earlyWt : null) ||
        (standbySocket && standbySocket.readyState === 1 ? standbySocket : null);
      if (sock) startConvoPrefetch(sock, cascadeId);
    };

    prepareNotificationCascade = (cascadeId) => {
      wakeBackoffTimers();
      if (cascadeId) {
        convoSnapshotCache.delete(cascadeId);
        agyIdbCache
          .getConvoRecordAsync(cascadeId, { bypassMemory: true })
          .then((rec) => {
            if (!rec || !rec.data) return;
            const fresh = rec.data;
            const freshMeta = extractConvoStepMeta(fresh);
            if (freshMeta.isEmpty || !freshMeta.isFullSnapshot) return;
            const highWater = convoHighWaterSteps.get(cascadeId) ?? -1;
            if (highWater >= 0 && freshMeta.totalSteps !== null && freshMeta.totalSteps < highWater) return;
            for (const [sid, entry] of openStateStreams.entries()) {
              if (entry.cascadeId === cascadeId && entry.sock?.readyState === 1) {
                const floorSteps = Math.max(entry.maxTotalSteps, highWater);
                if (entry.hasReceivedData) {
                  if (floorSteps >= 0 && freshMeta.totalSteps !== null) {
                    if (freshMeta.totalSteps < floorSteps) continue;
                    if (freshMeta.totalSteps === floorSteps && rec.updatedAt <= entry.lastDataAt) continue;
                  } else if (rec.updatedAt <= entry.lastDataAt) {
                    continue;
                  }
                }
                if (freshMeta.totalSteps !== null && freshMeta.totalSteps > entry.maxTotalSteps) {
                  entry.maxTotalSteps = freshMeta.totalSteps;
                }
                noteConvoSteps(cascadeId, freshMeta.totalSteps);
                entry.lastDataAt = Math.max(entry.lastDataAt || 0, rec.updatedAt || Date.now());
                entry.hasReceivedData = true;
                entry.sock._dispatchDirectMessage(JSON.stringify({ streamId: sid, type: 'data', payload: fresh }));
              }
            }
          })
          .catch(() => null);
        triggerConvoPrefetch(cascadeId);
      }
      probeActiveSocket(1500, { timeoutMs: 1000, prewarmStandby: true, cascadeId });
    };

    const trackControlSocket = (sock) => {
      if (!sock) return sock;
      attachControlHandlers(sock);
      if (activeControlSocket === sock) return sock;
      if (probeTimer) {
        nativeClearTimeout(probeTimer);
        probeTimer = 0;
      }
      activeControlSocket = sock;
      lastInboundAt = Date.now();
      sock.addEventListener('open', () => {
        if (activeControlSocket === sock) lastInboundAt = Date.now();
      }, { once: true });
      if (!sock.__agySendWrapped) {
        sock.__agySendWrapped = true;
        sock.send = (data) => {
          if (typeof data === 'string') {
            if (data.includes('"type":"start"')) {
              let startParsed = null;
              try {
                startParsed = JSON.parse(data);
                if (
                  startParsed?.streamId &&
                  (startParsed.stream === true ||
                    data.includes('StreamAgentStateUpdates') ||
                    data.includes('JetboxSubscribeToSummaries'))
                ) {
                  openControlStreams.set(startParsed.streamId, {
                    rawStart: data,
                    cascadeId: startParsed?.payload?.conversationId || '',
                    sock,
                  });
                }
              } catch {}
              if (
                data.includes('SendUserCascadeMessage') ||
                data.includes('StartCascade') ||
                data.includes('RevertToCascadeStep') ||
                data.includes('HandleCascadeUserInteraction')
              ) {
                const mutCid = startParsed?.payload?.cascadeId || startParsed?.payload?.conversationId || '';
                if (mutCid) {
                  invalidateConvoSnapshot(mutCid);
                  if (data.includes('RevertToCascadeStep')) convoHighWaterSteps.delete(mutCid);
                }
              }
              if (data.includes('AgentStatePageUpdate') && startParsed?.payload?.conversationId && startParsed?.payload?.stepPageBounds) {
                const pgCid = startParsed.payload.conversationId;
                const pgBounds = startParsed.payload.stepPageBounds;
                for (const st of openStateStreams.values()) {
                  if (st.cascadeId === pgCid && st.sock === sock) {
                    st.pageBounds = pgBounds;
                    st.stdBounds = !pgBounds || pgBounds.startIndex === -50;
                  }
                }
                invalidateConvoSnapshot(pgCid);
              }
              if (data.includes('/JetboxSubscribeToSummaries')) {
                flushDeferredSummaries();
              }
              if (data.includes('/GetUserStatus')) {
                try {
                  const parsed = startParsed || JSON.parse(data);
                  const streamId = parsed?.streamId;
                  if (streamId && (!parsed.payload || Object.keys(parsed.payload).length === 0)) {
                    let cachedUser = null;
                    if (bootUserStatus && Date.now() - bootUserStatus.at < 15000) {
                      cachedUser = bootUserStatus.payload;
                      bootUserStatus = null;
                    } else {
                      cachedUser = agyIdbCache.getBoot('boot:userStatus');
                    }
                    if (cachedUser) {
                      queueMicrotask(() => {
                        if (sock.readyState === 1) {
                          sock._dispatchDirectMessage(JSON.stringify({ streamId, type: 'data', payload: cachedUser }));
                          sock._dispatchDirectMessage(JSON.stringify({ streamId, type: 'end', statusCode: 200 }));
                        }
                      });
                      return;
                    }
                  }
                } catch {}
              } else if (
                data.includes('/JetboxSubscribeToSummaries') &&
                bootSumState &&
                bootSumState.sock === sock &&
                !bootSumState.adoptedId &&
                !bootSumState.ended
              ) {
                try {
                  const parsed = startParsed || JSON.parse(data);
                  const streamId = parsed?.streamId;
                  if (streamId && (!parsed.payload || Object.keys(parsed.payload).length === 0)) {
                    bootSumState.adoptedId = streamId;
                    if (bootSumState.timer) {
                      nativeClearTimeout(bootSumState.timer);
                      bootSumState.timer = 0;
                    }
                    streamAliases.set('__agy_pre_sum', streamId);
                    reverseAliases.set(streamId, '__agy_pre_sum');
                    const bufferedUpdates = bootSumState.mergedUpdates;
                    const bufferedDeletes = [...bootSumState.mergedDeletes];
                    const bufferedExtras = bootSumState.extraPayloads;
                    const hadData = bootSumState.hasData;
                    bootSumState.persistUpdates = hadData ? { ...bufferedUpdates } : Object.create(null);
                    bootSumState.mergedUpdates = Object.create(null);
                    bootSumState.mergedDeletes = new Set();
                    bootSumState.extraPayloads = [];
                    if (hadData) {
                      const { immediate, deferred } = splitPrioritySummaries(bufferedUpdates, bootCascadeId, 50);
                      const sumRef = bootSumState;
                      sumRef.deferredUpdates = deferred;
                      if (Object.keys(bufferedUpdates).length > 0) {
                        agyIdbCache.putDebounced(
                          'boot:summaries',
                          agyIdbCache.compactSummaries(bufferedUpdates),
                          400,
                        );
                      }
                      queueMicrotask(() => {
                        if (sock.readyState !== 1) return;
                        const merged = { updates: immediate };
                        if (bufferedDeletes.length > 0) merged.deletes = bufferedDeletes;
                        sock._dispatchDirectMessage(JSON.stringify({ streamId, type: 'data', payload: merged }));
                        for (const extra of bufferedExtras) {
                          sock._dispatchDirectMessage(JSON.stringify({ streamId, type: 'data', payload: extra }));
                        }
                        if (deferred) {
                          scheduleDeferredSummaryChunks(sumRef, sock, streamId);
                        }
                      });
                    } else {
                      const idbSums = agyIdbCache.getBoot('boot:summaries');
                      if (idbSums && idbSums.updates && Object.keys(idbSums.updates).length > 0) {
                        queueMicrotask(() => {
                          if (sock.readyState === 1) {
                            sock._dispatchDirectMessage(JSON.stringify({ streamId, type: 'data', payload: idbSums }));
                          }
                        });
                      }
                    }
                    return;
                  }
                } catch {}
              } else if (data.includes('/JetboxSubscribeToSummaries')) {
                try {
                  const parsed = startParsed || JSON.parse(data);
                  const streamId = parsed?.streamId;
                  if (streamId && (!parsed.payload || Object.keys(parsed.payload).length === 0)) {
                    liveSummaryStreams.set(streamId, { sock, updates: Object.create(null), frames: 0 });
                  }
                } catch {}
              } else if (data.includes('StreamAgentStateUpdates')) {
                try {
                  const parsed = startParsed || JSON.parse(data);
                  const streamId = parsed?.streamId;
                  const cascadeId = parsed?.payload?.conversationId;
                  if (streamId && cascadeId) {
                    const boundsObj = parsed?.payload?.initialStepsPageBounds || null;
                    const boundsStart = boundsObj?.startIndex;
                    const stdBounds = !boundsObj || boundsStart === -50;
                    openStateStreams.set(streamId, {
                      cascadeId,
                      sock,
                      stdBounds,
                      pageBounds: boundsObj,
                      hasReceivedData: false,
                      maxTotalSteps: -1,
                      lastDataAt: 0,
                    });
                    let adoptedPreId = null;
                    if (stdBounds) {
                      for (const [pid, info] of prefetchStreams.entries()) {
                        if (info.sock === sock && info.cascadeId === cascadeId && !info.adoptedId) {
                          info.adoptedId = streamId;
                          if (info.timer) {
                            nativeClearTimeout(info.timer);
                            info.timer = 0;
                          }
                          streamAliases.set(pid, streamId);
                          reverseAliases.set(streamId, pid);
                          adoptedPreId = pid;
                          break;
                        }
                      }
                    }
                    activeStateStreams.set(streamId, { cascadeId, captured: false, sock, stdBounds });
                    if (stdBounds) {
                      const highWater = convoHighWaterSteps.get(cascadeId) ?? -1;
                      const isUsableCached = (payload) => {
                        if (!payload) return false;
                        const m = extractConvoStepMeta(payload);
                        if (m.isEmpty || !m.isFullSnapshot) return false;
                        if (highWater >= 0 && m.totalSteps !== null && m.totalSteps < highWater) return false;
                        return true;
                      };
                      const ramCached = convoSnapshotCache.get(cascadeId);
                      const bootCached = ramCached && Date.now() - ramCached.at < CONVO_CACHE_TTL_MS
                        ? ramCached.payload
                        : agyIdbCache.getBoot('convo:' + cascadeId);
                      if (isUsableCached(bootCached)) {
                        queueMicrotask(() => {
                          if (sock.readyState === 1 && activeStateStreams.has(streamId)) {
                            sock._dispatchDirectMessage(JSON.stringify({ streamId, type: 'data', payload: bootCached }));
                          }
                        });
                      } else {
                        agyIdbCache.getConvoAsync(cascadeId).then((idbCached) => {
                          if (!isUsableCached(idbCached) || sock.readyState !== 1) return;
                          const entry = activeStateStreams.get(streamId);
                          if (entry && !entry.captured) {
                            sock._dispatchDirectMessage(JSON.stringify({ streamId, type: 'data', payload: idbCached }));
                          }
                        });
                      }
                    }
                    if (adoptedPreId) return;
                  }
                } catch {}
              }
              probeActiveSocket(6000, { timeoutMs: 1500 });
            } else if (data.includes('"type":"cancel"')) {
              try {
                const parsed = JSON.parse(data);
                if (parsed?.streamId) {
                  openControlStreams.delete(parsed.streamId);
                  openStateStreams.delete(parsed.streamId);
                  activeStateStreams.delete(parsed.streamId);
                  liveSummaryStreams.delete(parsed.streamId);
                  if (reverseAliases.has(parsed.streamId)) {
                    const preId = reverseAliases.get(parsed.streamId);
                    reverseAliases.delete(parsed.streamId);
                    streamAliases.delete(preId);
                    if (bootSumState && bootSumState.adoptedId === parsed.streamId) {
                      if (bootSumState.timer) nativeClearTimeout(bootSumState.timer);
                      if (bootSumState.deferredTimer) nativeClearTimeout(bootSumState.deferredTimer);
                      bootSumState = null;
                    }
                    if (prefetchStreams.has(preId)) {
                      const preInfo = prefetchStreams.get(preId);
                      if (preInfo?.timer) nativeClearTimeout(preInfo.timer);
                      prefetchStreams.delete(preId);
                    }
                    return sock._rawSend(JSON.stringify({ ...parsed, streamId: preId }));
                  }
                }
              } catch {}
            }
          }
          return sock._rawSend(data);
        };
      }
      return sock;
    };

    let earlyWt = null;
    let earlyCleanupTimer = 0;
    const clearEarlyTimer = () => {
      if (earlyCleanupTimer) {
        nativeClearTimeout(earlyCleanupTimer);
        earlyCleanupTimer = 0;
      }
    };

    earlyWt = createControlSocket(canUseWT && !window.__agyWtDisabled);
    earlyWt.addEventListener('open', () => {
      if (bootCascadeId) {
        startConvoPrefetch(earlyWt, bootCascadeId);
        startBootPrefetches(earlyWt, { deferSummariesMs: 250 });
      } else {
        startBootPrefetches(earlyWt);
      }
    }, { once: true });
    earlyCleanupTimer = nativeSetTimeout(() => {
      earlyCleanupTimer = 0;
      if (earlyWt && !earlyWt._claimed) {
        const stale = earlyWt;
        earlyWt = null;
        try { stale.close(); } catch {}
      }
    }, 15000);

    const WrappedWebSocket = function(url, protocols) {
      if (protocols === undefined) {
        try {
          const targetUrl = new URL(String(url), location.href);
          if (targetUrl.href === earlyWsUrl) {
            if (earlyWt && (earlyWt.readyState === 0 || earlyWt.readyState === 1)) {
              const wt = earlyWt;
              earlyWt = null;
              wt._claimed = true;
              clearEarlyTimer();
              if (wt.readyState === 1) {
                queueMicrotask(() => {
                  if (wt.readyState === 1) wt._fireRaw('open', new Event('open'));
                });
              }
              return trackControlSocket(wt);
            }
            if (standbySocket && (standbySocket.readyState === 0 || standbySocket.readyState === 1)) {
              const sb = standbySocket;
              standbySocket = null;
              sb._claimed = true;
              clearStandby(false);
              if (sb.readyState === 1) {
                queueMicrotask(() => {
                  if (sb.readyState === 1) sb._fireRaw('open', new Event('open'));
                });
              }
              return trackControlSocket(sb);
            }
            const sock = createControlSocket(canUseWT && !window.__agyWtDisabled);
            sock._claimed = true;
            return trackControlSocket(sock);
          }
        } catch {}
      }
      return protocols === undefined ? new NativeWebSocket(url) : new NativeWebSocket(url, protocols);
    };
    WrappedWebSocket.prototype = NativeWebSocket.prototype;
    WrappedWebSocket.CONNECTING = NativeWebSocket.CONNECTING;
    WrappedWebSocket.OPEN = NativeWebSocket.OPEN;
    WrappedWebSocket.CLOSING = NativeWebSocket.CLOSING;
    WrappedWebSocket.CLOSED = NativeWebSocket.CLOSED;
    window.WebSocket = WrappedWebSocket;
  }
