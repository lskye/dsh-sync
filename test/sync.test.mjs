import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import crypto from 'node:crypto';
import { Readable } from 'node:stream';

import {
  enumerateItems,
  collectFilesForItem,
  defineItems,
  resolveRoots,
  pushSelected,
  pullSelected,
} from '../lib/sync-core.js';
import { createSyncHandler } from '../index.js';

const PORT_PLACEHOLDER = 0;
const USER = 'alice';
const PASS = 'p@ssw0rd-test-9f3a';

async function writeDeep(file, content) {
  await fsp.mkdir(path.dirname(file), { recursive: true });
  await fsp.writeFile(file, content);
}

async function sha256(buf) {
  return crypto.createHash('sha256').update(buf).digest('hex');
}

function makeEnv(root) {
  const home = path.join(root, 'home');
  const dshHome = path.join(home, '.dsh');
  const mnemonHome = path.join(home, '.mnemon');
  const ws = path.join(root, 'ws');
  const env = {
    ...process.env,
    USERPROFILE: home,
    DSH_HOME: dshHome,
    MNEMON_DATA_DIR: mnemonHome,
    DSH_PROFILE: 'desktop',
  };
  const roots = resolveRoots({ workspaceRoot: ws, env, home });
  return { root, home, dshHome, mnemonHome, ws, env, roots };
}

async function seedWorld(w) {
  const profile = path.join(w.dshHome, 'profiles', 'desktop');
  const fwdWs = w.ws.replace(/\\/g, '/');
  const files = {
    package: JSON.stringify({
      name: 'dsh-profile-desktop',
      dependencies: { '@local/dsh-prompt-bot': `link:${fwdWs}/plugins/dsh-prompt-bot` },
    }, null, 2),
    patch: `# user preferences\nworkspaceList:\n  - ${w.ws}\n  - ${fwdWs}/知识库\n  - ${w.dshHome}\nx: ${w.home}\n`,
    cordis: '[]\n',
    lock: 'lockfileVersion: 9\n',
    workspace: `storeDir: ${w.home}\n`,
    promptInject: `global prompt ${w.ws} ${w.dshHome} ${w.home}\n`,
    pet: `{"pet":"cat","home":"${w.home}"}\n`,
    skin: `{"skin":"dark"}\n`,
    skill: `# ok skill\nws=${w.ws}\ndsh=${w.dshHome}\nhome=${w.home}\n`,
    skillLogo: Buffer.from([0, 1, 2, 3, 254, 255, 10, 20, 30]),
    skillSecret: 'sk-live-skill-credential-should-never-sync\n',
    nodeModules: 'throw new Error("node_modules must never be collected")\n',
    dsStore: 'dsstore\n',
    presets: `preset: ${w.ws}\n`,
    redteam: `redteam ${w.dshHome}\n`,
    mnemon: `{"memory":"${w.home}"}\n`,
    mnemonSkill: `mnemon skill ${w.ws}\n`,
    promptBot: `// prompt bot ${w.ws} ${w.dshHome}\n`,
    kb: `// kb bundle ${w.ws}\n`,
    credentials: 'version: 1\napiKeys:\n  test: super-secret-credentials-file\n',
    session: '{"role":"user","content":"never sync sessions"}\n',
  };
  await writeDeep(path.join(profile, 'package.json'), files.package);
  await writeDeep(path.join(profile, 'cordis.patch.yml'), files.patch);
  await writeDeep(path.join(profile, 'cordis.yml'), files.cordis);
  await writeDeep(path.join(profile, 'pnpm-lock.yaml'), files.lock);
  await writeDeep(path.join(profile, 'pnpm-workspace.yaml'), files.workspace);

  await writeDeep(path.join(w.dshHome, 'prompt-inject.md'), files.promptInject);
  await writeDeep(path.join(w.dshHome, 'pet.json'), files.pet);
  await writeDeep(path.join(w.dshHome, 'skin-center-active.json'), files.skin);
  await writeDeep(path.join(w.dshHome, '.credentials.yaml'), files.credentials);
  await writeDeep(path.join(w.dshHome, 'sessions', 's1.jsonl'), files.session);

  await writeDeep(path.join(w.dshHome, 'skills', 'ok-skill', 'SKILL.md'), files.skill);
  await writeDeep(path.join(w.dshHome, 'skills', 'ok-skill', 'logo.png'), files.skillLogo);
  await writeDeep(path.join(w.dshHome, 'skills', '.credentials.yaml'), files.skillSecret);
  await writeDeep(path.join(w.dshHome, 'skills', '.DS_Store'), files.dsStore);
  await writeDeep(path.join(w.dshHome, 'skills', 'node_modules', 'pkg', 'index.js'), files.nodeModules);
  await writeDeep(path.join(w.dshHome, 'skills', '.git', 'config'), files.nodeModules);

  await writeDeep(path.join(w.dshHome, '.agent-presets', 'redteam', 'agent.cordis.yml'), files.presets);
  await writeDeep(path.join(w.dshHome, 'redteam', 'README.md'), files.redteam);

  await writeDeep(path.join(w.mnemonHome, 'data', 'mem.json'), files.mnemon);
  await writeDeep(path.join(w.mnemonHome, 'skills', 'm.md'), files.mnemonSkill);
  await writeDeep(path.join(w.mnemonHome, 'node_modules', 'x.js'), files.nodeModules);
  await writeDeep(path.join(w.mnemonHome, '.git', 'config'), files.nodeModules);

  await writeDeep(path.join(w.ws, 'plugins', 'dsh-prompt-bot', 'index.js'), files.promptBot);
  await writeDeep(path.join(w.ws, 'plugins', 'dsh-prompt-bot', 'node_modules', 'x.js'), files.nodeModules);
  await writeDeep(path.join(w.ws, '知识库', 'plugins', 'kb-mcp-bundle', 'index.js'), files.kb);
  await writeDeep(path.join(w.ws, '知识库', 'plugins', 'kb-mcp-bundle', 'node_modules', 'x.js'), files.nodeModules);
  await writeDeep(path.join(w.ws, '.hidden', 'plugins', 'kb-mcp-bundle', 'x.js'), files.nodeModules);
  await writeDeep(path.join(w.ws, 'aieng', 'other.txt'), 'not a kb dir\n');

  return files;
}

