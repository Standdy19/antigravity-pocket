import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { pathToFileURL } from 'node:url';
import vm from 'node:vm';
import zlib from 'node:zlib';

import {
  createMobileApiHandler,
  normalizeStateUpdate,
  normalizeStep,
  normalizeSummary,
} from './lib/mobile-api.mjs';
import { parseOfficePreview } from './lib/office-preview.mjs';
import { createProjectFilesManager } from './lib/project-files.mjs';
import { createProjectScope } from './lib/project-scope.mjs';
import { attachUpgradeHandler } from './lib/ws-upgrade.mjs';
import {
  MOBILE_APP_CSS,
  MOBILE_APP_JS,
  renderMobileAppHtml,
  renderMobileManifest,
  SW_JS,
} from './mobile-assets.mjs';

test('MOBILE_APP_JS parses cleanly, stays ultra-lightweight, and renders valid shell & manifest', () => {
  assert.doesNotThrow(() => new vm.Script(MOBILE_APP_JS, { filename: 'mobile-app.js' }));
  assert.ok(Buffer.byteLength(MOBILE_APP_JS, 'utf8') < 292 * 1024, 'Expected MOBILE_APP_JS raw < 292 KB');
  assert.ok(zlib.brotliCompressSync(Buffer.from(MOBILE_APP_JS)).length < 58 * 1024, 'Expected MOBILE_APP_JS brotli < 58 KB');
  assert.ok(Buffer.byteLength(MOBILE_APP_CSS, 'utf8') < 76 * 1024, 'Expected MOBILE_APP_CSS raw < 76 KB');
  assert.ok(zlib.brotliCompressSync(Buffer.from(MOBILE_APP_CSS)).length < 16 * 1024, 'Expected MOBILE_APP_CSS brotli < 16 KB');

  const manifest = JSON.parse(renderMobileManifest());
  assert.equal(manifest.start_url, '/m');
  assert.equal(manifest.display, 'standalone');

  const html = renderMobileAppHtml({
    cssUrl: '/m/app.css?v=11111111',
    jsUrl: '/m/app.js?v=22222222',
    scopeInfo: { id: 'proj-1', name: 'Demo Shared Project', scopeKey: '2-087abc4a' },
  });
  assert.ok(html.includes('/m/app.css?v=11111111'));
  assert.ok(html.includes('/m/app.js?v=22222222'));
  assert.ok(html.includes('window.__AGY_SCOPE_PROJECT__'));
  assert.ok(html.includes('Demo Shared Project'));
  assert.ok(html.includes('id="view-folder"'), 'Expected 3-layer folder view in shell');
  assert.ok(html.includes('id="btn-live-voice"'), 'Expected live voice button in composer');
  assert.ok(html.includes('id="live-voice-dock"'), 'Expected live voice call card in chat view');
  assert.ok(html.includes('id="slash-bar"'), 'Expected quick slash command bar in chat view');
  assert.ok(html.includes('id="side-drawer"'), 'Expected left half-page slide-out drawer');
  assert.ok(html.includes('class="brand-wordmark"'), 'Expected centered brand wordmark');
  assert.ok(html.includes('id="chat-photo-input"'), 'Expected persistent DOM photo file input');
  assert.ok(html.includes('id="pf-files-input"'), 'Expected persistent DOM project files input');
  assert.ok(html.includes('id="btn-split-toggle"'), 'Expected iPadOS Stage Manager split sidebar toggle');
  assert.ok(MOBILE_APP_JS.includes('renderRingGaugeHtml'), 'Expected SVG circular ring quota renderer');
  assert.ok(MOBILE_APP_JS.includes('mediaDraftsByConvo'), 'Expected per-conversation pending media drafts isolation');
});

