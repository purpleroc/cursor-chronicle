import { promises as fs } from "node:fs";
import path from "node:path";
import { runGit } from "./git-auth";
import {
  areBodiesSubstantiallyDivergent,
  compareConversationCopies,
  parseFrontmatterDetailed,
  type ComparableConversationCopy,
} from "./frontmatter";
import { SkillsStore } from "./skills-store";
import { logInfo, logWarn } from "../utils/logger";

export interface ConflictResolutionSummary {
  allResolved: boolean;
  resolvedConversations: string[];
  renamedCollisions: Array<{ originalPath: string; savedAs: string }>;
  divergentBackups: string[];
  rebuiltSkillsIndex: boolean;
  /** Skill files modified differently on both machines (handled via Policy B: backup branch). */
  skillConflicts: string[];
  /** Non-conversation, non-skill files that could not be auto-resolved. */
  unresolvedFiles: string[];
}

function assertSafeRepoRelative(repoDir: string, relPath: string): string {
  const abs = path.resolve(repoDir, relPath);
  const rel = path.relative(repoDir, abs);
  if (rel.startsWith("..") || path.isAbsolute(rel)) {
    throw new Error(`Unsafe repository path: ${relPath}`);
  }
  return abs;
}

async function readGitStageText(cwd: string, stage: 1 | 2 | 3, relPath: string): Promise<string | null> {
  try {
    const { stdout } = await runGit(["show", `:${stage}:${relPath}`], { cwd, timeout: 15_000 });
    return stdout;
  } catch {
    return null;
  }
}

async function backupLocalFile(repoDir: string, category: string, relPath: string, content: string): Promise<string> {
  const stamp = new Date().toISOString().replace(/[:.]/g, "-");
  const backupAbs = path.join(repoDir, ".chronicle", category, stamp, relPath);
  await fs.mkdir(path.dirname(backupAbs), { recursive: true });
  await fs.writeFile(backupAbs, content, "utf8");
  return backupAbs;
}

function toComparable(relPath: string, raw: string): {
  comparable: ComparableConversationCopy;
  body: string;
} | null {
  const parsed = parseFrontmatterDetailed(raw);
  if (!parsed) return null;
  const parts = relPath.split("/");
  const projectName = parts.length >= 3 && parts[0] === "conversations" ? parts[1] : "general";
  const fileName = path.basename(relPath);
  const idPrefix = parsed.frontmatter.composerId.slice(0, 8);
  return {
    comparable: {
      projectName,
      relativePath: relPath,
      frontmatter: parsed.frontmatter,
      bodyLength: parsed.bodyLength,
      hasCleanFrontmatter: parsed.hasCleanFrontmatter,
      hasIdSuffix: fileName.endsWith(`-${idPrefix}.md`),
    },
    body: parsed.body,
  };
}

/**
 * Resolves Git merge conflicts semantically without ever dropping user data:
 *  - `conversations/**\/*.md`:
 *      * Same composerId -> deterministic winner via `compareConversationCopies`;
 *        if bodies diverged substantially, also saves loser to `.chronicle/conflict-backups/`.
 *      * Different composerId (filename collision) -> keeps ours in place and saves theirs
 *        with its 8-char composerId suffix so BOTH conversations survive.
 *  - `skills/skills-index.json`:
 *      * Rebuilt deterministically from the merged `skills/*\/` directory tree.
 *  - `skills/<dir>/<file>` (Policy B):
 *      * If identical or only one side changed relative to merge-base -> auto-resolved.
 *      * If both machines edited the same skill file differently -> reported in `skillConflicts`
 *        so GitRepo aborts the merge and pushes local work safely to `backup/<host>-<ts>`.
 */
export async function resolveMergeConflicts(
  repoDir: string,
  skillsStore: SkillsStore
): Promise<ConflictResolutionSummary> {
  const { stdout } = await runGit(["diff", "--name-only", "--diff-filter=U"], {
    cwd: repoDir,
    timeout: 15_000,
  });
  const conflicted = stdout
    .split(/\r?\n/)
    .map((s) => s.trim())
    .filter(Boolean);

  const summary: ConflictResolutionSummary = {
    allResolved: false,
    resolvedConversations: [],
    renamedCollisions: [],
    divergentBackups: [],
    rebuiltSkillsIndex: false,
    skillConflicts: [],
    unresolvedFiles: [],
  };

  if (conflicted.length === 0) {
    summary.allResolved = true;
    return summary;
  }

  let needsSkillsIndexRebuild = false;

  for (const relPath of conflicted) {
    if (relPath === "skills/skills-index.json") {
      needsSkillsIndexRebuild = true;
      continue;
    }

    if (relPath.startsWith("conversations/") && relPath.endsWith(".md")) {
      await resolveConversationConflict(repoDir, relPath, summary);
      continue;
    }

    if (relPath.startsWith("skills/")) {
      await resolveSkillFileConflict(repoDir, relPath, summary);
      continue;
    }

    if (relPath === ".gitignore" || relPath === ".gitattributes") {
      await resolveLineUnionFile(repoDir, relPath);
      continue;
    }

    summary.unresolvedFiles.push(relPath);
  }

  // Only rebuild & stage skills-index.json if there are no blocking conflicts
  if (summary.skillConflicts.length === 0 && summary.unresolvedFiles.length === 0) {
    if (needsSkillsIndexRebuild) {
      await skillsStore.rebuildSkillsIndexFromDisk();
      await runGit(["add", "--", "skills/skills-index.json"], { cwd: repoDir, timeout: 15_000 });
      summary.rebuiltSkillsIndex = true;
    }
    summary.allResolved = true;
  } else {
    summary.allResolved = false;
  }

  return summary;
}

