import * as vscode from "vscode";
import { registerAllCommands } from "./commands/register-commands";
import { CollectService } from "./services/collect-service";
import { ComposerDbReader } from "./services/composer-db-reader";
import { LocalStore } from "./services/local-store";
import { MarkdownGenerator } from "./services/markdown-generator";
import { SkillsCollector } from "./services/skills-collector";
import {
  SyncOrchestrator,
  TOKEN_KEY,
  applySyncSubdir,
  readSettings,
  saveSettings,
  type StatusBarState,
} from "./services/sync-orchestrator";
import { SyncStateService } from "./services/sync-state";
import { TranscriptParser } from "./services/transcript-parser";
import { TranscriptScanner } from "./services/transcript-scanner";
import { ConversationsTreeProvider } from "./views/conversations-tree";
import { SettingsPanel } from "./views/settings-panel";
import { SkillsTreeProvider } from "./views/skills-tree";
import { initLogger, logInfo, logWarn } from "./utils/logger";

let statusBar: vscode.StatusBarItem;
let autoSyncTimer: NodeJS.Timeout | undefined;

function getLocalProjectPath(): string {
  return vscode.workspace
    .getConfiguration("cursorChronicle")
    .get<string>("localProjectPath", "~/.cursor-chronicle");
}

function updateStatusBar(state: StatusBarState): void {
  const map: Record<StatusBarState, { text: string; tooltip: string }> = {
    idle: { text: "$(sync) Chronicle", tooltip: "Click to view sync status" },
    syncing: { text: "$(sync~spin) Syncing…", tooltip: "Collect + sync in progress" },
    synced: { text: "$(check) Synced", tooltip: "Last sync completed safely" },
    conflict: {
      text: "$(warning) Sync conflict",
      tooltip: "Multi-machine skill conflict backed up safely to backup/* branch",
    },
    error: { text: "$(error) Sync failed", tooltip: "Last sync failed" },
  };
  statusBar.text = map[state].text;
  statusBar.tooltip = map[state].tooltip;
}

async function refreshConfiguredContext(context: vscode.ExtensionContext): Promise<void> {
  const token = await context.secrets.get(TOKEN_KEY);
  const repo = vscode.workspace
    .getConfiguration("cursorChronicle")
    .get<string>("github.repository", "");
  await vscode.commands.executeCommand(
    "setContext",
    "cursorChronicle.configured",
    Boolean(token && repo)
  );
}

function restartAutoSync(runSync: () => Promise<void>): void {
  if (autoSyncTimer) {
    clearInterval(autoSyncTimer);
    autoSyncTimer = undefined;
  }
  const c = vscode.workspace.getConfiguration("cursorChronicle");
  if (!c.get<boolean>("autoSync.enabled", false)) return;
  const ms = c.get<number>("autoSync.intervalMinutes", 10) * 60_000;
  autoSyncTimer = setInterval(() => void runSync(), ms);
}

async function maybeOfferOrphanLocalMigration(localStore: LocalStore): Promise<void> {
  const orphanCount = await localStore.countOrphanLocalConversations();
  if (orphanCount <= 0) return;

  const choice = await vscode.window.showInformationMessage(
    `检测到旧的纯本地目录 (local/) 中有 ${orphanCount} 条对话，是否无损合并到当前 Git 同步目录 (${localStore.getSyncSubdir()}/)？`,
    "无损合并",
    "暂不处理"
  );
  if (choice === "无损合并") {
    const res = await localStore.migrateOrphanLocalConversations();
    void vscode.window.showInformationMessage(
      `迁移完成：已合并 ${res.copied} 条对话（跳过已有更优副本 ${res.skipped} 条），旧目录已安全归档。`
    );
  }
}

export async function activate(context: vscode.ExtensionContext): Promise<void> {
  context.subscriptions.push(initLogger());
  logInfo("Cursor Chronicle activating...");

  const localStore = new LocalStore(() => getLocalProjectPath());
  const syncState = new SyncStateService(() => localStore.getSyncDir());
  const dbReader = new ComposerDbReader();
  const skillsCollector = new SkillsCollector();
  const collectService = new CollectService(
    dbReader,
    new TranscriptParser(),
    new MarkdownGenerator(),
    localStore,
    new TranscriptScanner(),
    skillsCollector
  );

  statusBar = vscode.window.createStatusBarItem(vscode.StatusBarAlignment.Left, 100);
  statusBar.command = "cursorChronicle.viewSyncStatus";
  updateStatusBar("idle");
  statusBar.show();
  context.subscriptions.push(statusBar);

  const convTree = new ConversationsTreeProvider(localStore, syncState);
  const skillsTree = new SkillsTreeProvider(skillsCollector, syncState, localStore);

  context.subscriptions.push(
    vscode.window.createTreeView("cursorChronicle.conversations", { treeDataProvider: convTree }),
    vscode.window.createTreeView("cursorChronicle.skills", { treeDataProvider: skillsTree })
  );

  await refreshConfiguredContext(context);
  applySyncSubdir(localStore);

  const orchestrator = new SyncOrchestrator(
    context,
    localStore,
    collectService,
    skillsCollector,
    syncState,
    dbReader,
    convTree,
    skillsTree,
    updateStatusBar
  );

  const settingsPanel = new SettingsPanel(async (payload, token) => {
    const prevSubdir = localStore.getSyncSubdir();
    await saveSettings(payload, token, context);
    await refreshConfiguredContext(context);
    applySyncSubdir(localStore);
    syncState.invalidateCache();
    orchestrator.resetRepoVerification();

    if (prevSubdir === "local" && localStore.getSyncSubdir() !== "local") {
      await maybeOfferOrphanLocalMigration(localStore);
    }

    if (payload.branch) {
      try {
        const storedToken = await context.secrets.get(TOKEN_KEY);
        await localStore.git.ensureRemoteBranch(
          payload.branch,
          storedToken ? { token: storedToken } : undefined
        );
      } catch (e) {
        logWarn(
          `Settings save: ensureRemoteBranch "${payload.branch}" failed: ${e instanceof Error ? e.message : e}`
        );
      }
    }

    restartAutoSync(() => orchestrator.runCollectAndSync());
    convTree.refresh();
    skillsTree.refresh();
  });

  context.subscriptions.push(
    ...registerAllCommands({
      context,
      localStore,
      collectService,
      syncState,
      orchestrator,
      settingsPanel,
      convTree,
      skillsTree,
      setStatus: updateStatusBar,
    })
  );

  const settings = readSettings();
  restartAutoSync(() => orchestrator.runCollectAndSync());

  // Respect user's `autoSync.enabled` setting: only run network sync on startup if enabled.
  if (settings.autoSync) {
    void orchestrator.runCollectAndSync();
  } else {
    convTree.refresh();
    skillsTree.refresh();
  }

  logInfo("Cursor Chronicle activated");
}

export function deactivate(): void {
  if (autoSyncTimer) {
    clearInterval(autoSyncTimer);
    autoSyncTimer = undefined;
  }
}
