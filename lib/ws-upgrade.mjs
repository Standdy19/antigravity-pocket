import net from 'node:net';
import tls from 'node:tls';
import { TCP_KEEPALIVE_MS, WS_CONNECT_TIMEOUT_MS } from './constants.mjs';
import { buildHttp1UpgradeHeaders } from './cli-tls.mjs';
import { parseLocalProxyTarget } from './local-proxy.mjs';
import { attachWebSocketBridge } from '../ws-deflate-bridge.mjs';

/**
 * Creates a lightweight client->upstream WebSocket interceptor that refreshes stale
 * x-codeium-csrf-token / x-antigravity-csrf-token headers on RPC `start` frames using
 * the live language_server token, preventing 401 loops after PWA cached-shell cold starts.
 */
export function createCsrfWsInterceptor({ getTargetInfo, innerInterceptor = null } = {}) {
  if (typeof getTargetInfo !== 'function') {
    return innerInterceptor || null;
  }

  const refreshCsrfInClientText = async (rawText) => {
    if (typeof rawText !== 'string' || !rawText || !rawText.includes('"start"')) {
      return rawText;
    }
    const lower = rawText.toLowerCase();
    if (!lower.includes('csrf-token')) {
      return rawText;
    }
    let info = null;
    try {
      info = await getTargetInfo(false);
      if (!info?.csrfToken) info = await getTargetInfo(true);
    } catch {
      return rawText;
    }
    const liveToken = typeof info?.csrfToken === 'string' ? info.csrfToken : '';
    if (!liveToken) return rawText;

    let msg;
    try {
      msg = JSON.parse(rawText);
    } catch {
      return rawText;
    }
    if (!msg || typeof msg !== 'object' || msg.type !== 'start' || !msg.headers || typeof msg.headers !== 'object') {
      return rawText;
    }
    let changed = false;
    for (const key of Object.keys(msg.headers)) {
      const kLower = key.toLowerCase();
      if (kLower !== 'x-codeium-csrf-token' && kLower !== 'x-antigravity-csrf-token') continue;
      const val = msg.headers[key];
      if (Array.isArray(val)) {
        if (val.length !== 1 || val[0] !== liveToken) {
          msg.headers[key] = [liveToken];
          changed = true;
        }
      } else if (typeof val === 'string' && val !== liveToken) {
        msg.headers[key] = liveToken;
        changed = true;
      }
    }
    return changed ? JSON.stringify(msg) : rawText;
  };

  const interceptor = {
    async onClientMessage(rawText) {
      const refreshed = await refreshCsrfInClientText(rawText);
      if (innerInterceptor?.onClientMessage) {
        return innerInterceptor.onClientMessage(refreshed);
      }
      return { action: 'forward', text: refreshed };
    },
  };

  if (innerInterceptor?.onUpstreamMessage) {
    interceptor.onUpstreamMessage = (rawText) => innerInterceptor.onUpstreamMessage(rawText);
  }
  return interceptor;
}

/**
 * Attaches the HTTP/1.1 WebSocket upgrade handler with local-target routing,
 * RFC 7692 permessage-deflate bridging, and upstream port retry on ECONNREFUSED.
 */
