import fs from 'node:fs';
import { CONTEXT_GUID_RE } from './constants.mjs';
import { readJsonBody } from './local-proxy.mjs';
import { buildContentDisposition } from './project-files.mjs';
import { sendCompressedAssetAsync, serveCachedStatic } from './static-cache.mjs';

function sendJsonError(res, status, payload, cookieOpt) {
  if (res.headersSent) return;
  res.writeHead(status, { 'content-type': 'application/json', 'cache-control': 'no-store', ...cookieOpt });
  res.end(typeof payload === 'string' ? payload : JSON.stringify(payload));
}

function sendJson(req, res, payload, cookieOpt) {
  return sendCompressedAssetAsync(
    req,
    res,
    200,
    'application/json; charset=utf-8',
    Buffer.from(JSON.stringify(payload)),
    { 'cache-control': 'no-store', ...cookieOpt },
  );
}

/**
 * Creates the relay-local HTTP route handler for PWA assets, health checks,
 * context plugin endpoints, and Web Push APIs.
 */
export function createLocalRouteHandler({
  localStaticRoutes,
  getTargetPort,
  getContextBridge,
  webPushManager,
  convoSnapshotCache,
  projectScope = null,
  projectFilesManager = null,
  mobileApiHandler = null,
  getMobileAppShellEntry = null,
}) {
  return async function handleLocalRoute(pathname, req, res, authResult) {
    const cookieOpt = authResult.setCookie ? { 'set-cookie': authResult.setCookie } : {};
    const staticEntry = localStaticRoutes.get(pathname);
    if (staticEntry && (req.method === 'GET' || req.method === 'HEAD')) {
      await serveCachedStatic(req, res, staticEntry, authResult.setCookie);
      return true;
    }
    if (mobileApiHandler && pathname.startsWith('/m/api/')) {
      return mobileApiHandler(pathname, req, res, authResult);
    }
    if (
      getMobileAppShellEntry &&
      (req.method === 'GET' || req.method === 'HEAD') &&
      (pathname === '/m' || pathname === '/m/' || pathname.startsWith('/m/c/'))
    ) {
      if (projectScope && pathname.startsWith('/m/c/')) {
        const convoId = pathname.slice('/m/c/'.length).split('/')[0];
        if (CONTEXT_GUID_RE.test(convoId) && (await projectScope.isCascadeBlockedAsync(convoId))) {
          res.writeHead(302, { location: '/m', 'cache-control': 'no-store', ...cookieOpt });
          res.end();
          return true;
        }
      }
      const entry = await getMobileAppShellEntry();
      await serveCachedStatic(req, res, entry, authResult.setCookie);
      return true;
    }
    if (pathname === '/connect-websocket' && (req.method === 'GET' || req.method === 'HEAD') && !req.headers.upgrade) {
      res.writeHead(204, { 'cache-control': 'no-store', 'content-length': '0', ...cookieOpt });
      res.end();
      return true;
    }
    if (pathname === '/relay-health') {
      const port = await getTargetPort(false);
      const ok = port > 0;
      if (projectScope) {
        await projectScope.ensureResolved(false);
      }
      const healthPayload = {
        ok,
        targetPort: port || null,
        ...(projectScope ? { scopeProject: projectScope.getPublicInfo() } : {}),
      };
      const body = Buffer.from(JSON.stringify(healthPayload));
      res.writeHead(ok ? 200 : 503, {
        'content-type': 'application/json',
        'cache-control': 'no-store',
        'content-length': String(body.length),
        ...cookieOpt,
      });
      res.end(req.method === 'HEAD' ? undefined : body);
      return true;
    }
    if (pathname.startsWith('/relay-cache/convo/')) {
      if (req.method !== 'GET' && req.method !== 'HEAD') {
        sendJsonError(res, 405, '{"error":"Method not allowed"}', cookieOpt);
        return true;
      }
      const cascadeId = pathname.slice('/relay-cache/convo/'.length);
      if (!CONTEXT_GUID_RE.test(cascadeId)) {
        sendJsonError(res, 400, { error: 'Invalid conversation ID' }, cookieOpt);
        return true;
      }
      if (projectScope && (await projectScope.isCascadeBlockedAsync(cascadeId))) {
        sendJsonError(res, 403, { error: 'Conversation is outside the allowed project scope' }, cookieOpt);
        return true;
      }
      const buf = convoSnapshotCache ? await convoSnapshotCache.getSnapshot(cascadeId) : null;
      if (!buf) {
        sendJsonError(res, 503, { error: 'Snapshot unavailable' }, cookieOpt);
        return true;
      }
      await sendCompressedAssetAsync(req, res, 200, 'application/json; charset=utf-8', buf, {
        'cache-control': 'no-store',
        ...cookieOpt,
      });
      return true;
    }
    if (pathname === '/relay-plugin/antigravity-context.js') {
      const bridge = await getContextBridge();
      if (!bridge) {
        const fallback = Buffer.from('/* antigravity-context not installed */\n', 'utf8');
        await sendCompressedAssetAsync(req, res, 200, 'application/javascript; charset=utf-8', fallback, {
          'cache-control': 'no-store',
          ...cookieOpt,
        });
        return true;
      }
      const entry = await bridge.getClientScriptEntry();
      await serveCachedStatic(req, res, entry, authResult.setCookie);
      return true;
    }
    if (pathname === '/relay-plugin/antigravity-context/metrics') {
      if (req.method !== 'POST') {
        sendJsonError(res, 405, '{"error":"Method not allowed"}', cookieOpt);
        return true;
      }
      const bridge = await getContextBridge();
      if (!bridge) {
        sendJsonError(res, 404, '{"error":"antigravity-context not installed"}', cookieOpt);
        return true;
      }
      try {
        const input = await readJsonBody(req, 4096);
        await sendJson(req, res, await bridge.getMetrics(input), cookieOpt);
      } catch (err) {
        sendJsonError(
          res,
          400,
          { connection: 'offline', error: err?.message || 'Metrics unavailable', speed: null, groups: [] },
          cookieOpt,
        );
      }
      return true;
    }
    if (pathname === '/relay-plugin/antigravity-context/preferences') {
      const bridge = await getContextBridge();
      if (!bridge) {
        sendJsonError(res, 404, '{"error":"antigravity-context not installed"}', cookieOpt);
        return true;
      }
      try {
        if (req.method === 'GET' || req.method === 'POST') {
          const data =
            req.method === 'GET' ? await bridge.getPreferences() : await bridge.setPreferences(await readJsonBody(req, 1024));
          await sendJson(req, res, data, cookieOpt);
          return true;
        }
        sendJsonError(res, 405, '{"error":"Method not allowed"}', cookieOpt);
      } catch (err) {
        sendJsonError(res, 400, { error: err?.message || 'Preferences error' }, cookieOpt);
      }
      return true;
    }
    if (pathname === '/relay-push/vapid-public-key') {
      if (req.method !== 'GET' && req.method !== 'HEAD') {
        sendJsonError(res, 405, '{"error":"Method not allowed"}', cookieOpt);
        return true;
      }
      const body = Buffer.from(JSON.stringify({ supported: true, publicKey: webPushManager.getPublicKey() }));
      res.writeHead(200, {
        'content-type': 'application/json; charset=utf-8',
        'cache-control': 'no-store',
        'content-length': String(body.length),
        ...cookieOpt,
      });
      res.end(req.method === 'HEAD' ? undefined : body);
      return true;
    }
    if (pathname === '/relay-push/status') {
      try {
        const input = req.method === 'POST' ? await readJsonBody(req, 4096) : {};
        const currentEndpoint = typeof input?.endpoint === 'string' ? input.endpoint : '';
        const devices = webPushManager.listDevices(currentEndpoint);
        await sendJson(
          req,
          res,
          {
            publicKey: webPushManager.getPublicKey(),
            count: devices.length,
            devices,
            currentSubscribed: devices.some((d) => d.isCurrent),
            monitorActive: webPushManager.isMonitorActive(),
          },
          cookieOpt,
        );
      } catch (err) {
        sendJsonError(res, 400, { error: err?.message || 'Invalid status request' }, cookieOpt);
      }
      return true;
    }
    if (pathname === '/relay-push/subscribe') {
      if (req.method !== 'POST') {
        sendJsonError(res, 405, '{"error":"Method not allowed"}', cookieOpt);
        return true;
      }
      try {
        const input = await readJsonBody(req, 16384);
        const result = webPushManager.subscribe({
          subscription: input?.subscription,
          deviceLabel: typeof input?.deviceLabel === 'string' ? input.deviceLabel : '',
          userAgent: String(req.headers['user-agent'] || ''),
        });
        await sendJson(
          req,
          res,
          {
            ok: true,
            ...result,
            devices: webPushManager.listDevices(input?.subscription?.endpoint || ''),
          },
          cookieOpt,
        );
      } catch (err) {
        sendJsonError(res, 400, { error: err?.message || 'Subscribe failed' }, cookieOpt);
      }
      return true;
    }
    if (pathname === '/relay-push/unsubscribe') {
      if (req.method !== 'POST') {
        sendJsonError(res, 405, '{"error":"Method not allowed"}', cookieOpt);
        return true;
      }
      try {
        const input = await readJsonBody(req, 4096);
        const result = webPushManager.unsubscribe({
          endpoint: typeof input?.endpoint === 'string' ? input.endpoint : '',
          id: typeof input?.id === 'string' ? input.id : '',
        });
        await sendJson(req, res, { ok: true, ...result, devices: webPushManager.listDevices() }, cookieOpt);
      } catch (err) {
        sendJsonError(res, 400, { error: err?.message || 'Unsubscribe failed' }, cookieOpt);
      }
      return true;
    }
    if (pathname === '/relay-push/test') {
      if (req.method !== 'POST') {
        sendJsonError(res, 405, '{"error":"Method not allowed"}', cookieOpt);
        return true;
      }
      try {
        const input = await readJsonBody(req, 4096);
        const summary = await webPushManager.broadcast(
          {
            type: 'test',
            force: true,
            title: typeof input?.title === 'string' && input.title.trim() ? input.title.trim() : 'Antigravity 测试通知',
            body:
              typeof input?.body === 'string' && input.body.trim()
                ? input.body.trim()
                : '后台静默 Web Push 推送正常',
            tag: `agy-test-${Date.now()}`,
            url: '/',
          },
          { targetId: typeof input?.id === 'string' ? input.id : '' },
        );
        await sendJson(req, res, { ok: true, ...summary }, cookieOpt);
      } catch (err) {
        sendJsonError(res, 400, { error: err?.message || 'Test push failed' }, cookieOpt);
      }
      return true;
    }
    if (pathname.startsWith('/relay-files/')) {
      if (!projectFilesManager) {
        sendJsonError(res, 404, { error: 'Project files manager unavailable' }, cookieOpt);
        return true;
      }
      const reqUrl = new URL(req.url || pathname, 'https://relay.local');
      const errStatus = (err) => {
        if (Number.isInteger(err?.status)) return err.status;
        const msg = String(err?.message || '').toLowerCase();
        if (msg.includes('traversal') || msg.includes('escapes')) return 403;
        return 400;
      };

      if (pathname === '/relay-files/roots') {
        if (req.method !== 'GET' && req.method !== 'HEAD') {
          sendJsonError(res, 405, { error: 'Method not allowed' }, cookieOpt);
          return true;
        }
        try {
          const force = reqUrl.searchParams.get('refresh') === '1';
          const roots = await projectFilesManager.listRoots(force);
          await sendJson(
            req,
            res,
            {
              scoped: projectFilesManager.isScoped(),
              maxUploadBytes: projectFilesManager.maxUploadBytes,
              roots,
            },
            cookieOpt,
          );
        } catch (err) {
          sendJsonError(res, errStatus(err), { error: err?.message || 'Failed to list roots' }, cookieOpt);
        }
        return true;
      }

      if (pathname === '/relay-files/list') {
        if (req.method !== 'GET' && req.method !== 'HEAD') {
          sendJsonError(res, 405, { error: 'Method not allowed' }, cookieOpt);
          return true;
        }
        try {
          const rootId = reqUrl.searchParams.get('root') || '';
          const relPath = reqUrl.searchParams.get('path') || '';
          const data = await projectFilesManager.listDirectory(rootId, relPath);
          await sendJson(req, res, data, cookieOpt);
        } catch (err) {
          sendJsonError(res, errStatus(err), { error: err?.message || 'Failed to list directory' }, cookieOpt);
        }
        return true;
      }

      if (pathname === '/relay-files/upload') {
        if (req.method !== 'POST') {
          sendJsonError(res, 405, { error: 'Method not allowed' }, cookieOpt);
          return true;
        }
        try {
          const rootId = reqUrl.searchParams.get('root') || '';
          const dir = reqUrl.searchParams.get('dir') || 'auto';
          const headerName = req.headers['x-relay-filename'];
          let filename = reqUrl.searchParams.get('filename') || '';
          if (!filename && typeof headerName === 'string' && headerName) {
            try {
              filename = decodeURIComponent(headerName);
            } catch {
              filename = headerName;
            }
          }
          const result = await projectFilesManager.saveUploadStream(req, {
            rootId,
            dir,
            filename: filename || 'file',
          });
          await sendJson(req, res, { ok: true, ...result }, cookieOpt);
        } catch (err) {
          sendJsonError(res, errStatus(err), { error: err?.message || 'Upload failed' }, cookieOpt);
        }
        return true;
      }

      if (pathname === '/relay-files/download') {
        if (req.method !== 'GET' && req.method !== 'HEAD') {
          sendJsonError(res, 405, { error: 'Method not allowed' }, cookieOpt);
          return true;
        }
        try {
          const rootId = reqUrl.searchParams.get('root') || '';
          const relPath = reqUrl.searchParams.get('path') || '';
          const inline = reqUrl.searchParams.get('inline') === '1';
          const fileInfo = await projectFilesManager.resolveDownloadFile(rootId, relPath);
          const total = fileInfo.size;
          const commonHeaders = {
            'content-type': fileInfo.mimeType,
            'content-disposition': buildContentDisposition(fileInfo.name, inline),
            'accept-ranges': 'bytes',
            'cache-control': 'no-store',
            'x-content-type-options': 'nosniff',
            ...cookieOpt,
          };

          const rangeHeader = typeof req.headers.range === 'string' ? req.headers.range : '';
          const rangeMatch = /^bytes=(\d*)-(\d*)$/i.exec(rangeHeader.trim());
          if (rangeMatch && total > 0) {
            let start = rangeMatch[1] ? Number(rangeMatch[1]) : 0;
            let end = rangeMatch[2] ? Number(rangeMatch[2]) : total - 1;
            if (!rangeMatch[1] && rangeMatch[2]) {
              const suffixLen = Number(rangeMatch[2]);
              start = Math.max(0, total - suffixLen);
              end = total - 1;
            }
            if (!Number.isInteger(start) || !Number.isInteger(end) || start < 0 || start >= total || start > end) {
              res.writeHead(416, { 'content-range': `bytes */${total}`, ...cookieOpt });
              res.end();
              return true;
            }
            end = Math.min(end, total - 1);
            res.writeHead(206, {
              ...commonHeaders,
              'content-range': `bytes ${start}-${end}/${total}`,
              'content-length': String(end - start + 1),
            });
            if (req.method === 'HEAD') {
              res.end();
              return true;
            }
            const stream = fs.createReadStream(fileInfo.fullPath, { start, end });
            stream.on('error', () => {
              if (!res.destroyed) res.destroy();
            });
            res.once('close', () => stream.destroy());
            stream.pipe(res);
            return true;
          }

          res.writeHead(200, {
            ...commonHeaders,
            'content-length': String(total),
          });
          if (req.method === 'HEAD') {
            res.end();
            return true;
          }
          const stream = fs.createReadStream(fileInfo.fullPath);
          stream.on('error', () => {
            if (!res.destroyed) res.destroy();
          });
          res.once('close', () => stream.destroy());
          stream.pipe(res);
        } catch (err) {
          sendJsonError(res, errStatus(err), { error: err?.message || 'Download failed' }, cookieOpt);
        }
        return true;
      }

      if (pathname === '/relay-files/mkdir') {
        if (req.method !== 'POST') {
          sendJsonError(res, 405, { error: 'Method not allowed' }, cookieOpt);
          return true;
        }
        try {
          const input = await readJsonBody(req, 4096);
          const result = await projectFilesManager.makeDirectory(
            typeof input?.root === 'string' ? input.root : '',
            typeof input?.path === 'string' ? input.path : '',
            typeof input?.name === 'string' ? input.name : '',
          );
          await sendJson(req, res, result, cookieOpt);
        } catch (err) {
          sendJsonError(res, errStatus(err), { error: err?.message || 'Create folder failed' }, cookieOpt);
        }
        return true;
      }

      if (pathname === '/relay-files/delete') {
        if (req.method !== 'POST') {
          sendJsonError(res, 405, { error: 'Method not allowed' }, cookieOpt);
          return true;
        }
        try {
          const input = await readJsonBody(req, 4096);
          const result = await projectFilesManager.deleteEntry(
            typeof input?.root === 'string' ? input.root : '',
            typeof input?.path === 'string' ? input.path : '',
          );
          await sendJson(req, res, result, cookieOpt);
        } catch (err) {
          sendJsonError(res, errStatus(err), { error: err?.message || 'Delete failed' }, cookieOpt);
        }
        return true;
      }

      sendJsonError(res, 404, { error: 'Unknown file endpoint' }, cookieOpt);
      return true;
    }
    return false;
  };
}
