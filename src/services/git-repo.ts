import { promises as fs } from "node:fs";
import path from "node:path";
import { buildCleanGithubUrl, runGit, type GitAuthConfig } from "./git-auth";
import {
  applyPendingRestores,
  reconcileUntrackedConflict,
  resolveMergeConflicts,
  type ConflictResolutionSummary,
} from "./conflict-resolver";
import { getLocalHostname } from "./frontmatter";
import { SkillsStore } from "./skills-store";
import { sanitizeFilenamePart } from "../utils/file-naming";
import { logDebug, logInfo, logWarn } from "../utils/logger";

export interface PushResult {
  status: "pushed" | "nothing_to_push" | "skill_conflict_backed_up" | "unresolved_conflict";
  backupBranch?: string;
  skillConflicts?: string[];
  unresolvedFiles?: string[];
  autoResolvedConversations?: number;
  divergentBackups?: string[];
  attempts: number;
}

export interface StageScope {
  conversations: boolean;
  skills: boolean;
  includeMeta?: boolean;
}

const MAX_PUSH_ATTEMPTS = 3;

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function buildBackupBranchName(): string {
  const host = sanitizeFilenamePart(getLocalHostname()).slice(0, 32) || "host";
  const now = new Date();
  const pad = (n: number) => String(n).padStart(2, "0");
  const stamp = `${now.getUTCFullYear()}${pad(now.getUTCMonth() + 1)}${pad(now.getUTCDate())}-${pad(now.getUTCHours())}${pad(now.getUTCMinutes())}${pad(now.getUTCSeconds())}`;
  return `backup/${host}-${stamp}`;
}

export class GitRepoService {
  constructor(
    private readonly getSyncDir: () => string,
    private readonly skillsStore: SkillsStore
  ) {}

  async assertGitAvailable(): Promise<void> {
    try {
      await runGit(["--version"], { timeout: 5_000 });
    } catch {
      throw new Error(
        "未检测到 git 命令。请先安装 Git（Windows 推荐 https://git-scm.com/download/win），安装后重启 Cursor。"
      );
    }
  }

  async hasGitRepo(): Promise<boolean> {
    const cwd = this.getSyncDir();
    return fs.access(path.join(cwd, ".git")).then(() => true, () => false);
  }

  /**
   * Pre-flight health check: recovers from any interrupted merge/rebase state left behind
   * by a previous crash so we NEVER commit conflict markers (`<<<<<<<`).
   */
  async recoverDirtyGitState(): Promise<void> {
    const cwd = this.getSyncDir();
    if (!(await this.hasGitRepo())) return;
    const gitDir = path.join(cwd, ".git");

    const hasMergeHead = await fs.access(path.join(gitDir, "MERGE_HEAD")).then(() => true, () => false);
    if (hasMergeHead) {
      logWarn("GitRepoService: detected interrupted MERGE_HEAD, aborting stale merge");
      await runGit(["merge", "--abort"], { cwd, timeout: 10_000 }).catch(() => {});
    }

    const hasRebase =
      (await fs.access(path.join(gitDir, "rebase-merge")).then(() => true, () => false)) ||
      (await fs.access(path.join(gitDir, "rebase-apply")).then(() => true, () => false));
    if (hasRebase) {
      logWarn("GitRepoService: detected interrupted rebase, aborting stale rebase");
      await runGit(["rebase", "--abort"], { cwd, timeout: 10_000 }).catch(() => {});
    }
  }

