// dsh-sync core: WebDAV transport, portable item discovery, push/pull engine.
// Mirrors G:/deepseek_harness/tools/dsh-sync.ps1 without using external packages.

import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import crypto from 'node:crypto';
import http from 'node:http';
import https from 'node:https';
import { fileURLToPath } from 'node:url';

export const TOOL_VERSION = '1.0.0';
export const DEFAULT_PROFILE = 'desktop';
export const TEXT_EXTENSIONS = new Set([
  '.md', '.json', '.jsonc', '.yml', '.yaml', '.js', '.mjs', '.cjs', '.ts', '.txt', '.toml', '.ini', '.ps1', '.sh',
]);
export const EXCLUDED_SEGMENTS = new Set(['node_modules', '.git', '__pycache__', '.ds_store']);
export const REQUEST_TIMEOUT_MS = 60_000;

export class SyncError extends Error {
  constructor(message, code = 'SYNC_FAILED') {
    super(message);
    this.name = 'SyncError';
    this.code = code;
  }
}

function formatStamp(date = new Date()) {
  const p = (n) => String(n).padStart(2, '0');
  return `${date.getFullYear()}${p(date.getMonth() + 1)}${p(date.getDate())}-${p(date.getHours())}${p(date.getMinutes())}${p(date.getSeconds())}`;
}

function redact(text, secrets = []) {
  let out = String(text);
  for (const secret of secrets) {
    if (typeof secret === 'string' && secret.length > 0) out = out.split(secret).join('***');
  }
  return out;
}

export function sanitizeError(err, secrets = []) {
  const msg = err && typeof err.message === 'string' ? err.message : String(err);
  return redact(msg, secrets);
}

