import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import {
  createProjectFilesManager,
  createProjectScope,
  injectScopeConfig,
  parseArgs,
} from './agy-web-relay.mjs';
import { createLocalRouteHandler } from './lib/local-routes.mjs';
import {
  buildContentDisposition,
  normalizeRelPath,
  resolveSafePathInRoot,
  sanitizeFilename,
} from './lib/project-files.mjs';
import { renderFilesHtml } from './mobile-assets.mjs';
import {
  attachWebSocketBridge,
  encodeWsFrame,
  inflateWsPayload,
  WsFrameParser,
} from './ws-deflate-bridge.mjs';
import {
  createSummaryNotificationTracker,
  createWebPushManager,
  toBase64Url,
} from './web-push.mjs';

const TARGET_PROJECT_ID = '11111111-1111-4111-8111-111111111111';
const OTHER_PROJECT_ID = '22222222-2222-4222-8222-222222222222';
const ALLOWED_CONVO_ID = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const SUBAGENT_CONVO_ID = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const FOREIGN_CONVO_ID = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';
const OUTSIDE_CONVO_ID = 'dddddddd-dddd-4ddd-8ddd-dddddddddddd';
const NEW_CONVO_ID = 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee';

function makeSummary(projectId, extra = {}) {
  return {
    summary: extra.summary || 'test convo',
    trajectoryMetadata: {
      ...(projectId ? { projectId } : {}),
      ...(extra.parentConversationId ? { parentConversationId: extra.parentConversationId } : {}),
    },
    ...extra.fields,
  };
}

function makeFakeSubscription(endpoint) {
  const ecdh = crypto.createECDH('prime256v1');
  ecdh.generateKeys();
  return {
    endpoint,
    keys: {
      p256dh: toBase64Url(ecdh.getPublicKey()),
      auth: toBase64Url(crypto.randomBytes(16)),
    },
  };
}

function createMockLsServer({ projects, summaries }) {
  const server = http.createServer((req, res) => {
    const chunks = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', () => {
      const url = req.url || '';
      const raw = Buffer.concat(chunks).toString('utf8');
      if (url.endsWith('/ListProjects')) {
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ projectIds: projects.map((p) => p.id) }));
        return;
      }
      if (url.endsWith('/ReadProject')) {
        const body = raw ? JSON.parse(raw) : {};
        const found = projects.find((p) => p.id.toLowerCase() === String(body.id || '').toLowerCase());
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(JSON.stringify(found ? { project: found } : { notFoundOnDisk: true }));
        return;
      }
      if (url.endsWith('/JetboxSubscribeToSummaries')) {
        const payload = Buffer.from(JSON.stringify({ updates: summaries }), 'utf8');
        const frame = Buffer.alloc(5 + payload.length);
        frame[0] = 0;
        frame.writeUInt32BE(payload.length, 1);
        payload.copy(frame, 5);
        res.writeHead(200, { 'content-type': 'application/connect+json' });
        res.end(frame);
        return;
      }
      res.writeHead(404);
      res.end('{}');
    });
  });
  return server;
}

test('parseArgs reads --scope-project flag and AGY_RELAY_SCOPE_PROJECT env', () => {
  const fromEnv = parseArgs([], { AGY_RELAY_SCOPE_PROJECT: '手机B' });
  assert.equal(fromEnv.scopeProject, '手机B');

  const fromFlag = parseArgs(['--scope-project', TARGET_PROJECT_ID, '--port', '8422'], {});
  assert.equal(fromFlag.scopeProject, TARGET_PROJECT_ID);
  assert.equal(fromFlag.port, 8422);

  const unscoped = parseArgs([], {});
  assert.equal(unscoped.scopeProject, '');
});

test('createProjectScope resolves by Chinese name, generates safe stable scopeKey, and auto-binds', async () => {
  const projects = [
    { id: OTHER_PROJECT_ID, name: '主工作区' },
  ];
  const summaries = {
    [ALLOWED_CONVO_ID]: makeSummary(TARGET_PROJECT_ID),
    [FOREIGN_CONVO_ID]: makeSummary(OTHER_PROJECT_ID),
    [OUTSIDE_CONVO_ID]: makeSummary('outside-of-project'),
  };
  const srv = createMockLsServer({ projects, summaries });
  await new Promise((resolve) => srv.listen(0, '127.0.0.1', resolve));
  const { port } = srv.address();

  try {
    const scope = createProjectScope({
      scopeProject: '手机B',
      getTargetInfo: async () => ({ port, httpPort: port, csrfToken: 'tok' }),
      log: () => {},
      warn: () => {},
    });

    assert.match(scope.getScopeKey(), /^[a-z0-9_-]+-[0-9a-f]{8}$/);
    const initialKey = scope.getScopeKey();

    // Pure non-ASCII name gets a clean proj-<hash> key too
    const pureCjkScope = createProjectScope({ scopeProject: '工作区', log: () => {}, warn: () => {} });
    assert.match(pureCjkScope.getScopeKey(), /^proj-[0-9a-f]{8}$/);

    // Before the project exists on host -> fail closed
    assert.equal(await scope.ensureResolved(true), '');
    assert.equal(scope.isCascadeBlocked(ALLOWED_CONVO_ID), true);
    assert.equal(scope.isCascadeBlocked(FOREIGN_CONVO_ID), true);

    // User creates "手机B" project on Windows PC -> resolves cleanly
    projects.push({ id: TARGET_PROJECT_ID, name: '手机B' });
    assert.equal(await scope.ensureResolved(true), TARGET_PROJECT_ID);
    assert.equal(scope.getProjectName(), '手机B');
    assert.equal(scope.getScopeKey(), initialKey); // stable across resolution

    await scope.ensureSeeded();
    assert.equal(await scope.isCascadeBlockedAsync(ALLOWED_CONVO_ID), false);
    assert.equal(await scope.isCascadeBlockedAsync(FOREIGN_CONVO_ID), true);
    assert.equal(await scope.isCascadeBlockedAsync(OUTSIDE_CONVO_ID), true);
    // Unseen random UUID fails closed after seed
    assert.equal(await scope.isCascadeBlockedAsync('99999999-9999-4999-8999-999999999999'), true);
  } finally {
    await new Promise((resolve) => srv.close(resolve));
  }
});

