import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import https from 'node:https';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { LS_RPC_PREFIX } from './project-scope.mjs';

export const DEFAULT_MAX_UPLOAD_BYTES = 512 * 1024 * 1024; // 512 MiB per file
const ROOTS_CACHE_TTL_MS = 30_000;

const MIME_BY_EXT = new Map([
  ['.txt', 'text/plain; charset=utf-8'],
  ['.md', 'text/markdown; charset=utf-8'],
  ['.markdown', 'text/markdown; charset=utf-8'],
  ['.json', 'application/json; charset=utf-8'],
  ['.csv', 'text/csv; charset=utf-8'],
  ['.tsv', 'text/tab-separated-values; charset=utf-8'],
  ['.xml', 'application/xml; charset=utf-8'],
  ['.yaml', 'text/yaml; charset=utf-8'],
  ['.yml', 'text/yaml; charset=utf-8'],
  ['.html', 'text/html; charset=utf-8'],
  ['.htm', 'text/html; charset=utf-8'],
  ['.css', 'text/css; charset=utf-8'],
  ['.js', 'application/javascript; charset=utf-8'],
  ['.mjs', 'application/javascript; charset=utf-8'],
  ['.ts', 'text/plain; charset=utf-8'],
  ['.py', 'text/plain; charset=utf-8'],
  ['.log', 'text/plain; charset=utf-8'],
  ['.pdf', 'application/pdf'],
  ['.doc', 'application/msword'],
  ['.docx', 'application/vnd.openxmlformats-officedocument.wordprocessingml.document'],
  ['.xls', 'application/vnd.ms-excel'],
  ['.xlsx', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'],
  ['.ppt', 'application/vnd.ms-powerpoint'],
  ['.pptx', 'application/vnd.openxmlformats-officedocument.presentationml.presentation'],
  ['.png', 'image/png'],
  ['.jpg', 'image/jpeg'],
  ['.jpeg', 'image/jpeg'],
  ['.gif', 'image/gif'],
  ['.webp', 'image/webp'],
  ['.bmp', 'image/bmp'],
  ['.heic', 'image/heic'],
  ['.heif', 'image/heif'],
  ['.svg', 'image/svg+xml'],
  ['.mp4', 'video/mp4'],
  ['.mov', 'video/quicktime'],
  ['.webm', 'video/webm'],
  ['.mkv', 'video/x-matroska'],
  ['.mp3', 'audio/mpeg'],
  ['.m4a', 'audio/mp4'],
  ['.wav', 'audio/wav'],
  ['.ogg', 'audio/ogg'],
  ['.zip', 'application/zip'],
  ['.gz', 'application/gzip'],
  ['.tar', 'application/x-tar'],
  ['.7z', 'application/x-7z-compressed'],
  ['.rar', 'application/vnd.rar'],
]);

export function guessMimeType(filename = '') {
  const ext = path.extname(String(filename || '')).toLowerCase();
  return MIME_BY_EXT.get(ext) || 'application/octet-stream';
}

export function sanitizeFilename(rawName = '') {
  const base = path.basename(String(rawName || '').replace(/\\/g, '/'));
  let cleaned = base
    .replace(/[\u0000-\u001f\u007f]/g, '')
    .replace(/[<>:"/\\|?*]/g, '_')
    .replace(/^\.+/, '')
    .replace(/[. ]+$/, '')
    .trim();
  if (!cleaned) cleaned = 'file';
  // Prevent Windows reserved device names
  if (/^(con|prn|aux|nul|com[1-9]|lpt[1-9])(\.|$)/i.test(cleaned)) {
    cleaned = `_${cleaned}`;
  }
  if (cleaned.length > 160) {
    const ext = path.extname(cleaned).slice(0, 20);
    const stem = cleaned.slice(0, Math.max(1, 160 - ext.length));
    cleaned = `${stem}${ext}`;
  }
  return cleaned;
}

export function normalizeRelPath(rawPath = '') {
  const s = String(rawPath || '').trim().replace(/\\/g, '/');
  if (!s || s === '.' || s === '/') return '';
  if (s.includes('\0') || /^[a-zA-Z]:/.test(s) || s.startsWith('/')) {
    throw new Error('Invalid relative path');
  }
  const parts = [];
  for (const seg of s.split('/')) {
    if (!seg || seg === '.') continue;
    if (seg === '..') {
      throw new Error('Path traversal is not allowed');
    }
    parts.push(seg);
  }
  return parts.join('/');
}

function isPathInsideRoot(rootDir, targetPath) {
  const normRoot = path.resolve(rootDir);
  const normTarget = path.resolve(targetPath);
  const cmpRoot = process.platform === 'win32' ? normRoot.toLowerCase() : normRoot;
  const cmpTarget = process.platform === 'win32' ? normTarget.toLowerCase() : normTarget;
  if (cmpTarget === cmpRoot) return true;
  const prefix = cmpRoot.endsWith(path.sep) ? cmpRoot : cmpRoot + path.sep;
  return cmpTarget.startsWith(prefix);
}

function resolveRealAncestor(targetPath) {
  let cur = path.resolve(targetPath);
  while (true) {
    try {
      return fs.realpathSync(cur);
    } catch {
      const parent = path.dirname(cur);
      if (parent === cur) return cur;
      cur = parent;
    }
  }
}

export function resolveSafePathInRoot(rootDir, rawRelPath = '') {
  const rel = normalizeRelPath(rawRelPath);
  const resolvedRoot = path.resolve(rootDir);
  const target = rel ? path.resolve(resolvedRoot, rel) : resolvedRoot;
  if (!isPathInsideRoot(resolvedRoot, target)) {
    throw new Error('Target path escapes root directory');
  }
  if (fs.existsSync(resolvedRoot)) {
    const realRoot = fs.realpathSync(resolvedRoot);
    const realAncestor = resolveRealAncestor(target);
    if (!isPathInsideRoot(realRoot, realAncestor)) {
      throw new Error('Symlink target escapes root directory');
    }
  }
  return { relPath: rel, fullPath: target };
}

function uriToLocalDir(uri) {
  if (typeof uri !== 'string' || !uri.trim()) return '';
  const trimmed = uri.trim();
  if (!trimmed.toLowerCase().startsWith('file://')) return '';
  try {
    let p = fileURLToPath(trimmed);
    // Normalize lowercase Windows drive letter (d:\foo -> D:\foo)
    if (process.platform === 'win32' && /^[a-z]:/.test(p)) {
      p = p[0].toUpperCase() + p.slice(1);
    }
    return path.resolve(p);
  } catch {
    return '';
  }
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

function todayFolderName(now = new Date()) {
  const y = now.getFullYear();
  const m = String(now.getMonth() + 1).padStart(2, '0');
  const d = String(now.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

function pickUniqueFilePath(dirPath, cleanName) {
  const ext = path.extname(cleanName);
  const stem = ext ? cleanName.slice(0, -ext.length) : cleanName;
  let candidate = path.join(dirPath, cleanName);
  if (!fs.existsSync(candidate)) {
    return { finalName: cleanName, finalPath: candidate };
  }
  for (let i = 2; i < 10_000; i++) {
    const nextName = `${stem} (${i})${ext}`;
    candidate = path.join(dirPath, nextName);
    if (!fs.existsSync(candidate)) {
      return { finalName: nextName, finalPath: candidate };
    }
  }
  const fallbackName = `${stem}-${Date.now()}${ext}`;
  return { finalName: fallbackName, finalPath: path.join(dirPath, fallbackName) };
}

export function buildContentDisposition(filename, inline = false) {
  const safeName = sanitizeFilename(filename);
  const asciiFallback = safeName.replace(/[^\x20-\x7e]/g, '_').replace(/["\\]/g, '_') || 'file';
  const encoded = encodeURIComponent(safeName).replace(
    /[!'()*]/g,
    (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`,
  );
  const disp = inline ? 'inline' : 'attachment';
  return `${disp}; filename="${asciiFallback}"; filename*=UTF-8''${encoded}`;
}

/**
 * Manages safe, sandboxed file upload, directory browsing, and download
 * scoped to Antigravity Project workspace folder(s).
 *
 * - When projectScope is active (e.g. Phone B on port 8422), ONLY that single
 *   project's local folder is accessible.
 * - When projectScope is null (e.g. Phone A on port 8421), all host projects
 *   with local folders plus a general mobile inbox folder are available.
 */
export function createProjectFilesManager({
  projectScope = null,
  getTargetInfo = null,
  staticRoots = null,
  fallbackBaseDir = path.join(os.homedir(), '.gemini', 'antigravity', 'scratch', 'mobile-uploads'),
  maxUploadBytes = DEFAULT_MAX_UPLOAD_BYTES,
} = {}) {
  let cachedRoots = null;
  let cachedAt = 0;

  async function discoverRoots(force = false) {
    if (Array.isArray(staticRoots)) {
      return staticRoots.map((r) => ({
        id: String(r.id),
        name: String(r.name || r.id),
        dir: path.resolve(r.dir),
      }));
    }
    const now = Date.now();
    if (!force && cachedRoots && now - cachedAt < ROOTS_CACHE_TTL_MS) {
      return cachedRoots;
    }

    const roots = [];
    const seenDirs = new Set();
    const pushRoot = (id, name, dir) => {
      if (!dir) return;
      const resolved = path.resolve(dir);
      const key = process.platform === 'win32' ? resolved.toLowerCase() : resolved;
      if (seenDirs.has(key)) return;
      seenDirs.add(key);
      roots.push({ id, name, dir: resolved });
    };

    const info = typeof getTargetInfo === 'function' ? (await getTargetInfo(false)) || (await getTargetInfo(true)) : null;

    if (projectScope) {
      const pid = await projectScope.ensureResolved(false);
      if (pid && info?.port) {
        const rp = await callUpstreamJsonRpc(info, `${LS_RPC_PREFIX}ReadProject`, { id: pid });
        const projName = rp?.project?.name || projectScope.getProjectName() || pid;
        const resources = Array.isArray(rp?.project?.projectResources?.resources)
          ? rp.project.projectResources.resources
          : [];
        let idx = 0;
        for (const res of resources) {
          const dir = uriToLocalDir(res?.folderUri);
          if (!dir) continue;
          const rid = idx === 0 ? pid : `${pid}:${idx}`;
          const label = idx === 0 ? projName : `${projName} (${path.basename(dir)})`;
          pushRoot(rid, label, dir);
          idx++;
        }
        if (roots.length === 0) {
          // Scoped project has no local folder attached yet -> use dedicated isolated subdir
          pushRoot(pid, projName, path.join(fallbackBaseDir, projectScope.getScopeKey()));
        }
      }
      // Fail closed if scoped project is not resolved yet
      cachedRoots = roots;
      cachedAt = now;
      return roots;
    }

    // Unscoped mode (Phone A): discover all host projects with local folders + general mobile inbox
    if (info?.port) {
      const listed = await callUpstreamJsonRpc(info, `${LS_RPC_PREFIX}ListProjects`, {});
      const ids = Array.isArray(listed?.projectIds) ? listed.projectIds : [];
      const fetched = await Promise.all(
        ids
          .filter((id) => id && id !== 'outside-of-project')
          .map(async (id) => ({
            id,
            rp: await callUpstreamJsonRpc(info, `${LS_RPC_PREFIX}ReadProject`, { id }),
          })),
      );
      for (const { id, rp } of fetched) {
        const projName = rp?.project?.name || id;
        const resources = Array.isArray(rp?.project?.projectResources?.resources)
          ? rp.project.projectResources.resources
          : [];
        let idx = 0;
        for (const res of resources) {
          const dir = uriToLocalDir(res?.folderUri);
          if (!dir) continue;
          const rid = idx === 0 ? id : `${id}:${idx}`;
          const label = idx === 0 ? projName : `${projName} (${path.basename(dir)})`;
          pushRoot(rid, label, dir);
          idx++;
        }
      }
    }

    pushRoot('mobile-inbox', '手机通用收件箱', fallbackBaseDir);
    cachedRoots = roots;
    cachedAt = now;
    return roots;
  }

  async function resolveRoot(rootId = '') {
    let roots = await discoverRoots(false);
    let found = rootId ? roots.find((r) => r.id === rootId) : roots[0] || null;
    if (!found && rootId) {
      roots = await discoverRoots(true);
      found = roots.find((r) => r.id === rootId) || null;
    }
    return found;
  }

  async function listDirectory(rootId = '', rawRelPath = '') {
    const root = await resolveRoot(rootId);
    if (!root) {
      const err = new Error('Project folder not available');
      err.status = projectScope ? 503 : 404;
      throw err;
    }
    const { relPath, fullPath } = resolveSafePathInRoot(root.dir, rawRelPath);
    if (!fs.existsSync(fullPath)) {
      if (relPath === '') {
        fs.mkdirSync(fullPath, { recursive: true });
      } else {
        const err = new Error('Folder not found');
        err.status = 404;
        throw err;
      }
    }
    const stat = await fs.promises.stat(fullPath);
    if (!stat.isDirectory()) {
      const err = new Error('Not a directory');
      err.status = 400;
      throw err;
    }

    const dirents = await fs.promises.readdir(fullPath, { withFileTypes: true });
    const entries = [];
    for (const d of dirents) {
      if (d.name === '.git' || d.name.endsWith('.agy-upload.part')) continue;
      const childRel = relPath ? `${relPath}/${d.name}` : d.name;
      const childFull = path.join(fullPath, d.name);
      try {
        const st = await fs.promises.stat(childFull);
        const isDir = st.isDirectory();
        entries.push({
          name: d.name,
          relPath: childRel,
          fullPath: childFull,
          isDir,
          size: isDir ? 0 : st.size,
          mtimeMs: Math.round(st.mtimeMs),
          ext: isDir ? '' : path.extname(d.name).toLowerCase(),
        });
      } catch {
        // Ignore broken symlinks or inaccessible entries
      }
    }

    entries.sort((a, b) => {
      if (a.isDir !== b.isDir) return a.isDir ? -1 : 1;
      if (a.isDir) return a.name.localeCompare(b.name, 'zh-CN');
      return b.mtimeMs - a.mtimeMs || a.name.localeCompare(b.name, 'zh-CN');
    });

    const parentPath = relPath.includes('/') ? relPath.slice(0, relPath.lastIndexOf('/')) : relPath ? '' : null;

    return {
      root: { id: root.id, name: root.name, dir: root.dir },
      path: relPath,
      parentPath,
      fullDir: fullPath,
      entries,
    };
  }

  async function saveUploadStream(req, { rootId = '', dir = 'auto', filename = 'file' } = {}) {
    const root = await resolveRoot(rootId);
    if (!root) {
      const err = new Error('Project folder not available');
      err.status = projectScope ? 503 : 404;
      throw err;
    }

    const targetDirRel = dir === 'auto' ? `uploads/${todayFolderName()}` : normalizeRelPath(dir);
    const { relPath: safeDirRel, fullPath: targetDirFull } = resolveSafePathInRoot(root.dir, targetDirRel);
    await fs.promises.mkdir(targetDirFull, { recursive: true });
    // Re-verify realpath after mkdir
    resolveSafePathInRoot(root.dir, safeDirRel);

    const cleanName = sanitizeFilename(filename);
    const contentLenHeader = Number(req.headers?.['content-length'] || 0);
    if (Number.isFinite(contentLenHeader) && contentLenHeader > maxUploadBytes) {
      const err = new Error(`File exceeds maximum allowed size (${Math.round(maxUploadBytes / (1024 * 1024))} MB)`);
      err.status = 413;
      throw err;
    }

    const tmpName = `.${crypto.randomBytes(6).toString('hex')}.agy-upload.part`;
    const tmpPath = path.join(targetDirFull, tmpName);
    const out = fs.createWriteStream(tmpPath, { flags: 'wx' });

    let written = 0;
    let failed = false;
    const cleanupTmp = () => {
      fs.promises.unlink(tmpPath).catch(() => {});
    };

    try {
      await new Promise((resolve, reject) => {
        const abortWith = (err) => {
          if (failed) return;
          failed = true;
          req.unpipe?.(out);
          out.destroy();
          reject(err);
        };

        req.on('data', (chunk) => {
          if (failed) return;
          written += chunk.length;
          if (written > maxUploadBytes) {
            const err = new Error(`File exceeds maximum allowed size (${Math.round(maxUploadBytes / (1024 * 1024))} MB)`);
            err.status = 413;
            abortWith(err);
            return;
          }
          if (!out.write(chunk)) {
            req.pause();
            out.once('drain', () => {
              if (!failed) req.resume();
            });
          }
        });

        req.on('end', () => {
          if (!failed) out.end();
        });
        req.on('aborted', () => {
          const err = new Error('Upload aborted by client');
          err.status = 499;
          abortWith(err);
        });
        req.on('error', (err) => abortWith(err));
        out.on('error', (err) => abortWith(err));
        out.on('finish', () => {
          if (!failed) resolve();
        });
      });

      const { finalName, finalPath } = pickUniqueFilePath(targetDirFull, cleanName);
      await fs.promises.rename(tmpPath, finalPath);
      const st = await fs.promises.stat(finalPath);
      const fileRel = safeDirRel ? `${safeDirRel}/${finalName}` : finalName;

      return {
        root: { id: root.id, name: root.name, dir: root.dir },
        file: {
          name: finalName,
          relPath: fileRel,
          fullPath: finalPath,
          size: st.size,
          mtimeMs: Math.round(st.mtimeMs),
        },
      };
    } catch (err) {
      cleanupTmp();
      throw err;
    }
  }

  async function resolveDownloadFile(rootId = '', rawRelPath = '') {
    const root = await resolveRoot(rootId);
    if (!root) {
      const err = new Error('Project folder not available');
      err.status = projectScope ? 503 : 404;
      throw err;
    }
    const { relPath, fullPath } = resolveSafePathInRoot(root.dir, rawRelPath);
    if (!relPath) {
      const err = new Error('Missing file path');
      err.status = 400;
      throw err;
    }
    if (!fs.existsSync(fullPath)) {
      const err = new Error('File not found');
      err.status = 404;
      throw err;
    }
    const st = await fs.promises.stat(fullPath);
    if (!st.isFile()) {
      const err = new Error('Not a file');
      err.status = 400;
      throw err;
    }
    return {
      root: { id: root.id, name: root.name, dir: root.dir },
      relPath,
      fullPath,
      name: path.basename(fullPath),
      size: st.size,
      mtimeMs: Math.round(st.mtimeMs),
      mimeType: guessMimeType(fullPath),
    };
  }

  async function makeDirectory(rootId = '', parentRelPath = '', rawFolderName = '') {
    const root = await resolveRoot(rootId);
    if (!root) {
      const err = new Error('Project folder not available');
      err.status = projectScope ? 503 : 404;
      throw err;
    }
    const folderName = sanitizeFilename(rawFolderName);
    const parentRel = normalizeRelPath(parentRelPath);
    const targetRel = parentRel ? `${parentRel}/${folderName}` : folderName;
    const { relPath, fullPath } = resolveSafePathInRoot(root.dir, targetRel);
    await fs.promises.mkdir(fullPath, { recursive: true });
    return { ok: true, relPath, fullPath, name: folderName };
  }

  async function deleteEntry(rootId = '', rawRelPath = '') {
    const root = await resolveRoot(rootId);
    if (!root) {
      const err = new Error('Project folder not available');
      err.status = projectScope ? 503 : 404;
      throw err;
    }
    const { relPath, fullPath } = resolveSafePathInRoot(root.dir, rawRelPath);
    if (!relPath) {
      const err = new Error('Cannot delete project root');
      err.status = 400;
      throw err;
    }
    if (!fs.existsSync(fullPath)) {
      const err = new Error('Entry not found');
      err.status = 404;
      throw err;
    }
    const st = await fs.promises.lstat(fullPath);
    if (st.isDirectory()) {
      const items = await fs.promises.readdir(fullPath);
      if (items.length > 0) {
        const err = new Error('只能删除空文件夹（请先删除内部文件）');
        err.status = 400;
        throw err;
      }
      await fs.promises.rmdir(fullPath);
    } else {
      await fs.promises.unlink(fullPath);
    }
    return { ok: true, relPath };
  }

  return {
    isScoped: () => Boolean(projectScope),
    maxUploadBytes,
    listRoots: (force = false) => discoverRoots(force),
    listDirectory,
    saveUploadStream,
    resolveDownloadFile,
    makeDirectory,
    deleteEntry,
  };
}