async function resolveConversationConflict(
  repoDir: string,
  relPath: string,
  summary: ConflictResolutionSummary
): Promise<void> {
  const ours = await readGitStageText(repoDir, 2, relPath);
  const theirs = await readGitStageText(repoDir, 3, relPath);
  const targetAbs = assertSafeRepoRelative(repoDir, relPath);

  // One-sided modify/delete conflict: ALWAYS preserve the existing content (never drop)
  if (ours !== null && theirs === null) {
    await fs.mkdir(path.dirname(targetAbs), { recursive: true });
    await fs.writeFile(targetAbs, ours, "utf8");
    await runGit(["add", "--", relPath], { cwd: repoDir, timeout: 15_000 });
    summary.resolvedConversations.push(relPath);
    return;
  }
  if (theirs !== null && ours === null) {
    await fs.mkdir(path.dirname(targetAbs), { recursive: true });
    await fs.writeFile(targetAbs, theirs, "utf8");
    await runGit(["add", "--", relPath], { cwd: repoDir, timeout: 15_000 });
    summary.resolvedConversations.push(relPath);
    return;
  }
  if (ours === null || theirs === null) {
    summary.unresolvedFiles.push(relPath);
    return;
  }

  if (ours === theirs) {
    await fs.writeFile(targetAbs, ours, "utf8");
    await runGit(["add", "--", relPath], { cwd: repoDir, timeout: 15_000 });
    summary.resolvedConversations.push(relPath);
    return;
  }

  const parsedOurs = toComparable(relPath, ours);
  const parsedTheirs = toComparable(relPath, theirs);

  if (parsedOurs && parsedTheirs) {
    const idOurs = parsedOurs.comparable.frontmatter.composerId;
    const idTheirs = parsedTheirs.comparable.frontmatter.composerId;

    if (idOurs === idTheirs) {
      const cmp = compareConversationCopies(parsedOurs.comparable, parsedTheirs.comparable);
      const winner = cmp >= 0 ? ours : theirs;
      const loser = cmp >= 0 ? theirs : ours;

      if (areBodiesSubstantiallyDivergent(parsedOurs.body, parsedTheirs.body)) {
        const backupPath = await backupLocalFile(repoDir, "conflict-backups", relPath, loser);
        summary.divergentBackups.push(backupPath);
        logWarn(
          `ConflictResolver: divergent copies for ${idOurs}; kept primary and backed up secondary to ${backupPath}`
        );
      }

      await fs.writeFile(targetAbs, winner, "utf8");
      await runGit(["add", "--", relPath], { cwd: repoDir, timeout: 15_000 });
      summary.resolvedConversations.push(relPath);
      logInfo(`ConflictResolver: converged ${relPath} (${cmp >= 0 ? "local" : "remote"} won)`);
      return;
    }

    // Rare filename collision between TWO DIFFERENT conversations: keep BOTH!
    const stem = relPath.replace(/\.md$/i, "");
    const suffix = idTheirs.slice(0, 8);
    const altRelPath = `${stem}-${suffix}.md`;
    const altAbs = assertSafeRepoRelative(repoDir, altRelPath);

    await fs.writeFile(targetAbs, ours, "utf8");
    await fs.writeFile(altAbs, theirs, "utf8");
    await runGit(["add", "--", relPath, altRelPath], { cwd: repoDir, timeout: 15_000 });
    summary.resolvedConversations.push(relPath);
    summary.renamedCollisions.push({ originalPath: relPath, savedAs: altRelPath });
    logInfo(`ConflictResolver: preserved both colliding conversations (${relPath} & ${altRelPath})`);
    return;
  }

  // Fallback for non-frontmatter markdown: keep the longer version and back up the shorter
  const winner = ours.length >= theirs.length ? ours : theirs;
  const loser = ours.length >= theirs.length ? theirs : ours;
  const backupPath = await backupLocalFile(repoDir, "conflict-backups", relPath, loser);
  summary.divergentBackups.push(backupPath);
  await fs.writeFile(targetAbs, winner, "utf8");
  await runGit(["add", "--", relPath], { cwd: repoDir, timeout: 15_000 });
  summary.resolvedConversations.push(relPath);
}