test('WS interceptor isolates projects, summaries, subagents, mutations, and rewrites StartCascade', async () => {
  const scope = createProjectScope({
    scopeProject: TARGET_PROJECT_ID,
    log: () => {},
    warn: () => {},
  });
  const ws = scope.createWsInterceptor();

  // 1. Project mutations are blocked with synthetic 403
  const createRes = await ws.onClientMessage(
    JSON.stringify({
      streamId: 's1',
      type: 'start',
      procedure: '/exa.language_server_pb.LanguageServerService/CreateProject',
      payload: { name: 'rogue' },
    }),
  );
  assert.equal(createRes.action, 'reply');
  const errFrame = JSON.parse(createRes.messages[0]);
  assert.equal(errFrame.statusCode, 403);
  assert.equal(errFrame.type, 'end');

  // 2. ReadProject blocks foreign project and allows target project
  const readForeign = await ws.onClientMessage(
    JSON.stringify({
      streamId: 's2',
      type: 'start',
      procedure: '/exa.language_server_pb.LanguageServerService/ReadProject',
      payload: { id: OTHER_PROJECT_ID },
    }),
  );
  assert.equal(readForeign.action, 'reply');
  assert.deepEqual(JSON.parse(readForeign.messages[0]).payload, { notFoundOnDisk: true });
  assert.equal(JSON.parse(readForeign.messages[1]).type, 'end');

  // 3. ListProjects filters upstream response
  await ws.onClientMessage(
    JSON.stringify({
      streamId: 's3',
      type: 'start',
      procedure: '/exa.language_server_pb.LanguageServerService/ListProjects',
      payload: {},
    }),
  );
  const listUp = await ws.onUpstreamMessage(
    JSON.stringify({
      streamId: 's3',
      type: 'data',
      payload: { projectIds: [OTHER_PROJECT_ID, TARGET_PROJECT_ID] },
    }),
  );
  assert.equal(listUp.action, 'forward');
  assert.deepEqual(JSON.parse(listUp.text).payload.projectIds, [TARGET_PROJECT_ID]);

  // 4. ProjectUpdatesStream filters list and drops foreign projectUpdatedId
  await ws.onClientMessage(
    JSON.stringify({
      streamId: 's4',
      type: 'start',
      procedure: '/exa.language_server_pb.LanguageServerService/ProjectUpdatesStream',
      stream: true,
      payload: {},
    }),
  );
  const puList = await ws.onUpstreamMessage(
    JSON.stringify({
      streamId: 's4',
      type: 'data',
      payload: { projectList: { projectIds: [OTHER_PROJECT_ID, TARGET_PROJECT_ID] } },
    }),
  );
  assert.deepEqual(JSON.parse(puList.text).payload.projectList.projectIds, [TARGET_PROJECT_ID]);

  const puForeign = await ws.onUpstreamMessage(
    JSON.stringify({
      streamId: 's4',
      type: 'data',
      payload: { projectUpdatedId: OTHER_PROJECT_ID },
    }),
  );
  assert.equal(puForeign.action, 'drop');

  const puOwn = await ws.onUpstreamMessage(
    JSON.stringify({
      streamId: 's4',
      type: 'data',
      payload: { projectUpdatedId: TARGET_PROJECT_ID },
    }),
  );
  assert.equal(puOwn.action, 'forward');

  // 5. JetboxSubscribeToSummaries: first frame always delivered even if empty, keeps target + subagent, drops foreign
  await ws.onClientMessage(
    JSON.stringify({
      streamId: 's5',
      type: 'start',
      procedure: '/exa.language_server_pb.LanguageServerService/JetboxSubscribeToSummaries',
      stream: true,
      payload: {},
    }),
  );
  const sumFirst = await ws.onUpstreamMessage(
    JSON.stringify({
      streamId: 's5',
      type: 'data',
      payload: {
        updates: {
          [FOREIGN_CONVO_ID]: makeSummary(OTHER_PROJECT_ID),
          [OUTSIDE_CONVO_ID]: makeSummary('outside-of-project'),
        },
      },
    }),
  );
  assert.equal(sumFirst.action, 'forward');
  assert.deepEqual(JSON.parse(sumFirst.text).payload.updates, {});

  // Subsequent frame with only foreign updates is dropped
  const sumDrop = await ws.onUpstreamMessage(
    JSON.stringify({
      streamId: 's5',
      type: 'data',
      payload: {
        updates: {
          [FOREIGN_CONVO_ID]: makeSummary(OTHER_PROJECT_ID, { summary: 'updated' }),
        },
      },
    }),
  );
  assert.equal(sumDrop.action, 'drop');

  // Frame with target convo + its subagent child (without explicit projectId) keeps both
  const sumKeep = await ws.onUpstreamMessage(
    JSON.stringify({
      streamId: 's5',
      type: 'data',
      payload: {
        updates: {
          [ALLOWED_CONVO_ID]: makeSummary(TARGET_PROJECT_ID),
          [SUBAGENT_CONVO_ID]: makeSummary('', { parentConversationId: ALLOWED_CONVO_ID }),
          [FOREIGN_CONVO_ID]: makeSummary(OTHER_PROJECT_ID),
        },
      },
    }),
  );
  assert.equal(sumKeep.action, 'forward');
  const keptIds = Object.keys(JSON.parse(sumKeep.text).payload.updates).sort();
  assert.deepEqual(keptIds, [ALLOWED_CONVO_ID, SUBAGENT_CONVO_ID].sort());

  // 6. Foreign conversation access is blocked, allowed + subagent permitted
  const foreignAccess = await ws.onClientMessage(
    JSON.stringify({
      streamId: 's6',
      type: 'start',
      procedure: '/exa.language_server_pb.LanguageServerService/StreamAgentStateUpdates',
      payload: { conversationId: FOREIGN_CONVO_ID },
    }),
  );
  assert.equal(foreignAccess.action, 'reply');
  assert.equal(JSON.parse(foreignAccess.messages[0]).statusCode, 403);

  const subagentAccess = await ws.onClientMessage(
    JSON.stringify({
      streamId: 's7',
      type: 'start',
      procedure: '/exa.language_server_pb.LanguageServerService/StreamAgentStateUpdates',
      payload: { conversationId: SUBAGENT_CONVO_ID },
    }),
  );
  assert.equal(subagentAccess.action, 'forward');

  // 7. StartCascade forces target projectEnvConfig + defaultProjectEnvironment and clears workspaceUris
  const startOutside = await ws.onClientMessage(
    JSON.stringify({
      streamId: 's8',
      type: 'start',
      procedure: '/exa.language_server_pb.LanguageServerService/StartCascade',
      payload: {
        cascadeId: NEW_CONVO_ID,
        workspaceUris: ['file:///c:/other/repo'],
        overrideWorkspaceUris: ['file:///c:/other/repo'],
        projectEnvConfig: { projectId: OTHER_PROJECT_ID, environmentId: 'foreign-env' },
      },
    }),
  );
  assert.equal(startOutside.action, 'forward');
  const rewritten = JSON.parse(startOutside.text).payload;
  assert.deepEqual(rewritten.projectEnvConfig, {
    projectId: TARGET_PROJECT_ID,
    defaultProjectEnvironment: {},
  });
  assert.deepEqual(rewritten.workspaceUris, []);
  assert.deepEqual(rewritten.overrideWorkspaceUris, []);

  // Newly started conversation is immediately allowed
  const sendNew = await ws.onClientMessage(
    JSON.stringify({
      streamId: 's9',
      type: 'start',
      procedure: '/exa.language_server_pb.LanguageServerService/SendUserCascadeMessage',
      payload: { cascadeId: NEW_CONVO_ID },
    }),
  );
  assert.equal(sendNew.action, 'forward');

  // StartCascade already targeting TARGET_PROJECT_ID with explicit environmentId preserves environmentId
  const startOwnEnv = await ws.onClientMessage(
    JSON.stringify({
      streamId: 's10',
      type: 'start',
      procedure: '/exa.language_server_pb.LanguageServerService/StartCascade',
      payload: {
        projectEnvConfig: { projectId: TARGET_PROJECT_ID, environmentId: 'env-own-1' },
      },
    }),
  );
  assert.deepEqual(JSON.parse(startOwnEnv.text).payload.projectEnvConfig, {
    projectId: TARGET_PROJECT_ID,
    environmentId: 'env-own-1',
  });
});

