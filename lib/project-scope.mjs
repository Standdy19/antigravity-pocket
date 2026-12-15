import crypto from 'node:crypto';
import http from 'node:http';
import https from 'node:https';
import { Transform } from 'node:stream';
import zlib from 'node:zlib';
import { CONTEXT_GUID_RE } from './constants.mjs';

export const LS_RPC_PREFIX = '/exa.language_server_pb.LanguageServerService/';
export const CONV_RPC_PREFIX = '/product.v1.ConversationService/';
const LS_PREFIX = LS_RPC_PREFIX;
const CONV_PREFIX = CONV_RPC_PREFIX;

const BLOCKED_PROJECT_MUTATIONS = new Set([
  'CreateProject',
  'DeleteProject',
  'UpdateProject',
  'ArchiveProject',
  'UnarchiveProject',
  'AddProjectResource',
  'RemoveProjectResource',
]);

const CONVO_READ_OR_MUTATE_METHODS = new Set([
  'StreamAgentStateUpdates',
  'StreamCascadeReactiveUpdates',
  'SendUserCascadeMessage',
  'DeleteCascadeTrajectory',
  'UpdateConversationAnnotations',
  'CancelCascadeInvocation',
  'ForceStopCascadeTree',
  'GetCascadeTrajectory',
  'GetCascadeTrajectorySteps',
  'GetCascadeTrajectoryGeneratorMetadata',
  'WriteSummary',
  'RevertToCascadeStep',
  'HandleCascadeUserInteraction',
  'QueueUserCascadeMessage',
  'GetConversation',
  'UpdateConversation',
  'DeleteConversation',
  'ArchiveConversation',
  'UnarchiveConversation',
]);

export function extractRpcMethodName(procedureOrPath = '') {
  const clean = String(procedureOrPath || '').split('?')[0];
  const idx = clean.lastIndexOf('/');
  return idx >= 0 ? clean.slice(idx + 1) : clean;
}

export function extractCascadeIdFromPayload(payload) {
  if (!payload || typeof payload !== 'object') return '';
  const raw = payload.conversationId || payload.cascadeId || payload.trajectoryId || '';
  return typeof raw === 'string' ? raw.trim() : '';
}

function callUpstreamJsonRpc(info, rpcPath, bodyObj = {}, timeoutMs = 4000) {
  const useHttp = Number.isInteger(info?.httpPort) && info.httpPort > 0 && info.httpPort <= 65535;
  const port = useHttp ? info.httpPort : Number(info?.port || 0);
  if (!port || !info?.csrfToken) return Promise.resolve(null);

  const reqBuf = Buffer.from(JSON.stringify(bodyObj), 'utf8');
  const transport = useHttp ? http : https;
  const reqOpts = {
    hostname: '127.0.0.1',
    port,
    method: 'POST',
    path: rpcPath,
    headers: {
      'Content-Type': 'application/json',
      'Connect-Protocol-Version': '1',
      'x-codeium-csrf-token': info.csrfToken,
      'x-antigravity-csrf-token': info.csrfToken,
      'Content-Length': String(reqBuf.length),
    },
    ...(useHttp ? {} : { rejectUnauthorized: false }),
  };

  return new Promise((resolve) => {
    let settled = false;
    const done = (val) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve(val);
    };
    const req = transport.request(reqOpts, (res) => {
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => {
        if (res.statusCode !== 200) {
          done(null);
          return;
        }
        try {
          done(JSON.parse(Buffer.concat(chunks).toString('utf8')));
        } catch {
          done(null);
        }
      });
      res.on('error', () => done(null));
    });
    const timer = setTimeout(() => {
      req.destroy();
      done(null);
    }, timeoutMs);
    timer.unref?.();
    req.on('error', () => done(null));
    req.end(reqBuf);
  });
}