function createMockDav({ username = USER, password = PASS, basePath = '/dav' } = {}) {
  const files = new Map();
  const dirs = new Set(['']);
  const requests = [];
  const auth = 'Basic ' + Buffer.from(`${username}:${password}`, 'utf8').toString('base64');

  function normalize(rel) {
    return String(rel || '').replace(/^\/+|\/+$/g, '');
  }
  function seed(rel, content) {
    const key = normalize(rel);
    files.set(key, Buffer.isBuffer(content) ? Buffer.from(content) : Buffer.from(String(content), 'utf8'));
    addParents(key);
    return key;
  }
  function addParents(key) {
    const segs = key.split('/').filter(Boolean);
    for (let i = 0; i < segs.length; i++) dirs.add(segs.slice(0, i).join('/'));
  }
  function hrefFor(key, isDir) {
    const encoded = key.split('/').filter(Boolean).map(encodeURIComponent).join('/');
    return `${basePath}/${encoded}${isDir ? '/' : ''}`;
  }
  function xmlResponse(key, isDir) {
    const href = hrefFor(key, isDir);
    return `<D:response><D:href>${href}</D:href><D:propstat><D:prop>${isDir ? '<D:resourcetype><D:collection/></D:resourcetype>' : '<D:resourcetype/>'}</D:prop><D:status>HTTP/1.1 200 OK</D:status></D:propstat></D:response>`;
  }
  function childrenOf(dirKey) {
    const childDirs = [];
    const childFiles = [];
    for (const d of dirs) {
      if (d === '' || d === dirKey) continue;
      const idx = d.lastIndexOf('/');
      const parent = idx < 0 ? '' : d.slice(0, idx);
      if (parent === dirKey) childDirs.push(d);
    }
    for (const f of files.keys()) {
      const idx = f.lastIndexOf('/');
      const parent = idx < 0 ? '' : f.slice(0, idx);
      if (parent === dirKey) childFiles.push(f);
    }
    childDirs.sort();
    childFiles.sort();
    return { childDirs, childFiles };
  }

  const server = http.createServer(async (req, res) => {
    const u = new URL(req.url, 'http://127.0.0.1');
    let pathname;
    try { pathname = decodeURIComponent(u.pathname); } catch { pathname = u.pathname; }
    const rel = pathname.startsWith(`${basePath}/`) ? normalize(pathname.slice(basePath.length + 1))
      : (pathname === basePath || pathname === `${basePath}/` ? '' : null);
    requests.push({ method: req.method, path: pathname });
    if (rel === null) { res.writeHead(404); res.end('not found'); return; }
    if (req.headers.authorization !== auth) {
      res.writeHead(401, { 'WWW-Authenticate': 'Basic realm="dsh-sync-test"' });
      res.end('unauthorized');
      return;
    }
    try {
      if (req.method === 'MKCOL') {
        if (files.has(rel)) { res.writeHead(405); res.end(); return; }
        addParents(rel);
        const existed = dirs.has(rel);
        dirs.add(rel);
        res.writeHead(existed ? 405 : 201);
        res.end();
        return;
      }
      if (req.method === 'PUT') {
        const chunks = [];
        for await (const chunk of req) chunks.push(Buffer.from(chunk));
        const existed = files.has(rel);
        files.set(rel, Buffer.concat(chunks));
        addParents(rel);
        res.writeHead(existed ? 204 : 201);
        res.end();
        return;
      }
      if (req.method === 'GET') {
        const buf = files.get(rel);
        if (!buf) { res.writeHead(404); res.end('not found'); return; }
        res.writeHead(200, { 'Content-Type': 'application/octet-stream', 'Content-Length': String(buf.length) });
        res.end(buf);
        return;
      }
      if (req.method === 'PROPFIND') {
        const isFile = files.has(rel);
        const isDir = dirs.has(rel);
        if (!isFile && !isDir) { res.writeHead(404); res.end(); return; }
        let body;
        if (isFile) {
          body = `<D:multistatus xmlns:D="DAV:">${xmlResponse(rel, false)}</D:multistatus>`;
        } else {
          const target = rel === '' ? '' : rel;
          const targetPrefix = target ? `${target}/` : '';
          const { childDirs, childFiles } = childrenOf(target);
          let parts = xmlResponse(target, true);
          for (const d of childDirs) {
            if (!d.startsWith(targetPrefix)) continue;
            parts += xmlResponse(d, true);
          }
          for (const f of childFiles) {
            if (!f.startsWith(targetPrefix)) continue;
            parts += xmlResponse(f, false);
          }
          body = `<D:multistatus xmlns:D="DAV:">${parts}</D:multistatus>`;
        }
        res.writeHead(207, { 'Content-Type': 'application/xml; charset=utf-8' });
        res.end(body);
        return;
      }
      res.writeHead(405); res.end('method not allowed');
    } catch (err) {
      res.writeHead(500); res.end(String(err && err.message));
    }
  });

  return new Promise((resolve, reject) => {
    server.on('error', reject);
    server.listen(PORT_PLACEHOLDER, '127.0.0.1', () => {
      const port = server.address().port;
      resolve({
        url: `http://127.0.0.1:${port}${basePath}/`,
        files, dirs, requests, seed, server,
        get(key) { return files.get(normalize(key)); },
        keys() { return [...files.keys()]; },
        close() { return new Promise((r) => server.close(r)); },
      });
    });
  });
}