for (const offerDeflate of [true, false]) {
  test(`attachWebSocketBridge enforces messageInterceptor end-to-end (deflate=${offerDeflate})`, async () => {
    const scope = createProjectScope({
      scopeProject: TARGET_PROJECT_ID,
      log: () => {},
      warn: () => {},
    });

    const upstreamReceived = [];
    let onUpstreamMsgHook = null;
    const upstreamSockets = new Set();
    const upstreamServer = net.createServer((sock) => {
      upstreamSockets.add(sock);
      sock.once('close', () => upstreamSockets.delete(sock));
      let handshakeDone = false;
      let hsBuf = Buffer.alloc(0);
      const parser = new WsFrameParser((msg) => {
        if (msg.opcode !== 1) return;
        const parsed = JSON.parse(msg.payload.toString('utf8'));
        upstreamReceived.push(parsed);
        onUpstreamMsgHook?.(parsed);
        if (parsed.procedure?.endsWith('/JetboxSubscribeToSummaries')) {
          const resp = JSON.stringify({
            streamId: parsed.streamId,
            type: 'data',
            payload: {
              updates: {
                [ALLOWED_CONVO_ID]: makeSummary(TARGET_PROJECT_ID, { summary: 'A'.repeat(400) }),
                [FOREIGN_CONVO_ID]: makeSummary(OTHER_PROJECT_ID, { summary: 'SECRET_OTHER_PHONE_DATA'.repeat(30) }),
              },
            },
          });
          sock.write(encodeWsFrame({ opcode: 1, masked: false, payload: Buffer.from(resp, 'utf8') }));
        } else if (parsed.procedure?.endsWith('/StartCascade')) {
          const resp = JSON.stringify({
            streamId: parsed.streamId,
            type: 'data',
            payload: { cascadeId: parsed.payload.cascadeId || NEW_CONVO_ID },
          });
          sock.write(encodeWsFrame({ opcode: 1, masked: false, payload: Buffer.from(resp, 'utf8') }));
        }
      });

      sock.on('data', (chunk) => {
        if (!handshakeDone) {
          hsBuf = Buffer.concat([hsBuf, chunk]);
          const idx = hsBuf.indexOf('\r\n\r\n');
          if (idx === -1) return;
          handshakeDone = true;
          sock.write(
            'HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: fake\r\n\r\n',
          );
          const rest = hsBuf.subarray(idx + 4);
          if (rest.length > 0) parser.push(rest);
        } else {
          parser.push(chunk);
        }
      });
    });

    await new Promise((resolve) => upstreamServer.listen(0, '127.0.0.1', resolve));
    const upPort = upstreamServer.address().port;

    const relaySockets = new Set();
    const relayServer = net.createServer((clientSocket) => {
      relaySockets.add(clientSocket);
      clientSocket.once('close', () => relaySockets.delete(clientSocket));
      let hsBuf = Buffer.alloc(0);
      const onHs = (chunk) => {
        hsBuf = Buffer.concat([hsBuf, chunk]);
        const idx = hsBuf.indexOf('\r\n\r\n');
        if (idx === -1) return;
        clientSocket.removeListener('data', onHs);
        const head = hsBuf.subarray(idx + 4);
        const upstreamSocket = net.connect({ host: '127.0.0.1', port: upPort }, () => {
          clientSocket.once('close', () => {
            if (!upstreamSocket.destroyed) upstreamSocket.destroy();
          });
          upstreamSocket.once('close', () => {
            if (!clientSocket.destroyed) clientSocket.destroy();
          });
          attachWebSocketBridge({
            req: {
              headers: offerDeflate ? { 'sec-websocket-extensions': 'permessage-deflate' } : {},
            },
            clientSocket,
            upstreamSocket,
            head,
            rawRequestHeaders:
              'GET /connect-websocket HTTP/1.1\r\nHost: 127.0.0.1\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Key: abc\r\nSec-WebSocket-Version: 13\r\n\r\n',
            onCleanup: () => {
              clientSocket.destroy();
              upstreamSocket.destroy();
            },
            messageInterceptor: scope.createWsInterceptor(),
          });
        });
      };
      clientSocket.on('data', onHs);
    });

    await new Promise((resolve) => relayServer.listen(0, '127.0.0.1', resolve));
    const relayPort = relayServer.address().port;

    try {
      const clientMessages = [];
      let negotiatedHeader = '';

      await new Promise((resolve, reject) => {
        const client = net.connect({ host: '127.0.0.1', port: relayPort }, () => {
          const ext = offerDeflate ? 'Sec-WebSocket-Extensions: permessage-deflate\r\n' : '';
          client.write(
            `GET /connect-websocket HTTP/1.1\r\nHost: 127.0.0.1\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Key: abc\r\nSec-WebSocket-Version: 13\r\n${ext}\r\n`,
          );
        });

        const checkDone = () => {
          if (clientMessages.length >= 3 && upstreamReceived.some((m) => m.streamId === 'm4')) {
            client.destroy();
            resolve();
          }
        };
        onUpstreamMsgHook = checkDone;

        let hsDone = false;
        let hsBuf = Buffer.alloc(0);
        const parser = new WsFrameParser(async (msg) => {
          if (msg.opcode !== 1) return;
          const payload = msg.rsv1 ? await inflateWsPayload(msg.payload) : msg.payload;
          clientMessages.push(JSON.parse(payload.toString('utf8')));
          checkDone();
        });

        client.on('data', (chunk) => {
          if (!hsDone) {
            hsBuf = Buffer.concat([hsBuf, chunk]);
            const idx = hsBuf.indexOf('\r\n\r\n');
            if (idx === -1) return;
            hsDone = true;
            negotiatedHeader = hsBuf.subarray(0, idx).toString('latin1');
            const rest = hsBuf.subarray(idx + 4);
            if (rest.length > 0) parser.push(rest);

            // Send 3 frames back-to-back in ONE TCP write to test strict FIFO + synthetic reply + rewrite
            const f1 = encodeWsFrame({
              opcode: 1,
              masked: true,
              payload: Buffer.from(
                JSON.stringify({
                  streamId: 'm1',
                  type: 'start',
                  procedure: '/exa.language_server_pb.LanguageServerService/DeleteProject',
                  payload: { id: TARGET_PROJECT_ID },
                }),
              ),
            });
            const f2 = encodeWsFrame({
              opcode: 1,
              masked: true,
              payload: Buffer.from(
                JSON.stringify({
                  streamId: 'm2',
                  type: 'start',
                  procedure: '/exa.language_server_pb.LanguageServerService/JetboxSubscribeToSummaries',
                  stream: true,
                  payload: {},
                }),
              ),
            });
            const f3 = encodeWsFrame({
              opcode: 1,
              masked: true,
              payload: Buffer.from(
                JSON.stringify({
                  streamId: 'm3',
                  type: 'start',
                  procedure: '/exa.language_server_pb.LanguageServerService/StartCascade',
                  payload: { cascadeId: NEW_CONVO_ID, workspaceUris: ['file:///bad'] },
                }),
              ),
            });
            const f4 = encodeWsFrame({
              opcode: 1,
              masked: true,
              payload: Buffer.from(
                JSON.stringify({
                  streamId: 'm4',
                  type: 'start',
                  procedure: '/exa.language_server_pb.LanguageServerService/SendUserCascadeMessage',
                  payload: { cascadeId: NEW_CONVO_ID },
                }),
              ),
            });
            client.write(Buffer.concat([f1, f2, f3, f4]));
          } else {
            parser.push(chunk);
          }
        });
        client.on('error', reject);
      });

      assert.equal(negotiatedHeader.includes('permessage-deflate'), offerDeflate);

      // DeleteProject was intercepted synthetically and NEVER reached upstream
      assert.equal(
        upstreamReceived.some((m) => m.streamId === 'm1'),
        false,
      );
      const m1Reply = clientMessages.find((m) => m.streamId === 'm1');
      assert.equal(m1Reply?.statusCode, 403);

      // Summaries only contain ALLOWED_CONVO_ID, never FOREIGN_CONVO_ID
      const m2Data = clientMessages.find((m) => m.streamId === 'm2');
      assert.deepEqual(Object.keys(m2Data?.payload?.updates || {}), [ALLOWED_CONVO_ID]);

      // StartCascade reached upstream rewritten to TARGET_PROJECT_ID and SendUserCascadeMessage followed in FIFO order
      const upStart = upstreamReceived.find((m) => m.streamId === 'm3');
      assert.deepEqual(upStart?.payload?.projectEnvConfig, {
        projectId: TARGET_PROJECT_ID,
        defaultProjectEnvironment: {},
      });
      assert.deepEqual(upStart?.payload?.workspaceUris, []);
      assert.equal(
        upstreamReceived.some((m) => m.streamId === 'm4'),
        true,
      );
    } finally {
      for (const s of relaySockets) s.destroy();
      for (const s of upstreamSockets) s.destroy();
      await new Promise((resolve) => relayServer.close(resolve));
      await new Promise((resolve) => upstreamServer.close(resolve));
    }
  });
}

