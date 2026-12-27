import { randomBytes } from "node:crypto";
import * as vscode from "vscode";
import { validateGitHubToken } from "../services/github-validator";
import { logDebug, logError, logWarn } from "../utils/logger";
import { SETTINGS_I18N, tr, type Lang } from "./settings-i18n";

export interface SettingsPayload {
  localProjectPath: string;
  repository: string;
  branch: string;
  createRepoIfMissing: boolean;
  visibility: "private" | "public";
  autoSync: boolean;
  intervalMinutes: number;
  syncConversations: boolean;
  syncSkills: boolean;
  redactSecrets: boolean;
}

function escapeHtml(text: string): string {
  return text
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#039;");
}

function getNonce(): string {
  return randomBytes(16).toString("hex");
}

export class SettingsPanel {
  private panel: vscode.WebviewPanel | undefined;

  constructor(
    private readonly onSave: (payload: SettingsPayload, token?: string) => Promise<void>,
    private readonly onLanguageChange?: (lang: Lang) => void
  ) {}

  show(initial: SettingsPayload, tokenMask: string, lang: Lang = "zh-CN"): void {
    if (this.panel) {
      this.panel.reveal(vscode.ViewColumn.One);
      this.panel.webview.postMessage({ type: "setData", data: initial, tokenMask, lang });
      return;
    }

    this.panel = vscode.window.createWebviewPanel(
      "cursorChronicleSettings",
      "Cursor Chronicle — Settings",
      vscode.ViewColumn.One,
      { enableScripts: true }
    );

    this.panel.onDidDispose(() => {
      this.panel = undefined;
    });

    this.panel.webview.onDidReceiveMessage(async (message) => {
      try {
        if (message.type === "uiLog") {
          logDebug(`SettingsPanel.webview: ${String(message.msg ?? "")}`);
          return;
        }
        if (message.type === "uiError") {
          logError(`SettingsPanel.webview: ${String(message.msg ?? "unknown error")}`);
          return;
        }
        if (message.type === "langChange") {
          const newLang: Lang = message.lang === "en" ? "en" : "zh-CN";
          await vscode.workspace
            .getConfiguration("cursorChronicle")
            .update("language", newLang, vscode.ConfigurationTarget.Global);
          this.onLanguageChange?.(newLang);
          return;
        }
        if (message.type === "save") {
          const rawToken = message.token as string | undefined;
          const isPlaceholder = rawToken === "__MASKED__";
          await this.onSave(
            message.payload as SettingsPayload,
            isPlaceholder ? undefined : rawToken
          );
          this.panel?.webview.postMessage({ type: "saved" });
          return;
        }
        if (message.type !== "testToken") return;

        const rawToken = String(message.token ?? "");
        const msgLang: Lang = message.lang === "en" ? "en" : "zh-CN";
        if (!rawToken || rawToken === "__MASKED__") {
          logWarn("SettingsPanel.testToken: missing new token");
          this.panel?.webview.postMessage({
            type: "testResult",
            ok: false,
            msg: tr(msgLang, "tokenMissing"),
          });
          return;
        }

        const payload = (message.payload as Partial<SettingsPayload> | undefined) ?? {};
        const result = await validateGitHubToken({
          token: rawToken,
          repository: String(payload.repository ?? "").trim(),
          createRepoIfMissing: Boolean(payload.createRepoIfMissing),
          visibility: payload.visibility === "public" ? "public" : "private",
        });
        this.panel?.webview.postMessage({ type: "testResult", ...result });
      } catch (e) {
        logError("SettingsPanel.testToken: failed", e);
        this.panel?.webview.postMessage({
          type: "testResult",
          ok: false,
          msg: `验证失败: ${e instanceof Error ? e.message : e}`,
        });
      }
    });

    this.panel.webview.html = this.render(initial, tokenMask, lang);
  }