function webdavFor(dav, remoteRoot) {
  return { webdavUrl: dav.url, username: USER, password: PASS, remoteRoot, tlsVerify: true };
}

function callHandler(handler, payload) {
  const req = Readable.from([Buffer.from(JSON.stringify(payload), 'utf8')]);
  req.method = 'POST';
  req.url = '/__dsh-sync/api';
  const res = {
    writableEnded: false, destroyed: false, statusCode: 0, headers: null, body: '',
    writeHead(status, headers) { this.statusCode = status; this.headers = headers; },
    end(body) { this.body = String(body || ''); this.writableEnded = true; },
  };
  return handler(req, res).then(() => ({ status: res.statusCode, json: JSON.parse(res.body) }));
}

async function latestLog(dir, prefix) {
  const names = (await fsp.readdir(dir)).filter((n) => n.startsWith(prefix)).sort();
  assert.ok(names.length > 0, `expected ${prefix} logs in ${dir}`);
  return JSON.parse(await fsp.readFile(path.join(dir, names[names.length - 1]), 'utf8'));
}

test('enumerates portable items, skips excluded files, and hides credentials', async () => {
  const tmp = await fsp.mkdtemp(path.join(os.tmpdir(), 'dsh-sync-enum-'));
  try {
    const w = makeEnv(tmp);
    await seedWorld(w);
    const items = await enumerateItems(w.roots);
    const byId = Object.fromEntries(items.map((i) => [i.id, i]));

    assert.equal(byId['tree-skills'].exists, true);
    assert.equal(byId['tree-skills'].fileCount, 2);
    assert.equal(byId['tree-skills'].name, byId['tree-skills'].label);
    assert.equal(byId['tree-mnemon'].exists, true);
    assert.equal(byId['tree-mnemon'].defaultChecked, false);
    assert.equal(byId['link-kb-mcp-bundle'].exists, true);
    assert.equal(byId['link-kb-mcp-bundle'].defaultChecked, true);
    assert.equal(byId['home-profile-cordis-patch-yml'].group, 'profile');

    const defs = defineItems(w.roots);
    const allFiles = [];
    for (const def of defs) {
      allFiles.push(...await collectFilesForItem(def));
    }
    const rels = allFiles.map((f) => f.remoteRel);
    assert.equal(rels.some((r) => /(^|\/)(node_modules|\.git|__pycache__|\.DS_Store)(\/|$)/i.test(r)), false);
    assert.equal(rels.some((r) => /\.credentials\.yaml$/i.test(r)), false);
    assert.equal(rels.some((r) => r.includes('sessions')), false);
    assert.ok(!rels.some((r) => r.includes('知识库/plugins/kb-mcp-bundle') && r.includes('.hidden')));
  } finally {
    await fsp.rm(tmp, { recursive: true, force: true });
  }
});