test('HTTP Connect-JSON stream transform and unary RPC filter enforce project scope', async () => {
  const scope = createProjectScope({
    scopeProject: TARGET_PROJECT_ID,
    log: () => {},
    warn: () => {},
  });

  // Connect-JSON stream transform for JetboxSubscribeToSummaries
  const transform = scope.createScopedConnectStreamTransform('JetboxSubscribeToSummaries');
  const outChunks = [];
  transform.on('data', (c) => outChunks.push(c));

  const encodeConnect = (obj) => {
    const b = Buffer.from(JSON.stringify(obj), 'utf8');
    const f = Buffer.alloc(5 + b.length);
    f[0] = 0;
    f.writeUInt32BE(b.length, 1);
    b.copy(f, 5);
    return f;
  };

  transform.write(
    encodeConnect({
      updates: {
        [ALLOWED_CONVO_ID]: makeSummary(TARGET_PROJECT_ID),
        [FOREIGN_CONVO_ID]: makeSummary(OTHER_PROJECT_ID),
      },
    }),
  );
  transform.write(
    encodeConnect({
      updates: {
        [FOREIGN_CONVO_ID]: makeSummary(OTHER_PROJECT_ID, { summary: 'foreign-update' }),
      },
    }),
  );
  transform.end();
  await new Promise((resolve) => transform.once('end', resolve));

  const merged = Buffer.concat(outChunks);
  const frameLen = merged.readUInt32BE(1);
  assert.equal(merged.length, 5 + frameLen); // 2nd foreign-only frame was dropped!
  const decoded = JSON.parse(merged.subarray(5, 5 + frameLen).toString('utf8'));
  assert.deepEqual(Object.keys(decoded.updates), [ALLOWED_CONVO_ID]);

  // Unary RPC helpers
  const blockedMutation = await scope.inspectHttpRpcPayload('DeleteProject', { id: TARGET_PROJECT_ID });
  assert.equal(blockedMutation.action, 'block');
  assert.equal(blockedMutation.status, 403);

  const blockedForeign = await scope.inspectHttpRpcPayload('GetCascadeTrajectory', { cascadeId: FOREIGN_CONVO_ID });
  assert.equal(blockedForeign.action, 'block');
  assert.equal(blockedForeign.status, 403);

  const filteredList = await scope.filterHttpRpcResponse('ListProjects', {
    projectIds: [OTHER_PROJECT_ID, TARGET_PROJECT_ID],
  });
  assert.deepEqual(filteredList.projectIds, [TARGET_PROJECT_ID]);
});