async function resolveSkillFileConflict(
  repoDir: string,
  relPath: string,
  summary: ConflictResolutionSummary
): Promise<void> {
  const base = await readGitStageText(repoDir, 1, relPath);
  const ours = await readGitStageText(repoDir, 2, relPath);
  const theirs = await readGitStageText(repoDir, 3, relPath);
  const targetAbs = assertSafeRepoRelative(repoDir, relPath);

  // Identical content on both sides
  if (ours !== null && theirs !== null && ours === theirs) {
    await fs.mkdir(path.dirname(targetAbs), { recursive: true });
    await fs.writeFile(targetAbs, ours, "utf8");
    await runGit(["add", "--", relPath], { cwd: repoDir, timeout: 15_000 });
    return;
  }

  // Only one side changed relative to merge-base -> safe fast resolution
  if (base !== null && ours === base && theirs !== null) {
    await fs.mkdir(path.dirname(targetAbs), { recursive: true });
    await fs.writeFile(targetAbs, theirs, "utf8");
    await runGit(["add", "--", relPath], { cwd: repoDir, timeout: 15_000 });
    return;
  }
  if (base !== null && theirs === base && ours !== null) {
    await fs.mkdir(path.dirname(targetAbs), { recursive: true });
    await fs.writeFile(targetAbs, ours, "utf8");
    await runGit(["add", "--", relPath], { cwd: repoDir, timeout: 15_000 });
    return;
  }

  // Both machines genuinely modified the same skill file differently -> Policy B
  summary.skillConflicts.push(relPath);
}

async function resolveLineUnionFile(repoDir: string, relPath: string): Promise<void> {
  const ours = (await readGitStageText(repoDir, 2, relPath)) ?? "";
  const theirs = (await readGitStageText(repoDir, 3, relPath)) ?? "";
  const lines = new Set<string>();
  for (const line of [...ours.split(/\r?\n/), ...theirs.split(/\r?\n/)]) {
    const t = line.trim();
    if (t) lines.add(t);
  }
  const targetAbs = assertSafeRepoRelative(repoDir, relPath);
  await fs.writeFile(targetAbs, [...lines].join("\n") + "\n", "utf8");
  await runGit(["add", "--", relPath], { cwd: repoDir, timeout: 15_000 });
}

/**
 * Safely reconciles an untracked local file that would be overwritten by `git pull`.
 * Never blindly deletes local files: compares with remote blob, backs up replaced copy
 * to `.chronicle/recovery/`, and only lets remote overwrite when remote is strictly better.
 */
export async function reconcileUntrackedConflict(
  repoDir: string,
  remoteBranch: string,
  relPath: string
): Promise<"kept_local_backed_up" | "replaced_with_remote"> {
  const localAbs = assertSafeRepoRelative(repoDir, relPath);
  const localRaw = await fs.readFile(localAbs, "utf8").catch(() => null);
  if (localRaw === null) return "replaced_with_remote";

  let remoteRaw: string | null = null;
  try {
    const { stdout } = await runGit(["show", `origin/${remoteBranch}:${relPath}`], {
      cwd: repoDir,
      timeout: 15_000,
    });
    remoteRaw = stdout;
  } catch {
    remoteRaw = null;
  }

  // Always back up the untracked local file before unlinking so `git pull` can succeed
  await backupLocalFile(repoDir, "recovery", relPath, localRaw);

  let localWins = false;
  if (relPath.startsWith("conversations/") && relPath.endsWith(".md") && remoteRaw) {
    const l = toComparable(relPath, localRaw);
    const r = toComparable(relPath, remoteRaw);
    if (l && r && l.comparable.frontmatter.composerId === r.comparable.frontmatter.composerId) {
      localWins = compareConversationCopies(l.comparable, r.comparable) > 0;
    } else if (localRaw.length > remoteRaw.length) {
      localWins = true;
    }
  }

  await fs.unlink(localAbs).catch(() => {});

  if (localWins) {
    // Caller should restore from localRaw right after pull finishes
    const pendingRestorePath = path.join(repoDir, ".chronicle", "pending-restore", relPath);
    await fs.mkdir(path.dirname(pendingRestorePath), { recursive: true });
    await fs.writeFile(pendingRestorePath, localRaw, "utf8");
    return "kept_local_backed_up";
  }

  return "replaced_with_remote";
}

/** Restores any superior local files saved during untracked-pull reconciliation. */
export async function applyPendingRestores(repoDir: string): Promise<number> {
  const pendingRoot = path.join(repoDir, ".chronicle", "pending-restore");
  let restored = 0;

  const walk = async (dir: string): Promise<void> => {
    let entries;
    try {
      entries = await fs.readdir(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const e of entries) {
      const abs = path.join(dir, e.name);
      if (e.isDirectory()) {
        await walk(abs);
      } else if (e.isFile()) {
        const rel = path.relative(pendingRoot, abs).split(path.sep).join("/");
        const destAbs = assertSafeRepoRelative(repoDir, rel);
        const content = await fs.readFile(abs, "utf8");
        await fs.mkdir(path.dirname(destAbs), { recursive: true });
        await fs.writeFile(destAbs, content, "utf8");
        restored++;
      }
    }
  };

  await walk(pendingRoot);
  if (restored > 0) {
    await fs.rm(pendingRoot, { recursive: true, force: true }).catch(() => {});
  }
  return restored;
}