  /**
   * Configures the repository remote using a CLEAN URL (zero tokens written to `.git/config`).
   * Automatically migrates & strips any legacy `x-access-token` URLs from `.git/config`.
   */
  async configureRemote(
    token: string,
    owner: string,
    repo: string,
    branch: string = "master"
  ): Promise<void> {
    await this.assertGitAvailable();
    const cwd = this.getSyncDir();
    await fs.mkdir(cwd, { recursive: true });

    const cleanUrl = buildCleanGithubUrl(owner, repo);
    const auth: GitAuthConfig = { token };
    const resolvedBranch = await this.detectRemoteDefaultBranch(cleanUrl, branch, auth);
    const hasGit = await this.hasGitRepo();

    if (!hasGit) {
      const cloned = await this.tryCloneInto(cleanUrl, resolvedBranch, cwd, auth);
      if (!cloned) {
        await runGit(["init"], { cwd, timeout: 10_000 });
        await runGit(["config", "core.longpaths", "true"], { cwd, timeout: 5_000 }).catch(() => {});
        await runGit(["config", "core.autocrlf", "false"], { cwd, timeout: 5_000 }).catch(() => {});
        await runGit(["branch", "-M", resolvedBranch], { cwd, timeout: 5_000 }).catch(() => {
          logDebug("GitRepoService.configureRemote: branch rename skipped (no commits yet)");
        });
        await this.setCleanOriginUrl(cwd, cleanUrl);
      }
    } else {
      await this.recoverDirtyGitState();
      await this.setCleanOriginUrl(cwd, cleanUrl);
    }

    try {
      await runGit(["config", "user.email"], { cwd, timeout: 5_000 });
    } catch {
      await runGit(["config", "user.email", "cursor-chronicle@local"], { cwd, timeout: 5_000 });
      await runGit(["config", "user.name", "Cursor Chronicle"], { cwd, timeout: 5_000 });
    }

    logDebug(`GitRepoService.configureRemote: configured clean origin for ${owner}/${repo} branch=${resolvedBranch}`);
  }

  private async setCleanOriginUrl(cwd: string, cleanUrl: string): Promise<void> {
    try {
      await runGit(["remote", "set-url", "origin", cleanUrl], { cwd, timeout: 10_000 });
    } catch {
      await runGit(["remote", "add", "origin", cleanUrl], { cwd, timeout: 10_000 });
    }
  }

  private async detectRemoteDefaultBranch(
    cleanUrl: string,
    fallback: string,
    auth?: GitAuthConfig
  ): Promise<string> {
    try {
      const { stdout } = await runGit(["ls-remote", "--symref", cleanUrl, "HEAD"], {
        timeout: 15_000,
        auth,
      });
      const match = stdout.match(/ref:\s+refs\/heads\/(\S+)\s+HEAD/);
      if (match) {
        logDebug(`GitRepoService.detectRemoteDefaultBranch: detected "${match[1]}"`);
        return match[1];
      }
    } catch {
      logDebug("GitRepoService.detectRemoteDefaultBranch: ls-remote failed (new/empty repo?), using fallback");
    }
    return fallback;
  }

  private async tryCloneInto(
    cleanUrl: string,
    branch: string,
    targetDir: string,
    auth?: GitAuthConfig
  ): Promise<boolean> {
    const tmpDir = targetDir + "__clone_tmp_" + Date.now();
    try {
      await runGit(
        [
          "clone",
          "--config",
          "core.longpaths=true",
          "--config",
          "core.autocrlf=false",
          "--branch",
          branch,
          "--single-branch",
          cleanUrl,
          tmpDir,
        ],
        { timeout: 120_000, auth }
      );

      await this.mergeTreeNoOverwrite(tmpDir, targetDir);
      await fs.rename(path.join(tmpDir, ".git"), path.join(targetDir, ".git"));
      await fs.rm(tmpDir, { recursive: true, force: true });
      logInfo(`GitRepoService.tryCloneInto: cloned and merged with local files, branch=${branch}`);
      return true;
    } catch (e) {
      logDebug(
        `GitRepoService.tryCloneInto: clone failed (empty/new repo or branch not found), will init instead: ${e instanceof Error ? e.message : e}`
      );
      await fs.rm(tmpDir, { recursive: true, force: true }).catch(() => {});
      return false;
    }
  }