test('web-push summary filter and separate stateFileName isolate Phone B push notifications', () => {
  const scope = createProjectScope({
    scopeProject: TARGET_PROJECT_ID,
    log: () => {},
    warn: () => {},
  });

  const events = [];
  const tracker = createSummaryNotificationTracker((ev) => events.push(ev), {
    shouldIncludeSummary: (id, sum) => scope.isSummaryAllowed(id, sum),
  });

  // Initial seed: both Phone A and Phone B have running tasks
  tracker.processFrame({
    updates: {
      [ALLOWED_CONVO_ID]: makeSummary(TARGET_PROJECT_ID, { fields: { notFullyIdle: true } }),
      [FOREIGN_CONVO_ID]: makeSummary(OTHER_PROJECT_ID, { fields: { notFullyIdle: true } }),
    },
  });
  assert.equal(events.length, 0);

  // Foreign task finishes -> MUST NOT trigger notification on Phone B!
  tracker.processFrame({
    updates: {
      [FOREIGN_CONVO_ID]: makeSummary(OTHER_PROJECT_ID, { fields: { notFullyIdle: false } }),
    },
  });
  assert.equal(events.length, 0);

  // Target project task finishes -> fires notification
  tracker.processFrame({
    updates: {
      [ALLOWED_CONVO_ID]: makeSummary(TARGET_PROJECT_ID, {
        summary: 'Phone B task',
        fields: { notFullyIdle: false },
      }),
    },
  });
  assert.equal(events.length, 1);
  assert.equal(events[0].cascadeId, ALLOWED_CONVO_ID);

  // Separate stateFileName keeps Phone A and Phone B subscriptions isolated on disk
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'agy-scope-push-'));
  try {
    const mgrA = createWebPushManager({ configDir: tmpDir, log: () => {} });
    const mgrB = createWebPushManager({
      configDir: tmpDir,
      stateFileName: `web-push-scope-${scope.getScopeKey()}.json`,
      shouldIncludeSummary: (id, sum) => scope.isSummaryAllowed(id, sum),
      log: () => {},
    });
    mgrA.subscribe({ subscription: makeFakeSubscription('https://push.example/phone-a'), deviceLabel: 'Phone A' });
    mgrB.subscribe({ subscription: makeFakeSubscription('https://push.example/phone-b'), deviceLabel: 'Phone B' });

    assert.equal(mgrA.listDevices().length, 1);
    assert.equal(mgrA.listDevices()[0].deviceLabel, 'Phone A');
    assert.equal(mgrB.listDevices().length, 1);
    assert.equal(mgrB.listDevices()[0].deviceLabel, 'Phone B');
    mgrA.dispose();
    mgrB.dispose();
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('injectScopeConfig safely injects window.__AGY_SCOPE_PROJECT__ inside <head>', () => {
  const html = '<!doctype html><html><head><title>App</title></head><body></body></html>';
  const patched = injectScopeConfig(html, { id: TARGET_PROJECT_ID, name: '手机B</script>', scopeKey: 'proj-1234' });
  assert.ok(patched.includes('window.__AGY_SCOPE_PROJECT__='));
  assert.equal(patched.includes('</script></script>'), false);
  assert.ok(patched.indexOf('window.__AGY_SCOPE_PROJECT__') < patched.indexOf('<title>'));
});

test('renderFilesHtml inline script parses cleanly with no syntax errors', () => {
  const html = renderFilesHtml();
  const match = /<script>([\s\S]*?)<\/script>/i.exec(html);
  assert.ok(match && match[1]);
  assert.doesNotThrow(() => new Function(match[1]));
});

test('project-files path safety blocks traversal, drive paths, and sanitizes filenames', () => {
  assert.equal(sanitizeFilename('../../etc/passwd'), 'passwd');
  assert.equal(sanitizeFilename('财务<报表>:1?.xlsx'), '财务_报表__1_.xlsx');
  assert.equal(sanitizeFilename('CON.txt'), '_CON.txt');
  assert.equal(normalizeRelPath('uploads\\2026-12-07/a.pdf'), 'uploads/2026-12-07/a.pdf');
  assert.throws(() => normalizeRelPath('../secret.txt'), /traversal/i);
  assert.throws(() => normalizeRelPath('C:\\Windows\\win.ini'), /Invalid relative path/i);
  assert.throws(() => normalizeRelPath('/etc/passwd'), /Invalid relative path/i);

  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'agy-pf-safe-'));
  try {
    const ok = resolveSafePathInRoot(tmpRoot, 'uploads/test.txt');
    assert.equal(ok.relPath, 'uploads/test.txt');
    assert.ok(ok.fullPath.startsWith(path.resolve(tmpRoot)));
    assert.throws(() => resolveSafePathInRoot(tmpRoot, '../../outside.txt'));
  } finally {
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  }
});

