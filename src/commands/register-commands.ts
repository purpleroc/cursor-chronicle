import { existsSync } from "node:fs";
import http from "node:http";
import path from "node:path";
import * as vscode from "vscode";
import { CollectService } from "../services/collect-service";
import { LocalStore } from "../services/local-store";
import { SkillsInstaller, skillInstallName } from "../services/skills-installer";
import { SyncOrchestrator, getTokenMask, readSettings, type StatusBarState } from "../services/sync-orchestrator";
import { SyncStateService } from "../services/sync-state";
import { ConversationsTreeProvider, ConversationNode } from "../views/conversations-tree";
import { SettingsPanel } from "../views/settings-panel";
import { SkillsPickerPanel } from "../views/skills-picker-panel";
import { SkillsTreeProvider, SkillNode, RemoteSkillNode } from "../views/skills-tree";
import { getUserHome } from "../utils/local-path";
import { logDebug, logError, logInfo, logWarn } from "../utils/logger";
import { detectRemoteHome, getRemoteHost, isRemoteSession } from "../utils/remote-home";

const encoder = new TextEncoder();
const decoder = new TextDecoder();

export interface CommandDeps {
  context: vscode.ExtensionContext;
  localStore: LocalStore;
  collectService: CollectService;
  syncState: SyncStateService;
  orchestrator: SyncOrchestrator;
  settingsPanel: SettingsPanel;
  convTree: ConversationsTreeProvider;
  skillsTree: SkillsTreeProvider;
  setStatus: (state: StatusBarState) => void;
}

function checkStudioHealth(port: number): Promise<boolean> {
  return new Promise((resolve) => {
    const req = http.get(
      { host: "127.0.0.1", port, path: "/api/health", timeout: 1_500 },
      (res) => {
        res.resume();
        resolve(res.statusCode === 200);
      }
    );
    req.on("error", () => resolve(false));
    req.on("timeout", () => {
      req.destroy();
      resolve(false);
    });
  });
}

function findLocalStudioDir(extensionPath: string): string | null {
  const candidates = [
    path.join(extensionPath, "studio"),
    ...(vscode.workspace.workspaceFolders ?? []).map((f) => path.join(f.uri.fsPath, "studio")),
  ];
  for (const dir of candidates) {
    if (existsSync(path.join(dir, "package.json"))) {
      return dir;
    }
  }
  return null;
}