function fetchInitialSummariesFrame(info, timeoutMs = 4000, burstIdleMs = 120) {
  const useHttp = Number.isInteger(info?.httpPort) && info.httpPort > 0 && info.httpPort <= 65535;
  const port = useHttp ? info.httpPort : Number(info?.port || 0);
  if (!port || !info?.csrfToken) return Promise.resolve(null);

  const reqPayload = Buffer.from('{}', 'utf8');
  const frame = Buffer.alloc(5 + reqPayload.length);
  frame[0] = 0;
  frame.writeUInt32BE(reqPayload.length, 1);
  reqPayload.copy(frame, 5);

  const transport = useHttp ? http : https;
  const reqOpts = {
    hostname: '127.0.0.1',
    port,
    method: 'POST',
    path: `${LS_PREFIX}JetboxSubscribeToSummaries`,
    headers: {
      'Content-Type': 'application/connect+json',
      'Connect-Protocol-Version': '1',
      'x-codeium-csrf-token': info.csrfToken,
    },
    ...(useHttp ? {} : { rejectUnauthorized: false }),
  };

  return new Promise((resolve) => {
    let settled = false;
    let idleTimer = null;
    const mergedUpdates = Object.create(null);
    const mergedDeletes = new Set();
    let frameCount = 0;

    const buildResult = () => {
      if (frameCount === 0) return null;
      const out = { updates: mergedUpdates };
      if (mergedDeletes.size > 0) out.deletes = [...mergedDeletes];
      return out;
    };

    const done = (val) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (idleTimer) clearTimeout(idleTimer);
      resolve(val);
    };

    const req = transport.request(reqOpts, (res) => {
      if (res.statusCode !== 200) {
        res.resume();
        done(null);
        return;
      }
      let buf = Buffer.alloc(0);
      res.on('data', (chunk) => {
        if (settled) return;
        buf = buf.length === 0 ? chunk : Buffer.concat([buf, chunk]);
        while (buf.length >= 5) {
          const flags = buf[0];
          const len = buf.readUInt32BE(1);
          if (buf.length < 5 + len) break;
          let body = buf.subarray(5, 5 + len);
          buf = buf.subarray(5 + len);
          if (flags & 0x02) {
            done(buildResult());
            req.destroy();
            return;
          }
          try {
            if (flags & 0x01) body = zlib.gunzipSync(body);
            const parsed = JSON.parse(body.toString('utf8'));
            frameCount++;
            if (parsed?.updates && typeof parsed.updates === 'object') {
              for (const [k, v] of Object.entries(parsed.updates)) {
                mergedUpdates[k] = v;
                mergedDeletes.delete(k);
              }
            }
            if (Array.isArray(parsed?.deletes)) {
              for (const id of parsed.deletes) {
                delete mergedUpdates[id];
                mergedDeletes.add(id);
              }
            }
            if (frameCount >= 64) {
              done(buildResult());
              req.destroy();
              return;
            }
            if (idleTimer) clearTimeout(idleTimer);
            idleTimer = setTimeout(() => {
              req.destroy();
              done(buildResult());
            }, burstIdleMs);
            idleTimer.unref?.();
          } catch {
            done(buildResult());
            req.destroy();
            return;
          }
        }
      });
      res.on('end', () => done(buildResult()));
      res.on('error', () => done(buildResult()));
    });
    const timer = setTimeout(() => {
      req.destroy();
      done(buildResult());
    }, timeoutMs);
    timer.unref?.();
    req.on('error', () => done(buildResult()));
    req.end(frame);
  });
}

function getSummaryProjectId(sum) {
  if (!sum || typeof sum !== 'object') return '';
  const pid = sum.trajectoryMetadata?.projectId ?? sum.metadata?.projectId ?? '';
  return typeof pid === 'string' ? pid.trim() : '';
}

function getSummaryParentId(sum) {
  if (!sum || typeof sum !== 'object') return '';
  const parent = sum.trajectoryMetadata?.parentConversationId ?? sum.metadata?.parentConversationId ?? '';
  return typeof parent === 'string' ? parent.trim() : '';
}

/**
 * Creates a server-side project isolation controller for agy-web-relay.
 * When active, clients on this relay instance can ONLY see and interact with
 * a single Antigravity Project and conversations belonging to that Project.
 * All newly started conversations are automatically bound to that Project.
 */