test('normalizeSummary, normalizeStep, and normalizeStateUpdate produce slim accurate mobile records', () => {
  const sum = normalizeSummary('c-1', {
    summary: '旧摘要',
    annotations: { title: '自定义标题', pinned: true },
    trajectoryMetadata: { projectId: 'p-1' },
    stepCount: 18,
    notFullyIdle: true,
    waitingSteps: [{ stepIndex: 17 }],
    lastModifiedTime: '2026-12-14T09:00:00Z',
  });
  assert.equal(sum.title, '自定义标题');
  assert.equal(sum.pinned, true);
  assert.equal(sum.status, 'waiting');
  assert.equal(sum.waitingCount, 1);
  assert.equal(sum.projectId, 'p-1');

  const userStep = normalizeStep(
    {
      type: 'CORTEX_STEP_TYPE_USER_INPUT',
      status: 'CORTEX_STEP_STATUS_DONE',
      userInput: {
        userResponse: '帮我分析一下',
        media: [{ mimeType: 'image/png', inlineData: 'AAAA' }],
      },
    },
    10,
  );
  assert.equal(userStep.kind, 'user');
  assert.equal(userStep.text, '帮我分析一下');
  assert.equal(userStep.images.length, 1);

  const thinkOnly = normalizeStep(
    {
      type: 'CORTEX_STEP_TYPE_PLANNER_RESPONSE',
      status: 'CORTEX_STEP_STATUS_RUNNING',
      plannerResponse: { thinking: '先检查日志…' },
    },
    11,
  );
  assert.equal(thinkOnly.kind, 'tool');
  assert.equal(thinkOnly.toolType, 'thinking');
  assert.equal(thinkOnly.status, 'running');

  const assistant = normalizeStep(
    {
      type: 'CORTEX_STEP_TYPE_PLANNER_RESPONSE',
      status: 'CORTEX_STEP_STATUS_DONE',
      plannerResponse: { response: '**完成！**', thinking: '思路' },
    },
    12,
  );
  assert.equal(assistant.kind, 'assistant');
  assert.equal(assistant.text, '**完成！**');
  assert.equal(assistant.thinking, '思路');

  const state = normalizeStateUpdate(
    {
      update: {
        conversationId: '00000000-0000-4000-8000-000000000001',
        trajectoryId: 'traj-1',
        status: 'CASCADE_RUN_STATUS_RUNNING',
        turnsUpdate: { totalLength: 1, turns: [{ index: 0, startStepIndex: 0 }] },
        mainTrajectoryUpdate: {
          stepsUpdate: {
            totalLength: 3,
            indices: [0, 1, 2],
            steps: [
              { type: 'CORTEX_STEP_TYPE_USER_INPUT', status: 'CORTEX_STEP_STATUS_DONE', userInput: { userResponse: 'Hi' } },
              {
                type: 'CORTEX_STEP_TYPE_RUN_COMMAND',
                status: 'CORTEX_STEP_STATUS_WAITING',
                runCommand: { proposedCommandLine: 'npm test' },
                requestedInteraction: { runCommand: { commandLine: 'npm test' } },
              },
              {
                type: 'CORTEX_STEP_TYPE_ASK_QUESTION',
                status: 'CORTEX_STEP_STATUS_WAITING',
                askQuestion: {
                  questions: [{ question: '选哪个？', options: [{ id: '1', text: '方案 A' }] }],
                },
              },
            ],
          },
        },
      },
    },
    '00000000-0000-4000-8000-000000000001',
  );
  assert.equal(state.status, 'waiting');
  assert.equal(state.totalSteps, 3);
  assert.equal(state.waitingInteractions.length, 2);
  assert.equal(state.waitingInteractions[0].interactionType, 'runCommand');
  assert.equal(state.waitingInteractions[1].interactionType, 'askQuestion');
});

