# Cursor Chronicle

[English](#english) | [中文](#中文) · [Marketplace](https://marketplace.visualstudio.com/items?itemName=purpleroc.cursor-chronicle-sync) · [Changelog](./CHANGELOG.md)

Lossless backup & multi-machine sync for Cursor AI conversations and Skills — paired with **Chronicle Studio**, a local multi-source conversation manager, LLM knowledge distiller, and MCP memory server.

将 Cursor AI 对话与自定义 Skills 安全、无损地自动备份到 GitHub，支持多机与共享 Remote-SSH 防冲突同步、出站敏感信息脱敏，并配套本地 **Chronicle Studio**（多数据源检索、工程归并、知识内化与 MCP 长期记忆服务）。

<table>
  <tr>
    <td align="center" width="33%">
      <a href="https://raw.githubusercontent.com/purpleroc/cursor-chronicle/main/pic/cursor-chronicle-1.png"><img src="https://raw.githubusercontent.com/purpleroc/cursor-chronicle/main/pic/cursor-chronicle-1.png" width="240" alt="Conversations sidebar" /></a><br/>
      <sub>Conversations</sub>
    </td>
    <td align="center" width="33%">
      <a href="https://raw.githubusercontent.com/purpleroc/cursor-chronicle/main/pic/cursor-chronicle-2.png"><img src="https://raw.githubusercontent.com/purpleroc/cursor-chronicle/main/pic/cursor-chronicle-2.png" width="240" alt="Settings" /></a><br/>
      <sub>Settings</sub>
    </td>
    <td align="center" width="33%">
      <a href="https://raw.githubusercontent.com/purpleroc/cursor-chronicle/main/pic/cursor-chronicle-3.png"><img src="https://raw.githubusercontent.com/purpleroc/cursor-chronicle/main/pic/cursor-chronicle-3.png" width="240" alt="Skills manager" /></a><br/>
      <sub>Skills</sub>
    </td>
  </tr>
</table>

## Quick Start · 快速开始

### 1. VS Code / Cursor Extension（插件）
1. **Install** — 在 Cursor / VS Code 扩展市场搜索 `Cursor Chronicle Sync`，或通过下方命令打包 VSIX 安装。
2. **Collect Locally or Configure GitHub** — 侧边栏开箱即可纯本地收集对话（无需 GitHub）；如需多机同步，点击 **Configure GitHub** 填入 Token（Classic 需 `repo`；Fine-grained 需 `Contents: Read and Write`）、`owner/repo`、分支后保存。
3. **Sync** — 运行 `Chronicle: Collect + Sync GitHub`，或点击侧边栏仪表盘图标打开 **Chronicle Studio**。

```bash
npm install
npm run release   # contract check → typecheck → multi-machine tests → prod build → VSIX
```

### 2. Chronicle Studio & MCP（可选，本地知识控制台）
```bash
cd studio && npm install
cd ..
npm run studio:build
npm run studio:start   # Open http://127.0.0.1:4189
```

---

<a id="english"></a>

## English

### Extension Features (`v1.1.0`)

#### Conversation Collection & Deduplication
- **Tiered read-only SQLite engine** — automatically selects `node:sqlite` → `sqlite3` CLI → bundled `sql.js` WASM, safely reading multi-GB `state.vscdb` databases without OOM
- **Smart JSONL incremental scan** — checks file `mtime` before parsing to avoid re-reading large transcripts while still capturing follow-up turns
- **Accurate project attribution & Frontmatter v3** — combines `workspaceStorage` index, composer URIs, and cross-platform path decoding; records `chronicleRemoteHost` and `chronicleOrigin` (`sqlite` / `jsonl` / `import`)
- **Local-first sidebar** — browse and collect conversations locally even without configuring GitHub
- **Safe deduplication** — `Chronicle: Deduplicate Local Conversations` previews a dry-run plan and cleans redundant copies while always preserving the richest, newest copy per session
- **Import & Export** — import external `.md` conversations via the sidebar toolbar, or export single/all conversations to Markdown

#### Lossless Multi-Machine & Shared Remote-SSH Sync
- **Zero `git push --force`** — uses optimistic push-with-retry (exponential backoff + jitter) and semantic conflict resolution so concurrent pushes never overwrite another machine's history
- **Shared Remote-SSH protection** — when multiple laptops connect to the same Remote-SSH host, anti-downgrade guards prevent truncated JSONL rescans from overwriting richer SQLite transcripts; concurrent conversation edits converge deterministically (divergent bodies are backed up to `.chronicle/conflict-backups/`, and filename collisions with different IDs are both preserved)
- **Deterministic Skills sync & Policy-B backup branch** — `skills/skills-index.json` is rebuilt deterministically from the entire `skills/` directory tree across machines; if two machines edit the same Skill file differently, main branch merge aborts safely and local commits are pushed to `backup/<hostname>-<timestamp>`
- **Strict scope & single-item staging** — respects `sync.conversations` / `sync.skills` toggles and stages only target files on single-item sync
- **Per-repo PID-aware sync lock** — `<syncDir>/.chronicle/sync.lock` prevents multi-window races with instant dead-PID recovery and heartbeat renewal
- **Respects auto-sync toggle** — when `autoSync.enabled` is off, opening the IDE never performs unrequested network pushes

#### Skills Management & Remote-SSH
- **Local & remote discovery** — collects `~/.cursor/skills/`, workspace `.cursor/skills/`, and remote user skills via `detectRemoteHome()`
- **Card-based Skills manager** — search, install, and uninstall to local user, remote user, or project scope
- **Remote-SSH native I/O** — reads remote `agent-transcripts` and imports/installs remote Skills via `vscode.workspace.fs`

#### Security & Privacy
- **Zero-disk GitHub credentials** — Token is stored exclusively in VS Code encrypted `SecretStorage` and injected per Git network command via `GIT_CONFIG_COUNT` HTTP Basic Auth headers — **never written to `.git/config` or CLI arguments** (legacy token URLs are auto-cleaned)
- **Outbound secret redaction** — enabled by default (`cursorChronicle.sync.redactSecrets`) to mask GitHub PATs, OpenAI/Anthropic/AWS/Slack keys, Private Keys, Bearer tokens, and URL credentials before writing Markdown
- **Hardened Webview** — strict CSP with `crypto.randomBytes(16)` nonces and full HTML escaping

---

### Chronicle Studio & MCP Server (`studio/`)

`studio/` is a standalone local-only (`127.0.0.1:4189`) web workbench and `stdio` MCP server that **read-only consumes** your raw archives without ever modifying original files:

- **Multi-source indexing** — Cursor Chronicle Git repos, Codex (`~/.codex/sessions` including `.jsonl.zst`), AI-Archive daily/compressed archives (Codex + ChatGPT), and generic Markdown directories
- **SQLite + FTS5 search & cross-tool unification** — full-text search, 1-to-N archive splitting, cross-day timeline stitching, and rule + AI semantic project merging
- **LLM knowledge distillation & review gate** — 13 built-in provider presets, multi-profile switching, auto-tagging, project evolution summaries, and knowledge cards (`draft` → manual `approved` gate)
- **One-click Markdown Wiki export** — exports `README.md`, `projects/`, `by-month/`, and `knowledge/` to an isolated directory
- **Local MCP Memory Server (`chronicle-memory`)** — mount directly in Cursor / Codex / Claude Code for long-term cross-session recall (`get_profile`, `capture_memory`, `get_context_bundle`, `search_recent`, `list_projects`, `get_project_context`, `search_memory`, `get_conversation_detail`):

```json
{
  "mcpServers": {
    "chronicle-memory": {
      "command": "node",
      "args": ["/absolute/path/to/cursor-chronicle/studio/dist/mcp/index.js"]
    }
  }
}
```

---

### Commands

| Command | Description |
|---------|-------------|
| `Chronicle: Collect + Sync GitHub` | Collect conversations & Skills, then safely sync with GitHub |
| `Chronicle: Collect to Local Folder` | Collect to local Chronicle directory only (no GitHub required) |
| `Chronicle: Open Chronicle Studio` | Open local Studio web console (`127.0.0.1:4189`) or launch it in terminal |
| `Chronicle: Configure GitHub` | Open bilingual settings & security panel |
| `Chronicle: Install Skills from GitHub` | Open Skills management panel |
| `Chronicle: Deduplicate Local Conversations` | Preview & safely clean redundant duplicate conversation copies |
| `Chronicle: Import Conversation from MD` | Import Markdown files as conversations |
| `Chronicle: Import Skill from MD` | Import a Markdown file as a new Skill |
| `Chronicle: Export All Conversations` | Batch export all conversations to workspace |
| `Chronicle: View Sync Status` | Show active sync directory, last sync time, and tracked count |

### Configuration

| Setting | Default | Description |
|---------|---------|-------------|
| `cursorChronicle.localProjectPath` | `"~/.cursor-chronicle"` | Local Chronicle root directory (`~` expanded) |
| `cursorChronicle.github.repository` | `""` | GitHub repository (`owner/repo`) |
| `cursorChronicle.github.branch` | `"master"` | Target branch for sync |
| `cursorChronicle.github.createRepoIfMissing` | `false` | Auto-create repo if not found |
| `cursorChronicle.github.defaultVisibility` | `"private"` | Visibility for auto-created repos |
| `cursorChronicle.autoSync.enabled` | `false` | Enable periodic auto sync (and sync on IDE startup) |
| `cursorChronicle.autoSync.intervalMinutes` | `10` | Auto sync interval in minutes (`5` / `10` / `30` / `60`) |
| `cursorChronicle.sync.conversations` | `true` | Include conversations in collection & sync |
| `cursorChronicle.sync.skills` | `true` | Include Skills in collection & sync |
| `cursorChronicle.sync.redactSecrets` | `true` | Mask common API keys, PATs, private keys, and Bearer tokens before export |
| `cursorChronicle.studio.port` | `4189` | Local Chronicle Studio HTTP port (`127.0.0.1`) |
| `cursorChronicle.export.localPath` | `".cursor-chronicle/exports"` | Workspace-relative batch export path |
| `cursorChronicle.ignore.projects` | `[]` | Project directory names to skip when scanning |
| `cursorChronicle.language` | `"zh-CN"` | Settings UI language (`zh-CN` / `en`) |

### Local Directory Structure

```text
~/.cursor-chronicle/
├── <repo-name>/                 # Git-synced repository (or `local/` before GitHub is configured)
│   ├── conversations/
│   │   └── <project-name>/
│   │       └── <timestamp>-<title>-<id8>.md
│   ├── skills/
│   │   ├── <skill-dir>/SKILL.md
│   │   └── skills-index.json
│   ├── .chronicle/              # Local runtime metadata (gitignored)
│   │   ├── index.json
│   │   ├── sync-state.json
│   │   ├── sync.lock
│   │   └── conflict-backups/
│   ├── .gitignore
│   ├── .gitattributes
│   └── .git/
└── studio/                      # Chronicle Studio derived layer (read-only over raw repos)
    ├── chronicle-studio.sqlite
    └── config.json              # chmod 0600, never committed
```

### Troubleshooting

Open the Output panel (`View > Output`), select **Cursor Chronicle** from the dropdown to inspect detailed logs.

---

<a id="中文"></a>

## 中文

### 插件功能特性（`v1.1.0`）

#### 对话收集与安全去重
- **三层只读 SQLite 引擎** — 自动按 `node:sqlite` → 系统 `sqlite3` CLI → 内置 `sql.js` WASM 降级，稳定读取数 GB 级 `state.vscdb` 不 OOM
- **JSONL `mtime` 增量扫描** — 解析前先比对修改时间，既跳过未变动的大文件，又能捕获同一会话的后续追问
- **精准工程归属与 Frontmatter v3** — 融合 `workspaceStorage` 索引、Composer URI 与跨平台路径解析，记录 `chronicleRemoteHost` 与 `chronicleOrigin`（`sqlite` / `jsonl` / `import`）
- **纯本地模式开箱可用** — 未配置 GitHub 时侧边栏同样可用，支持直接本地收集并配合 Studio 检索
- **一键无损去重** — `Chronicle: Deduplicate Local Conversations` 先预览清理计划再执行，每条唯一对话始终保留最完整、最新的 1 份
- **导入与导出** — 支持从外部 `.md` 导入对话，或单条/批量导出 Markdown

#### 多机与共享 Remote-SSH 无损同步
- **彻底告别 `git push --force`** — 采用乐观并发重试（指数退避 + 随机抖动）与语义化冲突解决，绝不因冲突强推覆盖其他机器的历史
- **多机共连同一远程服务器保护** — 内置**防降级保护**，防止第二台电脑扫到远端残缺 JSONL 时覆盖第一台电脑同步的完整 SQLite 对话；同 ID 对话并发冲突按确定性规则自动收敛（实质分叉时次要版本自动备份至 `.chronicle/conflict-backups/`），异 ID 同名碰撞自动重命名双双保留
- **Skills 确定性同步与冲突安全分支** — `skills/skills-index.json` 始终由全仓 `skills/*/` 目录树确定性重建，不丢失其他机器的 Skills；若两台电脑同时改写同一 Skill 文件，主分支合并安全中止并自动将本机提交推送至 `backup/<hostname>-<timestamp>` 分支且弹窗提醒
- **精准范围控制与单条暂存** — 严格遵循 `sync.conversations` / `sync.skills` 开关，单条同步仅暂存目标文件
- **按仓库隔离的 PID 租约锁** — `<syncDir>/.chronicle/sync.lock` 支持同机死进程秒级自愈与后台心跳续租
- **尊重自动同步开关** — 关闭 `autoSync.enabled` 时，启动 IDE 不会偷偷联网推送

#### Skills 管理与 Remote-SSH
- **本地与远端自动发现** — 自动收集 `~/.cursor/skills/`、工作区 `.cursor/skills/` 与远端主机用户级 Skills（`detectRemoteHome()`）
- **卡片式管理面板** — 支持搜索、状态徽章与三目标安装/卸载（本地用户级、远端用户级、工作区项目级）
- **完整 Remote-SSH I/O** — 远端 `agent-transcripts` 扫描、Skill 导入与安装均通过 `vscode.workspace.fs` 执行

#### 安全与隐私
- **GitHub Token 零落盘** — Token 仅保存在 VS Code 加密 `SecretStorage`，同步时通过 `GIT_CONFIG_COUNT` 环境变量注入 HTTP Basic Auth 请求头，**绝不写入 `.git/config` 或命令行参数**（并自动清洗旧 `.git/config` 残留 Token URL）
- **出站敏感信息自动脱敏** — 默认开启（`cursorChronicle.sync.redactSecrets`），写入 Markdown 前自动打码常见 GitHub PAT、OpenAI/Anthropic/AWS/Slack Key、Private Key、Bearer Token 与 URL 凭据
- **强化 Webview 安全** — 严格 CSP + `crypto.randomBytes(16)` 随机 Nonce + 全量 HTML 转义

---

### Chronicle Studio 与 MCP 记忆服务（`studio/`）

`studio/` 是独立的本地 Web 控制台（`127.0.0.1:4189`）与 `stdio` MCP Server，**严格只读消费**原始对话目录，绝不修改原始文件：

- **多数据源统一索引** — 支持 Cursor Chronicle Git 仓库、Codex（`~/.codex/sessions`，含 `.jsonl.zst`）、AI-Archive 按日/压缩归档（Codex + ChatGPT）及通用 Markdown 目录
- **SQLite + FTS5 全文检索与跨端工程归并** — 支持 1-to-N 归档拆分、跨天时间线拼接、规则 + AI 语义工程归并及混合桶会话归队
- **分层 LLM 知识提炼与审核门禁** — 内置 13 家主流模型预设、多凭证热切换、AI 打标与标题生成、批量工程演进总结、知识卡片审核门禁（`draft` → 人工 `approved`）
- **本地 Markdown 知识库一键导出** — 输出 `README.md`、`projects/`、`by-month/`、`knowledge/` 目录结构（禁止导出覆盖原始数据源目录）
- **本地 MCP Server（`chronicle-memory`）** — 可直接挂载到 Cursor / Codex / Claude Code，提供跨会话长期记忆召回（`get_profile`、`capture_memory`、`get_context_bundle`、`search_recent`、`list_projects`、`get_project_context`、`search_memory`、`get_conversation_detail`）：

```json
{
  "mcpServers": {
    "chronicle-memory": {
      "command": "node",
      "args": ["/你的绝对路径/cursor-chronicle/studio/dist/mcp/index.js"]
    }
  }
}
```

---

### 常用命令

| 命令 | 说明 |
|------|------|
| `Chronicle: Collect + Sync GitHub` | 收集对话与 Skills，并无损安全同步到 GitHub |
| `Chronicle: Collect to Local Folder` | 仅收集到本地 Chronicle 目录（无需配置 GitHub） |
| `Chronicle: Open Chronicle Studio` | 打开本地 Studio 控制台（`127.0.0.1:4189`）或在终端一键启动 |
| `Chronicle: Configure GitHub` | 打开中英双语设置与安全面板 |
| `Chronicle: Install Skills from GitHub` | 打开 Skills 卡片式管理面板 |
| `Chronicle: Deduplicate Local Conversations` | 预览并安全清理本地重复对话副本 |
| `Chronicle: Import Conversation from MD` | 从 Markdown 文件导入对话 |
| `Chronicle: Import Skill from MD` | 从 Markdown 文件导入 Skill |
| `Chronicle: Export All Conversations` | 批量导出所有对话到当前工作区 |
| `Chronicle: View Sync Status` | 查看当前同步目录、上次同步时间与已追踪对话数 |

### 配置项

| 配置 | 默认值 | 说明 |
|------|--------|------|
| `cursorChronicle.localProjectPath` | `"~/.cursor-chronicle"` | Chronicle 本地根目录（支持 `~` 展开） |
| `cursorChronicle.github.repository` | `""` | GitHub 目标仓库（`owner/repo`） |
| `cursorChronicle.github.branch` | `"master"` | 同步目标分支 |
| `cursorChronicle.github.createRepoIfMissing` | `false` | 仓库不存在时自动创建 |
| `cursorChronicle.github.defaultVisibility` | `"private"` | 自动创建仓库的可见性 |
| `cursorChronicle.autoSync.enabled` | `false` | 启用定时自动同步（开启时启动 IDE 也会自动同步） |
| `cursorChronicle.autoSync.intervalMinutes` | `10` | 自动同步间隔（分钟：`5` / `10` / `30` / `60`） |
| `cursorChronicle.sync.conversations` | `true` | 收集并同步对话记录 |
| `cursorChronicle.sync.skills` | `true` | 收集并同步 Skills |
| `cursorChronicle.sync.redactSecrets` | `true` | 写入 Markdown 前自动脱敏常见密钥与 Token |
| `cursorChronicle.studio.port` | `4189` | 本地 Chronicle Studio HTTP 端口（`127.0.0.1`） |
| `cursorChronicle.export.localPath` | `".cursor-chronicle/exports"` | 批量导出路径（工作区相对） |
| `cursorChronicle.ignore.projects` | `[]` | 扫描时跳过的项目目录名列表 |
| `cursorChronicle.language` | `"zh-CN"` | 设置页语言（`zh-CN` / `en`） |

### 本地目录结构

```text
~/.cursor-chronicle/
├── <仓库名>/                    # Git 同步仓库（未配 GitHub 时默认使用 `local/`）
│   ├── conversations/
│   │   └── <项目名>/
│   │       └── <时间戳>-<标题>-<id前8位>.md
│   ├── skills/
│   │   ├── <skill目录>/SKILL.md
│   │   └── skills-index.json
│   ├── .chronicle/              # 本地运行时元数据（自动加入 .gitignore）
│   │   ├── index.json
│   │   ├── sync-state.json
│   │   ├── sync.lock
│   │   └── conflict-backups/
│   ├── .gitignore
│   ├── .gitattributes
│   └── .git/
└── studio/                      # Chronicle Studio 派生索引层（对原始目录严格只读）
    ├── chronicle-studio.sqlite
    └── config.json              # 权限 0600，绝不提交到 Git
```

### 排查问题

打开输出面板（`View → Output`），在下拉列表中选择 **Cursor Chronicle**，可查看详细运行日志。

---

### Development

```bash
# Extension (repo root)
npm install                # Install extension dependencies
npm run typecheck:all      # Verify shared contract + Extension + Studio TS types
npm test                   # Run multi-machine & Remote-SSH conflict/security tests
npm run build              # Dev build (esbuild + sql-wasm.wasm)
npm run release            # Full check + test + prod build + VSIX package

# Chronicle Studio (studio/)
npm run studio:dev         # Start API (127.0.0.1:4189) + Vite web UI (127.0.0.1:5173)
npm run studio:build       # Build Studio backend + MCP Server + frontend bundle
npm run studio:start       # Production single-port server (http://127.0.0.1:4189)
npm --prefix studio run mcp # Start stdio MCP Server
```

### License

MIT