test('push selected items only: placeholders, manifests, meta, logs, exclusion', async () => {
  const tmp = await fsp.mkdtemp(path.join(os.tmpdir(), 'dsh-sync-push-'));
  const dav = await createMockDav();
  try {
    const w = makeEnv(tmp);
    const files = await seedWorld(w);
    const selected = [
      'home-profile-cordis-patch-yml',
      'home-profile-package-json',
      'home-prompt-inject-md',
      'tree-skills',
      'link-dsh-prompt-bot',
      'link-kb-mcp-bundle',
    ];
    const result = await pushSelected({
      roots: w.roots, webdav: webdavFor(dav, 'sync-test'), selectedIds: selected,
    });
    assert.equal(result.ok, true);
    assert.equal(result.action, 'push');
    assert.equal(result.itemCount, selected.length);
    assert.equal(result.fileCount, 7);

    const keys = dav.keys().sort();
    assert.ok(keys.includes('sync-test/meta.json'));
    assert.ok(keys.includes('sync-test/_meta/items/tree-skills.json'));
    assert.ok(keys.includes('sync-test/_meta/items/link-kb-mcp-bundle.json'));
    assert.ok(keys.includes('sync-test/home/profiles/desktop/cordis.patch.yml'));
    assert.ok(keys.includes('sync-test/home/profiles/desktop/package.json'));
    assert.ok(keys.includes('sync-test/home/prompt-inject.md'));
    assert.ok(keys.includes('sync-test/home/skills/ok-skill/SKILL.md'));
    assert.ok(keys.includes('sync-test/home/skills/ok-skill/logo.png'));
    assert.ok(keys.includes('sync-test/link-plugins/plugins/dsh-prompt-bot/index.js'));
    assert.ok(keys.includes('sync-test/link-plugins/知识库/plugins/kb-mcp-bundle/index.js'));

    const forbidden = keys.filter((k) =>
      /(^|\/)(node_modules|\.git|__pycache__|\.DS_Store)(\/|$)/i.test(k)
      || /\.credentials\.yaml$/i.test(k)
      || k.includes('pet.json')
      || k.includes('mnemon')
      || k.includes('sessions'));
    assert.deepEqual(forbidden, []);

    const remotePatch = dav.get('sync-test/home/profiles/desktop/cordis.patch.yml').toString('utf8');
    assert.ok(remotePatch.includes('{{WORKSPACE_ROOT}}'));
    assert.ok(remotePatch.includes('{{WORKSPACE_ROOT_FWD}}'));
    assert.ok(remotePatch.includes('{{DSH_HOME}}'));
    assert.ok(remotePatch.includes('{{USER_HOME}}'));
    assert.ok(!remotePatch.includes(w.ws));
    assert.ok(!remotePatch.includes(w.dshHome));

    const remotePackage = dav.get('sync-test/home/profiles/desktop/package.json').toString('utf8');
    assert.ok(remotePackage.includes('link:{{WORKSPACE_ROOT_FWD}}/plugins/dsh-prompt-bot'));

    const remoteSkill = dav.get('sync-test/home/skills/ok-skill/SKILL.md').toString('utf8');
    assert.ok(remoteSkill.includes('{{WORKSPACE_ROOT}}'));
    assert.ok(remoteSkill.includes('{{DSH_HOME}}'));
    assert.ok(remoteSkill.includes('{{USER_HOME}}'));
    assert.deepEqual(dav.get('sync-test/home/skills/ok-skill/logo.png'), files.skillLogo);

    const manifest = JSON.parse(dav.get('sync-test/_meta/items/tree-skills.json').toString('utf8'));
    assert.equal(manifest.files.length, 2);
    for (const f of manifest.files) {
      const uploaded = dav.get('sync-test/' + f.path);
      assert.ok(uploaded, `missing uploaded blob for ${f.path}`);
      assert.equal(await sha256(uploaded), f.sha256);
      assert.equal(f.size, uploaded.length);
    }
    const meta = JSON.parse(dav.get('sync-test/meta.json').toString('utf8'));
    assert.equal(meta.lastAction, 'push');
    assert.equal(meta.tool, 'dsh-sync-plugin');
    assert.equal(meta.fileCount, 7);

    const logsDir = path.join(w.dshHome, 'storages', 'dsh-sync', 'logs');
    const log = await latestLog(logsDir, 'push-');
    assert.equal(log.ok, true);
    assert.equal(log.files.length, 7);
    for (const f of log.files) {
      assert.equal(f.status, 'uploaded');
      assert.match(f.sha256, /^[0-9a-f]{64}$/);
    }
    const logText = JSON.stringify(log);
    assert.ok(!logText.includes(PASS));
    assert.ok(!logText.includes('super-secret-credentials-file'));
    assert.ok(!logText.includes('sk-live-skill-credential-should-never-sync'));
    assert.ok(!logText.includes('never sync sessions'));

    const state = JSON.parse(await fsp.readFile(path.join(w.dshHome, 'storages', 'dsh-sync', 'state.json'), 'utf8'));
    assert.equal(state.lastResult.action, 'push');
    assert.equal(JSON.stringify(state).includes(PASS), false);

    assert.equal((await fsp.readFile(path.join(w.dshHome, '.credentials.yaml'), 'utf8')), files.credentials);
  } finally {
    await dav.close();
    await fsp.rm(tmp, { recursive: true, force: true });
  }
});