test('createMobileApiHandler serves boot/SSE/send/interact and enforces Phone B project isolation', async () => {
  const TARGET_PROJ = '33293c19-626b-444d-8d6d-4b067c713952';
  const OTHER_PROJ = '99999999-9999-4999-8999-999999999999';
  const ALLOWED_CID = '11111111-1111-4111-8111-111111111111';
  const FOREIGN_CID = '22222222-2222-4222-8222-222222222222';
  const NEW_CID = '33333333-3333-4333-8333-333333333333';

  const encodeFrame = (obj) => {
    const body = Buffer.from(JSON.stringify(obj), 'utf8');
    const out = Buffer.allocUnsafe(5 + body.length);
    out[0] = 0;
    out.writeUInt32BE(body.length, 1);
    body.copy(out, 5);
    return out;
  };

  let lastStartBody = null;
  let lastSendBody = null;

  const mockLs = http.createServer(async (req, res) => {
    const chunks = [];
    for await (const c of req) chunks.push(c);
    const raw = Buffer.concat(chunks);
    const path = req.url || '';

    if (path.endsWith('/GetUserStatus')) {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(
        JSON.stringify({
          userStatus: {
            name: 'Stan',
            email: 'stan@example.com',
            userTier: { id: 'g1-ultra-lite-tier', name: 'Google AI Ultra' },
            planStatus: {
              planInfo: { planName: 'Pro', monthlyPromptCredits: 50000, monthlyFlowCredits: 150000 },
              availablePromptCredits: 500,
              availableFlowCredits: 100,
            },
            cascadeModelConfigData: {
              clientModelConfigs: [
                {
                  label: 'Gemini 4 Neon (High)',
                  modelId: 'gemini-4-neon-high',
                  modelOrAlias: { model: 'MODEL_PLACEHOLDER_M532' },
                  isRecommended: true,
                  supportsImages: true,
                  quotaInfo: { remainingFraction: 0.91, resetTime: '2026-12-14T17:00:39Z' },
                },
              ],
            },
          },
        }),
      );
      return;
    }
    if (path.endsWith('/RetrieveUserQuotaSummary')) {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(
        JSON.stringify({
          response: {
            groups: [
              {
                displayName: 'Gemini Models',
                buckets: [
                  { bucketId: 'gemini-weekly', displayName: 'Weekly Limit Remaining', window: 'weekly', remainingFraction: 0.806, resetTime: '2026-12-20T08:31:50Z' },
                  { bucketId: 'gemini-5h', displayName: 'Five Hour Limit Remaining', window: '5h', remainingFraction: 0.913, resetTime: '2026-12-14T17:00:39Z' },
                ],
              },
            ],
          },
        }),
      );
      return;
    }
    if (path.endsWith('/GetAvailableModels')) {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(
        JSON.stringify({
          response: {
            models: {
              'gemini-4-neon-high': { maxTokens: 1000000, maxOutputTokens: 65536 },
            },
          },
        }),
      );
      return;
    }
    if (path.endsWith('/ListProjects')) {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ projectIds: [TARGET_PROJ, OTHER_PROJ] }));
      return;
    }
    if (path.endsWith('/ReadProject')) {
      const body = JSON.parse(raw.toString('utf8'));
      const name = body.id === TARGET_PROJ ? 'Demo Shared Project' : '主项目';
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ project: { id: body.id, name, projectResources: { resources: [] } } }));
      return;
    }
    if (path.endsWith('/JetboxSubscribeToSummaries')) {
      res.writeHead(200, { 'content-type': 'application/connect+json' });
      res.write(
        encodeFrame({
          updates: {
            [ALLOWED_CID]: { summary: '共享项目专属对话', trajectoryMetadata: { projectId: TARGET_PROJ }, stepCount: 4 },
            [FOREIGN_CID]: { summary: '私密工作对话', trajectoryMetadata: { projectId: OTHER_PROJ }, stepCount: 9 },
          },
        }),
      );
      return;
    }
    if (path.endsWith('/StreamAgentStateUpdates')) {
      res.writeHead(200, { 'content-type': 'application/connect+json' });
      res.write(
        encodeFrame({
          update: {
            conversationId: ALLOWED_CID,
            trajectoryId: 'traj-ok',
            status: 'CASCADE_RUN_STATUS_IDLE',
            turnsUpdate: { totalLength: 1, turns: [{ index: 0, startStepIndex: 0 }] },
            mainTrajectoryUpdate: {
              stepsUpdate: {
                totalLength: 2,
                indices: [0, 1],
                steps: [
                  { type: 'CORTEX_STEP_TYPE_USER_INPUT', status: 'CORTEX_STEP_STATUS_DONE', userInput: { userResponse: '你好' } },
                  { type: 'CORTEX_STEP_TYPE_PLANNER_RESPONSE', status: 'CORTEX_STEP_STATUS_DONE', plannerResponse: { response: '你好呀！' } },
                ],
              },
            },
          },
        }),
      );
      return;
    }
    if (path.endsWith('/StartCascade')) {
      lastStartBody = JSON.parse(raw.toString('utf8'));
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ cascadeId: NEW_CID }));
      return;
    }
    if (path.endsWith('/SendUserCascadeMessage')) {
      lastSendBody = JSON.parse(raw.toString('utf8'));
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({}));
      return;
    }
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end('{}');
  });

  await new Promise((r) => mockLs.listen(0, '127.0.0.1', r));
  const lsPort = mockLs.address().port;
  const getTargetInfo = async () => ({ port: lsPort, httpPort: lsPort, csrfToken: 'test-csrf' });

  const projectScope = createProjectScope({
    scopeProject: 'Demo Shared Project',
    getTargetInfo,
    log: () => {},
    warn: () => {},
  });
  await projectScope.ensureResolved(true);
  await projectScope.ensureSeeded();

  const handler = createMobileApiHandler({ getTargetInfo, projectScope });
  const apiSrv = http.createServer(async (req, res) => {
    const pathname = (req.url || '/').split('?')[0];
    const handled = await handler(pathname, req, res, { ok: true, setCookie: null });
    if (!handled) {
      res.writeHead(404);
      res.end();
    }
  });
  await new Promise((r) => apiSrv.listen(0, '127.0.0.1', r));
  const apiPort = apiSrv.address().port;

  const reqJson = (method, reqPath, bodyObj = null) =>
    new Promise((resolve, reject) => {
      const payload = bodyObj ? Buffer.from(JSON.stringify(bodyObj), 'utf8') : null;
      const req = http.request(
        {
          hostname: '127.0.0.1',
          port: apiPort,
          method,
          path: reqPath,
          headers: payload ? { 'content-type': 'application/json', 'content-length': String(payload.length) } : {},
        },
        (res) => {
          const chunks = [];
          res.on('data', (c) => chunks.push(c));
          res.on('end', () => resolve({ status: res.statusCode, json: JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}') }));
        },
      );
      req.on('error', reject);
      if (payload) req.write(payload);
      req.end();
    });

  try {
    // 1. Boot returns ONLY scoped project Demo Shared Project + models + live quota & redacts personal email on Phone B
    const boot = await reqJson('GET', '/m/api/boot');
    assert.equal(boot.status, 200);
    assert.equal(boot.json.projects.length, 1);
    assert.equal(boot.json.projects[0].name, 'Demo Shared Project');
    assert.equal(boot.json.models[0].label, 'Gemini 4 Neon (High)');
    assert.equal(boot.json.models[0].maxTokens, 1000000);
    assert.equal(boot.json.models[0].quota.remainingFraction, 0.91);
    assert.equal(boot.json.quotaSummary.groups[0].buckets.length, 2);
    assert.equal(boot.json.plan.tierName, 'Google AI Ultra');
    assert.equal(boot.json.user.email, '', 'Expected personal email redacted on scoped Phone B');

    const quotaRefresh = await reqJson('GET', '/m/api/quota?refresh=1');
    assert.equal(quotaRefresh.status, 200);
    assert.equal(quotaRefresh.json.quotaSummary.groups[0].name, 'Gemini Models');

    // 2. Summaries SSE hides FOREIGN_CID and emits ONLY ALLOWED_CID
    const sumEvent = await new Promise((resolve, reject) => {
      const req = http.get({ hostname: '127.0.0.1', port: apiPort, path: '/m/api/stream/summaries' }, (res) => {
        let txt = '';
        res.on('data', (c) => {
          txt += c.toString('utf8');
          const m = /event: snapshot\ndata: ([^\n]+)\n/.exec(txt);
          if (m) {
            req.destroy();
            resolve(JSON.parse(m[1]));
          }
        });
      });
      req.on('error', reject);
    });
    assert.ok(sumEvent.updates[ALLOWED_CID]);
    assert.equal(sumEvent.updates[FOREIGN_CID], undefined);

    // 3. Convo SSE blocks FOREIGN_CID with 403 and streams ALLOWED_CID cleanly
    const foreignRes = await reqJson('GET', `/m/api/stream/convo/${FOREIGN_CID}`);
    assert.equal(foreignRes.status, 403);

    const convoEvent = await new Promise((resolve, reject) => {
      const req = http.get({ hostname: '127.0.0.1', port: apiPort, path: `/m/api/stream/convo/${ALLOWED_CID}` }, (res) => {
        let txt = '';
        res.on('data', (c) => {
          txt += c.toString('utf8');
          const m = /event: state\ndata: ([^\n]+)\n/.exec(txt);
          if (m) {
            req.destroy();
            resolve(JSON.parse(m[1]));
          }
        });
      });
      req.on('error', reject);
    });
    assert.equal(convoEvent.steps.length, 2);
    assert.equal(convoEvent.steps[1].text, '你好呀！');

    // 4. POST /m/api/send auto-creates scoped convo & blocks sending to FOREIGN_CID
    const sendBlocked = await reqJson('POST', '/m/api/send', { cascadeId: FOREIGN_CID, text: '偷发' });
    assert.equal(sendBlocked.status, 403);

    const startedExplicit = await reqJson('POST', '/m/api/start', { model: 'MODEL_PLACEHOLDER_M532' });
    assert.equal(startedExplicit.status, 200);
    assert.equal(lastStartBody.requestedModel, 'MODEL_PLACEHOLDER_M532');

    const sent = await reqJson('POST', '/m/api/send', {
      text: '新消息',
      model: 'MODEL_PLACEHOLDER_M532',
      images: [{ mimeType: 'image/jpeg', dataBase64: 'AQID' }],
    });
    assert.equal(sent.status, 200);
    assert.equal(sent.json.cascadeId, NEW_CID);
    assert.equal(lastStartBody.projectEnvConfig.projectId, TARGET_PROJ);
    assert.equal(lastStartBody.requestedModel, 'MODEL_PLACEHOLDER_M532');
    assert.equal(lastSendBody.cascadeId, NEW_CID);
    assert.equal(lastSendBody.media.length, 1);
    assert.equal(lastSendBody.cascadeConfig.plannerConfig.planModel, 'MODEL_PLACEHOLDER_M532');

    // 5. GET /m/api/mentions returns slash commands & hides host rules on scoped Phone B
    const mentionsResp = await reqJson('GET', '/m/api/mentions?q=plan');
    assert.equal(mentionsResp.status, 200);
    assert.ok(mentionsResp.json.commands.some((c) => c.cmd === '/plan'));
    assert.equal(mentionsResp.json.rules.length, 0, 'Scoped Phone B must not leak host global rules');

    // 6. POST /m/api/send blocks cross-project @conversation mention, allows scoped @conversation + /slash order
    const blockedMention = await reqJson('POST', '/m/api/send', {
      cascadeId: ALLOWED_CID,
      text: '参考这个',
      mentions: [{ kind: 'conversation', id: FOREIGN_CID, title: '私密工作对话' }],
    });
    assert.equal(blockedMention.status, 403);

    const okMention = await reqJson('POST', '/m/api/send', {
      cascadeId: ALLOWED_CID,
      text: '/plan 继续完善',
      mentions: [{ kind: 'conversation', id: ALLOWED_CID, title: '共享对话' }],
    });
    assert.equal(okMention.status, 200);
    assert.equal(lastSendBody.items[0].text, '/plan ');
    assert.equal(lastSendBody.items[1].item.conversation.id, ALLOWED_CID);
    assert.equal(lastSendBody.items[2].text, ' 继续完善');
  } finally {
    await new Promise((r) => apiSrv.close(r));
    await new Promise((r) => mockLs.close(r));
  }
});