  private render(initial: SettingsPayload, tokenMask: string, lang: Lang): string {
    const nonce = getNonce();
    const csp = `default-src 'none'; script-src 'nonce-${nonce}'; style-src 'nonce-${nonce}';`;
    const localPathValue = escapeHtml(initial.localProjectPath);
    const repoValue = escapeHtml(initial.repository);
    const branchValue = escapeHtml(initial.branch || "master");
    const tokenPlaceholder = tokenMask
      ? escapeHtml(tokenMask) + " (clear to change)"
      : "ghp_xxxxxxxxxxxxxxxxxxxx";
    const I18N_JSON = JSON.stringify(SETTINGS_I18N).replace(/</g, "\\u003c");

    return `<!doctype html>
<html>
<head>
  <meta http-equiv="Content-Security-Policy" content="${csp}" />
  <style nonce="${nonce}">
    :root {
      --bg: var(--vscode-editor-background, #1e1e1e);
      --fg: var(--vscode-editor-foreground, #d4d4d4);
      --fg-dim: var(--vscode-descriptionForeground, #888);
      --input-bg: var(--vscode-input-background, #3c3c3c);
      --input-border: var(--vscode-input-border, #555);
      --input-fg: var(--vscode-input-foreground, #ccc);
      --focus-border: var(--vscode-focusBorder, #0078d4);
      --btn-bg: var(--vscode-button-background, #0e639c);
      --btn-fg: var(--vscode-button-foreground, #fff);
      --btn-hover: var(--vscode-button-hoverBackground, #1177bb);
      --btn-sec-bg: var(--vscode-button-secondaryBackground, #3a3d41);
      --btn-sec-fg: var(--vscode-button-secondaryForeground, #ccc);
      --btn-sec-hover: var(--vscode-button-secondaryHoverBackground, #45494e);
      --card-bg: var(--vscode-editorWidget-background, #252526);
      --card-border: var(--vscode-editorWidget-border, #454545);
      --divider: var(--vscode-panel-border, #3e3e3e);
      --ok: #4ec9b0; --err: #f48771; --warn: #cca700;
    }
    * { box-sizing: border-box; margin: 0; padding: 0; }
    body {
      font-family: var(--vscode-font-family, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif);
      font-size: 13px; color: var(--fg); background: var(--bg);
      display: flex; justify-content: center;
    }
    .page { width: 100%; max-width: 600px; padding: 32px 24px 48px; }
    .header { display: flex; align-items: center; justify-content: space-between; margin-bottom: 24px; }
    .header-left { display: flex; align-items: center; gap: 12px; }
    .header-icon {
      width: 36px; height: 36px; border-radius: 8px;
      background: linear-gradient(135deg, #0078d4, #68217a);
      display: flex; align-items: center; justify-content: center;
      font-size: 16px; color: #fff; font-weight: 700; flex-shrink: 0;
    }
    .header h1 { font-size: 18px; font-weight: 600; }
    .header p { font-size: 12px; color: var(--fg-dim); margin-top: 2px; }
    .lang-switch {
      display: flex; border: 1px solid var(--card-border); border-radius: 6px;
      overflow: hidden; flex-shrink: 0;
    }
    .lang-btn {
      padding: 4px 10px; border: none; background: transparent; color: var(--fg-dim);
      font-size: 11px; cursor: pointer; font-weight: 500;
    }
    .lang-btn.active { background: var(--btn-bg); color: var(--btn-fg); }
    .card {
      background: var(--card-bg); border: 1px solid var(--card-border);
      border-radius: 8px; padding: 20px; margin-bottom: 16px;
    }
    .card-title {
      font-size: 13px; font-weight: 600; margin-bottom: 16px;
      display: flex; align-items: center; gap: 8px;
    }
    .step {
      width: 20px; height: 20px; border-radius: 50%;
      background: var(--btn-bg); color: var(--btn-fg);
      font-size: 11px; font-weight: 600;
      display: inline-flex; align-items: center; justify-content: center;
    }
    .badge { font-size: 11px; padding: 2px 8px; border-radius: 10px; margin-left: auto; font-weight: 500; }
    .badge.ok { background: rgba(78,201,176,0.15); color: var(--ok); }
    .badge.none { background: rgba(204,167,0,0.15); color: var(--warn); }
    .field { margin-bottom: 14px; }
    .field:last-child { margin-bottom: 0; }
    .field-label { display: block; font-size: 12px; font-weight: 500; margin-bottom: 5px; }
    .field-hint { font-size: 11px; color: var(--fg-dim); margin-top: 4px; line-height: 1.5; }
    .input-row { display: flex; gap: 8px; }
    .input-row input { flex: 1; }
    input[type="text"], input[type="password"], select {
      width: 100%; height: 32px; padding: 0 10px;
      background: var(--input-bg); color: var(--input-fg);
      border: 1px solid var(--input-border); border-radius: 4px;
      font-size: 13px; font-family: inherit; outline: none;
    }
    input:focus, select:focus { border-color: var(--focus-border); }
    .grid-2 { display: grid; grid-template-columns: 1fr 1fr; gap: 12px; }
    .toggle-row {
      display: flex; align-items: center; justify-content: space-between;
      padding: 8px 0; border-bottom: 1px solid var(--divider);
    }
    .toggle-row:last-child { border-bottom: none; padding-bottom: 0; }
    .toggle-info { flex: 1; padding-right: 12px; }
    .toggle-name { font-size: 13px; }
    .toggle-desc { font-size: 11px; color: var(--fg-dim); margin-top: 2px; }
    .switch { position: relative; width: 36px; height: 20px; flex-shrink: 0; }
    .switch input { opacity: 0; width: 0; height: 0; }
    .slider {
      position: absolute; inset: 0; border-radius: 10px;
      background: var(--input-border); cursor: pointer; transition: background 0.2s;
    }
    .slider::before {
      content: ""; position: absolute; width: 14px; height: 14px;
      left: 3px; top: 3px; border-radius: 50%; background: #fff; transition: transform 0.2s;
    }
    .switch input:checked + .slider { background: var(--btn-bg); }
    .switch input:checked + .slider::before { transform: translateX(16px); }
    .pills { display: flex; gap: 6px; margin-top: 6px; }
    .pill {
      padding: 5px 14px; border-radius: 14px; border: 1px solid var(--input-border);
      background: transparent; color: var(--fg); font-size: 12px; cursor: pointer;
    }
    .pill.active { background: var(--btn-bg); color: var(--btn-fg); border-color: var(--btn-bg); }
    .scope-cards { display: grid; grid-template-columns: 1fr 1fr; gap: 10px; margin-top: 6px; }
    .scope-card {
      border: 1px solid var(--input-border); border-radius: 6px; padding: 10px 12px;
      cursor: pointer; display: flex; align-items: center; gap: 8px; user-select: none;
    }
    .scope-card.on { border-color: var(--focus-border); background: rgba(0,120,212,0.1); }
    .scope-card input { width: auto; height: auto; }
    .btn {
      height: 32px; padding: 0 16px; border: none; border-radius: 4px;
      font-size: 13px; font-weight: 500; cursor: pointer; font-family: inherit;
    }
    .btn-primary { background: var(--btn-bg); color: var(--btn-fg); }
    .btn-primary:hover { background: var(--btn-hover); }
    .btn-sec { background: var(--btn-sec-bg); color: var(--btn-sec-fg); }
    .btn-sec:hover { background: var(--btn-sec-hover); }
    .footer { display: flex; align-items: center; justify-content: flex-end; gap: 12px; margin-top: 20px; }
    .toast { font-size: 12px; padding: 8px 12px; border-radius: 4px; margin-top: 10px; display: none; white-space: pre-line; }
    .toast.success { display: block; background: rgba(78,201,176,0.12); color: var(--ok); border: 1px solid rgba(78,201,176,0.3); }
    .toast.error { display: block; background: rgba(244,135,113,0.12); color: var(--err); border: 1px solid rgba(244,135,113,0.3); }
    .toast.info { display: block; background: rgba(0,120,212,0.12); color: #6cb6ff; border: 1px solid rgba(0,120,212,0.3); }
    .hidden { display: none; }
    .combo-wrap { position: relative; }
    .combo-row { display: flex; }
    .combo-row input { border-top-right-radius: 0; border-bottom-right-radius: 0; }
    .combo-toggle {
      width: 32px; height: 32px; border: 1px solid var(--input-border); border-left: none;
      border-radius: 0 4px 4px 0; background: var(--btn-sec-bg); color: var(--fg);
      cursor: pointer; font-size: 10px; flex-shrink: 0;
    }
    .combo-menu {
      position: absolute; top: 100%; left: 0; right: 0; z-index: 100;
      margin-top: 2px; max-height: 180px; overflow-y: auto;
      background: var(--card-bg); border: 1px solid var(--focus-border);
      border-radius: 4px; box-shadow: 0 4px 12px rgba(0,0,0,0.4);
    }
    .combo-item { padding: 6px 10px; font-size: 13px; cursor: pointer; }
    .combo-item:hover, .combo-item.selected { background: var(--btn-bg); color: var(--btn-fg); }
    .combo-empty { padding: 8px 10px; font-size: 12px; color: var(--fg-dim); }
  </style>
</head>
<body>
  <div class="page">
    <div class="header">
      <div class="header-left">
        <div class="header-icon">CC</div>
        <div>
          <h1 data-i18n="headerTitle">${escapeHtml(tr(lang, "headerTitle"))}</h1>
          <p data-i18n="headerDesc">${escapeHtml(tr(lang, "headerDesc"))}</p>
        </div>
      </div>
      <div class="lang-switch">
        <button class="lang-btn${lang === "zh-CN" ? " active" : ""}" id="langZh">中文</button>
        <button class="lang-btn${lang === "en" ? " active" : ""}" id="langEn">EN</button>
      </div>
    </div>

    <div class="card">
      <div class="card-title"><span class="step">1</span> <span data-i18n="localStorageStep">${escapeHtml(tr(lang, "localStorageStep"))}</span></div>
      <div class="field">
        <label class="field-label" data-i18n="localPathLabel">${escapeHtml(tr(lang, "localPathLabel"))}</label>
        <input id="localPath" type="text" value="${localPathValue}" placeholder="~/.cursor-chronicle" />
        <div class="field-hint" data-i18n-html="localPathHint">${tr(lang, "localPathHint")}</div>
      </div>
    </div>

    <div class="card">
      <div class="card-title">
        <span class="step">2</span> <span data-i18n="githubStep">${escapeHtml(tr(lang, "githubStep"))}</span>
        <span class="badge ${tokenMask ? "ok" : "none"}" id="connBadge">${escapeHtml(tokenMask ? tr(lang, "connected") : tr(lang, "notConnected"))}</span>
      </div>
      <div class="field">
        <label class="field-label" data-i18n="tokenLabel">${escapeHtml(tr(lang, "tokenLabel"))}</label>
        <div class="input-row">
          <input id="token" type="password" value="${tokenMask ? "__MASKED__" : ""}" placeholder="${tokenPlaceholder}" />
          <button class="btn btn-sec" id="testBtn" data-i18n="testBtn">${escapeHtml(tr(lang, "testBtn"))}</button>
        </div>
        <div class="field-hint" data-i18n-html="tokenHint">${tr(lang, "tokenHint")}</div>
        <div class="toast" id="testResult"></div>
      </div>
      <div class="grid-2">
        <div class="field">
          <label class="field-label" data-i18n="repoLabel">${escapeHtml(tr(lang, "repoLabel"))}</label>
          <input id="repo" type="text" value="${repoValue}" placeholder="username/cursor-chronicle" />
        </div>
        <div class="field">
          <label class="field-label" data-i18n="branchLabel">${escapeHtml(tr(lang, "branchLabel"))}</label>
          <div class="combo-wrap" id="branchCombo">
            <div class="combo-row">
              <input id="branch" type="text" value="${branchValue}" placeholder="master" autocomplete="off" />
              <button type="button" class="combo-toggle" id="branchToggle" title="选择分支">▼</button>
            </div>
            <div class="combo-menu hidden" id="branchMenu"></div>
          </div>
          <div class="field-hint" data-i18n="branchHint">${escapeHtml(tr(lang, "branchHint"))}</div>
        </div>
      </div>
      <div class="grid-2">
        <div class="field">
          <label class="field-label" data-i18n="visibilityLabel">${escapeHtml(tr(lang, "visibilityLabel"))}</label>
          <select id="visibility">
            <option value="private" ${initial.visibility === "private" ? "selected" : ""}>Private</option>
            <option value="public" ${initial.visibility === "public" ? "selected" : ""}>Public</option>
          </select>
        </div>
        <div class="field" style="display:flex;align-items:flex-end;padding-bottom:6px;">
          <label style="display:flex;align-items:center;gap:8px;cursor:pointer;">
            <input id="createRepo" type="checkbox" ${initial.createRepoIfMissing ? "checked" : ""} />
            <span data-i18n="createRepoLabel">${escapeHtml(tr(lang, "createRepoLabel"))}</span>
          </label>
        </div>
      </div>
    </div>

    <div class="card">
      <div class="card-title"><span class="step">3</span> <span data-i18n="syncStep">${escapeHtml(tr(lang, "syncStep"))}</span></div>
      <div class="toggle-row">
        <div class="toggle-info">
          <div class="toggle-name" data-i18n="autoSyncLabel">${escapeHtml(tr(lang, "autoSyncLabel"))}</div>
          <div class="toggle-desc" data-i18n="autoSyncDesc">${escapeHtml(tr(lang, "autoSyncDesc"))}</div>
        </div>
        <label class="switch">
          <input id="autoSync" type="checkbox" ${initial.autoSync ? "checked" : ""} />
          <span class="slider"></span>
        </label>
      </div>
      <div class="field ${initial.autoSync ? "" : "hidden"}" id="intervalSection" style="padding-top:10px;">
        <label class="field-label" data-i18n="intervalLabel">${escapeHtml(tr(lang, "intervalLabel"))}</label>
        <div class="pills">
          <button class="pill${initial.intervalMinutes === 5 ? " active" : ""}" data-val="5" data-i18n="min5">${escapeHtml(tr(lang, "min5"))}</button>
          <button class="pill${initial.intervalMinutes === 10 ? " active" : ""}" data-val="10" data-i18n="min10">${escapeHtml(tr(lang, "min10"))}</button>
          <button class="pill${initial.intervalMinutes === 30 ? " active" : ""}" data-val="30" data-i18n="min30">${escapeHtml(tr(lang, "min30"))}</button>
          <button class="pill${initial.intervalMinutes === 60 ? " active" : ""}" data-val="60" data-i18n="min60">${escapeHtml(tr(lang, "min60"))}</button>
        </div>
      </div>
      <div class="toggle-row">
        <div class="toggle-info">
          <div class="toggle-name" data-i18n="redactLabel">${escapeHtml(tr(lang, "redactLabel"))}</div>
          <div class="toggle-desc" data-i18n="redactDesc">${escapeHtml(tr(lang, "redactDesc"))}</div>
        </div>
        <label class="switch">
          <input id="redactSecrets" type="checkbox" ${initial.redactSecrets ? "checked" : ""} />
          <span class="slider"></span>
        </label>
      </div>
      <div class="field" style="padding-top:12px;">
        <label class="field-label" data-i18n="scopeLabel">${escapeHtml(tr(lang, "scopeLabel"))}</label>
        <div class="scope-cards">
          <label class="scope-card${initial.syncConversations ? " on" : ""}" id="scopeConv">
            <input id="syncConv" type="checkbox" ${initial.syncConversations ? "checked" : ""} />
            <div>
              <div data-i18n="scopeConvLabel">${escapeHtml(tr(lang, "scopeConvLabel"))}</div>
              <div style="font-size:11px;color:var(--fg-dim);" data-i18n="scopeConvDesc">${escapeHtml(tr(lang, "scopeConvDesc"))}</div>
            </div>
          </label>
          <label class="scope-card${initial.syncSkills ? " on" : ""}" id="scopeSkill">
            <input id="syncSkills" type="checkbox" ${initial.syncSkills ? "checked" : ""} />
            <div>
              <div data-i18n="scopeSkillLabel">${escapeHtml(tr(lang, "scopeSkillLabel"))}</div>
              <div style="font-size:11px;color:var(--fg-dim);" data-i18n="scopeSkillDesc">${escapeHtml(tr(lang, "scopeSkillDesc"))}</div>
            </div>
          </label>
        </div>
      </div>
    </div>

    <div class="toast" id="saveResult"></div>
    <div class="footer">
      <button class="btn btn-primary" id="saveBtn" data-i18n="saveBtn">${escapeHtml(tr(lang, "saveBtn"))}</button>
    </div>
  </div>

  <script nonce="${nonce}">
    const vscode = acquireVsCodeApi();
    const I18N = ${I18N_JSON};
    let currentLang = ${JSON.stringify(lang)};
    let selectedInterval = ${initial.intervalMinutes};
    let hasExistingToken = ${tokenMask ? "true" : "false"};
    let branchOptions = [];

    const $ = (id) => document.getElementById(id);
    const on = (id, ev, fn) => { const el = $(id); if (el) el.addEventListener(ev, fn); };

    function applyLang(l) {
      currentLang = l;
      const dict = I18N[l] || I18N.en;
      document.querySelectorAll('[data-i18n]').forEach((el) => {
        const k = el.getAttribute('data-i18n');
        if (dict[k]) el.textContent = dict[k];
      });
      document.querySelectorAll('[data-i18n-html]').forEach((el) => {
        const k = el.getAttribute('data-i18n-html');
        if (dict[k]) el.innerHTML = dict[k];
      });
      $('connBadge').textContent = hasExistingToken ? dict.connected : dict.notConnected;
      $('langZh').classList.toggle('active', l === 'zh-CN');
      $('langEn').classList.toggle('active', l === 'en');
    }

    on('langZh', 'click', () => { applyLang('zh-CN'); vscode.postMessage({ type: 'langChange', lang: 'zh-CN' }); });
    on('langEn', 'click', () => { applyLang('en'); vscode.postMessage({ type: 'langChange', lang: 'en' }); });

    function renderBranchMenu(filter) {
      const menu = $('branchMenu');
      const cur = $('branch').value.trim();
      const q = (filter || '').toLowerCase();
      const items = branchOptions.filter((b) => !q || b.toLowerCase().includes(q));
      menu.innerHTML = '';
      if (items.length === 0) {
        const empty = document.createElement('div');
        empty.className = 'combo-empty';
        empty.textContent = branchOptions.length === 0 ? '请先点击上方「验证」加载远程分支' : '无匹配分支（可直接输入新建）';
        menu.appendChild(empty);
      } else {
        items.forEach((b) => {
          const item = document.createElement('div');
          item.className = 'combo-item' + (b === cur ? ' selected' : '');
          item.textContent = b;
          item.addEventListener('mousedown', (e) => {
            e.preventDefault();
            $('branch').value = b;
            menu.classList.add('hidden');
          });
          menu.appendChild(item);
        });
      }
      menu.classList.remove('hidden');
    }

    on('branchToggle', 'click', () => {
      const menu = $('branchMenu');
      if (menu.classList.contains('hidden')) renderBranchMenu('');
      else menu.classList.add('hidden');
    });
    on('branch', 'focus', () => { if (branchOptions.length > 0) renderBranchMenu(''); });
    on('branch', 'input', () => { if (branchOptions.length > 0) renderBranchMenu($('branch').value); });
    document.addEventListener('click', (e) => {
      const combo = $('branchCombo');
      if (combo && !combo.contains(e.target)) $('branchMenu').classList.add('hidden');
    });

    on('token', 'focus', () => {
      if ($('token').value === '__MASKED__') $('token').value = '';
    });
    on('token', 'blur', () => {
      if (!$('token').value && hasExistingToken) $('token').value = '__MASKED__';
    });

    on('testBtn', 'click', () => {
      const token = $('token').value;
      $('testResult').className = 'toast info';
      $('testResult').textContent = I18N[currentLang]?.testing || 'Verifying...';
      $('testResult').style.display = 'block';
      vscode.postMessage({
        type: 'testToken',
        token,
        lang: currentLang,
        payload: {
          createRepoIfMissing: $('createRepo').checked,
          repository: $('repo').value,
          visibility: $('visibility').value,
        },
      });
    });

    on('autoSync', 'change', () => {
      $('intervalSection').classList.toggle('hidden', !$('autoSync').checked);
    });
    document.querySelectorAll('.pill').forEach((pill) => {
      pill.addEventListener('click', () => {
        document.querySelectorAll('.pill').forEach((p) => p.classList.remove('active'));
        pill.classList.add('active');
        selectedInterval = Number(pill.dataset.val);
      });
    });
    on('syncConv', 'change', () => $('scopeConv').classList.toggle('on', $('syncConv').checked));
    on('syncSkills', 'change', () => $('scopeSkill').classList.toggle('on', $('syncSkills').checked));

    on('saveBtn', 'click', () => {
      const tokenVal = $('token').value;
      vscode.postMessage({
        type: 'save',
        token: tokenVal || (hasExistingToken ? '__MASKED__' : undefined),
        payload: {
          localProjectPath: $('localPath').value,
          repository: $('repo').value,
          branch: $('branch').value.trim() || 'master',
          createRepoIfMissing: $('createRepo').checked,
          visibility: $('visibility').value,
          autoSync: $('autoSync').checked,
          intervalMinutes: selectedInterval,
          syncConversations: $('syncConv').checked,
          syncSkills: $('syncSkills').checked,
          redactSecrets: $('redactSecrets').checked,
        },
      });
    });

    window.addEventListener('message', (event) => {
      const msg = event.data;
      if (msg.type === 'testResult') {
        const text = msg.warning ? (msg.msg + '\\n' + msg.warning) : msg.msg;
        $('testResult').className = msg.ok ? (msg.warning ? 'toast info' : 'toast success') : 'toast error';
        $('testResult').textContent = text;
        if (msg.ok) {
          hasExistingToken = true;
          $('connBadge').className = 'badge ok';
          $('connBadge').textContent = I18N[currentLang]?.connected || 'Connected';
        }
        if (msg.branches && msg.branches.length > 0) {
          branchOptions = msg.branches;
          const input = $('branch');
          if (!input.value.trim() || !msg.branches.includes(input.value)) {
            input.value = msg.branches[0];
          }
        }
      } else if (msg.type === 'saved') {
        $('saveResult').className = 'toast success';
        $('saveResult').textContent = I18N[currentLang]?.savedMsg || 'Settings saved!';
        setTimeout(() => { $('saveResult').style.display = 'none'; }, 3000);
      } else if (msg.type === 'setData') {
        $('localPath').value = msg.data.localProjectPath || '~/.cursor-chronicle';
        $('repo').value = msg.data.repository || '';
        $('branch').value = msg.data.branch || 'master';
        $('createRepo').checked = msg.data.createRepoIfMissing;
        $('visibility').value = msg.data.visibility;
        $('autoSync').checked = msg.data.autoSync;
        $('intervalSection').classList.toggle('hidden', !msg.data.autoSync);
        selectedInterval = msg.data.intervalMinutes;
        document.querySelectorAll('.pill').forEach((p) => {
          p.classList.toggle('active', Number(p.dataset.val) === selectedInterval);
        });
        $('syncConv').checked = msg.data.syncConversations;
        $('syncSkills').checked = msg.data.syncSkills;
        $('redactSecrets').checked = msg.data.redactSecrets;
        $('scopeConv').classList.toggle('on', msg.data.syncConversations);
        $('scopeSkill').classList.toggle('on', msg.data.syncSkills);
        if (msg.tokenMask) {
          hasExistingToken = true;
          $('connBadge').className = 'badge ok';
          $('connBadge').textContent = I18N[currentLang]?.connected || 'Connected';
        }
        if (msg.lang) applyLang(msg.lang);
      }
    });
  </script>
</body>
</html>`;
  }
}