test('project-files manager enforces project isolation, streaming upload/dedup/limit, Range download, mkdir, and delete', async () => {
  const tmpBase = fs.mkdtempSync(path.join(os.tmpdir(), 'agy-pf-e2e-'));
  const targetDir = path.join(tmpBase, 'shared-project');
  const otherDir = path.join(tmpBase, '其他项目');
  const fallbackDir = path.join(tmpBase, 'inbox');
  fs.mkdirSync(targetDir, { recursive: true });
  fs.mkdirSync(otherDir, { recursive: true });

  const toFileUri = (p) => 'file:///' + encodeURI(p.replace(/\\/g, '/'));
  const projects = [
    { id: TARGET_PROJECT_ID, name: 'Demo Shared Project', projectResources: { resources: [{ folderUri: toFileUri(targetDir) }] } },
    { id: OTHER_PROJECT_ID, name: '工作项目', projectResources: { resources: [{ folderUri: toFileUri(otherDir) }] } },
  ];
  const lsSrv = createMockLsServer({ projects, summaries: {} });
  await new Promise((resolve) => lsSrv.listen(0, '127.0.0.1', resolve));
  const lsPort = lsSrv.address().port;

  try {
    const getTargetInfo = async () => ({ port: lsPort, httpPort: lsPort, csrfToken: 'tok' });
    const scope = createProjectScope({
      scopeProject: 'Demo Shared Project',
      getTargetInfo,
      log: () => {},
      warn: () => {},
    });

    // Scoped (Phone B): ONLY sees Demo Shared Project
    const scopedFiles = createProjectFilesManager({
      projectScope: scope,
      getTargetInfo,
      fallbackBaseDir: fallbackDir,
      maxUploadBytes: 64,
    });
    const scopedRoots = await scopedFiles.listRoots(true);
    assert.equal(scopedRoots.length, 1);
    assert.equal(scopedRoots[0].name, 'Demo Shared Project');
    assert.equal(scopedRoots[0].dir.toLowerCase(), path.resolve(targetDir).toLowerCase());

    // Unscoped (Phone A): sees BOTH projects + mobile-inbox
    const unscopedFiles = createProjectFilesManager({
      projectScope: null,
      getTargetInfo,
      fallbackBaseDir: fallbackDir,
    });
    const allRoots = await unscopedFiles.listRoots(true);
    assert.equal(allRoots.length, 3);
    assert.ok(allRoots.some((r) => r.id === OTHER_PROJECT_ID));
    assert.ok(allRoots.some((r) => r.id === 'mobile-inbox'));

    // Spin up HTTP server wired with createLocalRouteHandler to test real HTTP streaming
    const handleLocalRoute = createLocalRouteHandler({
      localStaticRoutes: new Map(),
      getTargetPort: async () => lsPort,
      getContextBridge: async () => null,
      webPushManager: { getPublicKey: () => '', listDevices: () => [], isMonitorActive: () => false },
      convoSnapshotCache: null,
      projectScope: scope,
      projectFilesManager: scopedFiles,
    });
    const apiSrv = http.createServer((req, res) => {
      const pathname = (req.url || '/').split('?')[0];
      void handleLocalRoute(pathname, req, res, { ok: true, setCookie: null });
    });
    await new Promise((resolve) => apiSrv.listen(0, '127.0.0.1', resolve));
    const apiPort = apiSrv.address().port;

    const reqHttp = (method, reqPath, bodyBuf = null, headers = {}) =>
      new Promise((resolve, reject) => {
        const req = http.request(
          { hostname: '127.0.0.1', port: apiPort, method, path: reqPath, headers },
          (res) => {
            const chunks = [];
            res.on('data', (c) => chunks.push(c));
            res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, body: Buffer.concat(chunks) }));
          },
        );
        req.on('error', reject);
        if (bodyBuf) req.end(bodyBuf);
        else req.end();
      });

    try {
      // 1. Roots endpoint exposes only scoped root
      const rRoots = await reqHttp('GET', '/relay-files/roots');
      assert.equal(rRoots.status, 200);
      const rootsJson = JSON.parse(rRoots.body.toString('utf8'));
      assert.equal(rootsJson.scoped, true);
      assert.equal(rootsJson.roots.length, 1);

      // 2. Upload Chinese filename + collision dedup
      const payload1 = Buffer.from('hello-report-1234567890', 'utf8');
      const up1 = await reqHttp(
        'POST',
        `/relay-files/upload?root=${encodeURIComponent(TARGET_PROJECT_ID)}&dir=auto&filename=${encodeURIComponent('测试报告.txt')}`,
        payload1,
        { 'content-type': 'application/octet-stream' },
      );
      assert.equal(up1.status, 200);
      const up1Json = JSON.parse(up1.body.toString('utf8'));
      assert.equal(up1Json.ok, true);
      assert.equal(up1Json.file.name, '测试报告.txt');
      assert.match(up1Json.file.relPath, /^uploads\/\d{4}-\d{2}-\d{2}\/测试报告\.txt$/);

      const up2 = await reqHttp(
        'POST',
        `/relay-files/upload?root=${encodeURIComponent(TARGET_PROJECT_ID)}&dir=auto&filename=${encodeURIComponent('测试报告.txt')}`,
        payload1,
        { 'content-type': 'application/octet-stream' },
      );
      assert.equal(up2.status, 200);
      assert.equal(JSON.parse(up2.body.toString('utf8')).file.name, '测试报告 (2).txt');

      // 3. Oversized file rejected with 413 and leaves no .part file
      const big = Buffer.alloc(100, 0x41);
      const upBig = await reqHttp(
        'POST',
        `/relay-files/upload?root=${encodeURIComponent(TARGET_PROJECT_ID)}&dir=auto&filename=big.bin`,
        big,
        { 'content-type': 'application/octet-stream' },
      );
      assert.equal(upBig.status, 413);

      // 4. Download full + Range 206
      const dlFull = await reqHttp(
        'GET',
        `/relay-files/download?root=${encodeURIComponent(TARGET_PROJECT_ID)}&path=${encodeURIComponent(up1Json.file.relPath)}`,
      );
      assert.equal(dlFull.status, 200);
      assert.equal(dlFull.body.toString('utf8'), 'hello-report-1234567890');
      assert.equal(dlFull.headers['content-disposition'], buildContentDisposition('测试报告.txt', false));

      const dlRange = await reqHttp(
        'GET',
        `/relay-files/download?root=${encodeURIComponent(TARGET_PROJECT_ID)}&path=${encodeURIComponent(up1Json.file.relPath)}`,
        null,
        { range: 'bytes=0-4' },
      );
      assert.equal(dlRange.status, 206);
      assert.equal(dlRange.body.toString('utf8'), 'hello');

      // 5. Foreign root & traversal blocked
      const foreignList = await reqHttp('GET', `/relay-files/list?root=${encodeURIComponent(OTHER_PROJECT_ID)}`);
      assert.equal(foreignList.status, 503);

      const trav = await reqHttp(
        'GET',
        `/relay-files/download?root=${encodeURIComponent(TARGET_PROJECT_ID)}&path=${encodeURIComponent('../其他项目/a.txt')}`,
      );
      assert.equal(trav.status, 403);

      // 6. Mkdir + delete file
      const mk = await reqHttp(
        'POST',
        '/relay-files/mkdir',
        Buffer.from(JSON.stringify({ root: TARGET_PROJECT_ID, path: '', name: '输出成果' })),
        { 'content-type': 'application/json' },
      );
      assert.equal(mk.status, 200);

      const del = await reqHttp(
        'POST',
        '/relay-files/delete',
        Buffer.from(JSON.stringify({ root: TARGET_PROJECT_ID, path: up1Json.file.relPath })),
        { 'content-type': 'application/json' },
      );
      assert.equal(del.status, 200);
      assert.equal(fs.existsSync(up1Json.file.fullPath), false);
    } finally {
      await new Promise((resolve) => apiSrv.close(resolve));
    }
  } finally {
    await new Promise((resolve) => lsSrv.close(resolve));
    fs.rmSync(tmpBase, { recursive: true, force: true });
  }
});