test('SW_JS keeps /m and /m/c/<uuid> isolated from classic APP_SHELL_KEY cache', async () => {
  const listeners = new Map();
  const cachesBacking = new Map([
    [
      'agy-relay-shell-v17',
      new Map([['https://relay.example:8421/__agy_app_shell', new Response('<html>CLASSIC</html>', { status: 200 })]]),
    ],
  ]);

  const makeCacheApi = (map) => ({
    keys: async () => Array.from(map.keys()).map((u) => ({ url: u })),
    match: async (k) => {
      const key = typeof k === 'string' ? k : k?.url;
      if (map.has(key)) return map.get(key).clone();
      for (const [entryUrl, resp] of map.entries()) {
        try {
          const u = new URL(entryUrl);
          if (u.pathname + u.search === key) return resp.clone();
        } catch {}
      }
      return undefined;
    },
    put: async (k, resp) => {
      const key = typeof k === 'string' ? k : k?.url;
      map.set(key.startsWith('/') ? 'https://relay.example:8421' + key : key, resp);
    },
  });

  const sandbox = {
    URL,
    Headers,
    Response,
    AbortController,
    setTimeout,
    clearTimeout,
    atob: (b64) => Buffer.from(b64, 'base64').toString('binary'),
    caches: {
      keys: async () => Array.from(cachesBacking.keys()),
      delete: async (k) => cachesBacking.delete(k),
      open: async (name) => {
        if (!cachesBacking.has(name)) cachesBacking.set(name, new Map());
        return makeCacheApi(cachesBacking.get(name));
      },
    },
    fetch: async (req) => {
      const url = typeof req === 'string' ? req : req.url;
      if (url === '/m' || url.endsWith('/m')) {
        return new Response('<html>MOBILE_FAST_APP</html>', {
          status: 200,
          headers: { 'content-type': 'text/html; charset=utf-8' },
        });
      }
      return new Response('<html>CLASSIC_NET</html>', {
        status: 200,
        headers: { 'content-type': 'text/html; charset=utf-8' },
      });
    },
    self: null,
  };
  sandbox.self = {
    location: { origin: 'https://relay.example:8421' },
    clients: { claim: async () => {}, matchAll: async () => [] },
    skipWaiting: async () => {},
    addEventListener: (type, fn) => listeners.set(type, fn),
  };

  vm.runInNewContext(SW_JS, sandbox);

  let respP = null;
  listeners.get('fetch')({
    request: { method: 'GET', mode: 'navigate', url: 'https://relay.example:8421/m' },
    waitUntil: () => {},
    respondWith: (p) => { respP = p; },
  });
  const served = await respP;
  assert.equal(await served.text(), '<html>MOBILE_FAST_APP</html>');
});