test('pull selected items into fresh roots: placeholder substitution, backup, exclusions untouched', async () => {
  const tmp = await fsp.mkdtemp(path.join(os.tmpdir(), 'dsh-sync-pull-'));
  const dav = await createMockDav();
  try {
    const src = makeEnv(path.join(tmp, 'src'));
    await seedWorld(src);
    const selected = [
      'home-profile-cordis-patch-yml',
      'home-profile-package-json',
      'home-prompt-inject-md',
      'tree-skills',
      'link-dsh-prompt-bot',
      'link-kb-mcp-bundle',
    ];
    await pushSelected({ roots: src.roots, webdav: webdavFor(dav, 'sync-test'), selectedIds: selected });

    const dst = makeEnv(path.join(tmp, 'dst'));
    await writeDeep(path.join(dst.dshHome, 'profiles', 'desktop', 'cordis.patch.yml'), 'old-local-patch\n');
    await writeDeep(path.join(dst.dshHome, 'pet.json'), 'keep-local-pet\n');
    await writeDeep(path.join(dst.dshHome, '.credentials.yaml'), 'keep-local-credentials\n');
    await fsp.mkdir(path.join(dst.ws, 'aieng'), { recursive: true });

    const result = await pullSelected({
      roots: dst.roots, webdav: webdavFor(dav, 'sync-test'), selectedIds: selected,
    });
    assert.equal(result.ok, true);
    assert.equal(result.action, 'pull');
    assert.equal(result.fileCount, 7);
    assert.equal(result.itemCount, selected.length);
    assert.equal(result.backupFiles, 1);

    const newPatch = await fsp.readFile(path.join(dst.dshHome, 'profiles', 'desktop', 'cordis.patch.yml'), 'utf8');
    assert.ok(newPatch.includes(dst.ws));
    assert.ok(newPatch.includes(dst.ws.replace(/\\/g, '/') + '/知识库'));
    assert.ok(newPatch.includes(dst.dshHome));
    assert.ok(newPatch.includes(dst.home));
    assert.ok(!newPatch.includes('{{'));
    assert.ok(!newPatch.includes(src.ws));
    assert.ok(!newPatch.includes('old-local-patch'));

    const newPackage = await fsp.readFile(path.join(dst.dshHome, 'profiles', 'desktop', 'package.json'), 'utf8');
    assert.ok(newPackage.includes(`link:${dst.ws.replace(/\\/g, '/')}/plugins/dsh-prompt-bot`));
    assert.ok(!newPackage.includes('{{'));
    assert.ok(!newPackage.includes(src.ws));

    const newSkill = await fsp.readFile(path.join(dst.dshHome, 'skills', 'ok-skill', 'SKILL.md'), 'utf8');
    assert.ok(newSkill.includes(dst.ws));
    assert.ok(newSkill.includes(dst.dshHome));
    assert.ok(newSkill.includes(dst.home));
    assert.ok(!newSkill.includes('{{'));
    assert.deepEqual(
      await fsp.readFile(path.join(dst.dshHome, 'skills', 'ok-skill', 'logo.png')),
      Buffer.from([0, 1, 2, 3, 254, 255, 10, 20, 30]),
    );

    assert.ok(fs.existsSync(path.join(dst.dshHome, 'skills', 'ok-skill', 'SKILL.md')));
    assert.equal(fs.existsSync(path.join(dst.dshHome, 'skills', 'ok-skill', 'node_modules')), false);
    assert.equal(fs.existsSync(path.join(dst.dshHome, 'skills', '.credentials.yaml')), false);
    assert.equal(fs.existsSync(path.join(dst.dshHome, 'skills', '.DS_Store')), false);
    assert.ok(fs.existsSync(path.join(dst.ws, 'plugins', 'dsh-prompt-bot', 'index.js')));
    assert.ok(fs.existsSync(path.join(dst.ws, '知识库', 'plugins', 'kb-mcp-bundle', 'index.js')));
    assert.equal(fs.existsSync(path.join(dst.ws, '知识库', 'plugins', 'kb-mcp-bundle', 'node_modules')), false);
    assert.equal(fs.existsSync(path.join(dst.mnemonHome)), false);

    assert.equal(await fsp.readFile(path.join(dst.dshHome, 'pet.json'), 'utf8'), 'keep-local-pet\n');
    assert.equal(await fsp.readFile(path.join(dst.dshHome, '.credentials.yaml'), 'utf8'), 'keep-local-credentials\n');
    assert.equal(fs.existsSync(path.join(dst.ws, 'aieng', 'other.txt')), false);

    assert.ok(fs.existsSync(result.backupDir));
    assert.equal(
      await fsp.readFile(path.join(result.backupDir, 'home', 'profiles', 'desktop', 'cordis.patch.yml'), 'utf8'),
      'old-local-patch\n',
    );

    const pullLog = await latestLog(path.join(dst.dshHome, 'storages', 'dsh-sync', 'logs'), 'pull-');
    assert.equal(pullLog.ok, true);
    assert.equal(pullLog.files.length, 7);
    assert.equal(JSON.stringify(pullLog).includes(PASS), false);
    assert.equal(JSON.stringify(pullLog).includes('keep-local-credentials'), false);
    assert.equal(JSON.stringify(pullLog).includes('old-local-patch'), false);

    const freshItems = Object.fromEntries((await enumerateItems(dst.roots)).map((i) => [i.id, i]));
    assert.equal(freshItems['tree-skills'].fileCount, 2);
    assert.equal(freshItems['link-kb-mcp-bundle'].exists, true);
    assert.equal(freshItems['home-profile-cordis-patch-yml'].exists, true);
  } finally {
    await dav.close();
    await fsp.rm(tmp, { recursive: true, force: true });
  }
});