export function registerAllCommands(deps: CommandDeps): vscode.Disposable[] {
  const {
    context,
    localStore,
    collectService,
    syncState,
    orchestrator,
    settingsPanel,
    convTree,
    skillsTree,
    setStatus,
  } = deps;

  return [
    vscode.commands.registerCommand("cursorChronicle.syncNow", () => orchestrator.runCollectAndSync()),

    vscode.commands.registerCommand("cursorChronicle.collectToLocal", async () => {
      logInfo("collectToLocal: starting local collection");
      try {
        setStatus("syncing");
        const r = await collectService.collectAll();
        convTree.refresh();
        skillsTree.refresh();
        void vscode.window.showInformationMessage(
          `已收集到本地: ${r.conversationsWritten} 对话, ${r.skillsMirrored} 技能`
        );
      } catch (e) {
        logError("collectToLocal failed", e);
        void vscode.window.showErrorMessage(e instanceof Error ? e.message : String(e));
      } finally {
        setStatus("idle");
      }
    }),

    vscode.commands.registerCommand("cursorChronicle.openSettings", async () => {
      logDebug("openSettings: opening settings panel");
      const lang = vscode.workspace
        .getConfiguration("cursorChronicle")
        .get<"zh-CN" | "en">("language", "zh-CN");
      settingsPanel.show(readSettings(), await getTokenMask(context), lang);
    }),

    vscode.commands.registerCommand("cursorChronicle.openStudio", async () => {
      const studioPort = vscode.workspace
        .getConfiguration("cursorChronicle")
        .get<number>("studio.port", 4189);
      const url = `http://127.0.0.1:${studioPort}`;
      const running = await checkStudioHealth(studioPort);
      if (running) {
        await vscode.env.openExternal(vscode.Uri.parse(url));
        return;
      }

      const studioDir = findLocalStudioDir(context.extensionPath);
      if (studioDir) {
        const pick = await vscode.window.showInformationMessage(
          `Chronicle Studio (${url}) 尚未启动，是否在终端一键启动？`,
          "一键启动 Studio",
          "取消"
        );
        if (pick === "一键启动 Studio") {
          const term = vscode.window.createTerminal({
            name: "Chronicle Studio",
            cwd: studioDir,
          });
          term.show();
          const hasDist = existsSync(path.join(studioDir, "dist", "server", "index.js"));
          term.sendText(hasDist ? "npm start" : "npm run build && npm start");
        }
      } else {
        void vscode.window.showInformationMessage(
          `未检测到正在运行的 Chronicle Studio (${url})。请在 studio/ 目录运行 npm run build && npm start 后重试。`
        );
      }
    }),

    vscode.commands.registerCommand("cursorChronicle.viewSyncStatus", async () => {
      const state = await syncState.load();
      void vscode.window.showInformationMessage(
        `同步目录: ${localStore.getSyncDir()} | 上次同步: ${state.lastSyncTime ?? "从未"} | 已追踪对话: ${Object.keys(state.conversations).length}`
      );
    }),

    vscode.commands.registerCommand("cursorChronicle.refreshConversations", () => convTree.refresh()),
    vscode.commands.registerCommand("cursorChronicle.refreshSkills", () => skillsTree.refresh()),

    vscode.commands.registerCommand(
      "cursorChronicle.syncOneConversation",
      async (node: ConversationNode) => {
        await orchestrator.syncSingleConversation(node);
      }
    ),

    vscode.commands.registerCommand(
      "cursorChronicle.exportOneConversation",
      async (node: ConversationNode) => {
        const dest = await vscode.window.showSaveDialog({
          defaultUri: vscode.Uri.file(path.basename(node.entry.filePath)),
          filters: { Markdown: ["md"] },
        });
        if (!dest) return;
        const text = await localStore.readFileText(node.entry.filePath);
        await vscode.workspace.fs.writeFile(dest, encoder.encode(text));
        void vscode.window.showInformationMessage(`已导出: ${dest.fsPath}`);
      }
    ),

    vscode.commands.registerCommand("cursorChronicle.syncOneSkill", async (node: SkillNode) => {
      await orchestrator.syncSingleSkill(node.skill);
    }),

    vscode.commands.registerCommand(
      "cursorChronicle.chooseInstallRemoteSkill",
      async (node?: RemoteSkillNode) => {
        const skillDir = node?.remote?.name;
        if (!skillDir) {
          void vscode.window.showErrorMessage("请从 Skills 侧边栏选择要安装的 Skill。");
          return;
        }
        const items: Array<{ label: string; target: "user" | "project" | "remote-user" }> = [
          { label: "安装到本地用户级 (~/.cursor/skills/)", target: "user" },
        ];
        if (isRemoteSession()) {
          items.push({ label: "安装到远端用户级 (~/.cursor/skills/)", target: "remote-user" });
          items.push({ label: "安装到远端项目级 (.cursor/skills/)", target: "project" });
        } else {
          items.push({ label: "安装到当前工作区 (.cursor/skills/)", target: "project" });
        }
        const pick = await vscode.window.showQuickPick(items, { title: `安装技能: ${skillDir}` });
        if (!pick) return;
        try {
          const remoteHome = await detectRemoteHome();
          const installer = new SkillsInstaller(localStore, remoteHome);
          await installer.install(skillDir, pick.target);
          void vscode.window.showInformationMessage(`已安装: ${skillInstallName(skillDir)}`);
          skillsTree.refresh();
        } catch (e) {
          logError("chooseInstallRemoteSkill failed", e);
          void vscode.window.showErrorMessage(`安装失败: ${e instanceof Error ? e.message : e}`);
        }
      }
    ),

    vscode.commands.registerCommand("cursorChronicle.manageSkills", async () => {
      logDebug("manageSkills: opening skills management panel");
      try {
        const remoteHome = await detectRemoteHome();
        const installer = new SkillsInstaller(localStore, remoteHome);
        const loadSkills = () => localStore.skills.listSyncedSkills();
        const [skills, installedLocalUser, installedRemoteUser, installedProject] = await Promise.all([
          loadSkills(),
          installer.listInstalled("user"),
          installer.listInstalled("remote-user"),
          installer.listInstalled("project"),
        ]);

        const refreshPanelCtx = async () => {
          const [nextSkills, lu, ru, proj] = await Promise.all([
            loadSkills(),
            installer.listInstalled("user"),
            installer.listInstalled("remote-user"),
            installer.listInstalled("project"),
          ]);
          panel.updateCtx({
            skills: nextSkills,
            installed: { localUser: [...lu], remoteUser: [...ru], project: [...proj] },
            isRemote: isRemoteSession(),
            remoteHost: getRemoteHost(),
          });
        };

        const panel = new SkillsPickerPanel(
          async ({ skill, target }) => {
            try {
              await installer.install(skill, target);
              void vscode.window.showInformationMessage(`已安装: ${skillInstallName(skill)}`);
              skillsTree.refresh();
            } catch (e) {
              void vscode.window.showErrorMessage(`安装失败: ${e instanceof Error ? e.message : e}`);
            }
            await refreshPanelCtx();
          },
          async ({ skill, target }) => {
            try {
              await installer.uninstall(skill, target);
              void vscode.window.showInformationMessage(`已卸载: ${skill}`);
              skillsTree.refresh();
            } catch (e) {
              void vscode.window.showErrorMessage(`卸载失败: ${e instanceof Error ? e.message : e}`);
            }
            await refreshPanelCtx();
          }
        );

        panel.show({
          skills,
          installed: {
            localUser: [...installedLocalUser],
            remoteUser: [...installedRemoteUser],
            project: [...installedProject],
          },
          isRemote: isRemoteSession(),
          remoteHost: getRemoteHost(),
        });
      } catch (e) {
        logError("manageSkills: failed to load skills", e);
        void vscode.window.showErrorMessage(`加载 Skills 失败: ${e instanceof Error ? e.message : e}`);
      }
    }),

    vscode.commands.registerCommand("cursorChronicle.importSkill", async () => {
      const uris = await vscode.window.showOpenDialog({
        canSelectMany: false,
        filters: { Markdown: ["md"] },
        title: "Import Skill from Markdown",
      });
      if (!uris || uris.length === 0) return;

      const uri = uris[0];
      const defaultName = path.basename(uri.fsPath, ".md").toLowerCase().replace(/\s+/g, "-");
      const skillName = await vscode.window.showInputBox({
        prompt: "Skill name (will create directory under ~/.cursor/skills/)",
        value: defaultName,
        placeHolder: defaultName,
      });
      if (!skillName) return;

      const safeSkillName = skillName.trim();
      if (!safeSkillName || safeSkillName.includes("/") || safeSkillName.includes("\\") || safeSkillName === "..") {
        void vscode.window.showErrorMessage("无效的 Skill 名称。");
        return;
      }

      try {
        const bytes = await vscode.workspace.fs.readFile(uri);
        const remoteHome = await detectRemoteHome();
        const baseHomeUri = remoteHome ?? vscode.Uri.file(getUserHome());
        const skillDirUri = vscode.Uri.joinPath(baseHomeUri, ".cursor", "skills", safeSkillName);
        await vscode.workspace.fs.createDirectory(skillDirUri);
        await vscode.workspace.fs.writeFile(vscode.Uri.joinPath(skillDirUri, "SKILL.md"), bytes);

        skillsTree.refresh();
        const scopeText = remoteHome ? "远端 ~/.cursor/skills/" : "~/.cursor/skills/";
        void vscode.window.showInformationMessage(`已导入 Skill: ${safeSkillName} → ${scopeText}${safeSkillName}/`);
      } catch (e) {
        logError("importSkill: failed", e);
        void vscode.window.showErrorMessage(`导入 Skill 失败: ${e instanceof Error ? e.message : e}`);
      }
    }),

    vscode.commands.registerCommand("cursorChronicle.importConversation", async () => {
      const uris = await vscode.window.showOpenDialog({
        canSelectMany: true,
        filters: { Markdown: ["md"] },
        title: "Import Conversations from Markdown",
      });
      if (!uris || uris.length === 0) return;

      const workspaceName = vscode.workspace.workspaceFolders?.[0]?.name ?? "imported";
      const projectName = await vscode.window.showInputBox({
        prompt: "Project name for imported conversations",
        value: workspaceName,
        placeHolder: workspaceName,
      });
      if (!projectName) return;

      let imported = 0;
      for (const uri of uris) {
        try {
          const bytes = await vscode.workspace.fs.readFile(uri);
          const content = decoder.decode(bytes);
          const fileName = path.basename(uri.fsPath);
          await localStore.importConversationFile(projectName, fileName, content);
          imported++;
        } catch (e) {
          logError(`importConversation: failed to import ${uri.fsPath}`, e);
        }
      }
      convTree.refresh();
      void vscode.window.showInformationMessage(`已导入 ${imported} 个对话到 "${projectName}"`);
    }),

    vscode.commands.registerCommand("cursorChronicle.exportConversations", async () => {
      const folder = vscode.workspace.workspaceFolders?.[0];
      if (!folder) {
        void vscode.window.showErrorMessage("请先打开一个项目工作区。");
        return;
      }
      const config = vscode.workspace.getConfiguration("cursorChronicle");
      const relPath = config.get<string>("export.localPath", ".cursor-chronicle/exports");
      const outputUri = vscode.Uri.joinPath(folder.uri, relPath);
      await vscode.workspace.fs.createDirectory(outputUri);
      let n = 0;
      for (const entry of await localStore.listConversations()) {
        const text = await localStore.readFileText(entry.filePath);
        const sub = vscode.Uri.joinPath(outputUri, entry.projectName);
        await vscode.workspace.fs.createDirectory(sub);
        const dest = vscode.Uri.joinPath(sub, path.basename(entry.filePath));
        await vscode.workspace.fs.writeFile(dest, encoder.encode(text));
        n += 1;
      }
      void vscode.window.showInformationMessage(`已导出 ${n} 个文件到 ${relPath}`);
    }),

    vscode.commands.registerCommand("cursorChronicle.deduplicateConversations", async () => {
      logInfo("deduplicateConversations: computing dry-run plan");
      try {
        const plan = await localStore.planDeduplicateConversations();
        if (plan.filesToRemove === 0) {
          void vscode.window.showInformationMessage(
            `未发现重复对话副本（共扫描 ${plan.totalFilesScanned} 个文件，${plan.uniqueSessions} 条唯一对话）。`
          );
          return;
        }

        const mb = (plan.bytesToReclaim / 1024 / 1024).toFixed(2);
        const detail = [
          `共扫描 ${plan.totalFilesScanned} 个 Markdown 文件，包含 ${plan.uniqueSessions} 条唯一对话。`,
          `发现 ${plan.duplicateGroups} 组重复对话，共 ${plan.filesToRemove} 个冗余副本（预计释放 ${mb} MB）。`,
          "每条唯一对话都会保留内容最完整、更新时间最新的 1 份，绝不丢失任何唯一对话。",
        ].join("\n");

        const choice = await vscode.window.showWarningMessage(
          `确认清理 ${plan.filesToRemove} 个重复对话副本？`,
          { modal: true, detail },
          "确认清理"
        );
        if (choice !== "确认清理") return;

        const result = await localStore.executeDeduplicateConversations(plan);
        convTree.refresh();
        void vscode.window.showInformationMessage(
          `去重完成：已清理 ${result.removed} 个冗余副本（保留全部 ${plan.uniqueSessions} 条唯一对话${result.failed > 0 ? `，${result.failed} 个清理失败` : ""}）。`
        );
      } catch (e) {
        logError("deduplicateConversations failed", e);
        logWarn("deduplicateConversations aborted");
        void vscode.window.showErrorMessage(`去重失败: ${e instanceof Error ? e.message : e}`);
      }
    }),
  ];
}
