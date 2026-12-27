import { promises as fs } from "node:fs";
import path from "node:path";
import * as vscode from "vscode";
import type { SkillRecord } from "../models";
import type { SettingsPayload } from "../views/settings-panel";
import type { ConversationsTreeProvider, ConversationNode } from "../views/conversations-tree";
import type { SkillsTreeProvider } from "../views/skills-tree";
import { CollectService } from "./collect-service";
import { ComposerDbReader } from "./composer-db-reader";
import { GitHubSyncService } from "./github-sync";
import { LocalStore } from "./local-store";
import { SkillsCollector } from "./skills-collector";
import { acquireSyncLock } from "./sync-lock";
import { SyncStateService } from "./sync-state";
import type { PushResult } from "./git-repo";
import { detectRemoteHome } from "../utils/remote-home";
import { logError, logInfo, logWarn } from "../utils/logger";

export const TOKEN_KEY = "cursorChronicle.githubToken";
const decoder = new TextDecoder();

export type StatusBarState = "idle" | "syncing" | "synced" | "conflict" | "error";

export function readSettings(): SettingsPayload {
  const c = vscode.workspace.getConfiguration("cursorChronicle");
  return {
    localProjectPath: c.get<string>("localProjectPath", "~/.cursor-chronicle"),
    repository: c.get<string>("github.repository", ""),
    branch: c.get<string>("github.branch", "master"),
    createRepoIfMissing: c.get<boolean>("github.createRepoIfMissing", false),
    visibility: c.get<"private" | "public">("github.defaultVisibility", "private"),
    autoSync: c.get<boolean>("autoSync.enabled", false),
    intervalMinutes: c.get<number>("autoSync.intervalMinutes", 10),
    syncConversations: c.get<boolean>("sync.conversations", true),
    syncSkills: c.get<boolean>("sync.skills", true),
    redactSecrets: c.get<boolean>("sync.redactSecrets", true),
  };
}

export async function saveSettings(
  payload: SettingsPayload,
  token: string | undefined,
  context: vscode.ExtensionContext
): Promise<void> {
  const c = vscode.workspace.getConfiguration("cursorChronicle");
  const g = vscode.ConfigurationTarget.Global;
  await c.update("localProjectPath", payload.localProjectPath, g);
  await c.update("github.repository", payload.repository, g);
  await c.update("github.branch", payload.branch || "master", g);
  await c.update("github.createRepoIfMissing", payload.createRepoIfMissing, g);
  await c.update("github.defaultVisibility", payload.visibility, g);
  await c.update("autoSync.enabled", payload.autoSync, g);
  await c.update("autoSync.intervalMinutes", payload.intervalMinutes, g);
  await c.update("sync.conversations", payload.syncConversations, g);
  await c.update("sync.skills", payload.syncSkills, g);
  await c.update("sync.redactSecrets", payload.redactSecrets, g);
  if (token?.trim()) {
    await context.secrets.store(TOKEN_KEY, token.trim());
  }
}

export async function getTokenMask(context: vscode.ExtensionContext): Promise<string> {
  const token = await context.secrets.get(TOKEN_KEY);
  if (!token) return "";
  if (token.length <= 8) return "●".repeat(token.length);
  return token.slice(0, 4) + "●".repeat(Math.min(token.length - 8, 20)) + token.slice(-4);
}

export function applySyncSubdir(localStore: LocalStore): void {
  const repo = vscode.workspace
    .getConfiguration("cursorChronicle")
    .get<string>("github.repository", "");
  const repoName = repo ? repo.split("/").pop() || "local" : "local";
  localStore.setSyncSubdir(repoName);
}

export function formatSyncError(e: unknown): string {
  const msg = e instanceof Error ? e.message : String(e);
  if (msg.includes("Resource not accessible by personal access token")) {
    return "同步失败: Token 权限不足。请使用 Classic Token (需要 repo 权限)，或 Fine-grained Token (需要 Contents: Read and Write 权限)。";
  }
  return `同步失败: ${msg}`;
}