  private async mergeTreeNoOverwrite(src: string, dst: string): Promise<void> {
    const SKIP = new Set([".git", ".chronicle", "chronicle-index.json"]);
    const entries = await fs.readdir(src, { withFileTypes: true });
    for (const entry of entries) {
      if (SKIP.has(entry.name)) continue;
      const srcPath = path.join(src, entry.name);
      const dstPath = path.join(dst, entry.name);
      if (entry.isDirectory()) {
        await fs.mkdir(dstPath, { recursive: true });
        await this.mergeTreeNoOverwrite(srcPath, dstPath);
      } else {
        const exists = await fs.access(dstPath).then(() => true, () => false);
        if (!exists) {
          await fs.copyFile(srcPath, dstPath);
        }
      }
    }
  }

  async switchBranch(branch: string, auth?: GitAuthConfig): Promise<void> {
    const cwd = this.getSyncDir();
    if (!(await this.hasGitRepo())) return;

    const current = await this.currentBranch().catch(() => "");
    if (current === branch) return;

    await this.fetchSafe(cwd, auth);

    try {
      await runGit(["checkout", branch], { cwd, timeout: 10_000 });
      logInfo(`GitRepoService.switchBranch: switched to existing branch ${branch}`);
    } catch {
      try {
        await runGit(["checkout", "-b", branch, `origin/${branch}`], { cwd, timeout: 10_000 });
        logInfo(`GitRepoService.switchBranch: created tracking branch ${branch}`);
      } catch {
        await runGit(["checkout", "-b", branch], { cwd, timeout: 10_000 });
        logInfo(`GitRepoService.switchBranch: created new local branch ${branch}`);
      }
    }
  }

  async ensureRemoteBranch(branch: string, auth?: GitAuthConfig): Promise<void> {
    await this.switchBranch(branch, auth);
    const cwd = this.getSyncDir();
    if (!(await this.hasGitRepo())) return;

    try {
      const { stdout } = await runGit(["ls-remote", "--heads", "origin", branch], {
        cwd,
        timeout: 15_000,
        auth,
      });
      if (stdout.trim()) {
        logInfo(`GitRepoService.ensureRemoteBranch: remote branch "${branch}" exists`);
        return;
      }
    } catch {
      logDebug("GitRepoService.ensureRemoteBranch: ls-remote failed, will try to create remote branch");
    }

    logInfo(`GitRepoService.ensureRemoteBranch: creating remote branch "${branch}"...`);
    try {
      await runGit(["rev-parse", "HEAD"], { cwd, timeout: 5_000 });
    } catch {
      await runGit(["commit", "--allow-empty", "-m", "chore: initialize branch"], {
        cwd,
        timeout: 10_000,
      });
    }
    await runGit(["push", "-u", "origin", branch], { cwd, timeout: 120_000, auth });
  }

