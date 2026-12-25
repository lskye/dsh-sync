# dsh-sync — DSH 个人内容 WebDAV 同步插件

一个 DSH（DeepSeek Harness）本地插件：把可移植的个人内容通过任意 WebDAV 服务在多台机器之间上传 / 拉取。同步项按当前机器探测，面板里只显示本机存在的项；每次操作只处理当前勾选的项，未勾选项和排除项不会被读取、上传或覆盖。

- 仓库：<https://github.com/lskye/dsh-sync>
- 插件包：`@local/dsh-sync`（版本见 `package.json`）
- 入口：左侧栏底部「同步」按钮（`sidebar.footer.action`），面板挂载在 `shell.overlay`
- WebDAV 后端：`PUT` / `GET` 传文件，`MKCOL` 建目录，`PROPFIND` 列清单；认证为 Basic Auth（账号 + 密码 / 应用专用密码）
- 凭据：WebDAV 密码不写入 `settings.json`；由 Host 插件通过 `ctx.credentials` 保存，前端只能读到 `hasPassword`

## 安装

通过 DSH 插件管理 / CLI 从 GitHub 安装：

```powershell
dsh plugin add github:lskye/dsh-sync
```

本地开发（直接链接工作目录，无需重启 DSH）：

```powershell
plugin_manager install_bundle target="link:<插件目录>"
```

加载确认：`plugin_manager list_plugins` 里出现 `@local/dsh-sync`（enabled / active，patchId `dsh-sync`）。

## 界面使用

1. 打开左侧栏底部「同步」。
2. 「WebDAV 连接」填写：

| 字段 | 说明 | 默认 |
|---|---|---|
| WebDAV 地址 | WebDAV endpoint URL；`https://` 或 `http://` 均可，`http` 仅建议用于本机 / 可信局域网 mock | `https://dav.jianguoyun.com/dav/` |
| 账号 | Basic Auth 用户名 | 空 |
| 密码 / 应用专用密码 | 留空使用内置凭据库中已保存的密码；首次必须填写 | 空 |
| 远端根目录 | 相对 WebDAV 根的同步根目录 | `dsh-sync` |
| 工作区根目录 | 用于发现 `plugins/dsh-prompt-bot` 与 `*/plugins/kb-mcp-bundle` | 启动时本机默认 |
| 校验 TLS 证书 | 仅对 `https://` 有效，可关闭用于自签名证书 | 开启 |

3. 每项的勾选框只决定本次上传 / 拉取的集合；勾选状态保存在浏览器本地（按 item id），不写入远端。
4. 「上传」：只处理已勾选项。先读取勾选文件，做路径占位符模板化，再逐项 `MKCOL` / `PUT`，同时写入远端清单与本次 run 日志。
5. 「拉取」：只处理已勾选项。先 `PROPFIND`（有清单优先用 manifest）列出远端文件，覆盖前把本地已有文件备份到 `%TEMP%\dsh-sync-backup-<时间戳>`，再下载并回填本机真实路径；失败时用该目录中的备份回滚。