async function readSkillFile(skill: SkillRecord, relativeFile: string): Promise<string> {
  const baseUri =
    skill.absolutePath.startsWith("vscode-") || skill.absolutePath.startsWith("file:")
      ? vscode.Uri.parse(skill.absolutePath)
      : vscode.Uri.file(skill.absolutePath);
  const fileUri = vscode.Uri.joinPath(baseUri, relativeFile);
  if (baseUri.scheme === "file") {
    return fs.readFile(fileUri.fsPath, "utf8");
  }
  const bytes = await vscode.workspace.fs.readFile(fileUri);
  return decoder.decode(bytes);
}

export class SyncOrchestrator {
  private repoVerified = false;

  constructor(
    private readonly context: vscode.ExtensionContext,
    private readonly localStore: LocalStore,
    private readonly collectService: CollectService,
    private readonly skillsCollector: SkillsCollector,
    private readonly syncState: SyncStateService,
    private readonly dbReader: ComposerDbReader,
    private readonly convTree: ConversationsTreeProvider,
    private readonly skillsTree: SkillsTreeProvider,
    private readonly setStatus: (state: StatusBarState) => void
  ) {}

  resetRepoVerification(): void {
    this.repoVerified = false;
  }

  async runCollectAndSync(): Promise<void> {
    logInfo("SyncOrchestrator.runCollectAndSync: acquiring per-repo lock...");
    const lock = await acquireSyncLock(this.localStore.getSyncDir());
    if (!lock) {
      logWarn("SyncOrchestrator: lock held by another window on this repo, refreshing views only");
      this.convTree.refresh();
      this.skillsTree.refresh();
      return;
    }

    this.setStatus("syncing");
    this.syncState.invalidateCache();
    this.dbReader.invalidateCache();
    let finalStatus: StatusBarState = "synced";

    try {
      const token = await this.context.secrets.get(TOKEN_KEY);
      const settings = readSettings();
      const github = token && settings.repository ? new GitHubSyncService(token) : null;
      const repoRef = github ? github.parseRepo(settings.repository) : null;
      const auth = token ? { token } : undefined;

      // Step 1: Pull remote changes first (with lossless semantic conflict resolution)
      if (github && repoRef && token) {
        if (!this.repoVerified) {
          await github.ensureRepository(repoRef, settings.createRepoIfMissing, settings.visibility);
          this.repoVerified = true;
        }
        await github.assertRepositoryWritable(repoRef);
        await this.localStore.git.configureRemote(token, repoRef.owner, repoRef.repo, settings.branch);
        const pullRes = await this.localStore.git.pull(settings.branch, auth);
        if (pullRes.conflictSummary && !pullRes.conflictSummary.allResolved) {
          logWarn("SyncOrchestrator: pull encountered Policy-B skill/manual conflicts; continuing local collect before safe backup push");
        }
        this.skillsTree.refresh();
      }

      // Step 2: Collect conversations & skills strictly respecting user scope toggles
      const r = await this.collectService.collectAll({
        includeConversations: settings.syncConversations,
        includeSkills: settings.syncSkills,
        redactSecrets: settings.redactSecrets,
      });
      logInfo(
        `SyncOrchestrator: collected ${r.conversationsWritten} conversations, ${r.skillsMirrored} skills`
      );

      // Step 3: Refresh tree views immediately
      this.convTree.refresh();
      this.skillsTree.refresh();

      // Step 4: Publish skills (preserving skills from other machines) & push safely without --force
      if (github && repoRef && token) {
        if (settings.syncSkills) {
          await this.prepareSkillsForPublish(github);
        }

        const { committed, filesChanged } = await this.localStore.git.stageAndCommitByScope(
          "chore: sync conversations and skills",
          {
            conversations: settings.syncConversations,
            skills: settings.syncSkills,
          }
        );

        const needsPush = committed || (await this.localStore.git.hasUnpushedCommits(settings.branch));
        if (needsPush) {
          const pushRes = await this.localStore.git.pushWithRetry(settings.branch, auth);
          finalStatus = await this.handlePushOutcome(pushRes, filesChanged, r.conversationsWritten, github);
        } else {
          logInfo("SyncOrchestrator: no changes to push");
        }
      } else {
        logInfo("SyncOrchestrator: no GitHub config, local collection complete");
        if (r.conversationsWritten > 0) {
          void vscode.window.showInformationMessage(
            `Chronicle: 已收集 ${r.conversationsWritten} 个对话到本地（配置 GitHub 后可跨机同步）。`
          );
        }
      }
    } catch (e) {
      logError("SyncOrchestrator.runCollectAndSync failed", e);
      void vscode.window.showErrorMessage(formatSyncError(e));
      finalStatus = "error";
    } finally {
      await lock.release();
      this.setStatus(finalStatus);
    }
  }