test('createProjectScope ensureSeeded collects multi-frame JetboxSubscribeToSummaries without truncating after frame 1', async () => {
  const targetProjId = '33293c19-626b-444d-8d6d-4b067c713952';
  const frame2ConvoId = '22222222-2222-4222-8222-222222222222';
  const foreignConvoId = '99999999-9999-4999-8999-999999999999';

  const encodeFrame = (obj) => {
    const body = Buffer.from(JSON.stringify(obj), 'utf8');
    const out = Buffer.allocUnsafe(5 + body.length);
    out[0] = 0;
    out.writeUInt32BE(body.length, 1);
    body.copy(out, 5);
    return out;
  };

  const server = http.createServer((req, res) => {
    if (req.url?.endsWith('/JetboxSubscribeToSummaries')) {
      res.writeHead(200, { 'Content-Type': 'application/connect+json' });
      res.write(
        encodeFrame({
          updates: {
            [foreignConvoId]: { trajectoryMetadata: { projectId: 'other-project-id' } },
          },
        }),
      );
      setTimeout(() => {
        if (!res.destroyed) {
          res.write(
            encodeFrame({
              updates: {
                [frame2ConvoId]: { trajectoryMetadata: { projectId: targetProjId } },
              },
            }),
          );
        }
      }, 5);
      return;
    }
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ project: { id: targetProjId, name: 'Demo Shared Project' } }));
  });

  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const port = server.address().port;
  try {
    const scope = createProjectScope({
      scopeProject: targetProjId,
      getTargetInfo: async () => ({ port, httpPort: port, csrfToken: 'test-csrf' }),
      log: () => {},
      warn: () => {},
    });
    const seeded = await scope.ensureSeeded();
    assert.equal(seeded, true);
    assert.equal(scope.isCascadeBlocked(frame2ConvoId), false, 'Conversation in frame 2 must be allowed');
    assert.equal(scope.isCascadeBlocked(foreignConvoId), true, 'Foreign conversation in frame 1 must be blocked');
  } finally {
    await new Promise((r) => server.close(r));
  }
});
