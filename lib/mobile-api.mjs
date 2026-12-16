import fs from 'node:fs';
import http from 'node:http';
import https from 'node:https';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import zlib from 'node:zlib';

import { CONTEXT_GUID_RE } from './constants.mjs';
import { readJsonBody } from './local-proxy.mjs';
import { BINARY_MIME_BY_EXT, PREVIEWABLE_BINARY_EXTS, parseOfficeFilePreview } from './office-preview.mjs';
import { sendCompressedAssetAsync } from './static-cache.mjs';

const LS_PREFIX = '/exa.language_server_pb.LanguageServerService/';
const GEMINI_CONFIG_ROOT = path.resolve(os.homedir(), '.gemini', 'config');
const BRAIN_ROOT = path.resolve(os.homedir(), '.gemini', 'antigravity', 'brain');
const MAX_TOOL_OUTPUT_CHARS = 8000;
const SSE_HEARTBEAT_MS = 15_000;

const BUILTIN_SLASH_COMMANDS = [
  { cmd: '/plan', desc: '先出详细计划再执行', kind: 'builtin' },
  { cmd: '/boost', desc: '深度思考、多视角与严格验证', kind: 'builtin' },
  { cmd: '/goal', desc: '彻底执行到底直到达成目标', kind: 'builtin' },
  { cmd: '/grill-me', desc: '通过提问对齐设计细节', kind: 'builtin' },
  { cmd: '/compact', desc: '压缩上下文释放窗口', kind: 'builtin' },
  { cmd: '/learn', desc: '总结经验并持久化规则', kind: 'builtin' },
  { cmd: '/swarm', desc: '多 AI 蜂群并行协作', kind: 'builtin' },
  { cmd: '/teamwork', desc: '团队多智能体协同处理大项目', kind: 'builtin' },
  { cmd: '/schedule', desc: '设置定时提醒或周期任务', kind: 'builtin' },
  { cmd: '/browser', desc: '使用浏览器搜索或操作网页', kind: 'builtin' },
  { cmd: '/automation', desc: '创建或排查定时后台自动化', kind: 'builtin' },
  { cmd: '/plugin', desc: '管理或创建插件', kind: 'builtin' },
];

const MENTION_SKIP_DIRS = new Set([
  '.git',
  'node_modules',
  '.venv',
  'venv',
  '__pycache__',
  'dist',
  'build',
  '.next',
  '.nuxt',
  '.cache',
  'target',
  'vendor',
  '.csearch',
]);