  private async handlePushOutcome(
    pushRes: PushResult,
    filesChanged: number,
    conversationsWritten: number,
    github: GitHubSyncService
  ): Promise<StatusBarState> {
    if (pushRes.status === "pushed") {
      await this.markAllAsSynced(github);
      this.convTree.refresh();
      this.skillsTree.refresh();

      const autoResolvedNote =
        pushRes.autoResolvedConversations && pushRes.autoResolvedConversations > 0
          ? `（自动无损合并 ${pushRes.autoResolvedConversations} 条多机并发对话）`
          : "";
      if (filesChanged > 0 || (pushRes.autoResolvedConversations ?? 0) > 0) {
        void vscode.window.showInformationMessage(
          `Chronicle: 已安全同步 ${filesChanged} 个文件到 GitHub（对话 ${conversationsWritten} 个）${autoResolvedNote}。`
        );
      }
      return "synced";
    }

    if (pushRes.status === "skill_conflict_backed_up") {
      const skillsList = (pushRes.skillConflicts ?? []).join(", ");
      const branchHint = pushRes.backupBranch
        ? `已将本机提交安全备份到远端分支 ${pushRes.backupBranch}（未覆盖主分支，零数据丢失）。`
        : "本机提交完整保留在本地仓库，未覆盖主分支。";
      void vscode.window.showWarningMessage(
        `Chronicle: 检测到多台电脑同时修改了 Skill（${skillsList}），已暂停主分支推送。${branchHint}`
      );
      return "conflict";
    }

    if (pushRes.status === "unresolved_conflict") {
      const branchHint = pushRes.backupBranch
        ? `已安全备份到分支 ${pushRes.backupBranch}。`
        : "本机提交完整保留，稍后可重试同步。";
      void vscode.window.showWarningMessage(
        `Chronicle: 多机并发推送冲突未能自动收敛，已中止主分支覆盖。${branchHint}`
      );
      return "conflict";
    }

    return "synced";
  }

  /**
   * Publishes local skills into `skills/<dir>/` (including pruning files deleted inside
   * local skills) while strictly preserving skills pushed by other machines, then rebuilds
   * `skills/skills-index.json` deterministically from the entire `skills/` directory tree.
   */
  private async prepareSkillsForPublish(github: GitHubSyncService): Promise<void> {
    const map = new Map<string, SkillRecord>();
    const remoteHome = await detectRemoteHome();
    for (const s of await this.skillsCollector.collect(remoteHome)) {
      map.set(github.skillRemoteDir(s), s);
    }

    for (const [dirName, skill] of map.entries()) {
      for (const relativeFile of skill.files) {
        try {
          const content = await readSkillFile(skill, relativeFile);
          await this.localStore.skills.writePublishSkill(dirName, relativeFile, content);
        } catch {
          continue;
        }
      }
      await this.localStore.skills.pruneDeletedFilesInSkill(dirName, skill.files);
    }

    await this.localStore.skills.rebuildSkillsIndexFromDisk();
  }

  private async markAllAsSynced(github: GitHubSyncService): Promise<void> {
    const state = await this.syncState.load();
    state.lastSyncTime = new Date().toISOString();

    for (const entry of await this.localStore.listConversations()) {
      state.conversations[entry.frontmatter.composerId] = "pushed";
    }
    const remoteHome = await detectRemoteHome();
    for (const skill of await this.skillsCollector.collect(remoteHome)) {
      state.files[`skills/${github.skillRemoteDir(skill)}/SKILL.md`] = "pushed";
    }

    await this.syncState.save(state);
  }