test('normalizeSummary hides workflow/subagent child trajectories and attachUpgradeHandler isolates /voice/ws on Phone B', async () => {
  // 1. Workflow / subagent child conversations must normalize with parentId set so they don't flood project lists
  const wfChild = normalizeSummary('child-1', {
    summary: '你是高精度中文会议录音逐字转写专家...',
    trajectoryMetadata: {
      projectId: 'p-work',
      rootConversationId: 'root-999',
      sourceMetadata: { tool: { conversationId: 'root-999' } },
    },
  });
  assert.equal(wfChild.parentId, 'root-999');

  const topConvo = normalizeSummary('root-999', {
    summary: '会议纪要',
    trajectoryMetadata: { projectId: 'p-work', rootConversationId: 'root-999' },
  });
  assert.equal(topConvo.parentId, '');

  // 2. /voice/ws upgrade must return 403 Forbidden for missing or foreign conversation_id on Phone B
  const ALLOWED_CID = '11111111-1111-4111-8111-111111111111';
  const FOREIGN_CID = '22222222-2222-4222-8222-222222222222';
  const mockProjectScope = {
    isCascadeBlockedAsync: async (cid) => cid !== ALLOWED_CID,
    createWsInterceptor: () => null,
  };

  const relaySrv = http.createServer();
  attachUpgradeHandler(relaySrv, {
    auth: { authenticate: () => ({ ok: true }) },
    opts: { targetPort: 1 },
    getActivePort: () => relaySrv.address().port,
    getTargetPort: async () => 1,
    getTargetInfo: async () => ({ port: 1, csrfToken: 't' }),
    invalidateTargetCache: () => {},
    projectScope: mockProjectScope,
  });
  await new Promise((r) => relaySrv.listen(0, '127.0.0.1', r));
  const relayPort = relaySrv.address().port;

  const probeWsStatus = (reqPath) =>
    new Promise((resolve, reject) => {
      const req = http.request({
        hostname: '127.0.0.1',
        port: relayPort,
        path: reqPath,
        headers: {
          Connection: 'Upgrade',
          Upgrade: 'websocket',
          'Sec-WebSocket-Version': '13',
          'Sec-WebSocket-Key': 'dGhlIHNhbXBsZSBub25jZQ==',
          'Sec-WebSocket-Protocol': 'jetski-voice-proto',
        },
      });
      req.on('response', (res) => {
        res.resume();
        resolve(res.statusCode);
      });
      req.on('error', reject);
      req.end();
    });

  try {
    const missingStatus = await probeWsStatus('/voice/ws?sample_rate=16000');
    assert.equal(missingStatus, 403, 'Expected missing conversation_id on /voice/ws to be 403');

    const foreignStatus = await probeWsStatus(`/voice/ws?conversation_id=${FOREIGN_CID}&sample_rate=16000`);
    assert.equal(foreignStatus, 403, 'Expected foreign conversation_id on /voice/ws to be 403');
  } finally {
    await new Promise((r) => relaySrv.close(r));
  }
});