function assertSafeSegments(segments, label) {
  for (const seg of segments) {
    if (!seg || seg === '.' || seg === '..' || /[\u0000-\u001f\u007f\\/:*?"<>|]/.test(seg)) {
      throw new SyncError(`${label} 含有不允许的路径片段：${JSON.stringify(seg)}`, 'INPUT');
    }
  }
}

function defaultHome() {
  return process.env.USERPROFILE || os.homedir();
}

export function dshHomeFor(env = process.env, home = defaultHome()) {
  return env.DSH_HOME ? path.resolve(env.DSH_HOME) : path.join(home, '.dsh');
}

export function syncDataDirFor(env = process.env, home = defaultHome()) {
  return path.join(dshHomeFor(env, home), 'storages', 'dsh-sync');
}

export function defaultWorkspaceRoot(env = process.env) {
  if (env.DSH_SYNC_WORKSPACE_ROOT) return path.resolve(env.DSH_SYNC_WORKSPACE_ROOT);
  const here = path.dirname(fileURLToPath(import.meta.url));
  const candidates = [
    path.resolve(here, '..', '..', '..'),
    process.cwd(),
  ];
  for (const candidate of candidates) {
    if (fs.existsSync(path.join(candidate, 'tools', 'dsh-sync.ps1'))) return candidate;
  }
  return candidates[0];
}

export function defaultSettings(env = process.env) {
  return {
    webdavUrl: '',
    username: '',
    remoteRoot: 'dsh-sync',
    tlsVerify: true,
    workspaceRoot: defaultWorkspaceRoot(env),
  };
}

export function validatePassword(password) {
  if (typeof password !== 'string') return '';
  if (password.length > 4096) throw new SyncError('WebDAV 密码过长', 'INPUT');
  if (/[\u0000-\u001f\u007f]/.test(password)) throw new SyncError('WebDAV 密码包含非法控制字符', 'INPUT');
  return password;
}

export function validateSettings(input = {}, env = process.env) {
  const raw = input && typeof input === 'object' ? input : {};
  const defaults = defaultSettings(env);

  const rawWorkspace = raw.workspaceRoot == null ? '' : String(raw.workspaceRoot).trim();
  let workspaceRoot;
  if (!rawWorkspace) {
    workspaceRoot = defaults.workspaceRoot;
  } else {
    if (!path.isAbsolute(rawWorkspace)) throw new SyncError('工作区根目录必须是绝对路径', 'INPUT');
    workspaceRoot = path.resolve(rawWorkspace);
  }

  const rawUrl = typeof raw.webdavUrl === 'string' ? raw.webdavUrl.trim() : '';
  if (!rawUrl) throw new SyncError('请填写 WebDAV 地址', 'INPUT');
  let url;
  try {
    url = new URL(rawUrl);
  } catch {
    throw new SyncError('WebDAV 地址格式不正确', 'INPUT');
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') throw new SyncError('WebDAV 地址必须是 http:// 或 https://', 'INPUT');
  if (url.username || url.password) throw new SyncError('WebDAV 地址不能内嵌账号密码，请使用下方字段', 'INPUT');
  if (url.search || url.hash) throw new SyncError('WebDAV 地址不能带查询参数或锚点', 'INPUT');
  if (!url.hostname) throw new SyncError('WebDAV 地址缺少主机名', 'INPUT');
  if (!url.pathname.endsWith('/')) url.pathname += '/';

  const username = typeof raw.username === 'string' ? raw.username.trim() : '';
  if (!username) throw new SyncError('请填写 WebDAV 账号', 'INPUT');
  if (/[\u0000-\u001f\u007f:]/.test(username)) throw new SyncError('WebDAV 账号含有非法字符', 'INPUT');
  if (username.length > 256) throw new SyncError('WebDAV 账号过长', 'INPUT');

  let remoteRoot = typeof raw.remoteRoot === 'string' && raw.remoteRoot.trim() ? raw.remoteRoot.trim() : 'dsh-sync';
  remoteRoot = remoteRoot.replace(/\\/g, '/').replace(/^\/+|\/+$/g, '');
  const rootSegs = remoteRoot.split('/').filter(Boolean);
  if (!rootSegs.length) remoteRoot = 'dsh-sync';
  else {
    if (rootSegs.length > 8) throw new SyncError('远端根目录层级过深', 'INPUT');
    for (const seg of rootSegs) {
      if (seg === '.' || seg === '..' || seg.length > 128 || /[\u0000-\u001f\u007f\\]/.test(seg)) {
        throw new SyncError('远端根目录含有不允许的路径片段', 'INPUT');
      }
    }
    remoteRoot = rootSegs.join('/');
  }
  if (remoteRoot.length > 200) throw new SyncError('远端根目录过长', 'INPUT');

  const tlsVerify = !(raw.tlsVerify === false || raw.tlsVerify === 'false');
  return { webdavUrl: url.toString(), username, remoteRoot, tlsVerify, workspaceRoot };
}

export function resolveRoots({ workspaceRoot, env = process.env, home = defaultHome(), profileName } = {}) {
  const userHome = path.resolve(home || defaultHome());
  const dshHome = env.DSH_HOME ? path.resolve(env.DSH_HOME) : path.join(userHome, '.dsh');
  const mnemonHome = env.MNEMON_DATA_DIR ? path.resolve(env.MNEMON_DATA_DIR) : path.join(userHome, '.mnemon');
  const workspace = workspaceRoot ? path.resolve(workspaceRoot) : defaultWorkspaceRoot(env);
  return {
    userHome,
    dshHome,
    mnemonHome,
    profileName: profileName || env.DSH_PROFILE || DEFAULT_PROFILE,
    workspaceRoot: workspace,
  };
}

// ---------- portable item model ----------

function isExcludedSegment(name) {
  return EXCLUDED_SEGMENTS.has(String(name).toLowerCase());
}

export function isForbiddenRemoteRel(remoteRel) {
  const segs = String(remoteRel).split('/');
  if (segs.some((seg) => isExcludedSegment(seg))) return true;
  if (segs.some((seg) => String(seg).toLowerCase() === '.credentials.yaml')) return true;
  return false;
}

export function isKbRemotePath(remoteRel) {
  return /^link-plugins\/[^/]+\/plugins\/kb-mcp-bundle\/.+/.test(remoteRel);
}

function findKbDir(workspaceRoot) {
  let entries;
  try {
    entries = fs.readdirSync(workspaceRoot, { withFileTypes: true });
  } catch {
    return null;
  }
  entries.sort((a, b) => a.name.localeCompare(b.name));
  for (const entry of entries) {
    if (!entry.isDirectory() || entry.name.startsWith('.')) continue;
    const abs = path.join(workspaceRoot, entry.name, 'plugins', 'kb-mcp-bundle');
    try {
      if (fs.statSync(abs).isDirectory()) return { dirName: entry.name, abs };
    } catch {
      // keep looking
    }
  }
  return null;
}

export function defineItems(roots) {
  const profileDir = ['profiles', roots.profileName];
  const items = [];

  const fileDefs = [
    ['home-profile-package-json', 'profile', 'Profile package.json（插件依赖与 bundle 清单）', [...profileDir, 'package.json']],
    ['home-profile-cordis-yml', 'profile', 'Profile cordis.yml（配置骨架）', [...profileDir, 'cordis.yml']],
    ['home-profile-cordis-patch-yml', 'profile', 'Profile cordis.patch.yml（用户偏好 / 模型 / 工作区）', [...profileDir, 'cordis.patch.yml']],
    ['home-profile-pnpm-lock-yaml', 'profile', 'Profile pnpm-lock.yaml（依赖锁）', [...profileDir, 'pnpm-lock.yaml']],
    ['home-profile-pnpm-workspace-yaml', 'profile', 'Profile pnpm-workspace.yaml（pnpm 配置）', [...profileDir, 'pnpm-workspace.yaml']],
    ['home-prompt-inject-md', 'home', 'prompt-inject.md（全局注入指令）', ['prompt-inject.md']],
    ['home-pet-json', 'home', 'pet.json（宠物 / 皮肤状态）', ['pet.json']],
    ['home-skin-center-active-json', 'home', 'skin-center-active.json（皮肤中心状态）', ['skin-center-active.json']],
  ];

  for (const [id, group, label, localRel] of fileDefs) {
    items.push({
      id, group, label, kind: 'file',
      localBase: roots.dshHome, localRel,
      remotePrefix: `home/${localRel.map((p) => p.replace(/\\/g, '/')).join('/')}`,
      defaultChecked: true,
    });
  }

  items.push({
    id: 'tree-skills', group: 'trees', kind: 'tree',
    label: '用户 skills（.dsh/skills）',
    localBase: roots.dshHome, localRel: ['skills'],
    remotePrefix: 'home/skills', defaultChecked: true,
  });
  items.push({
    id: 'tree-agent-presets', group: 'trees', kind: 'tree',
    label: 'Agent presets（.dsh/.agent-presets）',
    localBase: roots.dshHome, localRel: ['.agent-presets'],
    remotePrefix: 'home/.agent-presets', defaultChecked: true,
  });
  items.push({
    id: 'tree-redteam', group: 'trees', kind: 'tree',
    label: 'redteam 目录（.dsh/redteam）',
    localBase: roots.dshHome, localRel: ['redteam'],
    remotePrefix: 'home/redteam', defaultChecked: true,
  });
  items.push({
    id: 'tree-mnemon', group: 'trees', kind: 'tree',
    label: 'Mnemon 记忆与文档（~/.mnemon）',
    localBase: roots.mnemonHome, localRel: [],
    remotePrefix: 'mnemon', defaultChecked: false,
  });

  items.push({
    id: 'link-dsh-prompt-bot', group: 'links', kind: 'tree',
    label: '本地插件 dsh-prompt-bot 源目录',
    localBase: roots.workspaceRoot, localRel: ['plugins', 'dsh-prompt-bot'],
    remotePrefix: 'link-plugins/plugins/dsh-prompt-bot', defaultChecked: true,
  });

  const kb = findKbDir(roots.workspaceRoot);
  items.push({
    id: 'link-kb-mcp-bundle', group: 'links', kind: 'kb',
    label: '本地插件 kb-mcp-bundle 源目录',
    localBase: roots.workspaceRoot,
    localRel: kb ? [kb.dirName, 'plugins', 'kb-mcp-bundle'] : null,
    kbDirName: kb ? kb.dirName : null,
    remotePrefix: kb ? `link-plugins/${kb.dirName}/plugins/kb-mcp-bundle` : null,
    defaultChecked: true,
  });

  return items;
}

function hintForItem(item, roots) {
  if (item.kind === 'kb' && !item.localRel) {
    return '未在 workspace 一级子目录发现 plugins/kb-mcp-bundle（可勾选后从远端拉取）';
  }
  const rel = (item.localRel || []).map((p) => p.replace(/\\/g, '/')).join('/');
  let base;
  if (item.localBase === roots.dshHome) base = '{DSH_HOME}';
  else if (item.localBase === roots.mnemonHome) base = '{MNEMON_HOME}';
  else if (item.localBase === roots.workspaceRoot) base = '{WORKSPACE_ROOT}';
  else base = item.localBase;
  return rel ? `${base}/${rel}` : base;
}

export function isTextPath(filePath) {
  return TEXT_EXTENSIONS.has(path.extname(String(filePath)).toLowerCase());
}

export async function collectFilesForItem(item) {
  if (item.kind === 'file') {
    const abs = path.join(item.localBase, ...item.localRel);
    let st;
    try {
      st = await fsp.stat(abs);
    } catch (err) {
      if (err.code === 'ENOENT' || err.code === 'ENOTDIR') return [];
      throw err;
    }
    if (!st.isFile()) return [];
    if (isForbiddenRemoteRel(item.remotePrefix)) return [];
    return [{ localAbs: abs, remoteRel: item.remotePrefix, relInItem: '', size: st.size }];
  }

  if (item.kind === 'kb' && !item.localRel) return [];
  const rootAbs = path.join(item.localBase, ...item.localRel);
  const prefix = item.remotePrefix;
  let st;
  try {
    st = await fsp.stat(rootAbs);
  } catch (err) {
    if (err.code === 'ENOENT' || err.code === 'ENOTDIR') return [];
    throw err;
  }
  if (!st.isDirectory()) return [];

  const out = [];
  async function walk(absDir, relPosix) {
    const entries = await fsp.readdir(absDir, { withFileTypes: true });
    entries.sort((a, b) => a.name.localeCompare(b.name));
    for (const entry of entries) {
      if (isExcludedSegment(entry.name)) continue;
      const childAbs = path.join(absDir, entry.name);
      const childRel = relPosix ? `${relPosix}/${entry.name}` : entry.name;
      if (entry.isDirectory()) {
        await walk(childAbs, childRel);
      } else if (entry.isFile()) {
        const remoteRel = `${prefix}/${childRel}`;
        if (isForbiddenRemoteRel(remoteRel)) continue;
        let fst;
        try {
          fst = await fsp.stat(childAbs);
        } catch {
          continue;
        }
        if (!fst.isFile()) continue;
        out.push({ localAbs: childAbs, remoteRel, relInItem: childRel, size: fst.size });
      }
    }
  }
  await walk(rootAbs, '');
  return out;
}

export async function enumerateItems(roots) {
  const defs = defineItems(roots);
  const result = [];
  for (const item of defs) {
    const files = await collectFilesForItem(item);
    let bytes = 0;
    for (const f of files) bytes += f.size;
    const hint = hintForItem(item, roots);
    result.push({
      id: item.id,
      group: item.group,
      label: item.label,
      name: item.label,
      hint,
      displayPath: hint,
      exists: files.length > 0,
      fileCount: files.length,
      bytes,
      defaultChecked: files.length > 0 && item.defaultChecked !== false,
      sensitive: item.id === 'tree-mnemon',
    });
  }
  return result;
}

// ---------- placeholders ----------

function trimTrailingSep(value) {
  const raw = String(value);
  const trimmed = raw.replace(/[\\/]+$/, '');
  if (trimmed === '' && /^[\\/]+$/.test(raw)) return raw;
  if (/^[A-Za-z]:$/.test(trimmed)) return `${trimmed}\\`;
  return trimmed;
}

export function tokenPairs(roots) {
  return [
    ['MNEMON_HOME', trimTrailingSep(roots.mnemonHome)],
    ['PROFILE_DIR', trimTrailingSep(path.join(roots.dshHome, 'profiles', roots.profileName))],
    ['DSH_HOME', trimTrailingSep(roots.dshHome)],
    ['WORKSPACE_ROOT', trimTrailingSep(roots.workspaceRoot)],
    ['USER_HOME', trimTrailingSep(roots.userHome)],
  ];
}

function escapeRegExp(s) {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

export function templatePush(text, roots) {
  let out = String(text);
  for (const [name, value] of tokenPairs(roots)) {
    if (!value) continue;
    const back = new RegExp(escapeRegExp(value), 'gi');
    out = out.replace(back, () => `{{${name}}}`);
    const fwd = value.replace(/\\/g, '/');
    if (fwd !== value) {
      const forward = new RegExp(escapeRegExp(fwd), 'gi');
      out = out.replace(forward, () => `{{${name}_FWD}}`);
    }
  }
  return out;
}

export function templatePull(text, roots) {
  let out = String(text);
  for (const [name, value] of tokenPairs(roots)) {
    const fwd = value.replace(/\\/g, '/');
    if (fwd !== value) out = out.split(`{{${name}_FWD}}`).join(fwd);
    out = out.split(`{{${name}}}`).join(value);
  }
  return out;
}

// ---------- remote path helpers ----------

export function remotePathAllowedForItem(item, remoteRel) {
  if (typeof remoteRel !== 'string' || !remoteRel || remoteRel.startsWith('/') || remoteRel.endsWith('/')) return false;
  const segs = remoteRel.split('/');
  if (segs.some((s) => !s || s === '.' || s === '..' || /[\u0000-\u001f\u007f\\:*?"<>|]/.test(s))) return false;
  if (item.kind === 'kb') return isKbRemotePath(remoteRel);
  if (!item.remotePrefix) return false;
  if (item.kind === 'file') return remoteRel === item.remotePrefix;
  return remoteRel.startsWith(`${item.remotePrefix}/`) && remoteRel.length > item.remotePrefix.length + 1;
}

export function mapRemoteToLocal(item, remoteRel, roots) {
  if (!remotePathAllowedForItem(item, remoteRel)) throw new SyncError(`远端路径不属于同步项 ${item.id}：${remoteRel}`, 'REMOTE');
  if (isForbiddenRemoteRel(remoteRel)) throw new SyncError(`拒绝写入被排除的路径：${remoteRel}`, 'REMOTE');

  if (item.kind === 'file') {
    return path.join(item.localBase, ...item.localRel);
  }
  const baseAbs = item.kind === 'kb'
    ? roots.workspaceRoot
    : path.resolve(item.localBase, ...item.localRel);
  let rel;
  if (item.kind === 'kb') {
    rel = remoteRel.slice('link-plugins/'.length);
  } else {
    rel = remoteRel.slice(item.remotePrefix.length + 1);
  }
  const abs = path.resolve(baseAbs, ...rel.split('/'));
  if (abs !== baseAbs && !abs.startsWith(baseAbs + path.sep)) {
    throw new SyncError(`远端路径逃逸出同步项目录：${remoteRel}`, 'REMOTE');
  }
  return abs;
}

// ---------- WebDAV client ----------

function xmlUnescape(s) {
  return String(s).replace(/&(#x[0-9a-fA-F]+|#\d+|amp|lt|gt|quot|apos);/g, (m, ent) => {
    switch (ent.toLowerCase()) {
      case 'amp': return '&';
      case 'lt': return '<';
      case 'gt': return '>';
      case 'quot': return '"';
      case 'apos': return "'";
      default:
        if (ent.startsWith('#x')) return String.fromCodePoint(parseInt(ent.slice(2), 16));
        if (ent.startsWith('#')) return String.fromCodePoint(parseInt(ent.slice(1), 10));
        return m;
    }
  });
}

export function parseMultistatus(xml) {
  const out = [];
  const blocks = String(xml).matchAll(/<(?:[A-Za-z0-9_-]+:)?response\b[^>]*>([\s\S]*?)<\/(?:[A-Za-z0-9_-]+:)?response>/gi);
  for (const match of blocks) {
    const block = match[1];
    const hrefMatch = block.match(/<(?:[A-Za-z0-9_-]+:)?href\b[^>]*>([\s\S]*?)<\/(?:[A-Za-z0-9_-]+:)?href>/i);
    if (!hrefMatch) continue;
    out.push({
      href: xmlUnescape(hrefMatch[1].trim()),
      isCollection: /<(?:[A-Za-z0-9_-]+:)?collection\b/i.test(block),
    });
  }
  return out;
}

function stripTrailingSlash(p) {
  if (p === '/') return p;
  return p.replace(/\/+$/, '');
}

const PROPFIND_BODY = Buffer.from(
  '<?xml version="1.0" encoding="utf-8"?><d:propfind xmlns:d="DAV:"><d:prop><d:resourcetype/></d:prop></d:propfind>',
  'utf8',
);

export class WebdavClient {
  constructor({ webdavUrl, remoteRoot = 'dsh-sync', username, password, tlsVerify = true }) {
    const base = new URL(webdavUrl);
    if (!base.pathname.endsWith('/')) base.pathname += '/';
    this.base = base.toString();
    this.baseDecodedPath = stripTrailingSlash(decodeURIComponent(base.pathname));
    this.remoteRoot = remoteRoot.replace(/^\/+|\/+$/g, '');
    const baseNoTrailing = this.baseDecodedPath === '/' ? '' : this.baseDecodedPath;
    this.syncRootPath = stripTrailingSlash(`${baseNoTrailing}/${this.remoteRoot}`);
    this.tlsVerify = tlsVerify !== false;
    this.auth = `Basic ${Buffer.from(`${username}:${password}`, 'utf8').toString('base64')}`;
    this.dirs = new Set();
  }

  buildUrl(rel, isDir = false) {
    const parts = [];
    if (this.remoteRoot) parts.push(...this.remoteRoot.split('/'));
    if (rel) parts.push(...rel.split('/'));
    const encoded = parts.map((p) => encodeURIComponent(p)).join('/');
    const baseNoSlash = this.base.replace(/\/+$/, '');
    return `${baseNoSlash}/${encoded}${isDir && encoded ? '/' : ''}`;
  }

  fetchRaw(method, rel, { body, headers = {}, isDir = false } = {}) {
    const url = new URL(this.buildUrl(rel, isDir));
    const mod = url.protocol === 'https:' ? https : http;
    const reqHeaders = { 'User-Agent': `dsh-sync/${TOOL_VERSION}`, Authorization: this.auth, ...headers };
    if (body !== undefined) reqHeaders['Content-Length'] = String(body.length);
    return new Promise((resolve, reject) => {
      const req = mod.request(url, {
        method,
        headers: reqHeaders,
        timeout: REQUEST_TIMEOUT_MS,
        rejectUnauthorized: this.tlsVerify,
      }, (res) => {
        const chunks = [];
        res.on('data', (chunk) => chunks.push(chunk));
        res.on('end', () => resolve({ status: res.statusCode || 0, headers: res.headers, body: Buffer.concat(chunks) }));
        res.on('error', (err) => reject(new SyncError(`WebDAV ${method} 响应读取失败：${err.message}`, 'NETWORK')));
      });
      req.on('timeout', () => req.destroy(new SyncError(`WebDAV ${method} 请求超时`, 'TIMEOUT')));
      req.on('error', (err) => {
        if (err instanceof SyncError) reject(err);
        else reject(new SyncError(`WebDAV ${method} 请求失败：${err.message}`, 'NETWORK'));
      });
      if (body !== undefined) req.write(body);
      req.end();
    });
  }

  statusError(method, rel, status) {
    const where = rel || '/';
    if (status === 401) return new SyncError('WebDAV 认证失败（HTTP 401），请检查账号与应用密码', 'AUTH');
    if (status === 403) return new SyncError(`WebDAV 拒绝访问（HTTP 403）：${where}`, 'AUTH');
    return new SyncError(`WebDAV ${method} 失败（HTTP ${status}）：${where}`, 'HTTP');
  }

  async ensureDir(relDir) {
    const segs = relDir ? relDir.split('/') : [];
    for (let i = 0; i <= segs.length; i++) {
      const rel = segs.slice(0, i).join('/');
      if (this.dirs.has(rel)) continue;
      const res = await this.fetchRaw('MKCOL', rel, { isDir: true });
      if (![200, 201, 204, 405].includes(res.status)) throw this.statusError('MKCOL', rel, res.status);
      this.dirs.add(rel);
    }
  }

  async getFile(rel) {
    const res = await this.fetchRaw('GET', rel);
    if (res.status === 404) return null;
    if (res.status < 200 || res.status >= 300) throw this.statusError('GET', rel, res.status);
    return res.body;
  }

  async putFile(rel, buf, contentType = 'application/octet-stream') {
    const parent = rel.includes('/') ? rel.slice(0, rel.lastIndexOf('/')) : '';
    await this.ensureDir(parent);
    const res = await this.fetchRaw('PUT', rel, { body: buf, headers: { 'Content-Type': contentType } });
    if (![200, 201, 204].includes(res.status)) throw this.statusError('PUT', rel, res.status);
  }

  async deleteFile(rel) {
    const res = await this.fetchRaw('DELETE', rel);
    if (res.status === 404 || (res.status >= 200 && res.status < 300)) return;
    throw this.statusError('DELETE', rel, res.status);
  }

  async listChildren(relDir) {
    const res = await this.fetchRaw('PROPFIND', relDir, {
      isDir: true,
      headers: { Depth: '1', 'Content-Type': 'application/xml; charset=utf-8' },
      body: PROPFIND_BODY,
    });
    if (res.status === 404) return [];
    if (res.status !== 207 && res.status !== 200) throw this.statusError('PROPFIND', relDir, res.status);
    const targetPath = stripTrailingSlash(`${this.syncRootPath}${relDir ? `/${relDir}` : ''}`);
    const out = [];
    for (const entry of parseMultistatus(res.body.toString('utf8'))) {
      let pathname;
      try {
        pathname = decodeURIComponent(new URL(entry.href, this.base).pathname);
      } catch {
        throw new SyncError(`WebDAV PROPFIND 返回了无法解析的地址：${entry.href}`, 'REMOTE');
      }
      const clean = stripTrailingSlash(pathname);
      if (clean === targetPath) continue;
      if (!clean.startsWith(`${targetPath}/`)) continue;
      const rest = clean.slice(targetPath.length + 1);
      if (!rest || rest.includes('/')) continue;
      out.push({ name: rest, isDir: entry.isCollection });
    }
    return out;
  }

  async listFilesRecursive(relDir) {
    const files = [];
    const queue = [relDir];
    let visited = 0;
    while (queue.length) {
      const dir = queue.shift();
      const children = await this.listChildren(dir);
      for (const child of children) {
        visited += 1;
        if (visited > 50000) throw new SyncError('远端目录条目过多，已停止遍历', 'REMOTE');
        if (isExcludedSegment(child.name)) continue;
        const rel = dir ? `${dir}/${child.name}` : child.name;
        if (child.isDir) queue.push(rel);
        else if (!isForbiddenRemoteRel(rel)) files.push(rel);
      }
    }
    files.sort();
    return files;
  }

  async getManifest(item) {
    const rel = `_meta/items/${item.id}.json`;
    const buf = await this.getFile(rel);
    if (!buf) return null;
    let data;
    try {
      data = JSON.parse(buf.toString('utf8'));
    } catch {
      throw new SyncError(`远端清单不是有效 JSON：${item.id}`, 'REMOTE');
    }
    if (!data || data.version !== 1 || data.itemId !== item.id || !Array.isArray(data.files)) {
      throw new SyncError(`远端清单格式不正确：${item.id}`, 'REMOTE');
    }
    const files = [];
    for (const f of data.files) {
      if (!f || typeof f.path !== 'string') throw new SyncError(`远端清单文件项无效：${item.id}`, 'REMOTE');
      if (!remotePathAllowedForItem(item, f.path)) {
        throw new SyncError(`远端清单包含越界路径：${f.path}`, 'REMOTE');
      }
      if (isForbiddenRemoteRel(f.path)) continue;
      const sha256 = typeof f.sha256 === 'string' && /^[0-9a-fA-F]{64}$/.test(f.sha256) ? f.sha256.toLowerCase() : null;
      files.push({ remoteRel: f.path, sha256, size: Number.isFinite(f.size) ? f.size : null });
    }
    files.sort((a, b) => a.remoteRel.localeCompare(b.remoteRel));
    return { ...data, files };
  }

  async putManifest(item, files, extra = {}) {
    await this.ensureDir('_meta/items');
    const body = {
      version: 1,
      itemId: item.id,
      itemLabel: item.label,
      generatedAt: new Date().toISOString(),
      fileCount: files.length,
      bytes: files.reduce((sum, f) => sum + f.size, 0),
      ...extra,
      files: files.map((f) => ({ path: f.path, size: f.size, sha256: f.sha256 })),
    };
    await this.putFile(`_meta/items/${item.id}.json`, Buffer.from(JSON.stringify(body, null, 2), 'utf8'), 'application/json; charset=utf-8');
    return body;
  }

  async putMeta(meta) {
    await this.putFile('meta.json', Buffer.from(JSON.stringify(meta, null, 2), 'utf8'), 'application/json; charset=utf-8');
  }
}

// ---------- filesystem helpers ----------

export function sha256Hex(buf) {
  return crypto.createHash('sha256').update(buf).digest('hex');
}

async function writeJsonAtomic(file, value) {
  await fsp.mkdir(path.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.${Date.now()}.${crypto.randomBytes(4).toString('hex')}.tmp`;
  await fsp.writeFile(tmp, JSON.stringify(value, null, 2), 'utf8');
  try {
    await fsp.rename(tmp, file);
  } catch (err) {
    if (err.code === 'EEXIST' || err.code === 'EPERM') {
      await fsp.rm(file, { force: true });
      await fsp.rename(tmp, file);
    } else {
      await fsp.rm(tmp, { force: true });
      throw err;
    }
  }
}

export async function readJsonFile(file) {
  try {
    return JSON.parse(await fsp.readFile(file, 'utf8'));
  } catch (err) {
    if (err.code === 'ENOENT') return null;
    throw err;
  }
}

function normalizeSelectedIds(selectedIds) {
  if (!Array.isArray(selectedIds) || selectedIds.some((id) => typeof id !== 'string')) {
    throw new SyncError('勾选的同步项列表无效', 'INPUT');
  }
  const ids = [...new Set(selectedIds)];
  if (!ids.length) throw new SyncError('请至少勾选一个同步项', 'INPUT');
  return ids;
}

function resolveSelectedItems(roots, selectedIds) {
  const defs = defineItems(roots);
  const byId = new Map(defs.map((d) => [d.id, d]));
  return normalizeSelectedIds(selectedIds).map((id) => {
    const item = byId.get(id);
    if (!item) throw new SyncError(`未知同步项：${id}`, 'INPUT');
    return item;
  });
}

async function writeRunLog(roots, logFile, log, state) {
  let logWritten = false;
  try {
    await writeJsonAtomic(logFile, log);
    logWritten = true;
  } catch (err) {
    console.warn('[dsh-sync] 无法写入同步日志：', err.message);
  }
  try {
    await writeJsonAtomic(path.join(path.dirname(logFile), '..', 'state.json'), state);
  } catch (err) {
    console.warn('[dsh-sync] 无法写入同步状态：', err.message);
  }
  return logWritten;
}

// ---------- push ----------

export async function pushSelected({ roots, webdav, selectedIds } = {}) {
  if (!roots || !webdav) throw new SyncError('缺少同步上下文', 'INPUT');
  const items = resolveSelectedItems(roots, selectedIds);
  const logDir = path.join(roots.dshHome, 'storages', 'dsh-sync', 'logs');
  const runId = `${formatStamp()}-${crypto.randomBytes(3).toString('hex')}`;
  const logFile = path.join(logDir, `push-${runId}.json`);
  const log = {
    version: 1, action: 'push', ok: false, startedAt: new Date().toISOString(), finishedAt: null,
    host: process.env.COMPUTERNAME || os.hostname(), profileName: roots.profileName,
    remoteRoot: webdav.remoteRoot || '', selectedItems: items.map((i) => i.id), files: [], warnings: [], error: null,
  };
  let summary;
  try {
    const filesByItem = new Map();
    for (const item of items) {
      const files = await collectFilesForItem(item);
      if (!files.length) throw new SyncError(`勾选项在本机没有可上传的文件：${item.label}（${item.id}）`, 'INPUT');
      filesByItem.set(item.id, files);
    }

    const client = new WebdavClient(webdav);
    await client.ensureDir('');

    let totalFiles = 0;
    let totalBytes = 0;
    for (const item of items) {
      const files = filesByItem.get(item.id);
      const manifestFiles = [];
      for (const file of files) {
        const raw = await fsp.readFile(file.localAbs);
        const isText = isTextPath(file.localAbs);
        const payload = isText ? Buffer.from(templatePush(raw.toString('utf8'), roots), 'utf8') : raw;
        const hash = sha256Hex(payload);
        await client.putFile(file.remoteRel, payload, isText ? 'text/plain; charset=utf-8' : 'application/octet-stream');
        manifestFiles.push({ path: file.remoteRel, size: payload.length, sha256: hash });
        log.files.push({
          itemId: item.id, direction: 'upload', remotePath: file.remoteRel, localPath: file.localAbs,
          bytes: payload.length, sha256: hash, status: 'uploaded',
        });
        totalFiles += 1;
        totalBytes += payload.length;
      }
      await client.putManifest(item, manifestFiles, { bytes: manifestFiles.reduce((n, f) => n + f.size, 0) });
    }

    await client.putMeta({
      version: 1,
      lastAction: 'push',
      host: process.env.COMPUTERNAME || os.hostname(),
      at: new Date().toISOString(),
      profileName: roots.profileName,
      fileCount: totalFiles,
      tool: 'dsh-sync-plugin',
    });

    summary = {
      ok: true, action: 'push', finishedAt: new Date().toISOString(),
      fileCount: totalFiles, itemCount: items.length, bytes: totalBytes, warnings: [],
      remoteRoot: webdav.remoteRoot, logFile, backupDir: null, missing: 0, error: null,
    };
    log.ok = true;
    return summary;
  } catch (err) {
    const message = sanitizeError(err, [webdav.password]);
    log.error = message;
    throw err instanceof SyncError ? err : new SyncError(message, 'SYNC_FAILED');
  } finally {
    log.finishedAt = new Date().toISOString();
    if (summary) summary.finishedAt = log.finishedAt;
    else summary = {
      ok: false, action: 'push', finishedAt: log.finishedAt, fileCount: 0, itemCount: 0, bytes: 0,
      warnings: log.warnings, remoteRoot: webdav.remoteRoot, logFile, backupDir: null, missing: 0,
      error: log.error || 'push failed',
    };
    if (!summary.logFile) summary.logFile = logFile;
    const state = { version: 1, updatedAt: log.finishedAt, lastResult: summary };
    await writeRunLog(roots, logFile, log, state);
  }
}

// ---------- pull ----------

async function discoverRemoteFiles(client, item, warnings) {
  const manifest = await client.getManifest(item);
  if (manifest) return { fromManifest: true, files: manifest.files };
  if (item.kind === 'file') {
    return { fromManifest: false, files: [{ remoteRel: item.remotePrefix, sha256: null, size: null }] };
  }
  if (item.kind === 'kb') {
    let list;
    if (item.remotePrefix) list = await client.listFilesRecursive(item.remotePrefix);
    else list = (await client.listFilesRecursive('link-plugins')).filter((rel) => isKbRemotePath(rel));
    const files = list
      .filter((rel) => remotePathAllowedForItem(item, rel))
      .sort()
      .map((remoteRel) => ({ remoteRel, sha256: null, size: null }));
    return { fromManifest: false, files };
  }
  const list = await client.listFilesRecursive(item.remotePrefix);
  const files = list
    .filter((rel) => remotePathAllowedForItem(item, rel))
    .sort()
    .map((remoteRel) => ({ remoteRel, sha256: null, size: null }));
  return { fromManifest: false, files };
}

export async function pullSelected({ roots, webdav, selectedIds } = {}) {
  if (!roots || !webdav) throw new SyncError('缺少同步上下文', 'INPUT');
  const items = resolveSelectedItems(roots, selectedIds);
  const logDir = path.join(roots.dshHome, 'storages', 'dsh-sync', 'logs');
  const runId = `${formatStamp()}-${crypto.randomBytes(3).toString('hex')}`;
  const logFile = path.join(logDir, `pull-${runId}.json`);
  const backupDir = path.join(os.tmpdir(), `dsh-sync-backup-${runId}`);
  const secrets = [webdav.password];
  const log = {
    version: 1, action: 'pull', ok: false, startedAt: new Date().toISOString(), finishedAt: null,
    host: process.env.COMPUTERNAME || os.hostname(), profileName: roots.profileName,
    remoteRoot: webdav.remoteRoot || '', selectedItems: items.map((i) => i.id), backupDir,
    files: [], warnings: [], error: null,
  };
  const warnings = log.warnings;
  let summary;
  try {
    const client = new WebdavClient(webdav);
    await fsp.mkdir(backupDir, { recursive: true });

    const metaBuf = await client.getFile('meta.json');
    if (!metaBuf) warnings.push('远端缺少 meta.json（可能不是由 dsh-sync 上传的）；将按清单或目录列表拉取');

    const fetched = [];
    let missing = 0;
    for (const item of items) {
      const found = await discoverRemoteFiles(client, item, warnings);
      if (!found.files.length) {
        warnings.push(`远端没有该同步项的内容：${item.label}`);
        continue;
      }
      let itemFetched = 0;
      for (const f of found.files) {
        const buf = await client.getFile(f.remoteRel);
        if (buf === null) {
          if (found.fromManifest) throw new SyncError(`远端清单中的文件不存在：${f.remoteRel}`, 'REMOTE');
          missing += 1;
          continue;
        }
        const remoteSha = sha256Hex(buf);
        if (f.sha256 && remoteSha !== f.sha256) {
          throw new SyncError(`远端文件校验失败（sha256 不匹配）：${f.remoteRel}`, 'VERIFY');
        }
        const localAbs = mapRemoteToLocal(item, f.remoteRel, roots);
        fetched.push({ item, remoteRel: f.remoteRel, localAbs, buf, remoteSha });
        itemFetched += 1;
      }
      if (itemFetched === 0) warnings.push(`远端没有该同步项的可拉取文件：${item.label}`);
    }

    if (!fetched.length) throw new SyncError('所选同步项在远端没有可拉取的文件', 'REMOTE');

    let totalFiles = 0;
    let totalBytes = 0;
    let backupFiles = 0;
    const applied = [];

    try {
      for (const entry of fetched) {
        const { item, remoteRel, localAbs, buf, remoteSha } = entry;
        await fsp.mkdir(path.dirname(localAbs), { recursive: true });

        let hadBackup = false;
        let backupPath = null;
        try {
          const st = await fsp.lstat(localAbs);
          if (st.isDirectory()) throw new SyncError(`本地目标路径是目录，无法覆盖：${localAbs}`, 'LOCAL');
          backupPath = path.join(backupDir, ...remoteRel.split('/'));
          await fsp.mkdir(path.dirname(backupPath), { recursive: true });
          await fsp.copyFile(localAbs, backupPath);
          hadBackup = true;
          backupFiles += 1;
        } catch (err) {
          if (err.code !== 'ENOENT') throw err;
        }

        const isText = isTextPath(localAbs);
        const outBuf = isText ? Buffer.from(templatePull(buf.toString('utf8'), roots), 'utf8') : buf;
        const record = { localAbs, hadBackup, backupPath };
        try {
          await fsp.writeFile(localAbs, outBuf);
        } catch (err) {
          try {
            if (hadBackup) await fsp.copyFile(backupPath, localAbs);
            else await fsp.rm(localAbs, { force: true });
          } catch (rollbackErr) {
            throw new SyncError(`${sanitizeError(err, secrets)}；单个文件恢复失败：${sanitizeError(rollbackErr, secrets)}`, 'ROLLBACK');
          }
          throw err;
        }
        applied.push(record);
        log.files.push({
          itemId: item.id, direction: 'download', remotePath: remoteRel, localPath: localAbs,
          bytes: outBuf.length, sha256: sha256Hex(outBuf), remoteSha256: remoteSha, status: 'pulled',
        });
        totalFiles += 1;
        totalBytes += outBuf.length;
      }
    } catch (err) {
      let rollbackError = null;
      for (const rec of applied.reverse()) {
        try {
          if (rec.hadBackup) await fsp.copyFile(rec.backupPath, rec.localAbs);
          else await fsp.rm(rec.localAbs, { force: true });
        } catch (e) {
          if (!rollbackError) rollbackError = e;
        }
      }
      if (rollbackError) {
        const merged = new SyncError(
          `${sanitizeError(err, secrets)}；回滚时部分文件恢复失败：${sanitizeError(rollbackError, secrets)}`,
          'ROLLBACK',
        );
        merged.cause = err;
        throw merged;
      }
      throw err;
    }

    summary = {
      ok: true, action: 'pull', finishedAt: new Date().toISOString(),
      fileCount: totalFiles, itemCount: items.length, bytes: totalBytes, warnings,
      remoteRoot: webdav.remoteRoot, logFile, backupDir, missing, backupFiles, error: null,
    };
    log.ok = true;
    return summary;
  } catch (err) {
    const message = sanitizeError(err, secrets);
    log.error = message;
    throw err instanceof SyncError ? err : new SyncError(message, 'SYNC_FAILED');
  } finally {
    log.finishedAt = new Date().toISOString();
    if (summary) summary.finishedAt = log.finishedAt;
    else summary = {
      ok: false, action: 'pull', finishedAt: log.finishedAt, fileCount: 0, itemCount: 0, bytes: 0,
      warnings, remoteRoot: webdav.remoteRoot, logFile, backupDir, missing: 0, backupFiles: 0,
      error: log.error || 'pull failed',
    };
    if (!summary.logFile) summary.logFile = logFile;
    const state = { version: 1, updatedAt: log.finishedAt, lastResult: summary };
    await writeRunLog(roots, logFile, log, state);
  }
}

// Read-only convenience used by the host plugin and tests.
export async function readSyncState(roots) {
  return await readJsonFile(path.join(roots.dshHome, 'storages', 'dsh-sync', 'state.json'));
}