  /**
   * Pulls latest remote changes with lossless untracked-file & semantic conflict handling.
   * Returns a summary if conflicts occurred; NEVER uses `--force`.
   */
  async pull(branch?: string, auth?: GitAuthConfig): Promise<{
    pulled: boolean;
    conflictSummary?: ConflictResolutionSummary;
  }> {
    const cwd = this.getSyncDir();
    if (!(await this.hasGitRepo())) {
      logDebug("GitRepoService.pull: no .git directory, skipping");
      return { pulled: false };
    }
    await this.recoverDirtyGitState();

    const targetBranch = branch || (await this.currentBranch().catch(() => ""));
    if (!targetBranch) return { pulled: false };

    const fetched = await this.fetchSafe(cwd, auth, targetBranch);
    if (!fetched) {
      logDebug("GitRepoService.pull: remote branch not found or offline, skipping pull");
      return { pulled: false };
    }

    // Check if origin/<branch> ref exists (empty repo won't have it)
    const hasRemoteRef = await runGit(["rev-parse", "--verify", `origin/${targetBranch}`], {
      cwd,
      timeout: 5_000,
    }).then(() => true, () => false);
    if (!hasRemoteRef) {
      return { pulled: false };
    }

    const doMerge = () =>
      runGit(
        ["merge", "--no-edit", "--allow-unrelated-histories", `origin/${targetBranch}`],
        { cwd, timeout: 60_000 }
      );

    try {
      await doMerge();
      logInfo(`GitRepoService.pull: merged cleanly (branch=${targetBranch})`);
      return { pulled: true };
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);

      // Case 1: Untracked local files would be overwritten -> safely back up & compare
      if (msg.includes("untracked working tree files would be overwritten by merge")) {
        const conflicting = parseUntrackedConflicts(msg);
        if (conflicting.length > 0) {
          logInfo(`GitRepoService.pull: reconciling ${conflicting.length} untracked file(s) safely`);
          for (const rel of conflicting) {
            await reconcileUntrackedConflict(cwd, targetBranch, rel);
          }
          try {
            await doMerge();
            const restored = await applyPendingRestores(cwd);
            if (restored > 0) {
              logInfo(`GitRepoService.pull: restored ${restored} superior local file(s) after merge`);
            }
            return { pulled: true };
          } catch (retryErr) {
            // Fall through to merge-conflict resolver if tracked files also conflicted
            logDebug(`GitRepoService.pull: retry merge hit conflicts: ${retryErr instanceof Error ? retryErr.message : retryErr}`);
          }
        }
      }

      // Case 2: Tracked merge conflict -> run semantic conflict resolver
      const isMergeInProgress = await fs
        .access(path.join(cwd, ".git", "MERGE_HEAD"))
        .then(() => true, () => false);

      if (isMergeInProgress) {
        const summary = await resolveMergeConflicts(cwd, this.skillsStore);
        if (summary.allResolved) {
          await runGit(["commit", "--no-edit"], { cwd, timeout: 30_000 });
          await applyPendingRestores(cwd);
          logInfo(
            `GitRepoService.pull: auto-resolved ${summary.resolvedConversations.length} conversation conflict(s)`
          );
          return { pulled: true, conflictSummary: summary };
        }
        // Policy B: leave working tree clean so we don't corrupt main branch
        await runGit(["merge", "--abort"], { cwd, timeout: 10_000 }).catch(() => {});
        await applyPendingRestores(cwd);
        logWarn(
          `GitRepoService.pull: merge aborted due to skill/manual conflicts: ${[
            ...summary.skillConflicts,
            ...summary.unresolvedFiles,
          ].join(", ")}`
        );
        return { pulled: false, conflictSummary: summary };
      }

      logDebug(`GitRepoService.pull: skipped (non-fatal): ${msg}`);
      return { pulled: false };
    }
  }

  /**
   * Stages ONLY the paths allowed by `scope` (conversations / skills / meta),
   * preventing disabled scopes from leaking into commits.
   */
  async stageAndCommitByScope(
    message: string,
    scope: StageScope
  ): Promise<{ committed: boolean; filesChanged: number }> {
    const cwd = this.getSyncDir();
    const candidates: string[] = [];
    if (scope.includeMeta !== false) {
      candidates.push(".gitignore", ".gitattributes");
    }
    if (scope.conversations) candidates.push("conversations");
    if (scope.skills) candidates.push("skills");

    const existingPaths: string[] = [];
    for (const rel of candidates) {
      const existsOnDisk = await fs.access(path.join(cwd, rel)).then(() => true, () => false);
      const trackedInGit = existsOnDisk
        ? true
        : await runGit(["ls-files", "--", rel], { cwd, timeout: 5_000 })
            .then((r) => r.stdout.trim().length > 0)
            .catch(() => false);
      if (existsOnDisk || trackedInGit) {
        existingPaths.push(rel);
      }
    }

    if (existingPaths.length === 0) {
      return { committed: false, filesChanged: 0 };
    }

    return this.stageAndCommitPaths(message, existingPaths);
  }

  /** Stages ONLY specific repository-relative file/directory paths and commits them. */
  async stageAndCommitPaths(
    message: string,
    relPaths: string[]
  ): Promise<{ committed: boolean; filesChanged: number }> {
    const cwd = this.getSyncDir();
    if (relPaths.length === 0) {
      return { committed: false, filesChanged: 0 };
    }

    await runGit(["add", "-A", "--", ...relPaths], { cwd, timeout: 30_000 });

    const hasStaged = await runGit(["diff", "--cached", "--quiet"], { cwd, timeout: 10_000 }).then(
      () => false,
      () => true
    );
    if (!hasStaged) {
      return { committed: false, filesChanged: 0 };
    }

    const { stdout } = await runGit(["diff", "--cached", "--name-only"], { cwd, timeout: 10_000 });
    const filesChanged = stdout.trim().split(/\r?\n/).filter(Boolean).length;

    await runGit(["commit", "-m", message], { cwd, timeout: 30_000 });
    logInfo(`GitRepoService.stageAndCommitPaths: committed ${filesChanged} file(s)`);
    return { committed: true, filesChanged };
  }

  /** Returns true if local HEAD has commits not yet on `origin/<branch>` (or remote branch doesn't exist yet). */
  async hasUnpushedCommits(branch?: string): Promise<boolean> {
    const cwd = this.getSyncDir();
    if (!(await this.hasGitRepo())) return false;
    const hasHead = await runGit(["rev-parse", "HEAD"], { cwd, timeout: 5_000 }).then(
      () => true,
      () => false
    );
    if (!hasHead) return false;

    const targetBranch = branch || (await this.currentBranch());
    const hasRemote = await runGit(["rev-parse", "--verify", `origin/${targetBranch}`], {
      cwd,
      timeout: 5_000,
    }).then(() => true, () => false);
    if (!hasRemote) return true;

    const { stdout } = await runGit(["rev-list", "--count", `origin/${targetBranch}..HEAD`], {
      cwd,
      timeout: 5_000,
    });
    return Number(stdout.trim()) > 0;
  }

  /**
   * Lossless optimistic push with retry + semantic conflict resolution.
   * ZERO `--force` push:
   *  - Retries up to 3 times with jittered backoff when another machine pushed concurrently.
   *  - Conversation & skills-index.json conflicts converge automatically without losing data.
   *  - Policy B: if two machines edited the same Skill file differently, aborts main merge
   *    and pushes local commit safely to `backup/<host>-<timestamp>`.
   */
  async pushWithRetry(branch?: string, auth?: GitAuthConfig): Promise<PushResult> {
    const cwd = this.getSyncDir();
    const hasHead = await runGit(["rev-parse", "HEAD"], { cwd, timeout: 5_000 }).then(
      () => true,
      () => false
    );
    if (!hasHead) {
      logDebug("GitRepoService.pushWithRetry: no commits yet, skipping push");
      return { status: "nothing_to_push", attempts: 0 };
    }

    const targetBranch = branch || (await this.currentBranch());
    let totalAutoResolved = 0;
    const allDivergentBackups: string[] = [];

    for (let attempt = 1; attempt <= MAX_PUSH_ATTEMPTS; attempt++) {
      try {
        await runGit(["push", "-u", "origin", targetBranch], {
          cwd,
          timeout: 120_000,
          auth,
        });
        logInfo(`GitRepoService.pushWithRetry: pushed successfully on attempt ${attempt}`);
        return {
          status: "pushed",
          attempts: attempt,
          autoResolvedConversations: totalAutoResolved,
          divergentBackups: allDivergentBackups,
        };
      } catch (pushErr) {
        const pushMsg = pushErr instanceof Error ? pushErr.message : String(pushErr);
        const isRejection =
          pushMsg.includes("non-fast-forward") ||
          pushMsg.includes("fetch first") ||
          pushMsg.includes("rejected") ||
          pushMsg.includes("cannot lock ref");

        if (!isRejection) {
          throw pushErr;
        }

        logWarn(`GitRepoService.pushWithRetry: attempt ${attempt} rejected (remote updated), fetching & merging...`);
        await this.fetchSafe(cwd, auth, targetBranch);

        try {
          await runGit(
            ["merge", "--no-edit", "--allow-unrelated-histories", `origin/${targetBranch}`],
            { cwd, timeout: 60_000 }
          );
          logInfo("GitRepoService.pushWithRetry: merged remote changes cleanly, retrying push");
        } catch {
          const isMergeInProgress = await fs
            .access(path.join(cwd, ".git", "MERGE_HEAD"))
            .then(() => true, () => false);

          if (!isMergeInProgress) {
            throw pushErr;
          }

          const summary = await resolveMergeConflicts(cwd, this.skillsStore);
          totalAutoResolved += summary.resolvedConversations.length;
          allDivergentBackups.push(...summary.divergentBackups);

          if (summary.allResolved) {
            await runGit(["commit", "--no-edit"], { cwd, timeout: 30_000 });
            logInfo(
              `GitRepoService.pushWithRetry: auto-resolved conflicts (${summary.resolvedConversations.length} convs), retrying push`
            );
          } else {
            // Policy B: NEVER force-push. Abort merge on main branch and push safely to backup branch.
            await runGit(["merge", "--abort"], { cwd, timeout: 10_000 }).catch(() => {});
            const backupBranch = await this.pushBackupBranch(cwd, auth);
            if (summary.skillConflicts.length > 0) {
              return {
                status: "skill_conflict_backed_up",
                backupBranch,
                skillConflicts: summary.skillConflicts,
                unresolvedFiles: summary.unresolvedFiles,
                autoResolvedConversations: totalAutoResolved,
                divergentBackups: allDivergentBackups,
                attempts: attempt,
              };
            }
            return {
              status: "unresolved_conflict",
              backupBranch,
              unresolvedFiles: summary.unresolvedFiles,
              autoResolvedConversations: totalAutoResolved,
              divergentBackups: allDivergentBackups,
              attempts: attempt,
            };
          }
        }

        if (attempt < MAX_PUSH_ATTEMPTS) {
          const jitterMs = 400 * attempt + Math.floor(Math.random() * 600);
          await sleep(jitterMs);
        }
      }
    }

    // Exhausted retries under sustained concurrency: push to backup branch so local work is safe
    const backupBranch = await this.pushBackupBranch(cwd, auth);
    return {
      status: "unresolved_conflict",
      backupBranch,
      autoResolvedConversations: totalAutoResolved,
      divergentBackups: allDivergentBackups,
      attempts: MAX_PUSH_ATTEMPTS,
    };
  }

  private async pushBackupBranch(cwd: string, auth?: GitAuthConfig): Promise<string | undefined> {
    const backupBranch = buildBackupBranchName();
    try {
      await runGit(["push", "origin", `HEAD:refs/heads/${backupBranch}`], {
        cwd,
        timeout: 120_000,
        auth,
      });
      logWarn(`GitRepoService: pushed conflicting local commits safely to branch "${backupBranch}"`);
      return backupBranch;
    } catch (e) {
      logWarn(
        `GitRepoService: failed to push backup branch "${backupBranch}": ${e instanceof Error ? e.message : e}`
      );
      return undefined;
    }
  }

  private async fetchSafe(cwd: string, auth?: GitAuthConfig, branch?: string): Promise<boolean> {
    try {
      const args = branch ? ["fetch", "origin", branch] : ["fetch", "origin"];
      await runGit(args, { cwd, timeout: 30_000, auth });
      logDebug("GitRepoService.fetchSafe: fetched successfully");
      return true;
    } catch {
      logDebug("GitRepoService.fetchSafe: fetch failed (may be offline or empty repo)");
      return false;
    }
  }

  async currentBranch(): Promise<string> {
    const cwd = this.getSyncDir();
    const { stdout } = await runGit(["rev-parse", "--abbrev-ref", "HEAD"], {
      cwd,
      timeout: 5_000,
    });
    return stdout.trim();
  }
}

function parseUntrackedConflicts(errorMessage: string): string[] {
  const files: string[] = [];
  const lines = errorMessage.split(/\r?\n/);
  let collecting = false;
  for (const line of lines) {
    if (line.includes("would be overwritten by merge")) {
      collecting = true;
      continue;
    }
    if (collecting) {
      const trimmed = line.trim();
      if (!trimmed || trimmed.startsWith("Please") || trimmed.startsWith("Aborting")) break;
      files.push(trimmed);
    }
  }
  return files;
}