function buildMinimalZip(entries) {
  const locals = [];
  const centrals = [];
  let offset = 0;
  for (const [name, content] of Object.entries(entries)) {
    const nameBuf = Buffer.from(name, 'utf8');
    const raw = Buffer.isBuffer(content) ? content : Buffer.from(String(content), 'utf8');
    const comp = zlib.deflateRawSync(raw);

    const lh = Buffer.alloc(30);
    lh.writeUInt32LE(0x04034b50, 0);
    lh.writeUInt16LE(20, 4);
    lh.writeUInt16LE(8, 8);
    lh.writeUInt32LE(comp.length, 18);
    lh.writeUInt32LE(raw.length, 22);
    lh.writeUInt16LE(nameBuf.length, 26);
    locals.push(lh, nameBuf, comp);

    const ch = Buffer.alloc(46);
    ch.writeUInt32LE(0x02014b50, 0);
    ch.writeUInt16LE(20, 4);
    ch.writeUInt16LE(20, 6);
    ch.writeUInt16LE(8, 10);
    ch.writeUInt32LE(comp.length, 20);
    ch.writeUInt32LE(raw.length, 24);
    ch.writeUInt16LE(nameBuf.length, 28);
    ch.writeUInt32LE(offset, 42);
    centrals.push(ch, nameBuf);

    offset += lh.length + nameBuf.length + comp.length;
  }
  const cdBuf = Buffer.concat(centrals);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(Object.keys(entries).length, 8);
  eocd.writeUInt16LE(Object.keys(entries).length, 10);
  eocd.writeUInt32LE(cdBuf.length, 12);
  eocd.writeUInt32LE(offset, 16);
  return Buffer.concat([...locals, cdBuf, eocd]);
}