export function createProjectScope({
  scopeProject = '',
  getTargetInfo = null,
  log = console.log,
  warn = console.warn,
} = {}) {
  const rawSpec = String(scopeProject || '').trim();
  if (!rawSpec) return null;

  const isExplicitUuid = CONTEXT_GUID_RE.test(rawSpec);
  const asciiSlug = rawSpec
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 24);
  const specHash = crypto.createHash('sha256').update(rawSpec.toLowerCase()).digest('hex').slice(0, 8);
  const stableScopeKey = isExplicitUuid
    ? rawSpec.toLowerCase()
    : asciiSlug
      ? `${asciiSlug}-${specHash}`
      : `proj-${specHash}`;
  let resolvedProjectId = isExplicitUuid ? rawSpec.toLowerCase() : '';
  let resolvedProjectName = isExplicitUuid ? '' : rawSpec;
  let lastResolveAttemptAt = 0;
  let resolvePromise = null;

  const allowedIds = new Set();
  const foreignIds = new Set();
  const createdByScopeIds = new Set();
  const summaryMetaById = new Map(); // id -> { projectId, parentId }
  let hasSeeded = false;
  let lastSeedAt = 0;
  let seedPromise = null;

  function matchesTargetProject(pid) {
    if (!resolvedProjectId || !pid) return false;
    return pid.toLowerCase() === resolvedProjectId;
  }

  function resolveEffectiveProjectId(id, depth = 0) {
    if (!id || depth > 10) return '';
    const meta = summaryMetaById.get(id);
    if (!meta) return '';
    if (meta.projectId && meta.projectId !== 'outside-of-project') {
      return meta.projectId;
    }
    if (meta.parentId) {
      const parentPid = resolveEffectiveProjectId(meta.parentId, depth + 1);
      if (parentPid) return parentPid;
    }
    return meta.projectId || '';
  }

  function reclassifyAllKnown() {
    if (!resolvedProjectId) return;
    for (const id of summaryMetaById.keys()) {
      const effPid = resolveEffectiveProjectId(id);
      if (matchesTargetProject(effPid)) {
        allowedIds.add(id);
        foreignIds.delete(id);
      } else if (createdByScopeIds.has(id) && !effPid) {
        allowedIds.add(id);
        foreignIds.delete(id);
      } else {
        foreignIds.add(id);
        allowedIds.delete(id);
      }
    }
  }

  function allowCascadeId(cascadeId) {
    if (!cascadeId || typeof cascadeId !== 'string') return;
    const id = cascadeId.trim();
    if (!id) return;
    createdByScopeIds.add(id);
    allowedIds.add(id);
    foreignIds.delete(id);
  }

  function ingestSummaryFrame(payload) {
    if (!payload || typeof payload !== 'object') return;
    const updates = payload.updates && typeof payload.updates === 'object' ? Object.entries(payload.updates) : [];
    const deletes = Array.isArray(payload.deletes) ? payload.deletes : [];

    for (const [id, sum] of updates) {
      if (!id || !sum || typeof sum !== 'object') continue;
      summaryMetaById.set(id, {
        projectId: getSummaryProjectId(sum),
        parentId: getSummaryParentId(sum),
      });
    }

    for (const id of deletes) {
      summaryMetaById.delete(id);
      allowedIds.delete(id);
      foreignIds.delete(id);
      createdByScopeIds.delete(id);
    }

    if (updates.length > 0) {
      hasSeeded = true;
      reclassifyAllKnown();
    }
  }

  function isSummaryAllowed(id, sum) {
    if (!id) return false;
    if (sum && typeof sum === 'object') {
      summaryMetaById.set(id, {
        projectId: getSummaryProjectId(sum),
        parentId: getSummaryParentId(sum),
      });
    }
    if (!resolvedProjectId) return false;
    const effPid = resolveEffectiveProjectId(id);
    if (matchesTargetProject(effPid)) {
      allowedIds.add(id);
      foreignIds.delete(id);
      return true;
    }
    if (createdByScopeIds.has(id) && !effPid) {
      allowedIds.add(id);
      foreignIds.delete(id);
      return true;
    }
    foreignIds.add(id);
    allowedIds.delete(id);
    return false;
  }

  function isCascadeBlocked(cascadeId) {
    if (!cascadeId || typeof cascadeId !== 'string') return false;
    const id = cascadeId.trim();
    if (!id) return false;
    if (!resolvedProjectId) return true; // Fail closed until scoped project is resolved
    if (allowedIds.has(id) || createdByScopeIds.has(id)) return false;
    if (foreignIds.has(id)) return true;
    return hasSeeded;
  }

  async function isCascadeBlockedAsync(cascadeId) {
    if (!cascadeId || typeof cascadeId !== 'string') return false;
    const id = cascadeId.trim();
    if (!id) return false;
    await ensureResolved(false);
    if (!resolvedProjectId) return true;
    if (allowedIds.has(id) || createdByScopeIds.has(id)) return false;
    if (foreignIds.has(id)) return true;
    // Unseen ID: seed or refresh summaries (throttled) so newly PC-created convos or subagents are picked up
    await ensureSeeded({ forceRefreshIfStale: true });
    if (allowedIds.has(id) || createdByScopeIds.has(id)) return false;
    if (foreignIds.has(id)) return true;
    return hasSeeded;
  }

  function isCascadeExplicitlyAllowed(cascadeId) {
    if (!cascadeId || typeof cascadeId !== 'string') return false;
    const id = cascadeId.trim();
    return Boolean(resolvedProjectId && (allowedIds.has(id) || createdByScopeIds.has(id)));
  }

  async function ensureResolved(force = false) {
    if (resolvedProjectId && !force) {
      return resolvedProjectId;
    }
    if (!getTargetInfo) return resolvedProjectId;
    const now = Date.now();
    if (!force && now - lastResolveAttemptAt < 5000 && !resolvePromise) {
      return resolvedProjectId;
    }
    if (!resolvePromise) {
      lastResolveAttemptAt = now;
      resolvePromise = (async () => {
        try {
          let info = await getTargetInfo(false);
          if (!info?.port) info = await getTargetInfo(true);
          if (!info?.port) return resolvedProjectId;

          if (isExplicitUuid) {
            const read = await callUpstreamJsonRpc(info, `${LS_PREFIX}ReadProject`, { id: resolvedProjectId });
            if (read?.project?.name) resolvedProjectName = String(read.project.name);
            return resolvedProjectId;
          }

          const listed = await callUpstreamJsonRpc(info, `${LS_PREFIX}ListProjects`, {});
          const ids = Array.isArray(listed?.projectIds) ? listed.projectIds : [];

          const targetLower = rawSpec.toLowerCase();
          for (const pid of ids) {
            if (!pid) continue;
            if (String(pid).toLowerCase() === targetLower) {
              resolvedProjectId = String(pid).toLowerCase();
              const read = await callUpstreamJsonRpc(info, `${LS_PREFIX}ReadProject`, { id: pid });
              if (read?.project?.name) resolvedProjectName = String(read.project.name);
              reclassifyAllKnown();
              log?.(`[project-scope] Bound to project "${resolvedProjectName || rawSpec}" (${resolvedProjectId})`);
              return resolvedProjectId;
            }
            const read = await callUpstreamJsonRpc(info, `${LS_PREFIX}ReadProject`, { id: pid });
            const pName = typeof read?.project?.name === 'string' ? read.project.name.trim() : '';
            if (pName && pName.toLowerCase() === targetLower) {
              resolvedProjectId = String(pid).toLowerCase();
              resolvedProjectName = pName;
              reclassifyAllKnown();
              log?.(`[project-scope] Bound to project "${resolvedProjectName}" (${resolvedProjectId})`);
              return resolvedProjectId;
            }
          }
          warn?.(`[project-scope] Project "${rawSpec}" not found yet among ${ids.length} host project(s).`);
          return resolvedProjectId;
        } catch (err) {
          warn?.(`[project-scope] Failed to resolve project "${rawSpec}": ${err?.message || err}`);
          return resolvedProjectId;
        } finally {
          resolvePromise = null;
        }
      })();
    }
    return resolvePromise;
  }

  async function ensureSeeded({ forceRefreshIfStale = false } = {}) {
    await ensureResolved(false);
    if (!getTargetInfo) return hasSeeded;
    const stale = forceRefreshIfStale && Date.now() - lastSeedAt > 2000;
    if (hasSeeded && !stale) return true;
    if (!seedPromise) {
      seedPromise = (async () => {
        try {
          let info = await getTargetInfo(false);
          if (!info?.port) info = await getTargetInfo(true);
          if (!info?.port) return hasSeeded;
          const frame = await fetchInitialSummariesFrame(info);
          if (frame) {
            ingestSummaryFrame(frame);
            hasSeeded = true;
            lastSeedAt = Date.now();
            return true;
          }
          return hasSeeded;
        } catch {
          return hasSeeded;
        } finally {
          seedPromise = null;
        }
      })();
    }
    return seedPromise;
  }

  function filterProjectIds(list) {
    if (!Array.isArray(list)) return [];
    if (!resolvedProjectId) return [];
    return list.filter((id) => typeof id === 'string' && id.toLowerCase() === resolvedProjectId);
  }

  function rewriteStartCascadePayload(payload) {
    const base = payload && typeof payload === 'object' ? { ...payload } : {};
    const prevEnv =
      base.projectEnvConfig && typeof base.projectEnvConfig === 'object' ? { ...base.projectEnvConfig } : null;
    const prevMatchesTarget =
      Boolean(prevEnv) &&
      typeof prevEnv.projectId === 'string' &&
      prevEnv.projectId.trim().toLowerCase() === resolvedProjectId;
    const prevHasTargetOneof =
      prevMatchesTarget &&
      (prevEnv.defaultProjectEnvironment !== undefined ||
        (typeof prevEnv.environmentId === 'string' && prevEnv.environmentId.length > 0) ||
        prevEnv.newEnvironmentArgs !== undefined);

    if (prevHasTargetOneof) {
      prevEnv.projectId = resolvedProjectId;
      base.projectEnvConfig = prevEnv;
    } else {
      base.projectEnvConfig = {
        projectId: resolvedProjectId,
        defaultProjectEnvironment: {},
      };
    }
    base.workspaceUris = [];
    base.overrideWorkspaceUris = [];
    if (typeof base.cascadeId === 'string' && base.cascadeId.trim()) {
      allowCascadeId(base.cascadeId.trim());
    }
    return base;
  }

  function filterSummariesPayload(payload, visibleIdsSet = null) {
    const preAllowedDeletes = new Set();
    if (!visibleIdsSet && Array.isArray(payload?.deletes)) {
      for (const id of payload.deletes) {
        if (allowedIds.has(id)) preAllowedDeletes.add(id);
      }
    }
    ingestSummaryFrame(payload);
    const out = {};
    let hasOtherKeys = false;
    for (const [k, v] of Object.entries(payload || {})) {
      if (k !== 'updates' && k !== 'deletes') {
        out[k] = v;
        hasOtherKeys = true;
      }
    }
    let keptUpdates = 0;
    if (payload?.updates && typeof payload.updates === 'object') {
      const filteredUpdates = {};
      for (const [id, sum] of Object.entries(payload.updates)) {
        if (isSummaryAllowed(id, sum)) {
          filteredUpdates[id] = sum;
          if (visibleIdsSet) visibleIdsSet.add(id);
          keptUpdates++;
        }
      }
      out.updates = filteredUpdates;
    }
    let keptDeletes = 0;
    if (Array.isArray(payload?.deletes)) {
      const filteredDeletes = payload.deletes.filter((id) => {
        if (visibleIdsSet) {
          const had = visibleIdsSet.has(id);
          visibleIdsSet.delete(id);
          return had;
        }
        return preAllowedDeletes.has(id);
      });
      if (filteredDeletes.length > 0) {
        out.deletes = filteredDeletes;
        keptDeletes = filteredDeletes.length;
      }
    }
    return { payload: out, keptUpdates, keptDeletes, hasOtherKeys };
  }

  function filterProjectUpdatesPayload(p) {
    if (!p || typeof p !== 'object') return { action: 'forward', payload: p };
    if (p.projectList && typeof p.projectList === 'object') {
      return {
        action: 'forward',
        payload: {
          ...p,
          projectList: {
            ...p.projectList,
            projectIds: filterProjectIds(p.projectList.projectIds),
          },
        },
      };
    }
    if (typeof p.projectUpdatedId === 'string') {
      if (!resolvedProjectId || p.projectUpdatedId.toLowerCase() !== resolvedProjectId) {
        return { action: 'drop' };
      }
      return { action: 'forward', payload: p };
    }
    if (p.update && typeof p.update === 'object') {
      if (p.update.case === 'projectList' && p.update.value) {
        return {
          action: 'forward',
          payload: {
            ...p,
            update: {
              ...p.update,
              value: {
                ...p.update.value,
                projectIds: filterProjectIds(p.update.value.projectIds),
              },
            },
          },
        };
      }
      if (p.update.case === 'projectUpdatedId') {
        if (!resolvedProjectId || String(p.update.value || '').toLowerCase() !== resolvedProjectId) {
          return { action: 'drop' };
        }
      }
    }
    return { action: 'forward', payload: p };
  }

  function filterGetAllTrajectoriesPayload(payload) {
    if (!payload || typeof payload !== 'object') return payload;
    const src = payload.trajectorySummaries;
    if (!src || typeof src !== 'object') return payload;
    const filtered = {};
    for (const [id, sum] of Object.entries(src)) {
      if (isSummaryAllowed(id, sum)) filtered[id] = sum;
    }
    return { ...payload, trajectorySummaries: filtered };
  }

  function filterListConversationsPayload(payload) {
    if (!payload || typeof payload !== 'object') return payload;
    const src = Array.isArray(payload.conversations) ? payload.conversations : [];
    const filtered = src.filter((c) => matchesTargetProject(c?.metadata?.projectId));
    return { ...payload, conversations: filtered };
  }

  function createScopedConnectStreamTransform(method) {
    let buf = Buffer.alloc(0);
    let sentFirst = false;
    const visibleIds = method === 'JetboxSubscribeToSummaries' ? new Set() : null;

    const encodeFrame = (flags, bodyBuf) => {
      const out = Buffer.allocUnsafe(5 + bodyBuf.length);
      out[0] = flags;
      out.writeUInt32BE(bodyBuf.length, 1);
      bodyBuf.copy(out, 5);
      return out;
    };

    return new Transform({
      transform(chunk, _enc, cb) {
        buf = buf.length === 0 ? chunk : Buffer.concat([buf, chunk]);
        (async () => {
          while (buf.length >= 5) {
            const flags = buf[0];
            const len = buf.readUInt32BE(1);
            if (buf.length < 5 + len) break;
            let body = buf.subarray(5, 5 + len);
            buf = buf.subarray(5 + len);

            if (flags & 0x02) {
              // End-of-stream trailer frame — forward as-is (decompress if flagged)
              if (flags & 0x01) {
                try {
                  body = zlib.gunzipSync(body);
                } catch {}
              }
              this.push(encodeFrame(0x02, body));
              continue;
            }

            let parsed = null;
            try {
              const plain = flags & 0x01 ? zlib.gunzipSync(body) : body;
              parsed = JSON.parse(plain.toString('utf8'));
            } catch {
              this.push(encodeFrame(flags, body));
              continue;
            }

            if (method === 'JetboxSubscribeToSummaries') {
              const { payload: filtered, keptUpdates, keptDeletes, hasOtherKeys } = filterSummariesPayload(
                parsed,
                visibleIds,
              );
              if (!sentFirst) {
                sentFirst = true;
                this.push(encodeFrame(0, Buffer.from(JSON.stringify(filtered), 'utf8')));
              } else if (keptUpdates > 0 || keptDeletes > 0 || hasOtherKeys) {
                this.push(encodeFrame(0, Buffer.from(JSON.stringify(filtered), 'utf8')));
              }
            } else if (method === 'ProjectUpdatesStream') {
              if (!resolvedProjectId) await ensureResolved(false);
              const res = filterProjectUpdatesPayload(parsed);
              if (res.action !== 'drop') {
                this.push(encodeFrame(0, Buffer.from(JSON.stringify(res.payload), 'utf8')));
              }
            } else {
              this.push(encodeFrame(0, Buffer.from(JSON.stringify(parsed), 'utf8')));
            }
          }
        })().then(
          () => cb(),
          (err) => cb(err),
        );
      },
      flush(cb) {
        if (buf.length > 0) this.push(buf);
        cb();
      },
    });
  }

  function createWsInterceptor() {
    const streamMeta = new Map(); // streamId -> { method, sentFirst, visibleIds }

    return {
      async onClientMessage(rawText) {
        if (typeof rawText !== 'string' || !rawText) return { action: 'forward', text: rawText };
        let msg;
        try {
          msg = JSON.parse(rawText);
        } catch {
          return { action: 'forward', text: rawText };
        }
        if (!msg || typeof msg !== 'object') return { action: 'forward', text: rawText };

        const streamId = msg.streamId;
        if (msg.type === 'cancel') {
          if (streamId) streamMeta.delete(streamId);
          return { action: 'forward', text: rawText };
        }

        if (msg.type !== 'start') {
          return { action: 'forward', text: rawText };
        }

        await ensureResolved(false);
        const method = extractRpcMethodName(msg.procedure);

        if (BLOCKED_PROJECT_MUTATIONS.has(method)) {
          return {
            action: 'reply',
            messages: [
              JSON.stringify({
                streamId,
                type: 'end',
                statusCode: 403,
                error: 'Project management is disabled on this scoped relay.',
              }),
            ],
          };
        }

        if (method === 'ReadProject') {
          const reqId = typeof msg.payload?.id === 'string' ? msg.payload.id.trim().toLowerCase() : '';
          if (!resolvedProjectId || reqId !== resolvedProjectId) {
            return {
              action: 'reply',
              messages: [
                JSON.stringify({ streamId, type: 'data', payload: { notFoundOnDisk: true } }),
                JSON.stringify({ streamId, type: 'end', statusCode: 200 }),
              ],
            };
          }
          if (streamId) streamMeta.set(streamId, { method });
          return { action: 'forward', text: rawText };
        }

        if (
          method === 'ListProjects' ||
          method === 'ProjectUpdatesStream' ||
          method === 'JetboxSubscribeToSummaries' ||
          method === 'GetAllCascadeTrajectories'
        ) {
          if (streamId) {
            streamMeta.set(streamId, {
              method,
              sentFirst: false,
              visibleIds: method === 'JetboxSubscribeToSummaries' ? new Set() : null,
            });
          }
          return { action: 'forward', text: rawText };
        }

        if (method === 'ListConversations') {
          if (!resolvedProjectId) {
            return {
              action: 'reply',
              messages: [
                JSON.stringify({ streamId, type: 'data', payload: { conversations: [] } }),
                JSON.stringify({ streamId, type: 'end', statusCode: 200 }),
              ],
            };
          }
          const next = {
            ...msg,
            payload: { ...(msg.payload || {}), projectId: resolvedProjectId },
          };
          if (streamId) streamMeta.set(streamId, { method });
          return { action: 'forward', text: JSON.stringify(next) };
        }

        if (method === 'StartCascade') {
          if (!resolvedProjectId) {
            return {
              action: 'reply',
              messages: [
                JSON.stringify({
                  streamId,
                  type: 'end',
                  statusCode: 503,
                  error: `Scoped project "${rawSpec}" is not available on the host.`,
                }),
              ],
            };
          }
          const next = {
            ...msg,
            payload: rewriteStartCascadePayload(msg.payload),
          };
          if (streamId) streamMeta.set(streamId, { method });
          return { action: 'forward', text: JSON.stringify(next) };
        }

        if (method === 'CreateConversation') {
          if (!resolvedProjectId) {
            return {
              action: 'reply',
              messages: [
                JSON.stringify({
                  streamId,
                  type: 'end',
                  statusCode: 503,
                  error: `Scoped project "${rawSpec}" is not available on the host.`,
                }),
              ],
            };
          }
          const next = {
            ...msg,
            payload: { ...(msg.payload || {}), projectId: resolvedProjectId },
          };
          if (streamId) streamMeta.set(streamId, { method });
          return { action: 'forward', text: JSON.stringify(next) };
        }

        const targetCid = extractCascadeIdFromPayload(msg.payload);
        if (targetCid && (CONVO_READ_OR_MUTATE_METHODS.has(method) || CONTEXT_GUID_RE.test(targetCid))) {
          if (await isCascadeBlockedAsync(targetCid)) {
            return {
              action: 'reply',
              messages: [
                JSON.stringify({
                  streamId,
                  type: 'end',
                  statusCode: 403,
                  error: 'Conversation is outside the allowed project scope.',
                }),
              ],
            };
          }
        }

        return { action: 'forward', text: rawText };
      },

      async onUpstreamMessage(rawText) {
        if (typeof rawText !== 'string' || !rawText) return { action: 'forward', text: rawText };
        let msg;
        try {
          msg = JSON.parse(rawText);
        } catch {
          return { action: 'forward', text: rawText };
        }
        if (!msg || typeof msg !== 'object') return { action: 'forward', text: rawText };

        const meta = msg.streamId ? streamMeta.get(msg.streamId) : null;
        if (msg.type === 'end') {
          if (msg.streamId) streamMeta.delete(msg.streamId);
          return { action: 'forward', text: rawText };
        }
        if (msg.type !== 'data' || !meta || !msg.payload || typeof msg.payload !== 'object') {
          return { action: 'forward', text: rawText };
        }

        if (meta.method === 'ListProjects') {
          if (!resolvedProjectId) await ensureResolved(false);
          const nextPayload = {
            ...msg.payload,
            projectIds: filterProjectIds(msg.payload.projectIds),
          };
          return { action: 'forward', text: JSON.stringify({ ...msg, payload: nextPayload }) };
        }

        if (meta.method === 'ReadProject') {
          if (msg.payload?.project?.name && !resolvedProjectName) {
            resolvedProjectName = String(msg.payload.project.name);
          }
          return { action: 'forward', text: rawText };
        }

        if (meta.method === 'ProjectUpdatesStream') {
          if (!resolvedProjectId) await ensureResolved(false);
          const res = filterProjectUpdatesPayload(msg.payload);
          if (res.action === 'drop') return { action: 'drop' };
          if (res.payload === msg.payload) return { action: 'forward', text: rawText };
          return { action: 'forward', text: JSON.stringify({ ...msg, payload: res.payload }) };
        }

        if (meta.method === 'JetboxSubscribeToSummaries') {
          const { payload: filtered, keptUpdates, keptDeletes, hasOtherKeys } = filterSummariesPayload(
            msg.payload,
            meta.visibleIds,
          );
          if (!meta.sentFirst) {
            meta.sentFirst = true;
            return { action: 'forward', text: JSON.stringify({ ...msg, payload: filtered }) };
          }
          if (keptUpdates === 0 && keptDeletes === 0 && !hasOtherKeys) {
            return { action: 'drop' };
          }
          return { action: 'forward', text: JSON.stringify({ ...msg, payload: filtered }) };
        }

        if (meta.method === 'GetAllCascadeTrajectories') {
          const filtered = filterGetAllTrajectoriesPayload(msg.payload);
          if (filtered === msg.payload) return { action: 'forward', text: rawText };
          return { action: 'forward', text: JSON.stringify({ ...msg, payload: filtered }) };
        }

        if (meta.method === 'ListConversations') {
          const filtered = filterListConversationsPayload(msg.payload);
          return { action: 'forward', text: JSON.stringify({ ...msg, payload: filtered }) };
        }

        if (meta.method === 'StartCascade') {
          if (typeof msg.payload?.cascadeId === 'string' && msg.payload.cascadeId.trim()) {
            allowCascadeId(msg.payload.cascadeId.trim());
          }
          return { action: 'forward', text: rawText };
        }

        if (meta.method === 'CreateConversation') {
          const cid = msg.payload?.conversation?.id;
          if (typeof cid === 'string' && cid.trim()) {
            allowCascadeId(cid.trim());
          }
          return { action: 'forward', text: rawText };
        }

        return { action: 'forward', text: rawText };
      },
    };
  }

  function isScopedRpcPath(pathname = '') {
    return pathname.startsWith(LS_PREFIX) || pathname.startsWith(CONV_PREFIX);
  }

  async function inspectHttpRpcPayload(method, payload) {
    await ensureResolved(false);
    if (BLOCKED_PROJECT_MUTATIONS.has(method)) {
      return { action: 'block', status: 403, body: { code: 'permission_denied', message: 'Project management is disabled on this scoped relay.' } };
    }
    if (method === 'ReadProject') {
      const reqId = typeof payload?.id === 'string' ? payload.id.trim().toLowerCase() : '';
      if (!resolvedProjectId || reqId !== resolvedProjectId) {
        return { action: 'reply', status: 200, body: { notFoundOnDisk: true } };
      }
      return { action: 'forward', payload };
    }
    if (method === 'ListConversations') {
      if (!resolvedProjectId) {
        return { action: 'reply', status: 200, body: { conversations: [] } };
      }
      return { action: 'forward', payload: { ...(payload || {}), projectId: resolvedProjectId }, rewritten: true };
    }
    if (method === 'StartCascade') {
      if (!resolvedProjectId) {
        return { action: 'block', status: 503, body: { code: 'unavailable', message: `Scoped project "${rawSpec}" is not available on the host.` } };
      }
      return { action: 'forward', payload: rewriteStartCascadePayload(payload), rewritten: true };
    }
    if (method === 'CreateConversation') {
      if (!resolvedProjectId) {
        return { action: 'block', status: 503, body: { code: 'unavailable', message: `Scoped project "${rawSpec}" is not available on the host.` } };
      }
      return { action: 'forward', payload: { ...(payload || {}), projectId: resolvedProjectId }, rewritten: true };
    }
    const targetCid = extractCascadeIdFromPayload(payload);
    if (targetCid && (CONVO_READ_OR_MUTATE_METHODS.has(method) || CONTEXT_GUID_RE.test(targetCid))) {
      if (await isCascadeBlockedAsync(targetCid)) {
        return { action: 'block', status: 403, body: { code: 'permission_denied', message: 'Conversation is outside the allowed project scope.' } };
      }
    }
    return { action: 'forward', payload };
  }

  async function filterHttpRpcResponse(method, payload) {
    if (!payload || typeof payload !== 'object') return payload;
    if (method === 'ListProjects') {
      if (!resolvedProjectId) await ensureResolved(false);
      return { ...payload, projectIds: filterProjectIds(payload.projectIds) };
    }
    if (method === 'ReadProject') {
      if (payload?.project?.name && !resolvedProjectName) {
        resolvedProjectName = String(payload.project.name);
      }
      return payload;
    }
    if (method === 'GetAllCascadeTrajectories') {
      return filterGetAllTrajectoriesPayload(payload);
    }
    if (method === 'ListConversations') {
      return filterListConversationsPayload(payload);
    }
    if (method === 'StartCascade') {
      if (typeof payload.cascadeId === 'string' && payload.cascadeId.trim()) {
        allowCascadeId(payload.cascadeId.trim());
      }
      return payload;
    }
    if (method === 'CreateConversation') {
      const cid = payload?.conversation?.id;
      if (typeof cid === 'string' && cid.trim()) {
        allowCascadeId(cid.trim());
      }
      return payload;
    }
    return payload;
  }

  const getScopeKey = () => stableScopeKey;

  return {
    rawSpec,
    getProjectId: () => resolvedProjectId,
    getProjectName: () => resolvedProjectName || rawSpec,
    getPublicInfo: () => ({ id: resolvedProjectId, name: resolvedProjectName || rawSpec, scopeKey: getScopeKey() }),
    getScopeKey,
    ensureResolved,
    ensureSeeded,
    allowCascadeId,
    ingestSummaryFrame,
    isSummaryAllowed,
    isCascadeBlocked,
    isCascadeBlockedAsync,
    isCascadeExplicitlyAllowed,
    isBlockedProjectMutation: (method) => BLOCKED_PROJECT_MUTATIONS.has(method),
    isConversationMethod: (method) => CONVO_READ_OR_MUTATE_METHODS.has(method),
    isScopedRpcPath,
    filterProjectIds,
    filterSummariesPayload,
    filterProjectUpdatesPayload,
    filterGetAllTrajectoriesPayload,
    filterListConversationsPayload,
    rewriteStartCascadePayload,
    createScopedConnectStreamTransform,
    inspectHttpRpcPayload,
    filterHttpRpcResponse,
    createWsInterceptor,
  };
}
