// dsh-sync host plugin: stores WebDAV settings, keeps the password in the DSH
// credentials store, and exposes a same-origin JSON API for the synchronization UI.

import fsp from 'node:fs/promises';
import path from 'node:path';
import {
  SyncError,
  defaultSettings,
  defaultWorkspaceRoot,
  dshHomeFor,
  enumerateItems,
  pullSelected,
  pushSelected,
  resolveRoots,
  sanitizeError,
  validatePassword,
  validateSettings,
} from './lib/sync-core.js';

export const name = 'dsh-sync';
export const inject = ['webServer', 'credentials'];
export const PREFIX = '/__dsh-sync';
export const ROUTE = `${PREFIX}/api`;
export const PASSWORD_KEY = 'dsh-sync/webdav-password';
const MAX_BODY_BYTES = 128 * 1024;
const MAX_ITEMS = 64;

function storeDirFor(env) {
  return path.join(dshHomeFor(env), 'storages', 'dsh-sync');
}

function settingsFileFor(env) {
  return path.join(storeDirFor(env), 'settings.json');
}

function stateFileFor(env) {
  return path.join(storeDirFor(env), 'state.json');
}

async function readJson(file, fallback = null) {
  try {
    return JSON.parse(await fsp.readFile(file, 'utf8'));
  } catch (err) {
    if (err.code === 'ENOENT') return fallback;
    throw err;
  }
}