test('pull falls back to script-style remote without item manifests, including kb discovery by prefix', async () => {
  const tmp = await fsp.mkdtemp(path.join(os.tmpdir(), 'dsh-sync-legacy-'));
  const dav = await createMockDav();
  try {
    dav.seed('legacy/meta.json', '{"version":1,"lastAction":"push","tool":"dsh-sync.ps1"}');
    dav.seed('legacy/home/skills/ok.md', 'skill {{DSH_HOME}} {{WORKSPACE_ROOT}}\n');
    dav.seed('legacy/home/skills/logo.png', Buffer.from([5, 4, 3, 2, 1]));
    dav.seed('legacy/home/skills/node_modules/bad.js', 'should not be pulled\n');
    dav.seed('legacy/home/pet.json', '{"home":"{{USER_HOME}}","root":"{{PROFILE_DIR}}"}\n');
    dav.seed('legacy/link-plugins/知识库/plugins/kb-mcp-bundle/index.js', '// {{WORKSPACE_ROOT}}\n');
    dav.seed('legacy/link-plugins/知识库/plugins/kb-mcp-bundle/node_modules/bad.js', 'no\n');

    const dst = makeEnv(path.join(tmp, 'dst'));
    await fsp.mkdir(dst.ws, { recursive: true });

    const selected = ['tree-skills', 'home-pet-json', 'link-kb-mcp-bundle'];
    const result = await pullSelected({
      roots: dst.roots, webdav: webdavFor(dav, 'legacy'), selectedIds: selected,
    });
    assert.equal(result.ok, true);
    assert.equal(result.fileCount, 4);

    const skill = await fsp.readFile(path.join(dst.dshHome, 'skills', 'ok.md'), 'utf8');
    assert.equal(skill, `skill ${dst.dshHome} ${dst.ws}\n`);
    assert.deepEqual(
      await fsp.readFile(path.join(dst.dshHome, 'skills', 'logo.png')),
      Buffer.from([5, 4, 3, 2, 1]),
    );
    assert.equal(fs.existsSync(path.join(dst.dshHome, 'skills', 'node_modules')), false);
    const pet = await fsp.readFile(path.join(dst.dshHome, 'pet.json'), 'utf8');
    assert.equal(pet, `{"home":"${dst.home}","root":"${path.join(dst.dshHome, 'profiles', 'desktop')}"}\n`);
    assert.ok(!pet.includes('{{'));
    const kb = await fsp.readFile(path.join(dst.ws, '知识库', 'plugins', 'kb-mcp-bundle', 'index.js'), 'utf8');
    assert.equal(kb, `// ${dst.ws}\n`);
    assert.equal(fs.existsSync(path.join(dst.ws, '知识库', 'plugins', 'kb-mcp-bundle', 'node_modules')), false);
  } finally {
    await dav.close();
    await fsp.rm(tmp, { recursive: true, force: true });
  }
});