export function attachUpgradeHandler(
  server,
  { auth, opts, getActivePort, getTargetPort, getTargetInfo = null, invalidateTargetCache, projectScope = null },
) {
  server.on('upgrade', async (req, socket, head) => {
    socket.on('error', () => {});
    try {
      socket.setNoDelay(true);
      socket.setKeepAlive(true, TCP_KEEPALIVE_MS);

      const authResult = auth.authenticate(req);
      if (!authResult.ok) {
        socket.write('HTTP/1.1 401 Unauthorized\r\nConnection: close\r\n\r\n');
        socket.destroy();
        return;
      }

      const bridgeUpgrade = (
        proto,
        port,
        reqPath,
        prefix = '',
        onPreConnectRefused = null,
        messageInterceptor = null,
      ) => {
        if (socket.destroyed) return;
        let connected = false;
        let handedOff = false;

        const upstream =
          proto === 'https'
            ? tls.connect({ host: '127.0.0.1', port, rejectUnauthorized: false })
            : net.connect({ host: '127.0.0.1', port });

        const connectTimer = setTimeout(() => {
          if (!connected && !upstream.destroyed) {
            const err = new Error('WebSocket upstream connect timeout');
            err.code = 'ETIMEDOUT';
            upstream.destroy(err);
          }
        }, WS_CONNECT_TIMEOUT_MS);
        connectTimer.unref?.();

        const cleanupBoth = () => {
          clearTimeout(connectTimer);
          if (!socket.destroyed) socket.destroy();
          if (!upstream.destroyed) upstream.destroy();
        };

        const onClientClose = () => {
          clearTimeout(connectTimer);
          if (!upstream.destroyed) upstream.destroy();
        };

        socket.once('error', cleanupBoth);
        socket.once('close', onClientClose);

        upstream.once(proto === 'https' ? 'secureConnect' : 'connect', () => {
          connected = true;
          clearTimeout(connectTimer);
          if (socket.destroyed) {
            upstream.destroy();
            return;
          }
          upstream.setNoDelay(true);
          upstream.setKeepAlive(true, TCP_KEEPALIVE_MS);
          const headers = buildHttp1UpgradeHeaders(req.headers, port, proto, prefix);
          if (messageInterceptor) {
            // Keep upstream WS leg uncompressed when intercepting JSON frames; client leg still uses permessage-deflate
            delete headers['sec-websocket-extensions'];
          }
          let raw = `${req.method} ${reqPath} HTTP/${req.httpVersion}\r\n`;
          for (const [k, v] of Object.entries(headers)) {
            if (v === undefined) continue;
            if (Array.isArray(v)) {
              for (const item of v) raw += `${k}: ${item}\r\n`;
            } else {
              raw += `${k}: ${v}\r\n`;
            }
          }
          raw += '\r\n';
          attachWebSocketBridge({
            req,
            clientSocket: socket,
            upstreamSocket: upstream,
            head,
            rawRequestHeaders: raw,
            onCleanup: cleanupBoth,
            messageInterceptor,
          });
        });

        upstream.on('error', async (err) => {
          clearTimeout(connectTimer);
          try {
            if (!connected && err?.code === 'ECONNREFUSED' && onPreConnectRefused && !socket.destroyed) {
              handedOff = true;
              socket.removeListener('error', cleanupBoth);
              socket.removeListener('close', onClientClose);
              upstream.destroy();
              await onPreConnectRefused();
              return;
            }
          } catch {
            // Fall through to socket/upstream cleanup
          }
          cleanupBoth();
        });

        upstream.once('close', () => {
          clearTimeout(connectTimer);
          if (!handedOff && !socket.destroyed) socket.destroy();
        });
      };

      const localTarget = parseLocalProxyTarget(req.url, req.headers.referer, getActivePort());
      if (localTarget) {
        bridgeUpgrade(localTarget.proto, localTarget.port, localTarget.upstreamPath, localTarget.prefix);
        return;
      }

      const targetPort = await getTargetPort(false);
      if (!targetPort) {
        if (!socket.destroyed) {
          socket.write('HTTP/1.1 503 Service Unavailable\r\nConnection: close\r\n\r\n');
          socket.destroy();
        }
        return;
      }

      const reqPathname = String(req.url || '/').split('?')[0];

      // Enforce Phone B project-scope isolation on real-time /voice/ws upgrades
      if (projectScope && reqPathname === '/voice/ws') {
        const reqUrl = new URL(req.url || '/voice/ws', 'https://relay.local');
        const cid = (reqUrl.searchParams.get('conversation_id') || '').trim();
        if (!cid || (await projectScope.isCascadeBlockedAsync(cid))) {
          if (!socket.destroyed) {
            socket.write('HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n');
            socket.destroy();
          }
          return;
        }
      }

      const makeInterceptor = () => {
        if (reqPathname !== '/connect-websocket') return null;
        const scopeInterceptor = projectScope ? projectScope.createWsInterceptor() : null;
        return createCsrfWsInterceptor({ getTargetInfo, innerInterceptor: scopeInterceptor });
      };

      bridgeUpgrade(
        'https',
        targetPort,
        req.url,
        '',
        async () => {
          try {
            if (opts.targetPort > 0) {
              if (!socket.destroyed) socket.destroy();
              return;
            }
            invalidateTargetCache();
            const refreshed = await getTargetPort(true);
            if (refreshed > 0 && !socket.destroyed) {
              bridgeUpgrade('https', refreshed, req.url, '', null, makeInterceptor());
            } else if (!socket.destroyed) {
              socket.write('HTTP/1.1 503 Service Unavailable\r\nConnection: close\r\n\r\n');
              socket.destroy();
            }
          } catch {
            if (!socket.destroyed) socket.destroy();
          }
        },
        makeInterceptor(),
      );
    } catch {
      if (!socket.destroyed) socket.destroy();
    }
  });
}