> 操作日志与状态文件位于 `~/.dsh/storages/dsh-sync/`（Windows 为 `%USERPROFILE%\.dsh\storages\dsh-sync\`）下的 `logs/`、`state.json`。日志中不写入密码、Basic Auth 头或 `.credentials.yaml` 内容。

## 同步项

默认勾选：`profile`、`home`、`trees`、`links` 中除 `tree-mnemon` 外的项。`tree-mnemon` 标记为敏感项且默认不勾；即使勾选也按普通文件处理，是否增加二次确认或加密由使用者自行决定。

| id | 本地位置 | 远端路径 | 默认勾选 | sensitive |
|---|---|---|---|---|
| `home-profile-package-json` | `{{PROFILE_DIR}}/package.json` | `home/profiles/<profile>/package.json` | 是 | 否 |
| `home-profile-cordis-yml` | `{{PROFILE_DIR}}/cordis.yml` | 同上目录 | 是 | 否 |
| `home-profile-cordis-patch-yml` | `{{PROFILE_DIR}}/cordis.patch.yml` | 同上目录 | 是 | 否（含本机路径，拉取时按本机路径回填） |
| `home-profile-pnpm-lock-yaml` | `{{PROFILE_DIR}}/pnpm-lock.yaml` | 同上目录 | 是 | 否 |
| `home-profile-pnpm-workspace-yaml` | `{{PROFILE_DIR}}/pnpm-workspace.yaml` | 同上目录 | 是 | 否 |
| `home-prompt-inject-md` | `{{DSH_HOME}}/prompt-inject.md` | `home/prompt-inject.md` | 是 | 否 |
| `home-pet-json` | `{{DSH_HOME}}/pet.json` | `home/pet.json` | 是 | 否 |
| `home-skin-center-active-json` | `{{DSH_HOME}}/skin-center-active.json` | `home/skin-center-active.json` | 是 | 否 |
| `tree-skills` | `{{DSH_HOME}}/skills/**` | `home/skills/**` | 是 | 否 |
| `tree-agent-presets` | `{{DSH_HOME}}/.agent-presets/**` | `home/.agent-presets/**` | 是 | 否 |
| `tree-redteam` | `{{DSH_HOME}}/redteam/**` | `home/redteam/**` | 是 | 否 |
| `tree-mnemon` | `{{MNEMON_HOME}}/**`（`MNEMON_DATA_DIR` 或 `%USERPROFILE%\.mnemon`） | `mnemon/**` | **否** | 是 |
| `link-dsh-prompt-bot` | `{{WORKSPACE_ROOT}}/plugins/dsh-prompt-bot/**` | `link-plugins/plugins/dsh-prompt-bot/**` | 是 | 否 |
| `link-kb-mcp-bundle` | `{{WORKSPACE_ROOT}}/<一级目录>/plugins/kb-mcp-bundle/**`（存在时） | `link-plugins/<一级目录>/plugins/kb-mcp-bundle/**` | 是 | 否 |

**路径占位符**（上传时把本机绝对路径替换，拉取时回填）：

`{{MNEMON_HOME}}`、`{{PROFILE_DIR}}`、`{{DSH_HOME}}`、`{{WORKSPACE_ROOT}}`、`{{USER_HOME}}`，以及正斜杠变体 `{{..._FWD}}`。

**排除规则**（任何层级命中即跳过，绝不进入上传包）：

- 目录 / 文件名：`node_modules`、`.git`、`__pycache__`、`.DS_Store`
- 不属于清单的内容：`sessions`、`storages`、`attachments`、`cache`、`dsh-ops`、`dsh-runtimes` 等
- 凭据文件：`.credentials.yaml` 不生成同步项、不上传、不写入日志；UI 也不会读取它

**上传产物**（远端根目录 `dsh-sync` 下）：

- 勾选文件本体（文本走占位符模板化；二进制原样）
- `meta.json`：`version`、`lastAction`、`profileName`、`fileCount`、`items`、时间戳等
- `_meta/items/<id>.json`：每项已上传文件的 `path`、`size`、`sha256`
- 本机日志 `~/.dsh/storages/dsh-sync/logs/<action>-<runId>.json`：文件清单、哈希、结果、错误（已脱敏，无密码 / 凭据）
- 本机状态 `~/.dsh/storages/dsh-sync/state.json`

## 安全与冲突处理

- 密码只存在于请求瞬时内存和 `ctx.credentials` 中；`getState` / `saveSettings` 响应不含密码；日志 / 错误消息会替换掉已提供的密码字符串。
- 拉取覆盖前备份到 `%TEMP%\dsh-sync-backup-<时间戳>`，单个文件复制失败会尝试回滚已覆盖文件。
- 冲突策略：拉取以远端为准（覆盖本地），但先备份；未勾选项不会被拉取，也不会被删除。
- WebDAV 校验 TLS 可关闭，仅用于自签 / 本地 mock；生产请保持开启。

## 自动化测试

```powershell
node --check index.js
node --check client.js
node --check lib/sync-core.js
node test/sync.test.mjs
```

测试使用进程内 mock WebDAV（`MKCOL` / `PUT` / `GET` / `PROPFIND`，Basic Auth），覆盖：勾选项-only 上传、占位符替换 / 回填、manifest / meta、排除规则、`.credentials.yaml` 不泄漏、无 manifest 的远端回退、备份与回滚、Host API 的首启状态 / 保存设置 / 凭据读取与错误脱敏。当前结果：**5 pass / 0 fail**。

> 部分受限环境下 `node --test test/sync.test.mjs` 会因 `spawn EPERM` 失败；直接 `node test/sync.test.mjs` 即可。

## 已知限制

- 未实现敏感项自动加密上传（`tree-mnemon` 仅标记 sensitive + 默认不勾）。
- 未按文件内容检测密钥（只排除 `.credentials.yaml` 与固定目录）；`cordis.patch.yml` 可能包含本机路径或用户自填的密钥。
- `link-kb-mcp-bundle` 只按工作区一级子目录查找 `plugins/kb-mcp-bundle`；位置不在任何一级子目录时该项显示提示，不生成上传项。
- 拉取流程中的本地备份目录不自动清理（保留在 `%TEMP%\dsh-sync-backup-*`）。
- 冲突提示只有结果 / 告警信息，无交互式冲突选择。
- 无独立「凭据管理 / 清除密码」入口；密码留空即沿用已保存密码。
- 界面截图见 `docs/entry.png`（左侧栏底部入口）与 `docs/panel.png`（面板与勾选列表）。