async function writeJsonAtomic(file, value) {
  await fsp.mkdir(path.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.${Date.now()}.${Math.random().toString(16).slice(2)}.tmp`;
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

function pickSettings(input = {}) {
  const out = {};
  for (const key of ['webdavUrl', 'username', 'remoteRoot', 'tlsVerify', 'workspaceRoot']) {
    if (Object.prototype.hasOwnProperty.call(input, key)) out[key] = input[key];
  }
  return out;
}

function validStoredSettings(raw, env) {
  const defaults = defaultSettings(env);
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return defaults;
  const out = { ...defaults };
  if (typeof raw.webdavUrl === 'string') out.webdavUrl = raw.webdavUrl;
  if (typeof raw.username === 'string') out.username = raw.username;
  if (typeof raw.remoteRoot === 'string' && raw.remoteRoot.trim()) out.remoteRoot = raw.remoteRoot;
  if (typeof raw.tlsVerify === 'boolean') out.tlsVerify = raw.tlsVerify;
  if (typeof raw.workspaceRoot === 'string' && raw.workspaceRoot.trim()) out.workspaceRoot = raw.workspaceRoot;
  return out;
}

async function readStoredSettings(env) {
  const raw = await readJson(settingsFileFor(env), null);
  if (raw === null) return defaultSettings(env);
  return validStoredSettings(raw, env);
}

function readCloudPassword(ctx) {
  return (async () => {
    const creds = ctx.credentials;
    if (!creds || typeof creds.readRecord !== 'function') return '';
    let record;
    try {
      record = await creds.readRecord(PASSWORD_KEY);
    } catch (err) {
      if (/not found|missing|ENOENT/i.test(String(err && err.message))) return '';
      throw err;
    }
    if (record && record.kind === 'api-key' && typeof record.key === 'string' && record.key.length > 0) return record.key;
    return '';
  })();
}

async function writeCloudPassword(ctx, password) {
  const creds = ctx.credentials;
  if (!creds || typeof creds.modifyRecord !== 'function') {
    throw new SyncError('当前 DSH 没有可用的凭据服务，无法保存 WebDAV 密码', 'INPUT');
  }
  await creds.modifyRecord(PASSWORD_KEY, async () => ({ kind: 'api-key', key: password }));
  const readback = await readCloudPassword(ctx);
  if (readback !== password) throw new SyncError('WebDAV 密码保存后校验失败，请重试', 'INPUT');
}

function extractState(raw) {
  if (!raw || typeof raw !== 'object') return null;
  return raw.lastResult && typeof raw.lastResult === 'object' ? raw.lastResult : null;
}

async function getState(ctx, env) {
  const settings = await readStoredSettings(env);
  const hasPassword = Boolean(await readCloudPassword(ctx));
  const roots = resolveRoots({ workspaceRoot: settings.workspaceRoot, env });
  const items = await enumerateItems(roots);
  const state = await readJson(stateFileFor(env), null);
  return {
    settings: { ...settings, hasPassword },
    items,
    lastResult: extractState(state),
    profileName: roots.profileName,
    workspaceRoot: roots.workspaceRoot,
  };
}

function readPasswordArgument(args) {
  if (typeof args.password !== 'string' || args.password.length === 0) return '';
  return validatePassword(args.password);
}

function selectedItemIds(args) {
  const raw = args.items ?? args.selectedIds;
  if (!Array.isArray(raw) || raw.some((id) => typeof id !== 'string')) {
    throw new SyncError('勾选的同步项列表无效', 'INPUT');
  }
  const ids = [...new Set(raw.map((id) => id.trim()).filter(Boolean))];
  if (!ids.length) throw new SyncError('请至少勾选一个同步项', 'INPUT');
  if (ids.length > MAX_ITEMS) throw new SyncError('勾选项过多', 'INPUT');
  return ids;
}

export function createSyncHandler(ctx, options = {}) {
  const env = options.env || process.env;
  let active = null;

  async function saveSettings(args) {
    const incoming = args.settings && typeof args.settings === 'object' && !Array.isArray(args.settings)
      ? args.settings
      : args;
    const prev = await readStoredSettings(env);
    const merged = { ...prev, ...pickSettings(incoming) };
    const password = readPasswordArgument(args);
    const settings = validateSettings(merged, env);
    await writeJsonAtomic(settingsFileFor(env), settings);
    if (password) await writeCloudPassword(ctx, password);
    return await getState(ctx, env);
  }

  async function runSync(kind, args) {
    if (active) throw Object.assign(new SyncError('已有同步任务正在进行，请稍候', 'BUSY'), { status: 409 });
    active = kind;
    try {
      const prev = await readStoredSettings(env);
      const incoming = args.settings && typeof args.settings === 'object' && !Array.isArray(args.settings)
        ? args.settings
        : args;
      const merged = { ...prev, ...pickSettings(incoming) };
      const settings = validateSettings(merged, env);
      const ids = selectedItemIds(args);
      const providedPassword = readPasswordArgument(args);
      if (providedPassword) await writeCloudPassword(ctx, providedPassword);
      const password = providedPassword || await readCloudPassword(ctx);
      if (!password) throw new SyncError('请先填写并保存 WebDAV 密码 / 应用专用密码', 'INPUT');
      await writeJsonAtomic(settingsFileFor(env), settings);
      const roots = resolveRoots({ workspaceRoot: settings.workspaceRoot, env });
      const webdav = {
        webdavUrl: settings.webdavUrl,
        remoteRoot: settings.remoteRoot,
        username: settings.username,
        password,
        tlsVerify: settings.tlsVerify,
      };
      const result = kind === 'push'
        ? await pushSelected({ roots, webdav, selectedIds: ids })
        : await pullSelected({ roots, webdav, selectedIds: ids });
      return { result, state: await getState(ctx, env) };
    } finally {
      active = null;
    }
  }

  return async function handler(req, res) {
    const send = (status, body) => {
      if (res.writableEnded || res.destroyed) return;
      res.writeHead(status, {
        'Content-Type': 'application/json; charset=utf-8',
        'Cache-Control': 'no-store',
      });
      res.end(JSON.stringify(body));
    };

    const pathname = String(req.url || '').split('?')[0].split('#')[0];
    if (req.method !== 'POST' || pathname !== ROUTE) {
      send(404, { ok: false, error: 'not found' });
      return;
    }

    let size = 0;
    let tooLarge = false;
    const chunks = [];
    try {
      for await (const chunk of req) {
        const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
        size += buffer.length;
        if (size > MAX_BODY_BYTES) { tooLarge = true; continue; }
        chunks.push(buffer);
      }
    } catch {
      send(400, { ok: false, error: '读取请求失败' });
      return;
    }
    if (tooLarge) { send(413, { ok: false, error: '请求体过大' }); return; }

    let payload;
    try {
      payload = JSON.parse(Buffer.concat(chunks).toString('utf8'));
    } catch {
      send(400, { ok: false, error: '请求不是合法 JSON' });
      return;
    }
    if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
      send(400, { ok: false, error: '请求格式不正确' });
      return;
    }

    const method = payload.method;
    const args = payload.args && typeof payload.args === 'object' && !Array.isArray(payload.args) ? payload.args : {};
    const secrets = [];
    if (typeof args.password === 'string') secrets.push(args.password);
    if (args.settings && typeof args.settings.password === 'string') secrets.push(args.settings.password);

    try {
      let value;
      if (method === 'getState') {
        value = await getState(ctx, env);
      } else if (method === 'saveSettings') {
        value = await saveSettings(args);
      } else if (method === 'push' || method === 'pull') {
        value = await runSync(method, args);
      } else {
        send(400, { ok: false, error: 'unknown method' });
        return;
      }
      send(200, { ok: true, value });
    } catch (err) {
      const message = sanitizeError(err, secrets);
      const status = err && err.status ? err.status : (err instanceof SyncError && err.code === 'INPUT' ? 400 : 502);
      console.warn('[dsh-sync] request failed:', message);
      send(status, { ok: false, error: message });
    }
  };
}

export function apply(ctx) {
  const handler = createSyncHandler(ctx);
  ctx.effect(() => ctx.webServer.register({
    kind: 'prefix',
    path: PREFIX,
    auth: 'required',
    handler,
  }), 'dsh-sync: WebDAV sync routes');
}

export { defaultWorkspaceRoot };