  async syncSingleConversation(node: ConversationNode): Promise<void> {
    const lock = await acquireSyncLock(this.localStore.getSyncDir());
    if (!lock) {
      void vscode.window.showWarningMessage("Chronicle: 另一个同步任务正在进行中，请稍候重试。");
      return;
    }

    try {
      const { token, repoRef, branch } = await this.requireGitHubContext();
      const auth = { token };
      await this.localStore.git.configureRemote(token, repoRef.owner, repoRef.repo, branch);

      const relPath = this.localStore.toRepoRelativePath(node.entry.filePath);
      await this.localStore.git.stageAndCommitPaths(
        `docs: sync ${node.entry.frontmatter.composerId}`,
        [relPath]
      );
      const pushRes = await this.localStore.git.pushWithRetry(branch, auth);
      if (pushRes.status === "pushed" || pushRes.status === "nothing_to_push") {
        const state = await this.syncState.load();
        state.conversations[node.entry.frontmatter.composerId] = "pushed";
        await this.syncState.save(state);
        this.convTree.refresh();
        void vscode.window.showInformationMessage(`已同步: ${path.basename(node.entry.filePath)}`);
      } else {
        void vscode.window.showWarningMessage(
          `单条同步遇到多机冲突，已安全备份${pushRes.backupBranch ? `至 ${pushRes.backupBranch}` : ""}。`
        );
      }
    } catch (e) {
      void vscode.window.showErrorMessage(formatSyncError(e));
    } finally {
      await lock.release();
    }
  }

  async syncSingleSkill(skill: SkillRecord): Promise<void> {
    const lock = await acquireSyncLock(this.localStore.getSyncDir());
    if (!lock) {
      void vscode.window.showWarningMessage("Chronicle: 另一个同步任务正在进行中，请稍候重试。");
      return;
    }

    try {
      const { token, github, repoRef, branch } = await this.requireGitHubContext();
      const auth = { token };
      await this.localStore.git.configureRemote(token, repoRef.owner, repoRef.repo, branch);

      const dirName = github.skillRemoteDir(skill);
      for (const relativeFile of skill.files) {
        try {
          const content = await readSkillFile(skill, relativeFile);
          await this.localStore.skills.writePublishSkill(dirName, relativeFile, content);
        } catch {
          continue;
        }
      }
      await this.localStore.skills.pruneDeletedFilesInSkill(dirName, skill.files);
      await this.localStore.skills.rebuildSkillsIndexFromDisk();

      await this.localStore.git.stageAndCommitPaths(`chore: sync skill ${skill.skillName}`, [
        `skills/${dirName}`,
        "skills/skills-index.json",
      ]);
      const pushRes = await this.localStore.git.pushWithRetry(branch, auth);
      if (pushRes.status === "pushed" || pushRes.status === "nothing_to_push") {
        const state = await this.syncState.load();
        state.files[`skills/${dirName}/SKILL.md`] = "pushed";
        await this.syncState.save(state);
        this.skillsTree.refresh();
        void vscode.window.showInformationMessage(`已同步 Skill: ${skill.skillName}`);
      } else {
        void vscode.window.showWarningMessage(
          `Skill "${skill.skillName}" 存在多机并发修改冲突，已安全备份${pushRes.backupBranch ? `至 ${pushRes.backupBranch}` : ""}，未覆盖主分支。`
        );
      }
    } catch (e) {
      void vscode.window.showErrorMessage(formatSyncError(e));
    } finally {
      await lock.release();
    }
  }

  private async requireGitHubContext(): Promise<{
    token: string;
    github: GitHubSyncService;
    repoRef: { owner: string; repo: string };
    branch: string;
  }> {
    const token = await this.context.secrets.get(TOKEN_KEY);
    const settings = readSettings();
    if (!token || !settings.repository) {
      throw new Error("请先配置 GitHub。");
    }
    const github = new GitHubSyncService(token);
    const repoRef = github.parseRepo(settings.repository);
    await github.assertRepositoryWritable(repoRef);
    return { token, github, repoRef, branch: settings.branch };
  }
}