test('host plugin API: settings persistence, credential store, password-bearing errors, push using saved password', async () => {
  const tmp = await fsp.mkdtemp(path.join(os.tmpdir(), 'dsh-sync-api-'));
  const dav = await createMockDav();
  try {
    const w = makeEnv(tmp);
    await seedWorld(w);
    const records = new Map();
    const fakeCtx = {
      credentials: {
        async readRecord(key) { return records.get(key); },
        async modifyRecord(key, mutate) { const value = await mutate(records.get(key)); records.set(key, value); return value; },
      },
    };
    const handler = createSyncHandler(fakeCtx, { env: w.env });

    let res = await callHandler(handler, { method: 'getState', args: {} });
    assert.equal(res.status, 200);
    assert.equal(res.json.ok, true);
    assert.equal(res.json.value.items.length, 14);
    assert.equal(res.json.value.settings.hasPassword, false);
    assert.equal('password' in res.json.value.settings, false);

    res = await callHandler(handler, {
      method: 'saveSettings',
      args: { settings: { webdavUrl: 'not-a-url', username: USER, remoteRoot: 'api-sync', tlsVerify: false, workspaceRoot: w.ws }, password: PASS },
    });
    assert.equal(res.status, 400);
    assert.equal(res.json.ok, false);
    assert.match(res.json.error, /WebDAV 地址/);

    res = await callHandler(handler, {
      method: 'saveSettings',
      args: { settings: { webdavUrl: dav.url, username: USER, remoteRoot: 'api-sync', tlsVerify: false, workspaceRoot: w.ws }, password: PASS },
    });
    assert.equal(res.status, 200);
    assert.equal(res.json.value.settings.hasPassword, true);
    assert.equal(res.json.value.settings.tlsVerify, false);
    assert.equal(JSON.stringify(res.json).includes(PASS), false);
    assert.equal('password' in res.json.value.settings, false);
    const cred = records.get('dsh-sync/webdav-password');
    assert.deepEqual(cred, { kind: 'api-key', key: PASS });
    const settingsDisk = await fsp.readFile(path.join(w.dshHome, 'storages', 'dsh-sync', 'settings.json'), 'utf8');
    assert.equal(settingsDisk.includes(PASS), false);
    assert.equal(JSON.parse(settingsDisk).remoteRoot, 'api-sync');

    res = await callHandler(handler, {
      method: 'push',
      args: {
        items: ['home-profile-cordis-patch-yml'],
        settings: { webdavUrl: dav.url, username: USER, remoteRoot: 'api-sync', tlsVerify: false, workspaceRoot: w.ws },
        password: '',
      },
    });
    assert.equal(res.status, 200);
    assert.equal(res.json.ok, true);
    assert.equal(res.json.value.result.action, 'push');
    assert.equal(res.json.value.result.fileCount, 1);
    assert.equal(JSON.stringify(res.json).includes(PASS), false);
    assert.ok(dav.get('api-sync/home/profiles/desktop/cordis.patch.yml'));
    assert.ok(dav.get('api-sync/_meta/items/home-profile-cordis-patch-yml.json'));

    const apiLog = await latestLog(path.join(w.dshHome, 'storages', 'dsh-sync', 'logs'), 'push-');
    assert.equal(apiLog.ok, true);
    assert.equal(JSON.stringify(apiLog).includes(PASS), false);
    assert.equal(JSON.stringify(apiLog).includes('super-secret-credentials-file'), false);

    res = await callHandler(handler, {
      method: 'push',
      args: {
        items: ['bogus-item'],
        settings: { webdavUrl: dav.url, username: USER, remoteRoot: 'api-sync', tlsVerify: false, workspaceRoot: w.ws },
        password: '',
      },
    });
    assert.equal(res.status, 400);
    assert.equal(res.json.ok, false);
    assert.match(res.json.error, /未知同步项/);

    res = await callHandler(handler, { method: 'getState', args: {} });
    assert.equal(res.json.value.settings.hasPassword, true);
    assert.equal(res.json.value.lastResult.action, 'push');
    assert.equal(JSON.stringify(res.json).includes(PASS), false);
  } finally {
    await dav.close();
    await fsp.rm(tmp, { recursive: true, force: true });
  }
});