test('Office & PDF preview parses .docx/.xlsx/.pptx/.pdf cleanly and enforces projectScope isolation', async () => {
  const docxBuf = buildMinimalZip({
    'word/document.xml':
      '<w:document><w:body>' +
      '<w:p><w:pPr><w:pStyle w:val="Heading1"/></w:pPr><w:r><w:t>季度汇报</w:t></w:r></w:p>' +
      '<w:p><w:r><w:t>第一段正文 &amp; 要点</w:t></w:r></w:p>' +
      '<w:tbl><w:tr><w:tc><w:p><w:r><w:t>项目</w:t></w:r></w:p></w:tc><w:tc><w:p><w:r><w:t>进度</w:t></w:r></w:p></w:tc></w:tr>' +
      '<w:tr><w:tc><w:p><w:r><w:t>移动预览</w:t></w:r></w:p></w:tc><w:tc><w:p><w:r><w:t>100%</w:t></w:r></w:p></w:tc></w:tr></w:tbl>' +
      '</w:body></w:document>',
  });
  const xlsxBuf = buildMinimalZip({
    'xl/sharedStrings.xml':
      '<sst><si><t>姓名</t></si><si><t>评分</t></si><si><t>张三</t></si><si><t>备注</t></si></sst>',
    'xl/workbook.xml':
      '<workbook><sheets><sheet name="评分明细" r:id="rId1"/><sheet name="汇总" r:id="rId2"/></sheets></workbook>',
    'xl/_rels/workbook.xml.rels':
      '<Relationships>' +
      '<Relationship Id="rId1" Target="worksheets/sheet1.xml"/>' +
      '<Relationship Id="rId2" Target="/xl/worksheets/sheet2.xml"/>' +
      '</Relationships>',
    'xl/worksheets/sheet1.xml':
      '<worksheet><sheetData>' +
      '<row r="1"><c r="A1" t="s"><v>0</v></c><c r="B1" t="s"><v>1</v></c></row>' +
      '<row r="2"><c r="A2" t="s"><v>2</v></c><c r="B2"><v>98.5</v></c></row>' +
      '</sheetData></worksheet>',
    'xl/worksheets/sheet2.xml':
      '<x:worksheet><x:sheetData>' +
      '<x:row r="1"><x:c r="A1" t="inlineStr"><x:is><x:t>总计</x:t></x:is></x:c><x:c r="B1"><x:v>1</x:v></x:c></x:row>' +
      '</x:sheetData></x:worksheet>',
  });
  const pptxBuf = buildMinimalZip({
    'ppt/slides/slide1.xml':
      '<p:sld><p:cSld><p:spTree>' +
      '<p:sp><p:nvSpPr><p:nvPr><p:ph type="title"/></p:nvPr></p:nvSpPr><p:txBody><a:p><a:r><a:t>发布会封面</a:t></a:r></a:p></p:txBody></p:sp>' +
      '<p:sp><p:txBody><a:p><a:r><a:t>核心亮点一</a:t></a:r></a:p></p:txBody></p:sp>' +
      '</p:spTree></p:cSld></p:sld>',
    'ppt/notesSlides/notesSlide1.xml':
      '<p:notes><p:cSld><p:spTree><p:sp><p:txBody><a:p><a:r><a:t>开场 30 秒介绍</a:t></a:r></a:p></p:txBody></p:sp></p:spTree></p:cSld></p:notes>',
  });

  // 1. Parser unit checks
  const docRes = parseOfficePreview(docxBuf, '.docx');
  assert.equal(docRes.kind, 'docx');
  assert.equal(docRes.blocks[0].type, 'heading');
  assert.equal(docRes.blocks[0].text, '季度汇报');
  assert.equal(docRes.blocks[1].text, '第一段正文 & 要点');
  assert.equal(docRes.blocks[2].type, 'table');

  const xlsRes = parseOfficePreview(xlsxBuf, '.xlsx');
  assert.equal(xlsRes.kind, 'xlsx');
  assert.equal(xlsRes.sheets.length, 2);
  assert.equal(xlsRes.sheets[0].name, '评分明细');
  assert.deepEqual(xlsRes.sheets[0].rows[1], ['张三', '98.5']);
  assert.equal(xlsRes.sheets[1].name, '汇总');
  assert.deepEqual(xlsRes.sheets[1].rows[0], ['总计', '1']);

  const pptRes = parseOfficePreview(pptxBuf, '.pptx');
  assert.equal(pptRes.kind, 'pptx');
  assert.equal(pptRes.slides[0].title, '发布会封面');
  assert.deepEqual(pptRes.slides[0].paragraphs, ['核心亮点一']);
  assert.equal(pptRes.slides[0].notes, '开场 30 秒介绍');

  // Misnamed .docx saved as .doc auto-detects ZIP; binary .doc falls back to legacy-office
  assert.equal(parseOfficePreview(docxBuf, '.doc').kind, 'docx');
  assert.equal(parseOfficePreview(Buffer.from('D0CF11E0legacy'), '.doc').kind, 'legacy-office');
  assert.equal(parseOfficePreview(Buffer.from('%PDF-1.7'), '.pdf').kind, 'pdf');

  // 2. HTTP /m/api/artifact & /m/api/file integration + Phone B isolation
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'agy-office-test-'));
  const scopedDir = path.join(tmpDir, 'scoped');
  const outsideDir = path.join(tmpDir, 'outside');
  fs.mkdirSync(scopedDir, { recursive: true });
  fs.mkdirSync(outsideDir, { recursive: true });
  const scopedXlsx = path.join(scopedDir, 'report.xlsx');
  const outsideXlsx = path.join(outsideDir, 'secret.xlsx');
  const scopedPdf = path.join(scopedDir, 'manual.pdf');
  fs.writeFileSync(scopedXlsx, xlsxBuf);
  fs.writeFileSync(outsideXlsx, xlsxBuf);
  fs.writeFileSync(scopedPdf, Buffer.from('%PDF-1.7\n%mock\n'));

  const ALLOWED_CID = '33333333-3333-4333-8333-333333333333';
  const pfManager = createProjectFilesManager({
    staticRoots: [{ id: 'proj-scoped', name: 'Scoped', dir: scopedDir }],
  });
  const scopedApi = createMobileApiHandler({
    getTargetInfo: async () => ({ port: 0, csrfToken: '' }),
    projectScope: {
      isCascadeBlockedAsync: async (cid) => cid !== ALLOWED_CID,
    },
    projectFilesManager: pfManager,
  });

  const srv = http.createServer(async (req, res) => {
    const pathname = (req.url || '/').split('?')[0];
    const handled = await scopedApi(pathname, req, res, { setCookie: '' });
    if (!handled) {
      res.writeHead(404);
      res.end();
    }
  });
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  const port = srv.address().port;

  try {
    // Project-root ?root=&path= Excel preview succeeds
    const r1 = await fetch(`http://127.0.0.1:${port}/m/api/artifact?root=proj-scoped&path=report.xlsx`);
    assert.equal(r1.status, 200);
    const j1 = await r1.json();
    assert.equal(j1.kind, 'xlsx');
    assert.equal(j1.sheets.length, 2);
    assert.ok(j1.downloadUrl.includes('/relay-files/download'));

    // Scoped URI Excel preview & raw /m/api/file succeed
    const uScoped = encodeURIComponent(pathToFileURL(scopedXlsx).href);
    const r2 = await fetch(`http://127.0.0.1:${port}/m/api/artifact?uri=${uScoped}&cascadeId=${ALLOWED_CID}`);
    assert.equal(r2.status, 200);
    const j2 = await r2.json();
    assert.equal(j2.kind, 'xlsx');

    const rPdf = await fetch(
      `http://127.0.0.1:${port}/m/api/file?uri=${encodeURIComponent(pathToFileURL(scopedPdf).href)}&cascadeId=${ALLOWED_CID}`,
    );
    assert.equal(rPdf.status, 200);
    assert.equal(rPdf.headers.get('content-type'), 'application/pdf');
    assert.ok((rPdf.headers.get('content-disposition') || '').startsWith('inline;'));

    // Outside-project URI MUST be blocked with 403 on Phone B!
    const uOut = encodeURIComponent(pathToFileURL(outsideXlsx).href);
    const rBlock = await fetch(`http://127.0.0.1:${port}/m/api/artifact?uri=${uOut}&cascadeId=${ALLOWED_CID}`);
    assert.equal(rBlock.status, 403);
    const rBlockFile = await fetch(`http://127.0.0.1:${port}/m/api/file?uri=${uOut}&cascadeId=${ALLOWED_CID}`);
    assert.equal(rBlockFile.status, 403);
  } finally {
    srv.closeAllConnections?.();
    await new Promise((r) => srv.close(r));
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
