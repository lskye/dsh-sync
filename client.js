window.__ModuleLoader__.load({
  id: '@local/dsh-sync',
  factory(require) {
    const React = require('react');
    const h = React.createElement;
    const { useEffect, useRef, useState } = React;

    const NS = 'dsh-sync';
    const API = '/__dsh-sync/api';

    const dictionary = {
      zh: {
        'entry.label': '同步',
        'entry.title': '同步 DSH 个性化内容到 WebDAV',
        'title': 'DSH 同步',
        'subtitle': 'WebDAV 上传 / 拉取 · 按勾选同步项处理',
        'close': '关闭',
        'section.connection': 'WebDAV 连接',
        'field.webdavUrl': 'WebDAV 地址',
        'field.webdavUrl.placeholder': 'https://dav.jianguoyun.com/dav/',
        'field.username': '账号',
        'field.password': '密码 / 应用专用密码',
        'field.password.placeholder': '输入密码；留空则使用已保存密码',
        'field.password.saved': '已保存密码；留空表示不修改',
        'field.remoteRoot': '远端根目录',
        'field.remoteRoot.hint': '远端同步根路径，默认 dsh-sync',
        'field.tlsVerify': '校验 TLS 证书（自签证书可关闭）',
        'field.workspaceRoot': '工作区根目录',
        'field.workspaceRoot.hint': '包含 tools/dsh-sync.ps1、skills 与本地插件链接的目录',
        'section.items': '同步项',
        'section.items.hint': '只处理已勾选的同步项；未勾选项和排除项不会被读取、上传或覆盖。',
        'group.profile': 'Profile 配置',
        'group.home': 'Home 文件',
        'group.trees': '目录树',
        'group.links': '本地 link: 插件',
        'items.absent': '本机不存在（可勾选后拉取恢复）',
        'items.counts': '{n} 个文件 · {bytes}',
        'items.single': '1 个文件 · {bytes}',
        'btn.save': '保存配置',
        'btn.saving': '保存中…',
        'btn.upload': '上传',
        'btn.uploading': '上传中…',
        'btn.pull': '拉取',
        'btn.pulling': '拉取中…',
        'notice.loading': '正在读取配置与同步项…',
        'notice.saved': '配置已保存',
        'notice.passwordSaved': '配置与 WebDAV 密码已保存',
        'notice.uploadDone': '上传完成',
        'notice.pullDone': '拉取完成',
        'error.noSelection': '请至少勾选一个同步项',
        'error.unreachable': '无法连接 DSH 本地接口',
        'result.title': '最近一次结果',
        'result.action': '动作',
        'result.action.push': '上传',
        'result.action.pull': '拉取',
        'result.files': '文件数',
        'result.items': '同步项数',
        'result.bytes': '总大小',
        'result.at': '完成时间',
        'result.backup': '本地备份目录',
        'result.log': '清单 / 日志',
        'result.missing': '远端缺失',
        'result.warnings': '注意事项',
      },
      en: {
        'entry.label': 'Sync',
        'entry.title': 'Sync DSH personal data to WebDAV',
        'title': 'DSH Sync',
        'subtitle': 'WebDAV upload / pull · selected items only',
        'close': 'Close',
        'section.connection': 'WebDAV connection',
        'field.webdavUrl': 'WebDAV URL',
        'field.webdavUrl.placeholder': 'https://dav.jianguoyun.com/dav/',
        'field.username': 'Username',
        'field.password': 'Password / app password',
        'field.password.placeholder': 'Enter password; leave blank to use the saved one',
        'field.password.saved': 'Password is saved; leave blank to keep it',
        'field.remoteRoot': 'Remote root',
        'field.remoteRoot.hint': 'Sync root path on the server, default dsh-sync',
        'field.tlsVerify': 'Verify TLS certificate (disable for self-signed)',
        'field.workspaceRoot': 'Workspace root',
        'field.workspaceRoot.hint': 'Directory containing tools/dsh-sync.ps1, skills and local plugin links',
        'section.items': 'Sync items',
        'section.items.hint': 'Only checked items are handled. Unchecked and excluded content is never read, uploaded, or overwritten.',
        'group.profile': 'Profile config',
        'group.home': 'Home files',
        'group.trees': 'Directory trees',
        'group.links': 'Local link: plugins',
        'items.absent': 'Not present locally (check to restore by pull)',
        'items.counts': '{n} files · {bytes}',
        'items.single': '1 file · {bytes}',
        'btn.save': 'Save settings',
        'btn.saving': 'Saving…',
        'btn.upload': 'Upload',
        'btn.uploading': 'Uploading…',
        'btn.pull': 'Pull',
        'btn.pulling': 'Pulling…',
        'notice.loading': 'Loading settings and sync items…',
        'notice.saved': 'Settings saved',
        'notice.passwordSaved': 'Settings and WebDAV password saved',
        'notice.uploadDone': 'Upload finished',
        'notice.pullDone': 'Pull finished',
        'error.noSelection': 'Select at least one sync item',
        'error.unreachable': 'Cannot reach the local DSH API',
        'result.title': 'Last result',
        'result.action': 'Action',
        'result.action.push': 'Upload',
        'result.action.pull': 'Pull',
        'result.files': 'Files',
        'result.items': 'Items',
        'result.bytes': 'Size',
        'result.at': 'Finished at',
        'result.backup': 'Local backup directory',
        'result.log': 'Manifest / log',
        'result.missing': 'Missing remotely',
        'result.warnings': 'Warnings',
      },
    };

    function fmtBytes(n) {
      if (!Number.isFinite(n) || n < 0) return '0 B';
      if (n < 1024) return `${n} B`;
      if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
      if (n < 1024 * 1024 * 1024) return `${(n / 1024 / 1024).toFixed(2)} MB`;
      return `${(n / 1024 / 1024 / 1024).toFixed(2)} GB`;
    }

    const panel = { open: false, listeners: new Set() };
    function setPanelOpen(value) {
      panel.open = Boolean(value);
      for (const listener of panel.listeners) listener(panel.open);
    }
    function usePanelOpen() {
      const [open, setOpen] = useState(panel.open);
      useEffect(() => {
        panel.listeners.add(setOpen);
        return () => { panel.listeners.delete(setOpen); };
      }, []);
      return open;
    }

    const css = `
.dsy-foot { display:flex; align-items:center; gap:8px; height:36px; padding:0 10px; margin:4px 2px; border:0; border-radius:8px; background:transparent; color:var(--dsw-alias-label-primary); font:inherit; font-size:13px; cursor:pointer; text-align:left; }
.dsy-foot:hover { background:var(--dsw-alias-interactive-bg-hover); }
.dsy-foot:focus-visible { outline:2px solid var(--dsw-alias-state-business-primary); outline-offset:1px; }
.dsy-foot-icon { display:inline-flex; width:18px; justify-content:center; font-size:15px; line-height:1; }
.dsy-backdrop { position:fixed; inset:0; z-index:1000; display:flex; align-items:center; justify-content:center; padding:16px; background:rgba(0,0,0,.42); }
.dsy-modal { width:min(800px, 100%); max-height:88vh; display:flex; flex-direction:column; overflow:hidden; border-radius:14px; background:var(--dsw-alias-bg-module-platform, #fff); color:var(--dsw-alias-label-primary, #1f2328); border:1px solid var(--dsw-alias-border-l2, #ddd); box-shadow:0 18px 50px rgba(0,0,0,.28); }
.dsy-head { display:flex; align-items:flex-start; gap:12px; padding:16px 18px 12px; border-bottom:1px solid var(--dsw-alias-border-l1, #eee); }
.dsy-head-main { flex:1; min-width:0; }
.dsy-title { margin:0; font-size:16px; font-weight:650; }
.dsy-sub { margin:3px 0 0; font-size:12px; color:var(--dsw-alias-label-tertiary, #888); }
.dsy-x { border:0; background:transparent; color:var(--dsw-alias-label-secondary, #555); font-size:20px; line-height:1; width:28px; height:28px; border-radius:7px; cursor:pointer; }
.dsy-x:hover { background:var(--dsw-alias-interactive-bg-hover, #f2f2f2); }
.dsy-body { flex:1; overflow:auto; padding:14px 18px 6px; }
.dsy-section { margin-bottom:16px; }
.dsy-section h3 { margin:0 0 8px; font-size:13px; font-weight:650; }
.dsy-hint { margin:0 0 10px; font-size:12px; line-height:1.55; color:var(--dsw-alias-label-tertiary, #888); }
.dsy-grid { display:grid; grid-template-columns:1fr 1fr; gap:10px 12px; }
.dsy-field { display:flex; flex-direction:column; gap:4px; min-width:0; }
.dsy-field.dsy-wide { grid-column:1 / -1; }
.dsy-field label { font-size:12px; font-weight:600; color:var(--dsw-alias-label-secondary, #555); }
.dsy-field input[type=text], .dsy-field input[type=password] { width:100%; box-sizing:border-box; height:32px; padding:0 9px; border-radius:8px; border:1px solid var(--dsw-alias-border-l2, #d0d7de); background:var(--dsw-alias-bg-base, #fff); color:inherit; font:inherit; font-size:13px; }
.dsy-field input:focus { outline:2px solid color-mix(in srgb, var(--dsw-alias-state-business-primary, #3b82f6) 35%, transparent); outline-offset:0; border-color:var(--dsw-alias-state-business-primary, #3b82f6); }
.dsy-inline { display:flex; align-items:center; gap:7px; font-size:12.5px; color:var(--dsw-alias-label-secondary, #555); }
.dsy-group-title { margin:12px 0 5px; font-size:11.5px; font-weight:650; letter-spacing:.02em; text-transform:uppercase; color:var(--dsw-alias-label-tertiary, #888); }
.dsy-items { display:flex; flex-direction:column; border:1px solid var(--dsw-alias-border-l1, #eee); border-radius:10px; overflow:hidden; }
.dsy-item { display:flex; align-items:flex-start; gap:9px; padding:8px 10px; cursor:pointer; border-top:1px solid var(--dsw-alias-border-l1, #eee); }
.dsy-item:first-child { border-top:0; }
.dsy-item:hover { background:var(--dsw-alias-interactive-bg-hover, #f7f7f7); }
.dsy-item input[type=checkbox] { margin:3px 0 0; accent-color:var(--dsw-alias-state-business-primary, #3b82f6); }
.dsy-item-main { display:flex; flex-direction:column; gap:2px; min-width:0; }
.dsy-item-name { font-size:13px; line-height:1.35; }
.dsy-item-meta { font-size:11.5px; color:var(--dsw-alias-label-tertiary, #888); line-height:1.4; }
.dsy-item-absent .dsy-item-name { color:var(--dsw-alias-label-secondary, #555); }
.dsy-banner { padding:8px 10px; border-radius:8px; font-size:12.5px; line-height:1.5; margin-bottom:10px; word-break:break-word; }
.dsy-error { background:color-mix(in srgb, var(--dsw-alias-state-error-primary, #d33) 11%, transparent); color:var(--dsw-alias-state-error-primary, #b42318); }
.dsy-ok { background:color-mix(in srgb, var(--dsw-alias-state-business-primary, #2f7d32) 11%, transparent); color:var(--dsw-alias-label-primary, #1f2328); }
.dsy-result { border:1px solid var(--dsw-alias-border-l1, #eee); border-radius:10px; padding:10px 12px; font-size:12.5px; }
.dsy-result-row { display:flex; gap:8px; margin:3px 0; }
.dsy-result-key { flex:0 0 84px; color:var(--dsw-alias-label-tertiary, #888); }
.dsy-result-val { min-width:0; word-break:break-all; }
.dsy-code { font-family:ui-monospace, SFMono-Regular, Consolas, monospace; font-size:11.5px; }
.dsy-list { margin:4px 0 0; padding-left:18px; }
.dsy-footbar { display:flex; align-items:center; gap:8px; padding:12px 18px; border-top:1px solid var(--dsw-alias-border-l1, #eee); flex-wrap:wrap; }
.dsy-spacer { flex:1; }
.dsy-btn { height:32px; padding:0 13px; border-radius:8px; border:1px solid var(--dsw-alias-border-l2, #d0d7de); background:var(--dsw-alias-bg-base, #fff); color:var(--dsw-alias-label-primary, #1f2328); font:inherit; font-size:13px; cursor:pointer; }
.dsy-btn:hover:not(:disabled) { background:var(--dsw-alias-interactive-bg-hover, #f4f4f4); }
.dsy-btn:disabled { opacity:.55; cursor:default; }
.dsy-btn.dsy-primary { border-color:var(--dsw-alias-button-info-fill, #3b82f6); background:var(--dsw-alias-button-info-fill, #3b82f6); color:#fff; }
.dsy-btn.dsy-primary:hover:not(:disabled) { filter:brightness(.96); }
.dsy-btn.dsy-warn { border-color:var(--dsw-alias-state-business-primary, #3b82f6); }
@media (max-width:640px) { .dsy-grid { grid-template-columns:1fr; } .dsy-field { grid-column:1 / -1; } }
`;

    function injectStyle() {
      if (document.getElementById('dsh-sync-style')) return;
      const el = document.createElement('style');
      el.id = 'dsh-sync-style';
      el.textContent = css;
      document.head.appendChild(el);
    }

    async function rpc(method, args) {
      let res;
      try {
        res = await fetch(API, {
          method: 'POST',
          credentials: 'same-origin',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ method, args: args || {} }),
        });
      } catch (err) {
        throw new Error('network');
      }
      let data = null;
      try { data = await res.json(); } catch { /* non-JSON */ }
      if (!res.ok || !data || data.ok !== true) {
        const message = data && typeof data.error === 'string' ? data.error : `HTTP ${res.status}`;
        throw new Error(message);
      }
      return data.value;
    }

    function SidebarEntry(props) {
      const open = usePanelOpen();
      const t = props.t || ((k) => k);
      const wide = Boolean(props.wide);
      return h('button', {
        type: 'button',
        className: 'dsy-foot',
        title: t('entry.title'),
        'aria-label': t('entry.title'),
        'aria-pressed': open ? 'true' : 'false',
        onClick: () => setPanelOpen(!panel.open),
      },
        h('span', { className: 'dsy-foot-icon', 'aria-hidden': 'true' }, '☁'),
        wide ? h('span', null, t('entry.label')) : null
      );
    }

    function Field(props) {
      return h('div', { className: 'dsy-field' + (props.wide ? ' dsy-wide' : '') },
        h('label', { htmlFor: props.id }, props.label),
        props.children,
        props.hint ? h('span', { className: 'dsy-hint', style: { margin: 0 } }, props.hint) : null
      );
    }

    function ResultView({ result, t }) {
      if (!result) return null;
      const warnings = Array.isArray(result.warnings) ? result.warnings : [];
      const action = t('result.action.' + (result.action || '')) || result.action || '';
      return h('div', { className: 'dsy-result' },
        h('div', { className: 'dsy-result-row' },
          h('span', { className: 'dsy-result-key' }, t('result.action')),
          h('span', { className: 'dsy-result-val' }, action)),
        h('div', { className: 'dsy-result-row' },
          h('span', { className: 'dsy-result-key' }, t('result.files')),
          h('span', { className: 'dsy-result-val' }, String(result.fileCount ?? 0))),
        h('div', { className: 'dsy-result-row' },
          h('span', { className: 'dsy-result-key' }, t('result.items')),
          h('span', { className: 'dsy-result-val' }, String(result.itemCount ?? 0))),
        h('div', { className: 'dsy-result-row' },
          h('span', { className: 'dsy-result-key' }, t('result.bytes')),
          h('span', { className: 'dsy-result-val' }, fmtBytes(result.bytes || 0))),
        h('div', { className: 'dsy-result-row' },
          h('span', { className: 'dsy-result-key' }, t('result.at')),
          h('span', { className: 'dsy-result-val' }, result.finishedAt || '')),
        result.missing ? h('div', { className: 'dsy-result-row' },
          h('span', { className: 'dsy-result-key' }, t('result.missing')),
          h('span', { className: 'dsy-result-val' }, String(result.missing))) : null,
        result.backupDir ? h('div', { className: 'dsy-result-row' },
          h('span', { className: 'dsy-result-key' }, t('result.backup')),
          h('span', { className: 'dsy-result-val dsy-code' }, result.backupDir)) : null,
        result.logFile ? h('div', { className: 'dsy-result-row' },
          h('span', { className: 'dsy-result-key' }, t('result.log')),
          h('span', { className: 'dsy-result-val dsy-code' }, result.logFile)) : null,
        warnings.length ? h('div', { className: 'dsy-result-row' },
          h('span', { className: 'dsy-result-key' }, t('result.warnings')),
          h('ul', { className: 'dsy-list dsy-result-val' }, warnings.map((w, i) => h('li', { key: i }, w)))) : null
      );
    }

    function PanelView(props) {
      const t = props.t || ((k) => k);
      const [loading, setLoading] = useState(true);
      const [busy, setBusy] = useState(null);
      const [form, setForm] = useState({
        webdavUrl: '', username: '', password: '', remoteRoot: 'dsh-sync', tlsVerify: true, workspaceRoot: '',
      });
      const [hasPassword, setHasPassword] = useState(false);
      const [items, setItems] = useState([]);
      const [checked, setChecked] = useState({});
      const [result, setResult] = useState(null);
      const [error, setError] = useState('');
      const [notice, setNotice] = useState('');
      const mounted = useRef(true);

      useEffect(() => {
        mounted.current = true;
        return () => { mounted.current = false; };
      }, []);

      async function applyState(value, resetChecks) {
        if (!value || typeof value !== 'object') return;
        const s = value.settings || {};
        if (mounted.current) {
          setForm((prev) => ({
            webdavUrl: typeof s.webdavUrl === 'string' ? s.webdavUrl : prev.webdavUrl,
            username: typeof s.username === 'string' ? s.username : prev.username,
            password: '',
            remoteRoot: typeof s.remoteRoot === 'string' ? s.remoteRoot : 'dsh-sync',
            tlsVerify: s.tlsVerify !== false,
            workspaceRoot: typeof s.workspaceRoot === 'string' ? s.workspaceRoot : prev.workspaceRoot,
          }));
          setHasPassword(Boolean(s.hasPassword));
          setItems(Array.isArray(value.items) ? value.items : []);
          setResult(value.lastResult || null);
          setChecked((prev) => {
            const next = {};
            for (const item of (Array.isArray(value.items) ? value.items : [])) {
              if (!resetChecks && Object.prototype.hasOwnProperty.call(prev, item.id)) next[item.id] = Boolean(prev[item.id]);
              else next[item.id] = Boolean(item.defaultChecked);
            }
            return next;
          });
        }
      }

      async function load() {
        setLoading(true);
        setError('');
        try {
          const value = await rpc('getState', {});
          await applyState(value, true);
        } catch (err) {
          if (mounted.current) setError(err && err.message === 'network' ? t('error.unreachable') : String(err && err.message ? err.message : err));
        } finally {
          if (mounted.current) setLoading(false);
        }
      }

      useEffect(() => { void load(); }, []);

      function patch(field, value) {
        setForm((prev) => ({ ...prev, [field]: value }));
      }

      const checkedIds = items.filter((it) => checked[it.id]).map((it) => it.id);

      async function save() {
        if (busy) return;
        setBusy('save');
        setError('');
        setNotice('');
        try {
          const value = await rpc('saveSettings', { settings: form, password: form.password });
          await applyState(value, true);
          if (mounted.current) setNotice(value.settings && value.settings.hasPassword ? t('notice.passwordSaved') : t('notice.saved'));
        } catch (err) {
          if (mounted.current) setError(err && err.message === 'network' ? t('error.unreachable') : String(err && err.message ? err.message : err));
        } finally {
          if (mounted.current) setBusy(null);
        }
      }

      async function run(kind) {
        if (busy) return;
        if (!checkedIds.length) { setError(t('error.noSelection')); return; }
        setBusy(kind);
        setError('');
        setNotice('');
        try {
          const value = await rpc(kind, { items: checkedIds, settings: form, password: form.password });
          await applyState(value.state, false);
          if (mounted.current) {
            setResult(value.result || null);
            setNotice(kind === 'push' ? t('notice.uploadDone') : t('notice.pullDone'));
          }
        } catch (err) {
          if (mounted.current) setError(err && err.message === 'network' ? t('error.unreachable') : String(err && err.message ? err.message : err));
          // Refresh item list after a failed action if possible; keep current checks.
          try {
            const value = await rpc('getState', {});
            await applyState(value, false);
          } catch { /* ignore refresh failure */ }
        } finally {
          if (mounted.current) setBusy(null);
        }
      }

      const groups = ['profile', 'home', 'trees', 'links'];
      const grouped = {};
      for (const item of items) {
        const g = groups.includes(item.group) ? item.group : 'home';
        (grouped[g] || (grouped[g] = [])).push(item);
      }
      const disabled = loading || Boolean(busy);

      return h('div', {
        className: 'dsy-backdrop',
        onMouseDown: (e) => { if (e.target === e.currentTarget && !busy) setPanelOpen(false); },
      },
        h('div', { className: 'dsy-modal', role: 'dialog', 'aria-modal': 'true', 'aria-label': t('title') },
          h('div', { className: 'dsy-head' },
            h('div', { className: 'dsy-head-main' },
              h('h2', { className: 'dsy-title' }, t('title')),
              h('p', { className: 'dsy-sub' }, t('subtitle'))),
            h('button', { type: 'button', className: 'dsy-x', 'aria-label': t('close'), disabled: Boolean(busy), onClick: () => setPanelOpen(false) }, '×')),
          h('div', { className: 'dsy-body' },
            error ? h('div', { className: 'dsy-banner dsy-error', role: 'alert' }, error) : null,
            notice ? h('div', { className: 'dsy-banner dsy-ok', role: 'status' }, notice) : null,
            loading ? h('p', { className: 'dsy-hint' }, t('notice.loading')) : null,
            h('div', { className: 'dsy-section' },
              h('h3', null, t('section.connection')),
              h('div', { className: 'dsy-grid' },
                h(Field, { id: 'dsy-url', label: t('field.webdavUrl'), wide: true },
                  h('input', { id: 'dsy-url', type: 'text', autoComplete: 'off', spellCheck: false, placeholder: t('field.webdavUrl.placeholder'), value: form.webdavUrl, disabled, onChange: (e) => patch('webdavUrl', e.target.value) })),
                h(Field, { id: 'dsy-user', label: t('field.username') },
                  h('input', { id: 'dsy-user', type: 'text', autoComplete: 'username', spellCheck: false, value: form.username, disabled, onChange: (e) => patch('username', e.target.value) })),
                h(Field, { id: 'dsy-pass', label: t('field.password') },
                  h('input', { id: 'dsy-pass', type: 'password', autoComplete: 'current-password', placeholder: hasPassword ? t('field.password.saved') : t('field.password.placeholder'), value: form.password, disabled, onChange: (e) => patch('password', e.target.value) })),
                h(Field, { id: 'dsy-root', label: t('field.remoteRoot'), hint: t('field.remoteRoot.hint') },
                  h('input', { id: 'dsy-root', type: 'text', autoComplete: 'off', spellCheck: false, value: form.remoteRoot, disabled, onChange: (e) => patch('remoteRoot', e.target.value) })),
                h(Field, { id: 'dsy-ws', label: t('field.workspaceRoot'), wide: true, hint: t('field.workspaceRoot.hint') },
                  h('input', { id: 'dsy-ws', type: 'text', autoComplete: 'off', spellCheck: false, value: form.workspaceRoot, disabled, onChange: (e) => patch('workspaceRoot', e.target.value) })),
                h('div', { className: 'dsy-field dsy-wide' },
                  h('label', { className: 'dsy-inline', htmlFor: 'dsy-tls' },
                    h('input', { id: 'dsy-tls', type: 'checkbox', checked: form.tlsVerify, disabled, onChange: (e) => patch('tlsVerify', e.target.checked) }),
                    h('span', null, t('field.tlsVerify')))))),
            h('div', { className: 'dsy-section' },
              h('h3', null, t('section.items')),
              h('p', { className: 'dsy-hint' }, t('section.items.hint')),
              items.length ? h('div', { className: 'dsy-items' },
                groups.flatMap((g) => {
                  const list = grouped[g] || [];
                  if (!list.length) return [];
                  const nodes = [h('div', { key: `g-${g}`, className: 'dsy-group-title', style: { padding: '6px 10px 4px', margin: 0, borderTop: '1px solid var(--dsw-alias-border-l1, #eee)' } }, t('group.' + g))];
                  for (const item of list) {
                    const meta = item.exists
                      ? (item.fileCount === 1 ? t('items.single').replace('{bytes}', fmtBytes(item.bytes)) : t('items.counts').replace('{n}', String(item.fileCount)).replace('{bytes}', fmtBytes(item.bytes)))
                      : t('items.absent');
                    nodes.push(h('label', { key: item.id, className: 'dsy-item' + (item.exists ? '' : ' dsy-item-absent'), title: item.displayPath || item.name },
                      h('input', { type: 'checkbox', checked: Boolean(checked[item.id]), disabled, onChange: (e) => setChecked((prev) => ({ ...prev, [item.id]: e.target.checked })) }),
                      h('span', { className: 'dsy-item-main' },
                        h('span', { className: 'dsy-item-name' }, item.name || item.id),
                        h('span', { className: 'dsy-item-meta' }, meta))));
                  }
                  return nodes;
                })
              ) : h('p', { className: 'dsy-hint' }, t('items.absent'))),
            result ? h('div', { className: 'dsy-section' },
              h('h3', null, t('result.title')),
              h(ResultView, { result, t })) : null),
          h('div', { className: 'dsy-footbar' },
            h('button', { type: 'button', className: 'dsy-btn', disabled, onClick: () => { void save(); } }, busy === 'save' ? t('btn.saving') : t('btn.save')),
            h('span', { className: 'dsy-spacer' }),
            h('button', { type: 'button', className: 'dsy-btn dsy-warn', disabled, onClick: () => { void run('pull'); } }, busy === 'pull' ? t('btn.pulling') : t('btn.pull')),
            h('button', { type: 'button', className: 'dsy-btn dsy-primary', disabled, onClick: () => { void run('push'); } }, busy === 'push' ? t('btn.uploading') : t('btn.upload')))
        )
      );
    }

    function Overlay(props) {
      const open = usePanelOpen();
      if (!open) return null;
      return h(PanelView, { t: props.t });
    }

    return {
      inject: ['slots', 'locale'],
      apply(ctx) {
        ctx.effect(() => ctx.locale.register(NS, dictionary), 'dsh-sync: locale');
        ctx.effect(() => injectStyle(), 'dsh-sync: styles');
        ctx.slots.inject('sidebar.footer.action', () => ctx.slots.register({
          name: 'sidebar.footer.action',
          id: 'dsh-sync',
          order: 70,
          label: '同步',
          locale: NS,
        }, SidebarEntry));
        ctx.slots.inject('shell.overlay', () => ctx.slots.register({
          name: 'shell.overlay',
          id: 'dsh-sync',
          order: 920,
          locale: NS,
        }, Overlay));
      },
    };
  },
});