function parseFrontmatterMeta(rawText) {
  const m = String(rawText || '').match(/^---\r?\n([\s\S]*?)\r?\n---/);
  if (!m) return {};
  const out = {};
  const lines = m[1].split(/\r?\n/);
  for (let i = 0; i < lines.length; i++) {
    const kv = lines[i].match(/^([a-zA-Z0-9_-]+):\s*(.*)$/);
    if (!kv) continue;
    const key = kv[1].toLowerCase();
    let val = kv[2].trim();
    if (val === '>-' || val === '|' || val === '>') {
      const parts = [];
      while (i + 1 < lines.length && /^\s+/.test(lines[i + 1])) {
        i++;
        parts.push(lines[i].trim());
      }
      val = parts.join(' ');
    }
    out[key] = val.replace(/^['"]|['"]$/g, '').trim();
  }
  return out;
}

async function scanLocalSkillsAndRules() {
  const skills = [];
  const rules = [];
  const skillsDir = path.join(GEMINI_CONFIG_ROOT, 'skills');
  try {
    const entries = await fs.promises.readdir(skillsDir, { withFileTypes: true });
    for (const ent of entries) {
      if (!ent.isDirectory()) continue;
      const skillMd = path.join(skillsDir, ent.name, 'SKILL.md');
      const raw = await fs.promises.readFile(skillMd, 'utf8').catch(() => '');
      if (!raw) continue;
      const fm = parseFrontmatterMeta(raw);
      const name = (fm.name || ent.name).trim();
      const desc = (fm.description || '本地技能').slice(0, 72);
      skills.push({
        cmd: `/${name}`,
        name,
        desc,
        kind: 'skill',
        uri: pathToFileURL(skillMd).href,
      });
    }
  } catch {}

  const rulesDir = path.join(GEMINI_CONFIG_ROOT, 'rules');
  try {
    const entries = await fs.promises.readdir(rulesDir, { withFileTypes: true });
    for (const ent of entries) {
      if (!ent.isFile() || !ent.name.toLowerCase().endsWith('.md')) continue;
      const fullPath = path.join(rulesDir, ent.name);
      const raw = await fs.promises.readFile(fullPath, 'utf8').catch(() => '');
      const fm = parseFrontmatterMeta(raw);
      const heading = raw.match(/^#\s+(.+)$/m)?.[1]?.trim() || '';
      const desc = (fm.description || heading || ent.name).slice(0, 72);
      rules.push({
        kind: 'file',
        subkind: 'rule',
        name: ent.name,
        desc,
        uri: pathToFileURL(fullPath).href,
      });
    }
  } catch {}

  skills.sort((a, b) => a.name.localeCompare(b.name));
  rules.sort((a, b) => a.name.localeCompare(b.name));
  return { skills, rules };
}

async function scanRootFilesForMention(rootDir, rootName, queryLower, maxFiles = 120) {
  const out = [];
  if (!rootDir) return out;
  const queue = [{ dir: rootDir, rel: '', depth: 0 }];
  while (queue.length > 0 && out.length < maxFiles * 2) {
    const cur = queue.shift();
    let entries;
    try {
      entries = await fs.promises.readdir(cur.dir, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const ent of entries) {
      const name = ent.name;
      if (!name || name.startsWith('.') && name !== '.env.example') continue;
      const fullPath = path.join(cur.dir, name);
      const relPath = cur.rel ? `${cur.rel}/${name}` : name;
      if (ent.isDirectory()) {
        if (cur.depth < 3 && !MENTION_SKIP_DIRS.has(name.toLowerCase())) {
          queue.push({ dir: fullPath, rel: relPath, depth: cur.depth + 1 });
        }
      } else if (ent.isFile()) {
        const lowerName = name.toLowerCase();
        const lowerRel = relPath.toLowerCase();
        if (queryLower && !lowerRel.includes(queryLower) && !String(rootName || '').toLowerCase().includes(queryLower)) {
          continue;
        }
        const score = !queryLower ? 1 : lowerName === queryLower ? 100 : lowerName.startsWith(queryLower) ? 60 : lowerName.includes(queryLower) ? 35 : 15;
        out.push({
          kind: 'file',
          subkind: 'file',
          name,
          relPath,
          rootName: rootName || '',
          uri: pathToFileURL(fullPath).href,
          score,
        });
        if (out.length >= maxFiles * 2) break;
      }
    }
  }
  out.sort((a, b) => b.score - a.score || a.relPath.length - b.relPath.length || a.name.localeCompare(b.name));
  return out.slice(0, maxFiles).map(({ score, ...rest }) => rest);
}

function sendJsonError(res, status, payload, cookieOpt = {}) {
  if (res.headersSent || res.destroyed) return;
  const body = Buffer.from(JSON.stringify(payload), 'utf8');
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store',
    'content-length': String(body.length),
    ...cookieOpt,
  });
  res.end(body);
}

function sendJson(req, res, payload, cookieOpt = {}) {
  return sendCompressedAssetAsync(
    req,
    res,
    200,
    'application/json; charset=utf-8',
    Buffer.from(JSON.stringify(payload), 'utf8'),
    { 'cache-control': 'no-store', ...cookieOpt },
  );
}

function trimText(str, maxChars = MAX_TOOL_OUTPUT_CHARS) {
  if (typeof str !== 'string') return '';
  if (str.length <= maxChars) return str;
  return `${str.slice(0, maxChars)}\n…（输出过长，已截断，完整共 ${str.length} 字符）`;
}

const READABLE_DOC_EXTS = new Set([
  '.md', '.markdown', '.mdx', '.txt', '.json', '.jsonl', '.csv', '.tsv', '.log',
  '.yaml', '.yml', '.toml', '.ini', '.xml', '.html', '.htm', '.css', '.sql',
  '.js', '.mjs', '.cjs', '.ts', '.tsx', '.jsx', '.py', '.sh', '.ps1', '.bat',
]);

function isWithinDir(parentDir, targetPath) {
  if (!parentDir || !targetPath) return false;
  const rel = path.relative(path.resolve(parentDir), path.resolve(targetPath));
  return Boolean(rel) && !rel.startsWith('..') && !path.isAbsolute(rel);
}

function uriToReadablePath(uri) {
  if (typeof uri !== 'string' || !uri) return '';
  let cleaned = uri.trim();
  // Strip line-range or section hash fragments like #L10-L20
  const hashIdx = cleaned.indexOf('#');
  if (hashIdx >= 0) cleaned = cleaned.slice(0, hashIdx);
  if (cleaned.startsWith('file://')) {
    try {
      return fileURLToPath(cleaned.replace(/ /g, '%20'));
    } catch {
      let raw = cleaned.replace(/^file:\/\/\/?/, '');
      try { raw = decodeURIComponent(raw); } catch {}
      if (/^\/[a-zA-Z]:\//.test(raw)) raw = raw.slice(1);
      return raw;
    }
  }
  if (/^\/[a-zA-Z]:\//.test(cleaned)) cleaned = cleaned.slice(1);
  return cleaned;
}

function pathBasename(p) {
  if (!p) return '';
  const cleaned = String(p).replace(/[\\/]+$/, '');
  const idx = Math.max(cleaned.lastIndexOf('/'), cleaned.lastIndexOf('\\'));
  return idx >= 0 ? cleaned.slice(idx + 1) : cleaned;
}

export function normalizeRunStatus(status, executableStatus, executorLoopStatus, waitingSteps, fullyIdle) {
  if (Array.isArray(waitingSteps) && waitingSteps.length > 0) return 'waiting';
  const raw = String(status || executorLoopStatus || executableStatus || '').toUpperCase();
  if (raw.includes('WAITING')) return 'waiting';
  if (raw.includes('RUNNING') || raw.includes('PENDING') || raw.includes('QUEUED')) return 'running';
  if (raw.includes('ERROR') || raw.includes('FAILED')) return 'error';
  if (fullyIdle === false) return 'running';
  return 'idle';
}

export function normalizeSummary(id, sum) {
  if (!id || !sum || typeof sum !== 'object') return null;
  const ann = sum.annotations || {};
  const meta = sum.trajectoryMetadata || sum.metadata || {};
  const waitingSteps = Array.isArray(sum.waitingSteps) ? sum.waitingSteps : [];
  let status = 'idle';
  if (waitingSteps.length > 0) {
    status = 'waiting';
  } else if (sum.notFullyIdle || String(sum.status || '').toUpperCase().includes('RUNNING')) {
    status = 'running';
  } else if (String(sum.status || '').toUpperCase().includes('ERROR')) {
    status = 'error';
  }
  const rawTitle =
    (typeof ann.title === 'string' && ann.title.trim()) ||
    (typeof sum.summary === 'string' && sum.summary.trim()) ||
    '新对话';
  const title = rawTitle.replace(/\s+/g, ' ').slice(0, 120);
  const projectId =
    (typeof meta.projectId === 'string' && meta.projectId.trim()) ||
    (typeof ann.projectId === 'string' && ann.projectId.trim()) ||
    'outside-of-project';
  const rootId = typeof meta.rootConversationId === 'string' ? meta.rootConversationId.trim() : '';
  const toolParentId =
    typeof meta.sourceMetadata?.tool?.conversationId === 'string'
      ? meta.sourceMetadata.tool.conversationId.trim()
      : '';
  const parentId =
    (typeof meta.parentConversationId === 'string' && meta.parentConversationId.trim()) ||
    toolParentId ||
    (rootId && rootId !== id ? rootId : '');
  return {
    id,
    title,
    projectId,
    parentId,
    stepCount: Number(sum.stepCount || 0),
    status,
    waitingCount: waitingSteps.length,
    pinned: Boolean(ann.pinned),
    archived: Boolean(ann.archived),
    createdAt: sum.createdTime || '',
    updatedAt: sum.lastModifiedTime || sum.lastUserInputTime || sum.createdTime || '',
  };
}

function parseStepDurationMs(meta) {
  if (!meta) return 0;
  const start = Date.parse(meta.startedAt || meta.createdAt || '');
  const end = Date.parse(meta.completedAt || meta.finishedGeneratingAt || '');
  if (Number.isFinite(start) && Number.isFinite(end) && end >= start) {
    return end - start;
  }
  return 0;
}

function normalizeStepStatus(raw) {
  const s = String(raw || '').toUpperCase();
  if (s.includes('WAITING')) return 'waiting';
  if (s.includes('RUNNING') || s.includes('GENERATING') || s.includes('PENDING')) return 'running';
  if (s.includes('ERROR') || s.includes('FAILED')) return 'error';
  if (s.includes('CANCELED') || s.includes('CANCELLED') || s.includes('SKIPPED')) return 'canceled';
  return 'done';
}

function extractRequestedInteraction(step, stepIndex, trajectoryId) {
  const req = step?.requestedInteraction || null;
  const status = normalizeStepStatus(step?.status);
  const waiting = status === 'waiting' || Boolean(req);
  if (!waiting && step?.type !== 'CORTEX_STEP_TYPE_ASK_QUESTION') return null;

  const trajId =
    trajectoryId ||
    step?.metadata?.sourceTrajectoryStepInfo?.trajectoryId ||
    '';

  if (req?.askQuestion || step?.askQuestion || step?.type === 'CORTEX_STEP_TYPE_ASK_QUESTION') {
    const aq = req?.askQuestion || step?.askQuestion || {};
    const questions = Array.isArray(aq.questions) ? aq.questions : [];
    const completed = Array.isArray(step?.completedInteractions)
      ? step.completedInteractions.map((ci) => ci?.response?.askQuestion?.responses || null).filter(Boolean)
      : [];
    return {
      index: stepIndex,
      kind: 'interaction',
      interactionType: 'askQuestion',
      status,
      waiting: status === 'waiting',
      trajectoryId: trajId,
      title: questions[0]?.question || '需要你确认选项',
      questions: questions.map((q) => ({
        question: q.question || '',
        isMultiSelect: Boolean(q.isMultiSelect),
        options: Array.isArray(q.options)
          ? q.options.map((o, idx) => ({
              id: String(o.id ?? idx + 1),
              text: String(o.text || ''),
            }))
          : [],
        selectedOptionIds: Array.isArray(q.selectedOptionIds) ? q.selectedOptionIds.map(String) : [],
        writeInResponse: typeof q.writeInResponse === 'string' ? q.writeInResponse : '',
      })),
      completedResponses: completed.length > 0 ? completed[completed.length - 1] : null,
    };
  }

  if (req?.runCommand || (step?.type === 'CORTEX_STEP_TYPE_RUN_COMMAND' && status === 'waiting')) {
    const rc = step?.runCommand || {};
    const cmd = rc.proposedCommandLine || rc.commandLine || req?.runCommand?.commandLine || '';
    return {
      index: stepIndex,
      kind: 'interaction',
      interactionType: 'runCommand',
      status,
      waiting: status === 'waiting',
      trajectoryId: trajId,
      title: '请求执行终端命令',
      command: cmd,
      detail: rc.cwd || '',
    };
  }

  if (req?.permission || status === 'waiting') {
    const perm = req?.permission || {};
    const filePath = uriToReadablePath(
      perm.uri ||
        step?.viewFile?.absolutePathUri ||
        step?.codeAction?.actionSpec?.command?.file?.absoluteUri ||
        '',
    );
    const toolName = step?.metadata?.toolCall?.name || step?.type?.replace('CORTEX_STEP_TYPE_', '') || '操作';
    return {
      index: stepIndex,
      kind: 'interaction',
      interactionType: req?.permission ? 'permission' : 'generic',
      status,
      waiting: status === 'waiting',
      trajectoryId: trajId,
      title: perm.title || `请求授权：${toolName}`,
      detail: perm.description || perm.reason || filePath || '',
      command: step?.runCommand?.proposedCommandLine || step?.runCommand?.commandLine || '',
      rawRequestKeys: req ? Object.keys(req) : [],
    };
  }

  return null;
}

function formatThinkingDuration(raw) {
  if (!raw) return '';
  const m = /^(\d+(?:\.\d+)?)s$/i.exec(String(raw).trim());
  if (!m) return String(raw);
  const sec = Number(m[1]);
  if (!Number.isFinite(sec) || sec <= 0) return '';
  if (sec < 1) return `${Math.round(sec * 1000)}ms`;
  if (sec < 60) return `${sec.toFixed(1).replace(/\.0$/, '')}s`;
  const mins = Math.floor(sec / 60);
  const rem = Math.round(sec % 60);
  return `${mins}m ${String(rem).padStart(2, '0')}s`;
}

export function normalizeStep(step, fallbackIndex = 0, trajectoryId = '') {
  if (!step || typeof step !== 'object') return null;
  const meta = step.metadata || {};
  const stepIndex = Number.isInteger(meta.sourceTrajectoryStepInfo?.stepIndex)
    ? meta.sourceTrajectoryStepInfo.stepIndex
    : fallbackIndex;
  const type = String(step.type || '');
  const status = normalizeStepStatus(step.status);
  const createdAt = meta.createdAt || '';
  const durationMs = parseStepDurationMs(meta);

  // 1. User message
  if (type === 'CORTEX_STEP_TYPE_USER_INPUT' || step.userInput) {
    const ui = step.userInput || {};
    const items = Array.isArray(ui.items) ? ui.items : [];
    const textParts = [];
    const attachments = [];
    for (const item of items) {
      if (typeof item?.text === 'string' && item.text) {
        textParts.push(item.text);
      } else if (item?.item?.file) {
        const uri = item.item.file.absoluteUri || '';
        attachments.push({ kind: 'file', name: pathBasename(uriToReadablePath(uri)), uri });
      } else if (item?.item?.conversation) {
        const conv = item.item.conversation;
        attachments.push({
          kind: 'conversation',
          name: String(conv.title || conv.id || '历史对话'),
          id: String(conv.id || ''),
        });
      } else if (item?.item?.directory) {
        const uri = item.item.directory.absoluteUri || '';
        attachments.push({ kind: 'folder', name: pathBasename(uriToReadablePath(uri)), uri });
      }
    }
    const text =
      (typeof ui.userResponse === 'string' && ui.userResponse.trim()) ||
      textParts.join('\n').trim();
    const media = Array.isArray(ui.media) ? ui.media : [];
    const images = media
      .filter((m) => String(m?.mimeType || '').startsWith('image/'))
      .map((m) => ({
        mimeType: m.mimeType,
        uri: m.uri || '',
        hasInline: Boolean(m.inlineData),
      }));
    const audios = media
      .filter((m) => String(m?.mimeType || '').startsWith('audio/'))
      .map((m) => ({
        mimeType: m.mimeType,
        durationSeconds: Number(m.durationSeconds || 0),
      }));
    if (!text && images.length === 0 && audios.length === 0 && attachments.length === 0) return null;
    return {
      index: stepIndex,
      kind: 'user',
      status,
      createdAt,
      text,
      images,
      audios,
      attachments,
    };
  }

  // 2. Waiting or Ask-Question interactions take top priority
  const interaction = extractRequestedInteraction(step, stepIndex, trajectoryId);
  if (interaction) {
    return { ...interaction, createdAt };
  }

  // 3. Planner / Assistant response
  if (type === 'CORTEX_STEP_TYPE_PLANNER_RESPONSE' || step.plannerResponse) {
    const pr = step.plannerResponse || {};
    const text =
      (typeof pr.modifiedResponse === 'string' && pr.modifiedResponse) ||
      (typeof pr.response === 'string' && pr.response) ||
      '';
    const thinking = typeof pr.thinking === 'string' ? pr.thinking : '';
    const thinkingDuration = formatThinkingDuration(pr.thinkingDuration);
    const model = meta.generatorModel || meta.modelUsage?.model || '';
    if (!text && !thinking) return null;
    if (!text && thinking) {
      return {
        index: stepIndex,
        kind: 'tool',
        toolType: 'thinking',
        status,
        createdAt,
        durationMs,
        title: status === 'running' ? '正在思考…' : '思考过程',
        subtitle: thinkingDuration ? String(thinkingDuration) : '',
        detail: trimText(thinking, 12000),
      };
    }
    return {
      index: stepIndex,
      kind: 'assistant',
      status,
      createdAt,
      durationMs,
      text,
      thinking: thinking ? trimText(thinking, 12000) : '',
      thinkingDuration: thinkingDuration ? String(thinkingDuration) : '',
      model,
    };
  }

  // 4. Error message step
  if (type === 'CORTEX_STEP_TYPE_ERROR_MESSAGE' || step.errorMessage) {
    const em = step.errorMessage || {};
    const msg = em.error?.userErrorMessage || em.error?.shortError || em.message || '执行出错';
    return {
      index: stepIndex,
      kind: 'system',
      status: 'error',
      createdAt,
      title: '运行提示',
      text: String(msg),
    };
  }

  // 5. Built-in tools & generic steps -> clean foldable tool items
  if (type === 'CORTEX_STEP_TYPE_VIEW_FILE' || step.viewFile) {
    const vf = step.viewFile || {};
    const fp = uriToReadablePath(vf.absolutePathUri);
    const name = pathBasename(fp) || fp || '文件';
    const isReadableDoc = READABLE_DOC_EXTS.has(path.extname(fp).toLowerCase());
    const range =
      vf.startLine && vf.endLine ? `L${vf.startLine}–${vf.endLine}` : vf.numLines ? `${vf.numLines} 行` : '';
    return {
      index: stepIndex,
      kind: 'tool',
      toolType: 'read',
      status,
      createdAt,
      durationMs,
      title: `读取 ${name}`,
      subtitle: range,
      filePath: fp,
      isArtifact: isReadableDoc && fp.toLowerCase().endsWith('.md'),
      artifactUri: isReadableDoc ? vf.absolutePathUri || fp : '',
    };
  }

  if (type === 'CORTEX_STEP_TYPE_CODE_ACTION' || step.codeAction) {
    const ca = step.codeAction || {};
    const cmd = ca.actionSpec?.command || {};
    const rawUri = cmd.file?.absoluteUri || ca.actionSpec?.createFile?.path?.absoluteUri || '';
    const fp = uriToReadablePath(rawUri);
    const name = pathBasename(fp) || fp || '文件';
    const isCreate = Boolean(ca.actionSpec?.createFile) || cmd.isEdit === false;
    const isMdDoc = /\.mdx?$|\.markdown$/i.test(fp);
    const isArtifact = isMdDoc;
    const diff = ca.actionResult?.edit?.diff?.unifiedDiff?.lines || null;
    const detail = Array.isArray(diff)
      ? trimText(
          diff
            .slice(0, 140)
            .map((l) => `${l.type === 'UNIFIED_DIFF_LINE_TYPE_INSERT' ? '+' : l.type === 'UNIFIED_DIFF_LINE_TYPE_DELETE' ? '-' : ' '} ${l.text || ''}`)
            .join('\n'),
          6000,
        )
      : '';
    return {
      index: stepIndex,
      kind: 'tool',
      toolType: isArtifact ? 'artifact' : 'edit',
      status,
      createdAt,
      durationMs,
      title: `${isCreate ? '创建' : '编辑'} ${name}`,
      subtitle: isArtifact ? '可点击全屏阅读' : '',
      filePath: fp,
      isArtifact,
      artifactUri: isArtifact ? rawUri || fp : '',
      detail,
    };
  }

  if (type === 'CORTEX_STEP_TYPE_RUN_COMMAND' || step.runCommand) {
    const rc = step.runCommand || {};
    const cmdLine = rc.commandLine || rc.proposedCommandLine || '';
    const out = rc.combinedOutput?.full || rc.combinedOutput?.delta || '';
    const exitCode = rc.exitCode !== undefined && rc.exitCode !== null ? Number(rc.exitCode) : null;
    return {
      index: stepIndex,
      kind: 'tool',
      toolType: 'command',
      status,
      createdAt,
      durationMs,
      title: '运行命令',
      subtitle: exitCode !== null ? `退出码 ${exitCode}` : status === 'running' ? '执行中…' : '',
      command: trimText(cmdLine, 500),
      output: trimText(out, 5000),
      exitCode,
    };
  }

  if (type === 'CORTEX_STEP_TYPE_SEARCH_WEB' || step.searchWeb) {
    const sw = step.searchWeb || {};
    return {
      index: stepIndex,
      kind: 'tool',
      toolType: 'search',
      status,
      createdAt,
      durationMs,
      title: '网页搜索',
      subtitle: sw.query ? String(sw.query).slice(0, 80) : '',
      detail: trimText(sw.summary || '', 3000),
    };
  }

  if (type === 'CORTEX_STEP_TYPE_GREP_SEARCH' || type === 'CORTEX_STEP_TYPE_FIND_BY_NAME' || type === 'CORTEX_STEP_TYPE_LIST_DIRECTORY') {
    const q = step.grepSearch?.query || step.findByName?.pattern || uriToReadablePath(step.listDirectory?.directoryPathUri) || '';
    return {
      index: stepIndex,
      kind: 'tool',
      toolType: 'search',
      status,
      createdAt,
      durationMs,
      title: type.includes('LIST') ? '查看目录' : '搜索代码',
      subtitle: String(q).slice(0, 80),
    };
  }

  if (type === 'CORTEX_STEP_TYPE_GENERIC' || step.generic) {
    const toolName = meta.toolCall?.name || '';
    if (toolName === 'update_focus') return null; // noisy internal focus updates
    const renderInfo = step.generic?.result?.stepRenderInfo || {};
    const title = renderInfo.title || toolName || '执行操作';
    const md = typeof renderInfo.markdown === 'string' ? trimText(renderInfo.markdown, 4000) : '';
    return {
      index: stepIndex,
      kind: 'tool',
      toolType: toolName === 'update_steps' ? 'checklist' : 'generic',
      status,
      createdAt,
      durationMs,
      title: String(title).slice(0, 100),
      subtitle: toolName && toolName !== title ? toolName : '',
      markdown: md,
    };
  }

  // Skip purely internal lifecycle/checkpoint markers that clutter mobile view
  if (
    type === 'CORTEX_STEP_TYPE_EPHEMERAL_MESSAGE' ||
    type === 'CORTEX_STEP_TYPE_CONVERSATION_HISTORY' ||
    type === 'CORTEX_STEP_TYPE_CHECKPOINT' ||
    type === 'CORTEX_STEP_TYPE_KNOWLEDGE_ARTIFACTS' ||
    type === 'CORTEX_STEP_TYPE_TASK_BOUNDARY'
  ) {
    return null;
  }

  const label = meta.toolCall?.name || type.replace(/^CORTEX_STEP_TYPE_/, '').toLowerCase() || 'step';
  return {
    index: stepIndex,
    kind: 'tool',
    toolType: 'generic',
    status,
    createdAt,
    durationMs,
    title: label,
    subtitle: '',
  };
}

export function normalizeStateUpdate(rawPayload, cascadeId = '') {
  const u = rawPayload?.update || rawPayload || {};
  const cid = u.conversationId || cascadeId || '';
  const trajectoryId = u.trajectoryId || '';
  const mt = u.mainTrajectoryUpdate || {};
  const su = mt.stepsUpdate || null;
  const totalSteps = su && Number.isFinite(Number(su.totalLength)) ? Number(su.totalLength) : null;
  const indices = Array.isArray(su?.indices) ? su.indices : [];
  const rawSteps = Array.isArray(su?.steps) ? su.steps : [];

  const steps = [];
  const waitingInteractions = [];
  for (let i = 0; i < rawSteps.length; i++) {
    const absIdx = Number.isInteger(indices[i]) ? indices[i] : i;
    const norm = normalizeStep(rawSteps[i], absIdx, trajectoryId);
    if (!norm) continue;
    steps.push(norm);
    if (norm.kind === 'interaction' && norm.waiting) {
      waitingInteractions.push(norm);
    }
  }

  const startIndex = indices.length > 0 ? Math.min(...indices) : su?.pageBounds?.startIndex ?? null;
  const endIndex = indices.length > 0 ? Math.max(...indices) + 1 : su?.pageBounds?.endIndexExclusive ?? null;
  const isFull = Boolean(u.turnsUpdate !== undefined || (totalSteps !== null && rawSteps.length >= Math.min(totalSteps, 30)));

  const status = normalizeRunStatus(
    u.status,
    u.executableStatus,
    u.executorLoopStatus,
    waitingInteractions,
    u.fullyIdle,
  );

  const cw = u.contextWindowUsage;
  const contextUsage =
    cw && Number.isFinite(Number(cw.estimatedTokensUsed)) && Number.isFinite(Number(cw.maxContextTokens))
      ? {
          used: Number(cw.estimatedTokensUsed),
          max: Number(cw.maxContextTokens),
          groups: Array.isArray(cw.tokenGroups)
            ? cw.tokenGroups
                .filter((g) => g && Number(g.numTokens) > 0)
                .map((g) => ({
                  name: String(g.name || ''),
                  type: String(g.type || ''),
                  tokens: Number(g.numTokens) || 0,
                }))
            : [],
        }
      : null;

  const genMetas = Array.isArray(mt.generatorMetadatasUpdate?.generatorMetadatas)
    ? mt.generatorMetadatasUpdate.generatorMetadatas
    : [];
  const lastGenMeta = genMetas.length > 0 ? genMetas[genMetas.length - 1] : null;
  const activeModel =
    lastGenMeta?.plannerConfig?.planModel ||
    lastGenMeta?.plannerConfig?.modelName ||
    '';

  const artifacts = [];
  if (Array.isArray(u.artifactSnapshotsUpdate?.artifactSnapshots)) {
    for (const a of u.artifactSnapshotsUpdate.artifactSnapshots) {
      const uri = a?.uri || a?.path || '';
      if (!uri) continue;
      artifacts.push({
        uri,
        name: pathBasename(uriToReadablePath(uri)) || uri,
        summary: typeof a.summary === 'string' ? a.summary.slice(0, 160) : '',
      });
    }
  }

  return {
    conversationId: cid,
    trajectoryId,
    status,
    totalSteps,
    startIndex,
    endIndex,
    isFull,
    steps,
    waitingInteractions,
    contextUsage,
    activeModel,
    artifacts,
  };
}

function callUpstreamJsonRpc(info, rpcPath, bodyObj = {}, timeoutMs = 15_000) {
  const useHttp = Number.isInteger(info?.httpPort) && info.httpPort > 0 && info.httpPort <= 65535;
  const port = useHttp ? info.httpPort : Number(info?.port || 0);
  if (!port || !info?.csrfToken) {
    return Promise.reject(Object.assign(new Error('No active Antigravity language_server'), { status: 503 }));
  }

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

  return new Promise((resolve, reject) => {
    let settled = false;
    const finish = (err, val) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (err) reject(err);
      else resolve(val);
    };
    const req = transport.request(reqOpts, (res) => {
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => {
        const txt = Buffer.concat(chunks).toString('utf8');
        let parsed = null;
        try {
          parsed = txt ? JSON.parse(txt) : {};
        } catch {
          parsed = { raw: txt };
        }
        if (res.statusCode >= 200 && res.statusCode < 300) {
          finish(null, parsed);
        } else {
          const msg = parsed?.message || parsed?.error?.message || `Upstream HTTP ${res.statusCode}`;
          finish(Object.assign(new Error(msg), { status: res.statusCode || 502, body: parsed }));
        }
      });
      res.on('error', (err) => finish(err));
    });
    const timer = setTimeout(() => {
      req.destroy();
      finish(Object.assign(new Error('Upstream RPC timeout'), { status: 504 }));
    }, timeoutMs);
    timer.unref?.();
    req.on('error', (err) => finish(err));
    req.end(reqBuf);
  });
}

function openUpstreamConnectStream(info, rpcPath, bodyObj, { onFrame, onEnd, onError }) {
  const useHttp = Number.isInteger(info?.httpPort) && info.httpPort > 0 && info.httpPort <= 65535;
  const port = useHttp ? info.httpPort : Number(info?.port || 0);
  if (!port || !info?.csrfToken) {
    onError?.(Object.assign(new Error('No active Antigravity language_server'), { status: 503 }));
    return () => {};
  }

  const reqPayload = Buffer.from(JSON.stringify(bodyObj), 'utf8');
  const frame = Buffer.allocUnsafe(5 + reqPayload.length);
  frame[0] = 0;
  frame.writeUInt32BE(reqPayload.length, 1);
  reqPayload.copy(frame, 5);

  const transport = useHttp ? http : https;
  const req = transport.request(
    {
      hostname: '127.0.0.1',
      port,
      method: 'POST',
      path: rpcPath,
      headers: {
        'Content-Type': 'application/connect+json',
        'Connect-Protocol-Version': '1',
        'x-codeium-csrf-token': info.csrfToken,
        'x-antigravity-csrf-token': info.csrfToken,
      },
      ...(useHttp ? {} : { rejectUnauthorized: false }),
    },
    (res) => {
      if (res.statusCode !== 200) {
        const errChunks = [];
        res.on('data', (c) => errChunks.push(c));
        res.on('end', () => {
          onError?.(
            Object.assign(new Error(`Upstream stream HTTP ${res.statusCode}: ${Buffer.concat(errChunks).toString('utf8').slice(0, 200)}`), {
              status: res.statusCode,
            }),
          );
        });
        return;
      }

      let buf = Buffer.alloc(0);
      res.on('data', (chunk) => {
        buf = buf.length === 0 ? chunk : Buffer.concat([buf, chunk]);
        while (buf.length >= 5) {
          const flags = buf[0];
          const len = buf.readUInt32BE(1);
          if (buf.length < 5 + len) break;
          let body = buf.subarray(5, 5 + len);
          buf = buf.subarray(5 + len);
          if (flags & 0x02) {
            try {
              if (flags & 0x01) body = zlib.gunzipSync(body);
              const trailer = JSON.parse(body.toString('utf8'));
              if (trailer?.error) {
                onError?.(new Error(trailer.error.message || 'Upstream stream trailer error'));
                return;
              }
            } catch {}
            onEnd?.();
            return;
          }
          try {
            if (flags & 0x01) body = zlib.gunzipSync(body);
            const parsed = JSON.parse(body.toString('utf8'));
            onFrame?.(parsed);
          } catch {}
        }
      });
      res.on('end', () => onEnd?.());
      res.on('error', (err) => onError?.(err));
    },
  );
  req.on('error', (err) => onError?.(err));
  req.end(frame);

  return () => {
    try {
      req.destroy();
    } catch {}
  };
}

function writeSseEvent(res, eventName, dataObj) {
  if (res.destroyed || res.writableEnded) return false;
  try {
    res.write(`event: ${eventName}\ndata: ${JSON.stringify(dataObj)}\n\n`);
    return true;
  } catch {
    return false;
  }
}

export function createMobileApiHandler({ getTargetInfo, projectScope = null, projectFilesManager = null } = {}) {
  let bootProjectsCache = { at: 0, projects: [] };
  let quotaSummaryCache = { at: 0, data: null, inFlight: null };
  let availModelsCache = { at: 0, byModelId: Object.create(null) };
  let localSkillsRulesCache = { at: 0, skills: [], rules: [] };

  async function resolveLiveInfo() {
    let info = await getTargetInfo(false);
    if (!info?.port || !info?.csrfToken) {
      info = await getTargetInfo(true);
    }
    return info;
  }

  async function fetchLiveQuotaSummary(info, force = false) {
    const now = Date.now();
    if (!force && quotaSummaryCache.data && now - quotaSummaryCache.at < 15_000) {
      return quotaSummaryCache.data;
    }
    if (quotaSummaryCache.inFlight && !force) {
      return quotaSummaryCache.inFlight;
    }
    const p = (async () => {
      const resp = await callUpstreamJsonRpc(
        info,
        `${LS_PREFIX}RetrieveUserQuotaSummary`,
        { forceRefresh: true },
        6000,
      ).catch(() => null);
      const r = resp?.response || resp || null;
      const rawGroups = Array.isArray(r?.groups) ? r.groups : [];
      if (rawGroups.length === 0 && !r?.description) {
        return quotaSummaryCache.data || null;
      }
      const parsed = {
        fetchedAt: new Date().toISOString(),
        description: String(r?.description || ''),
        groups: rawGroups.map((g) => ({
          name: String(g?.displayName || ''),
          description: String(g?.description || ''),
          buckets: (Array.isArray(g?.buckets) ? g.buckets : []).map((b) => {
            let rem = null;
            if (typeof b?.remainingFraction === 'number') rem = b.remainingFraction;
            else if (b?.remaining?.case === 'remainingFraction' && typeof b.remaining.value === 'number') {
              rem = b.remaining.value;
            }
            return {
              id: String(b?.bucketId || ''),
              name: String(b?.displayName || ''),
              window: String(b?.window || ''),
              description: String(b?.description || ''),
              remainingFraction: rem,
              resetTime: String(b?.resetTime || ''),
              disabled: Boolean(b?.disabled),
            };
          }),
        })),
      };
      quotaSummaryCache = { at: Date.now(), data: parsed, inFlight: null };
      return parsed;
    })().finally(() => {
      if (quotaSummaryCache.inFlight === p) quotaSummaryCache.inFlight = null;
    });
    quotaSummaryCache.inFlight = p;
    return p;
  }

  async function fetchAvailableModelsMap(info, force = false) {
    const now = Date.now();
    if (!force && availModelsCache.at > 0 && now - availModelsCache.at < 60_000) {
      return availModelsCache.byModelId;
    }
    const resp = await callUpstreamJsonRpc(
      info,
      `${LS_PREFIX}GetAvailableModels`,
      { forceRefresh: Boolean(force) },
      5000,
    ).catch(() => null);
    const rawMap = resp?.response?.models;
    if (rawMap && typeof rawMap === 'object') {
      availModelsCache = { at: Date.now(), byModelId: rawMap };
    }
    return availModelsCache.byModelId;
  }

  async function loadUserModelsAndQuota(info, force = false) {
    const [userResp, quotaSummary, availMap] = await Promise.all([
      callUpstreamJsonRpc(info, `${LS_PREFIX}GetUserStatus`, {}, 5000).catch(() => null),
      fetchLiveQuotaSummary(info, force),
      fetchAvailableModelsMap(info, force),
    ]);
    const us = userResp?.userStatus || {};
    const ps = us.planStatus || {};
    const pi = ps.planInfo || {};
    const ut = us.userTier || {};
    const g1Cred = Array.isArray(ut.availableCredits)
      ? ut.availableCredits.find((c) => c && (c.creditType === 'GOOGLE_ONE_AI' || c.creditType === 1)) || ut.availableCredits[0]
      : null;

    const plan = {
      tierId: String(ut.id || ''),
      tierName: String(ut.name || ut.description || pi.planName || ''),
      planName: String(pi.planName || ''),
      teamsTier: String(pi.teamsTier || ''),
      upgradeText: projectScope ? '' : String(ut.upgradeSubscriptionText || ''),
      upgradeUri: projectScope ? '' : String(ut.upgradeSubscriptionUri || ''),
      availablePromptCredits: Number.isFinite(Number(ps.availablePromptCredits)) ? Number(ps.availablePromptCredits) : null,
      monthlyPromptCredits: Number.isFinite(Number(pi.monthlyPromptCredits)) ? Number(pi.monthlyPromptCredits) : null,
      availableFlowCredits: Number.isFinite(Number(ps.availableFlowCredits)) ? Number(ps.availableFlowCredits) : null,
      monthlyFlowCredits: Number.isFinite(Number(pi.monthlyFlowCredits)) ? Number(pi.monthlyFlowCredits) : null,
      aiCreditsAvailable:
        g1Cred?.creditAmount !== undefined && g1Cred?.creditAmount !== null ? Number(g1Cred.creditAmount) : null,
      aiCreditsMinUsage:
        g1Cred?.minimumCreditAmountForUsage !== undefined && g1Cred?.minimumCreditAmountForUsage !== null
          ? Number(g1Cred.minimumCreditAmountForUsage)
          : null,
      maxChatInputTokens: Number(pi.maxNumChatInputTokens) || null,
    };

    const rawModels = Array.isArray(us.cascadeModelConfigData?.clientModelConfigs)
      ? us.cascadeModelConfigData.clientModelConfigs
      : [];
    const models = rawModels
      .map((m) => {
        const id = m?.modelOrAlias?.model || m?.modelOrAlias?.alias || '';
        const modelId = String(m?.modelId || '');
        const avail = (modelId && availMap?.[modelId]) || null;
        const qi = m?.quotaInfo || avail?.quotaInfo || null;
        const rem = typeof qi?.remainingFraction === 'number' ? qi.remainingFraction : null;
        return {
          id,
          modelId,
          label: m?.label || '',
          tag: m?.tagTitle || '',
          tagDescription: m?.tagDescription || '',
          supportsImages: Boolean(m?.supportsImages),
          isRecommended: Boolean(m?.isRecommended || avail?.recommended),
          maxTokens: Number(avail?.maxTokens) || 0,
          maxOutputTokens: Number(avail?.maxOutputTokens) || 0,
          quota:
            rem !== null || qi?.resetTime
              ? {
                  remainingFraction: rem,
                  resetTime: String(qi?.resetTime || ''),
                }
              : null,
        };
      })
      .filter((m) => m.id && m.label);

    const defaultModel =
      us.cascadeModelConfigData?.defaultOverrideModelConfig?.modelOrAlias?.model ||
      models.find((m) => m.isRecommended)?.id ||
      models[0]?.id ||
      '';

    return {
      user: {
        name: projectScope ? '' : us.name || '',
        email: projectScope ? '' : us.email || '',
        tier: ut.name || ut.description || pi.planName || '',
      },
      plan,
      models,
      defaultModel,
      quotaSummary,
    };
  }

  async function listNormalizedProjects(info, force = false) {
    if (projectScope) {
      await projectScope.ensureResolved(false);
      const pub = projectScope.getPublicInfo();
      if (!pub.id) return [];
      let folderPath = '';
      try {
        const rp = await callUpstreamJsonRpc(info, `${LS_PREFIX}ReadProject`, { id: pub.id }, 4000);
        const firstRes = rp?.project?.projectResources?.resources?.[0]?.folderUri || '';
        folderPath = uriToReadablePath(firstRes);
      } catch {}
      return [{ id: pub.id, name: pub.name || pub.id, folderPath }];
    }

    if (!force && bootProjectsCache.projects.length > 0 && Date.now() - bootProjectsCache.at < 30_000) {
      return bootProjectsCache.projects;
    }

    const listed = await callUpstreamJsonRpc(info, `${LS_PREFIX}ListProjects`, {}, 5000).catch(() => null);
    const ids = Array.isArray(listed?.projectIds) ? listed.projectIds : [];
    const results = await Promise.all(
      ids.map(async (pid) => {
        if (!pid) return null;
        if (pid === 'outside-of-project') {
          return { id: 'outside-of-project', name: '独立对话', folderPath: '' };
        }
        try {
          const rp = await callUpstreamJsonRpc(info, `${LS_PREFIX}ReadProject`, { id: pid }, 4000);
          const p = rp?.project;
          if (!p) return null;
          const firstRes = p.projectResources?.resources?.[0]?.folderUri || '';
          return {
            id: String(pid),
            name: String(p.name || pid),
            folderPath: uriToReadablePath(firstRes),
          };
        } catch {
          return null;
        }
      }),
    );
    const projects = results.filter(Boolean);
    bootProjectsCache = { at: Date.now(), projects };
    return projects;
  }

  return async function handleMobileApi(pathname, req, res, authResult) {
    if (!pathname.startsWith('/m/api/')) return false;
    const cookieOpt = authResult?.setCookie ? { 'set-cookie': authResult.setCookie } : {};
    const reqUrl = new URL(req.url || pathname, 'https://relay.local');

    try {
      // 1. GET /m/api/boot — User status, plan, models, live quota summary, projects, scope info
      if (pathname === '/m/api/boot') {
        if (req.method !== 'GET' && req.method !== 'HEAD') {
          sendJsonError(res, 405, { error: 'Method not allowed' }, cookieOpt);
          return true;
        }
        const info = await resolveLiveInfo();
        if (!info?.port) {
          sendJsonError(res, 503, { error: 'Antigravity 后端尚未启动，请先在电脑上打开 Antigravity' }, cookieOpt);
          return true;
        }
        const force = reqUrl.searchParams.get('refresh') === '1';
        const [umq, projects] = await Promise.all([
          loadUserModelsAndQuota(info, force),
          listNormalizedProjects(info, force),
        ]);
        await sendJson(
          req,
          res,
          {
            ok: true,
            ...umq,
            projects,
            scopeProject: projectScope ? projectScope.getPublicInfo() : null,
          },
          cookieOpt,
        );
        return true;
      }

      // 1b. GET /m/api/quota — On-demand real-time quota & model limits refresh
      if (pathname === '/m/api/quota') {
        if (req.method !== 'GET' && req.method !== 'HEAD') {
          sendJsonError(res, 405, { error: 'Method not allowed' }, cookieOpt);
          return true;
        }
        const info = await resolveLiveInfo();
        if (!info?.port) {
          sendJsonError(res, 503, { error: 'Antigravity 后端未就绪' }, cookieOpt);
          return true;
        }
        const force = reqUrl.searchParams.get('refresh') === '1';
        const umq = await loadUserModelsAndQuota(info, force);
        await sendJson(req, res, { ok: true, ...umq }, cookieOpt);
        return true;
      }

      // 2. GET /m/api/stream/summaries — Slim real-time SSE history stream
      if (pathname === '/m/api/stream/summaries') {
        if (req.method !== 'GET') {
          sendJsonError(res, 405, { error: 'Method not allowed' }, cookieOpt);
          return true;
        }
        const info = await resolveLiveInfo();
        if (!info?.port) {
          sendJsonError(res, 503, { error: 'Antigravity 后端未就绪' }, cookieOpt);
          return true;
        }
        if (projectScope) await projectScope.ensureResolved(false);

        res.writeHead(200, {
          'content-type': 'text/event-stream; charset=utf-8',
          'cache-control': 'no-cache, no-transform',
          'x-accel-buffering': 'no',
          ...cookieOpt,
        });
        res.write(': connected\n\n');

        const visibleIds = projectScope ? new Set() : null;
        let initialSent = false;
        let burstTimer = null;
        const burstUpdates = Object.create(null);
        const burstDeletes = new Set();

        const flushInitialBurst = () => {
          if (initialSent) return;
          initialSent = true;
          if (burstTimer) {
            clearTimeout(burstTimer);
            burstTimer = null;
          }
          writeSseEvent(res, 'snapshot', {
            updates: burstUpdates,
            deletes: [...burstDeletes],
          });
        };

        const cancelUpstream = openUpstreamConnectStream(
          info,
          `${LS_PREFIX}JetboxSubscribeToSummaries`,
          {},
          {
            onFrame(rawPayload) {
              const filtered = projectScope
                ? projectScope.filterSummariesPayload(rawPayload, visibleIds).payload
                : rawPayload;
              const updates = Object.create(null);
              if (filtered?.updates && typeof filtered.updates === 'object') {
                for (const [id, sum] of Object.entries(filtered.updates)) {
                  const norm = normalizeSummary(id, sum);
                  if (norm && !norm.parentId) updates[id] = norm;
                }
              }
              const deletes = Array.isArray(filtered?.deletes) ? filtered.deletes : [];

              if (!initialSent) {
                for (const [id, val] of Object.entries(updates)) {
                  burstUpdates[id] = val;
                  burstDeletes.delete(id);
                }
                for (const id of deletes) {
                  delete burstUpdates[id];
                  burstDeletes.add(id);
                }
                if (burstTimer) clearTimeout(burstTimer);
                burstTimer = setTimeout(flushInitialBurst, 45);
                burstTimer.unref?.();
                return;
              }

              if (Object.keys(updates).length > 0 || deletes.length > 0) {
                writeSseEvent(res, 'delta', { updates, deletes });
              }
            },
            onEnd() {
              flushInitialBurst();
              writeSseEvent(res, 'end', { reason: 'upstream-end' });
              if (!res.writableEnded && !res.destroyed) res.end();
            },
            onError(err) {
              writeSseEvent(res, 'err', { message: err?.message || 'stream error' });
              if (!res.writableEnded && !res.destroyed) res.end();
            },
          },
        );

        const hb = setInterval(() => {
          if (res.destroyed || res.writableEnded) return;
          try {
            res.write(': ping\n\n');
          } catch {}
        }, SSE_HEARTBEAT_MS);
        hb.unref?.();

        const cleanup = () => {
          clearInterval(hb);
          if (burstTimer) clearTimeout(burstTimer);
          cancelUpstream();
        };
        req.once('close', cleanup);
        res.once('close', cleanup);
        return true;
      }

      // 3. GET /m/api/stream/convo/<uuid> — Slim real-time SSE conversation stream
      if (pathname.startsWith('/m/api/stream/convo/')) {
        if (req.method !== 'GET') {
          sendJsonError(res, 405, { error: 'Method not allowed' }, cookieOpt);
          return true;
        }
        const cascadeId = pathname.slice('/m/api/stream/convo/'.length).trim();
        if (!CONTEXT_GUID_RE.test(cascadeId)) {
          sendJsonError(res, 400, { error: 'Invalid conversation ID' }, cookieOpt);
          return true;
        }
        if (projectScope && (await projectScope.isCascadeBlockedAsync(cascadeId))) {
          sendJsonError(res, 403, { error: '该对话不在当前允许访问的项目范围内' }, cookieOpt);
          return true;
        }
        const info = await resolveLiveInfo();
        if (!info?.port) {
          sendJsonError(res, 503, { error: 'Antigravity 后端未就绪' }, cookieOpt);
          return true;
        }

        const pageSize = Math.min(120, Math.max(20, Number(reqUrl.searchParams.get('limit')) || 60));

        res.writeHead(200, {
          'content-type': 'text/event-stream; charset=utf-8',
          'cache-control': 'no-cache, no-transform',
          'x-accel-buffering': 'no',
          ...cookieOpt,
        });
        res.write(': connected\n\n');

        let frameIndex = 0;
        const cancelUpstream = openUpstreamConnectStream(
          info,
          `${LS_PREFIX}StreamAgentStateUpdates`,
          {
            conversationId: cascadeId,
            subscriberId: `agy-m-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
            initialStepsPageBounds: { startIndex: -pageSize },
            initialGeneratorMetadatasPageBounds: { startIndex: -1 },
            initialExecutorMetadatasPageBounds: { startIndex: 0, endIndexExclusive: 0 },
            trajectoryVerbosity: 'CLIENT_TRAJECTORY_VERBOSITY_PROD_UI',
          },
          {
            onFrame(rawPayload) {
              const norm = normalizeStateUpdate(rawPayload, cascadeId);
              if (frameIndex === 0) norm.isFull = true;
              frameIndex++;
              writeSseEvent(res, 'state', norm);
            },
            onEnd() {
              writeSseEvent(res, 'end', { reason: 'upstream-end' });
              if (!res.writableEnded && !res.destroyed) res.end();
            },
            onError(err) {
              writeSseEvent(res, 'err', { message: err?.message || 'stream error' });
              if (!res.writableEnded && !res.destroyed) res.end();
            },
          },
        );

        const hb = setInterval(() => {
          if (res.destroyed || res.writableEnded) return;
          try {
            res.write(': ping\n\n');
          } catch {}
        }, SSE_HEARTBEAT_MS);
        hb.unref?.();

        const cleanup = () => {
          clearInterval(hb);
          cancelUpstream();
        };
        req.once('close', cleanup);
        res.once('close', cleanup);
        return true;
      }

      // 4. GET /m/api/convo/<uuid>/older — On-demand pagination for earlier messages
      if (pathname.startsWith('/m/api/convo/') && pathname.endsWith('/older')) {
        if (req.method !== 'GET') {
          sendJsonError(res, 405, { error: 'Method not allowed' }, cookieOpt);
          return true;
        }
        const cascadeId = pathname.slice('/m/api/convo/'.length, -'/older'.length).trim();
        if (!CONTEXT_GUID_RE.test(cascadeId)) {
          sendJsonError(res, 400, { error: 'Invalid conversation ID' }, cookieOpt);
          return true;
        }
        if (projectScope && (await projectScope.isCascadeBlockedAsync(cascadeId))) {
          sendJsonError(res, 403, { error: '该对话不在当前允许访问的项目范围内' }, cookieOpt);
          return true;
        }
        const endIndex = Math.max(0, Number(reqUrl.searchParams.get('endIndex')) || 0);
        const count = Math.min(100, Math.max(10, Number(reqUrl.searchParams.get('count')) || 50));
        const startIndex = Math.max(0, endIndex - count);
        if (endIndex <= 0) {
          await sendJson(req, res, { steps: [], startIndex: 0, endIndex: 0, totalSteps: 0 }, cookieOpt);
          return true;
        }
        const info = await resolveLiveInfo();
        if (!info?.port) {
          sendJsonError(res, 503, { error: 'Antigravity 后端未就绪' }, cookieOpt);
          return true;
        }

        const page = await new Promise((resolve, reject) => {
          let done = false;
          let cancel = () => {};
          const timer = setTimeout(() => {
            if (done) return;
            done = true;
            cancel();
            reject(Object.assign(new Error('加载历史消息超时'), { status: 504 }));
          }, 6000);
          timer.unref?.();

          cancel = openUpstreamConnectStream(
            info,
            `${LS_PREFIX}StreamAgentStateUpdates`,
            {
              conversationId: cascadeId,
              subscriberId: `agy-m-page-${Date.now()}`,
              initialStepsPageBounds: { startIndex, endIndexExclusive: endIndex },
              initialGeneratorMetadatasPageBounds: { startIndex: 0, endIndexExclusive: 0 },
              initialExecutorMetadatasPageBounds: { startIndex: 0, endIndexExclusive: 0 },
              trajectoryVerbosity: 'CLIENT_TRAJECTORY_VERBOSITY_PROD_UI',
            },
            {
              onFrame(rawPayload) {
                if (done) return;
                done = true;
                clearTimeout(timer);
                cancel();
                resolve(normalizeStateUpdate(rawPayload, cascadeId));
              },
              onEnd() {
                if (done) return;
                done = true;
                clearTimeout(timer);
                resolve({ steps: [], startIndex, endIndex, totalSteps: endIndex });
              },
              onError(err) {
                if (done) return;
                done = true;
                clearTimeout(timer);
                reject(err);
              },
            },
          );
        });

        await sendJson(req, res, page, cookieOpt);
        return true;
      }

      // 5. POST /m/api/start — Start a brand-new conversation
      if (pathname === '/m/api/start') {
        if (req.method !== 'POST') {
          sendJsonError(res, 405, { error: 'Method not allowed' }, cookieOpt);
          return true;
        }
        const body = await readJsonBody(req, 64 * 1024);
        const info = await resolveLiveInfo();
        if (!info?.port) {
          sendJsonError(res, 503, { error: 'Antigravity 后端未就绪' }, cookieOpt);
          return true;
        }
        let startPayload = {
          source: 'CORTEX_TRAJECTORY_SOURCE_CASCADE_CLIENT',
        };
        const rawModel =
          typeof body?.model === 'string'
            ? body.model.trim()
            : typeof body?.model?.model === 'string'
              ? body.model.model.trim()
              : '';
        if (rawModel) {
          startPayload.requestedModel = rawModel;
        }
        if (projectScope) {
          await projectScope.ensureResolved(false);
          if (!projectScope.getProjectId()) {
            sendJsonError(res, 503, { error: `项目 "${projectScope.rawSpec}" 尚未就绪` }, cookieOpt);
            return true;
          }
          startPayload = projectScope.rewriteStartCascadePayload(startPayload);
        } else if (typeof body?.projectId === 'string' && body.projectId && body.projectId !== 'outside-of-project') {
          startPayload.projectEnvConfig = {
            projectId: body.projectId.trim(),
            defaultProjectEnvironment: {},
          };
        }

        const resp = await callUpstreamJsonRpc(info, `${LS_PREFIX}StartCascade`, startPayload, 10_000);
        const cascadeId = resp?.cascadeId || '';
        if (projectScope && cascadeId) {
          projectScope.allowCascadeId(cascadeId);
        }
        await sendJson(req, res, { ok: true, cascadeId }, cookieOpt);
        return true;
      }

      // 6. POST /m/api/send — Send message (auto-creates conversation if cascadeId omitted!)
      if (pathname === '/m/api/send') {
        if (req.method !== 'POST') {
          sendJsonError(res, 405, { error: 'Method not allowed' }, cookieOpt);
          return true;
        }
        const body = await readJsonBody(req, 30 * 1024 * 1024);
        const text = typeof body?.text === 'string' ? body.text : '';
        const images = Array.isArray(body?.images) ? body.images : [];
        const audios = Array.isArray(body?.audios) ? body.audios : [];
        const mentions = Array.isArray(body?.mentions) ? body.mentions.slice(0, 12) : [];
        if (!text.trim() && images.length === 0 && audios.length === 0 && mentions.length === 0) {
          sendJsonError(res, 400, { error: '消息内容不能为空' }, cookieOpt);
          return true;
        }

        const info = await resolveLiveInfo();
        if (!info?.port) {
          sendJsonError(res, 503, { error: 'Antigravity 后端未就绪' }, cookieOpt);
          return true;
        }

        let cascadeId = typeof body?.cascadeId === 'string' ? body.cascadeId.trim() : '';
        const model = typeof body?.model === 'string' ? body.model.trim() : '';

        if (cascadeId) {
          if (!CONTEXT_GUID_RE.test(cascadeId)) {
            sendJsonError(res, 400, { error: 'Invalid cascadeId' }, cookieOpt);
            return true;
          }
          if (projectScope && (await projectScope.isCascadeBlockedAsync(cascadeId))) {
            sendJsonError(res, 403, { error: '该对话不在当前允许访问的项目范围内' }, cookieOpt);
            return true;
          }
        } else {
          let startPayload = { source: 'CORTEX_TRAJECTORY_SOURCE_CASCADE_CLIENT' };
          if (model) startPayload.requestedModel = model;
          if (projectScope) {
            await projectScope.ensureResolved(false);
            if (!projectScope.getProjectId()) {
              sendJsonError(res, 503, { error: `项目 "${projectScope.rawSpec}" 尚未就绪` }, cookieOpt);
              return true;
            }
            startPayload = projectScope.rewriteStartCascadePayload(startPayload);
          } else if (typeof body?.projectId === 'string' && body.projectId && body.projectId !== 'outside-of-project') {
            startPayload.projectEnvConfig = {
              projectId: body.projectId.trim(),
              defaultProjectEnvironment: {},
            };
          }
          const started = await callUpstreamJsonRpc(info, `${LS_PREFIX}StartCascade`, startPayload, 10_000);
          cascadeId = started?.cascadeId || '';
          if (!cascadeId) {
            sendJsonError(res, 502, { error: '创建对话失败，未返回 cascadeId' }, cookieOpt);
            return true;
          }
          if (projectScope) projectScope.allowCascadeId(cascadeId);
        }

        const mentionItems = [];
        if (mentions.length > 0) {
          let scopedDirs = null;
          const getScopedDirs = async () => {
            if (scopedDirs !== null) return scopedDirs;
            scopedDirs = [];
            if (cascadeId) scopedDirs.push(path.resolve(BRAIN_ROOT, cascadeId));
            try {
              const scopedProjects = await listNormalizedProjects(info, false);
              for (const sp of scopedProjects) {
                if (sp?.folderPath) scopedDirs.push(path.resolve(sp.folderPath));
              }
            } catch {}
            if (projectFilesManager) {
              try {
                const roots = await projectFilesManager.listRoots(false);
                for (const r of roots) {
                  if (r?.dir) scopedDirs.push(path.resolve(r.dir));
                }
              } catch {}
            }
            return scopedDirs;
          };

          for (const m of mentions) {
            if (!m || typeof m !== 'object') continue;
            if (m.kind === 'conversation' && typeof m.id === 'string' && CONTEXT_GUID_RE.test(m.id.trim())) {
              const refCid = m.id.trim();
              if (projectScope && (await projectScope.isCascadeBlockedAsync(refCid))) {
                sendJsonError(res, 403, { error: '无权引用当前项目范围外的对话' }, cookieOpt);
                return true;
              }
              mentionItems.push({
                item: {
                  conversation: {
                    id: refCid,
                    title: String(m.title || m.name || refCid).slice(0, 200),
                    ...(typeof m.lastModifiedTime === 'string' && m.lastModifiedTime
                      ? { lastModifiedTime: m.lastModifiedTime }
                      : {}),
                  },
                },
              });
            } else if (m.kind === 'file' && typeof m.uri === 'string' && m.uri.trim()) {
              const rawUri = m.uri.trim();
              const decoded = uriToReadablePath(rawUri);
              if (!decoded) continue;
              const resolved = path.resolve(decoded);
              if (projectScope) {
                const allowedDirs = await getScopedDirs();
                const okDir = allowedDirs.some((d) => isWithinDir(d, resolved));
                if (!okDir) {
                  sendJsonError(res, 403, { error: '仅允许引用当前项目范围内的文件' }, cookieOpt);
                  return true;
                }
              }
              const canonicalUri = rawUri.startsWith('file://') ? rawUri : pathToFileURL(resolved).href;
              mentionItems.push({ item: { file: { absoluteUri: canonicalUri } } });
            }
          }
        }

        const sendItems = [];
        const trimmedText = text.trim();
        if (mentionItems.length > 0 && trimmedText) {
          const slashHead = trimmedText.match(/^([/／][a-zA-Z0-9_-]+)(?:\s+([\s\S]*))?$/);
          if (slashHead) {
            const normalizedCmd = slashHead[1].replace(/^／/, '/');
            sendItems.push({ text: `${normalizedCmd} ` });
            sendItems.push(...mentionItems);
            if (slashHead[2] && slashHead[2].trim()) {
              sendItems.push({ text: ` ${slashHead[2].trim()}` });
            }
          } else {
            sendItems.push(...mentionItems);
            sendItems.push({ text: ` ${text}` });
          }
        } else if (mentionItems.length > 0) {
          sendItems.push(...mentionItems);
        } else if (trimmedText) {
          const normalizedText = text.replace(/^(\s*)／([a-zA-Z0-9_-]+)/, '$1/$2');
          sendItems.push({ text: normalizedText });
        }

        const sendPayload = {
          cascadeId,
          items: sendItems,
        };
        const mediaOut = [];
        for (const img of images.slice(0, 8)) {
          if (typeof img?.dataBase64 === 'string' && img.dataBase64.length > 0) {
            mediaOut.push({
              mimeType: typeof img.mimeType === 'string' && img.mimeType ? img.mimeType : 'image/jpeg',
              inlineData: img.dataBase64,
            });
          }
        }
        for (const aud of audios.slice(0, 4)) {
          if (typeof aud?.dataBase64 === 'string' && aud.dataBase64.length > 0) {
            mediaOut.push({
              mimeType: typeof aud.mimeType === 'string' && aud.mimeType ? aud.mimeType : 'audio/mp4',
              inlineData: aud.dataBase64,
              ...(Number.isFinite(Number(aud.durationSeconds)) ? { durationSeconds: Number(aud.durationSeconds) } : {}),
            });
          }
        }
        if (mediaOut.length > 0) {
          sendPayload.media = mediaOut;
        }
        if (model) {
          sendPayload.cascadeConfig = {
            plannerConfig: {
              planModel: model,
              supportsLatexRendering: true,
            },
          };
        }

        await callUpstreamJsonRpc(info, `${LS_PREFIX}SendUserCascadeMessage`, sendPayload, 45_000);
        await sendJson(req, res, { ok: true, cascadeId }, cookieOpt);
        return true;
      }

      // 7. POST /m/api/cancel — Stop running generation
      if (pathname === '/m/api/cancel') {
        if (req.method !== 'POST') {
          sendJsonError(res, 405, { error: 'Method not allowed' }, cookieOpt);
          return true;
        }
        const body = await readJsonBody(req, 8192);
        const cascadeId = typeof body?.cascadeId === 'string' ? body.cascadeId.trim() : '';
        if (!CONTEXT_GUID_RE.test(cascadeId)) {
          sendJsonError(res, 400, { error: 'Invalid cascadeId' }, cookieOpt);
          return true;
        }
        if (projectScope && (await projectScope.isCascadeBlockedAsync(cascadeId))) {
          sendJsonError(res, 403, { error: '无权操作该项目外对话' }, cookieOpt);
          return true;
        }
        const info = await resolveLiveInfo();
        await callUpstreamJsonRpc(info, `${LS_PREFIX}CancelCascadeInvocation`, {
          cascadeId,
          killBackgroundTasks: Boolean(body?.killBackgroundTasks ?? true),
        });
        await sendJson(req, res, { ok: true }, cookieOpt);
        return true;
      }

      // 8. POST /m/api/interact — Handle ask_question / permission / runCommand approvals
      if (pathname === '/m/api/interact') {
        if (req.method !== 'POST') {
          sendJsonError(res, 405, { error: 'Method not allowed' }, cookieOpt);
          return true;
        }
        const body = await readJsonBody(req, 128 * 1024);
        const cascadeId = typeof body?.cascadeId === 'string' ? body.cascadeId.trim() : '';
        if (!CONTEXT_GUID_RE.test(cascadeId) || !body?.interaction || typeof body.interaction !== 'object') {
          sendJsonError(res, 400, { error: 'Invalid interaction payload' }, cookieOpt);
          return true;
        }
        if (projectScope && (await projectScope.isCascadeBlockedAsync(cascadeId))) {
          sendJsonError(res, 403, { error: '无权操作该项目外对话' }, cookieOpt);
          return true;
        }
        const info = await resolveLiveInfo();
        await callUpstreamJsonRpc(info, `${LS_PREFIX}HandleCascadeUserInteraction`, {
          cascadeId,
          interaction: body.interaction,
        });
        await sendJson(req, res, { ok: true }, cookieOpt);
        return true;
      }

      // 9. POST /m/api/annotate — Pin / Unpin / Rename / Archive
      if (pathname === '/m/api/annotate') {
        if (req.method !== 'POST') {
          sendJsonError(res, 405, { error: 'Method not allowed' }, cookieOpt);
          return true;
        }
        const body = await readJsonBody(req, 16 * 1024);
        const cascadeId = typeof body?.cascadeId === 'string' ? body.cascadeId.trim() : '';
        if (!CONTEXT_GUID_RE.test(cascadeId) || !body?.annotations || typeof body.annotations !== 'object') {
          sendJsonError(res, 400, { error: 'Invalid annotations payload' }, cookieOpt);
          return true;
        }
        if (projectScope && (await projectScope.isCascadeBlockedAsync(cascadeId))) {
          sendJsonError(res, 403, { error: '无权修改该项目外对话' }, cookieOpt);
          return true;
        }
        const info = await resolveLiveInfo();
        await callUpstreamJsonRpc(info, `${LS_PREFIX}UpdateConversationAnnotations`, {
          cascadeIds: [cascadeId],
          annotations: body.annotations,
          mergeAnnotations: true,
        });
        await sendJson(req, res, { ok: true }, cookieOpt);
        return true;
      }

      // 10. POST /m/api/delete — Delete conversation
      if (pathname === '/m/api/delete') {
        if (req.method !== 'POST') {
          sendJsonError(res, 405, { error: 'Method not allowed' }, cookieOpt);
          return true;
        }
        const body = await readJsonBody(req, 8192);
        const cascadeId = typeof body?.cascadeId === 'string' ? body.cascadeId.trim() : '';
        if (!CONTEXT_GUID_RE.test(cascadeId)) {
          sendJsonError(res, 400, { error: 'Invalid cascadeId' }, cookieOpt);
          return true;
        }
        if (projectScope && (await projectScope.isCascadeBlockedAsync(cascadeId))) {
          sendJsonError(res, 403, { error: '无权删除该项目外对话' }, cookieOpt);
          return true;
        }
        const info = await resolveLiveInfo();
        await callUpstreamJsonRpc(info, `${LS_PREFIX}DeleteCascadeTrajectory`, { cascadeId });
        await sendJson(req, res, { ok: true }, cookieOpt);
        return true;
      }

      // Shared resolver for /m/api/artifact and /m/api/file (supports both ?uri=&cascadeId= and ?root=&path=)
      async function resolvePreviewTarget(urlObj) {
        const rootParam = (urlObj.searchParams.get('root') || '').trim();
        const relPathParam = urlObj.searchParams.get('path') || '';
        const rawUri = urlObj.searchParams.get('uri') || '';
        const cascadeId = (urlObj.searchParams.get('cascadeId') || '').trim();

        let resolved = '';
        let size = 0;
        let downloadUrl = '';
        let inlineUrl = '';

        if (rootParam && relPathParam) {
          if (!projectFilesManager?.resolveDownloadFile) {
            return { status: 404, error: '项目文件服务不可用' };
          }
          try {
            const rf = await projectFilesManager.resolveDownloadFile(rootParam, relPathParam);
            resolved = rf.fullPath;
            size = rf.size;
            const baseQs = `root=${encodeURIComponent(rf.root.id)}&path=${encodeURIComponent(rf.relPath)}`;
            downloadUrl = `/relay-files/download?${baseQs}`;
            inlineUrl = `/relay-files/download?${baseQs}&inline=1`;
          } catch (err) {
            const msg = String(err?.message || '无法读取文件');
            const st = Number.isInteger(err?.status) ? err.status : /traversal|escapes/i.test(msg) ? 403 : 404;
            return { status: st, error: msg };
          }
        } else if (rawUri) {
          if (projectScope) {
            if (!CONTEXT_GUID_RE.test(cascadeId) || (await projectScope.isCascadeBlockedAsync(cascadeId))) {
              return { status: 403, error: '无权读取该项目外文档' };
            }
          }
          const decodedPath = uriToReadablePath(rawUri);
          if (!decodedPath) {
            return { status: 400, error: '无效文件路径' };
          }
          resolved = path.resolve(decodedPath);
          if (projectScope) {
            let allowed = isWithinDir(path.resolve(BRAIN_ROOT, cascadeId), resolved);
            if (!allowed && projectFilesManager?.listRoots) {
              try {
                const roots = await projectFilesManager.listRoots(false);
                for (const r of roots) {
                  if (r?.dir && isWithinDir(r.dir, resolved)) {
                    allowed = true;
                    break;
                  }
                }
              } catch {}
            }
            if (!allowed) {
              try {
                const info = await resolveLiveInfo();
                const scopedProjects = info?.port ? await listNormalizedProjects(info, false) : [];
                for (const sp of scopedProjects) {
                  if (sp?.folderPath && isWithinDir(sp.folderPath, resolved)) {
                    allowed = true;
                    break;
                  }
                }
              } catch {}
            }
            if (!allowed) {
              return { status: 403, error: '仅允许读取当前项目或当前对话内的文档' };
            }
          }
          const st = await fs.promises.stat(resolved).catch(() => null);
          if (!st || !st.isFile()) {
            return { status: 404, error: '文档不存在' };
          }
          size = st.size;
          const fileQs = `uri=${encodeURIComponent(rawUri)}${cascadeId ? `&cascadeId=${encodeURIComponent(cascadeId)}` : ''}`;
          inlineUrl = `/m/api/file?${fileQs}`;
          downloadUrl = `/m/api/file?${fileQs}&dl=1`;
        } else {
          return { status: 400, error: 'Invalid artifact query' };
        }

        const ext = path.extname(resolved).toLowerCase();
        const isBinary = PREVIEWABLE_BINARY_EXTS.has(ext);
        const isText = READABLE_DOC_EXTS.has(ext);
        if (!isBinary && !isText) {
          return { status: 403, error: '暂不支持在线阅读该文件类型（' + (ext || '无后缀') + '）' };
        }
        const maxBytes = isBinary ? 512 * 1024 * 1024 : 2 * 1024 * 1024;
        if (size > maxBytes) {
          return { status: 404, error: `文档超过 ${isBinary ? '512MB' : '2MB'} 预览大小限制` };
        }
        return {
          ok: true,
          resolved,
          name: path.basename(resolved),
          ext,
          size,
          isBinary,
          downloadUrl,
          inlineUrl,
        };
      }

      // 11. GET /m/api/artifact — Read markdown/text/Office/PDF doc safely for fullscreen mobile reader
      if (pathname === '/m/api/artifact') {
        if (req.method !== 'GET') {
          sendJsonError(res, 405, { error: 'Method not allowed' }, cookieOpt);
          return true;
        }
        const target = await resolvePreviewTarget(reqUrl);
        if (!target.ok) {
          sendJsonError(res, target.status || 400, { error: target.error }, cookieOpt);
          return true;
        }
        if (target.ext === '.pdf') {
          await sendJson(
            req,
            res,
            {
              ok: true,
              kind: 'pdf',
              name: target.name,
              ext: target.ext,
              size: target.size,
              downloadUrl: target.downloadUrl,
              inlineUrl: target.inlineUrl,
              plainText: '',
            },
            cookieOpt,
          );
          return true;
        }
        if (target.isBinary) {
          let parsed;
          try {
            parsed = parseOfficeFilePreview(target.resolved, target.ext);
          } catch (err) {
            parsed = {
              kind: 'legacy-office',
              ext: target.ext,
              parseError: err?.message || '文档解析失败',
              plainText: '',
            };
          }
          await sendJson(
            req,
            res,
            {
              ok: true,
              name: target.name,
              ext: target.ext,
              size: target.size,
              downloadUrl: target.downloadUrl,
              inlineUrl: target.inlineUrl,
              ...parsed,
            },
            cookieOpt,
          );
          return true;
        }
        const content = await fs.promises.readFile(target.resolved, 'utf8');
        await sendJson(
          req,
          res,
          {
            ok: true,
            kind: 'text',
            name: target.name,
            ext: target.ext,
            size: target.size,
            isMarkdown: target.ext === '.md' || target.ext === '.markdown' || target.ext === '.mdx',
            content,
            downloadUrl: target.downloadUrl,
            inlineUrl: target.inlineUrl,
          },
          cookieOpt,
        );
        return true;
      }

      // 11b. GET /m/api/file — Serve raw Office/PDF/text doc safely for inline PDF preview or iOS QuickLook/Share
      if (pathname === '/m/api/file') {
        if (req.method !== 'GET' && req.method !== 'HEAD') {
          sendJsonError(res, 405, { error: 'Method not allowed' }, cookieOpt);
          return true;
        }
        const target = await resolvePreviewTarget(reqUrl);
        if (!target.ok) {
          sendJsonError(res, target.status || 400, { error: target.error }, cookieOpt);
          return true;
        }
        const forceDl = reqUrl.searchParams.get('dl') === '1';
        const contentType = BINARY_MIME_BY_EXT[target.ext] || 'text/plain; charset=utf-8';
        const asciiFallback = target.name.replace(/[^\x20-\x7e]/g, '_').replace(/["\\]/g, '_') || 'file';
        const encoded = encodeURIComponent(target.name).replace(
          /[!'()*]/g,
          (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`,
        );
        const disp = forceDl ? 'attachment' : 'inline';
        res.writeHead(200, {
          ...cookieOpt,
          'content-type': contentType,
          'content-length': String(target.size),
          'content-disposition': `${disp}; filename="${asciiFallback}"; filename*=UTF-8''${encoded}`,
          'cache-control': 'private, max-age=300',
          'x-content-type-options': 'nosniff',
        });
        if (req.method === 'HEAD') {
          res.end();
          return true;
        }
        const stream = fs.createReadStream(target.resolved);
        stream.on('error', () => {
          if (!res.destroyed) res.destroy();
        });
        res.once('close', () => stream.destroy());
        stream.pipe(res);
        return true;
      }

      // 12. GET /m/api/media?uri=...&cascadeId=... — Serve conversation/project image safely for mobile thumbnails & lightbox
      if (pathname === '/m/api/media') {
        if (req.method !== 'GET' && req.method !== 'HEAD') {
          sendJsonError(res, 405, { error: 'Method not allowed' }, cookieOpt);
          return true;
        }
        const rawUri = reqUrl.searchParams.get('uri') || '';
        const cascadeId = (reqUrl.searchParams.get('cascadeId') || '').trim();
        if (!rawUri) {
          sendJsonError(res, 400, { error: 'Invalid media query' }, cookieOpt);
          return true;
        }
        if (projectScope) {
          if (!CONTEXT_GUID_RE.test(cascadeId) || (await projectScope.isCascadeBlockedAsync(cascadeId))) {
            sendJsonError(res, 403, { error: '无权读取该项目外媒体' }, cookieOpt);
            return true;
          }
        }
        const decodedPath = uriToReadablePath(rawUri);
        if (!decodedPath) {
          sendJsonError(res, 400, { error: '无效图片路径' }, cookieOpt);
          return true;
        }
        const resolved = path.resolve(decodedPath);
        if (projectScope) {
          let allowed = isWithinDir(path.resolve(BRAIN_ROOT, cascadeId), resolved);
          if (!allowed) {
            try {
              const info = await resolveLiveInfo();
              const scopedProjects = info?.port ? await listNormalizedProjects(info, false) : [];
              for (const sp of scopedProjects) {
                if (sp?.folderPath && isWithinDir(sp.folderPath, resolved)) {
                  allowed = true;
                  break;
                }
              }
            } catch {}
          }
          if (!allowed) {
            sendJsonError(res, 403, { error: '仅允许读取当前项目或当前对话内的图片' }, cookieOpt);
            return true;
          }
        }
        const ext = path.extname(resolved).toLowerCase();
        const mimeMap = {
          '.jpg': 'image/jpeg',
          '.jpeg': 'image/jpeg',
          '.png': 'image/png',
          '.webp': 'image/webp',
          '.gif': 'image/gif',
        };
        const contentType = mimeMap[ext];
        if (!contentType) {
          sendJsonError(res, 415, { error: '不支持的图片格式' }, cookieOpt);
          return true;
        }
        const st = await fs.promises.stat(resolved).catch(() => null);
        if (!st || !st.isFile() || st.size > 20 * 1024 * 1024) {
          sendJsonError(res, 404, { error: '图片不存在' }, cookieOpt);
          return true;
        }
        const baseName = path.basename(resolved) || `image${ext}`;
        const asciiFallback = baseName.replace(/[^\x20-\x7e]/g, '_').replace(/["\\]/g, '_');
        const buf = req.method === 'HEAD' ? null : await fs.promises.readFile(resolved);
        res.writeHead(200, {
          ...cookieOpt,
          'content-type': contentType,
          'content-length': String(st.size),
          'content-disposition': `inline; filename="${asciiFallback}"; filename*=UTF-8''${encodeURIComponent(baseName)}`,
          'cache-control': 'private, max-age=86400',
          'x-content-type-options': 'nosniff',
        });
        res.end(buf || undefined);
        return true;
      }

      // 11. GET /m/api/mentions — Searchable slash commands, project files, and local rules/skills
      if (pathname === '/m/api/mentions') {
        if (req.method !== 'GET') {
          sendJsonError(res, 405, { error: 'Method not allowed' }, cookieOpt);
          return true;
        }
        const urlObj = new URL(req.url || '/', 'https://localhost');
        const q = (urlObj.searchParams.get('q') || '').trim().toLowerCase();
        const reqProjId = (urlObj.searchParams.get('projectId') || '').trim();

        // 1. Slash commands (builtins + unscoped local skills)
        let localSkills = [];
        let localRules = [];
        if (!projectScope) {
          if (Date.now() - localSkillsRulesCache.at > 30_000) {
            const scanned = await scanLocalSkillsAndRules();
            localSkillsRulesCache = { at: Date.now(), ...scanned };
          }
          localSkills = localSkillsRulesCache.skills;
          localRules = localSkillsRulesCache.rules;
        }

        const seenCmd = new Set();
        const commands = [];
        for (const c of [...BUILTIN_SLASH_COMMANDS, ...localSkills]) {
          if (seenCmd.has(c.cmd)) continue;
          seenCmd.add(c.cmd);
          if (!q || c.cmd.toLowerCase().includes(q) || String(c.desc || '').toLowerCase().includes(q)) {
            commands.push({ cmd: c.cmd, desc: c.desc, kind: c.kind });
          }
        }

        // 2. Rules & skills as @file mentions (unscoped only)
        const rules = [];
        if (!projectScope) {
          for (const r of localRules) {
            if (!q || r.name.toLowerCase().includes(q) || r.desc.toLowerCase().includes(q)) {
              rules.push(r);
            }
          }
          for (const s of localSkills) {
            if (!q || s.name.toLowerCase().includes(q) || s.desc.toLowerCase().includes(q)) {
              rules.push({ kind: 'file', subkind: 'skill', name: `${s.name} (技能)`, desc: s.desc, uri: s.uri });
            }
          }
        }

        // 3. Project files (strictly respecting projectScope!)
        const files = [];
        const info = await resolveLiveInfo().catch(() => null);
        const rootList = [];
        const seenDirs = new Set();
        const pushRoot = (dir, name, id) => {
          if (!dir) return;
          const resDir = path.resolve(dir);
          const normKey = process.platform === 'win32' ? resDir.toLowerCase() : resDir;
          if (seenDirs.has(normKey)) return;
          seenDirs.add(normKey);
          rootList.push({ dir: resDir, name: name || path.basename(resDir), id: id || '' });
        };

        if (projectFilesManager) {
          try {
            const roots = await projectFilesManager.listRoots(false);
            for (const r of roots) pushRoot(r.dir, r.name, r.id);
          } catch {}
        }
        if (info?.port) {
          try {
            const projs = await listNormalizedProjects(info, false);
            for (const p of projs) {
              if (p?.folderPath) pushRoot(p.folderPath, p.name, p.id);
            }
          } catch {}
        }

        // Prioritize the currently active project first
        if (reqProjId && reqProjId !== 'outside-of-project') {
          rootList.sort((a, b) => (a.id === reqProjId ? -1 : b.id === reqProjId ? 1 : 0));
        }

        for (const r of rootList.slice(0, 6)) {
          if (files.length >= 40) break;
          const found = await scanRootFilesForMention(r.dir, r.name, q, Math.max(12, 40 - files.length));
          files.push(...found);
        }

        await sendJson(req, res, { commands, files: files.slice(0, 40), rules: rules.slice(0, 24) }, cookieOpt);
        return true;
      }

      sendJsonError(res, 404, { error: 'Unknown mobile API route' }, cookieOpt);
      return true;
    } catch (err) {
      const status = Number.isInteger(err?.status) ? err.status : 500;
      sendJsonError(res, status, { error: err?.message || 'Mobile API error' }, cookieOpt);
      return true;
    }
  };
}
