import { promises as fs } from "node:fs";
import path from "node:path";
import {
  compareConversationCopies,
  parseFrontmatterDetailed,
  type ChronicleFrontmatter,
} from "./frontmatter";
import { logInfo, logWarn } from "../utils/logger";

export interface ScannedConversationFile {
  projectName: string;
  filePath: string;
  relativePath: string;
  frontmatter: ChronicleFrontmatter;
  bodyLength: number;
  fileSize: number;
  hasCleanFrontmatter: boolean;
  hasIdSuffix: boolean;
}

export interface DeduplicateGroupPlan {
  composerId: string;
  keep: { relativePath: string; lastUpdatedAt: number; bodyLength: number };
  remove: Array<{
    filePath: string;
    relativePath: string;
    lastUpdatedAt: number;
    bodyLength: number;
    fileSize: number;
  }>;
}

export interface DeduplicatePlan {
  totalFilesScanned: number;
  uniqueSessions: number;
  duplicateGroups: number;
  filesToRemove: number;
  bytesToReclaim: number;
  groups: DeduplicateGroupPlan[];
}

export function toPosixRelative(rootDir: string, absPath: string): string {
  return path.relative(rootDir, absPath).split(path.sep).join("/");
}

export async function scanConversationFiles(syncDir: string): Promise<ScannedConversationFile[]> {
  const root = path.join(syncDir, "conversations");
  const out: ScannedConversationFile[] = [];

  let projectDirs: string[] = [];
  try {
    const entries = await fs.readdir(root, { withFileTypes: true });
    projectDirs = entries.filter((e) => e.isDirectory()).map((e) => e.name);
  } catch {
    return [];
  }

  for (const proj of projectDirs) {
    const pdir = path.join(root, proj);
    let files: string[] = [];
    try {
      files = (await fs.readdir(pdir)).filter((f) => f.endsWith(".md"));
    } catch {
      continue;
    }
    for (const f of files) {
      const filePath = path.join(pdir, f);
      try {
        const [raw, stat] = await Promise.all([
          fs.readFile(filePath, "utf8"),
          fs.stat(filePath),
        ]);
        const parsed = parseFrontmatterDetailed(raw);
        if (!parsed) continue;
        const idPrefix = parsed.frontmatter.composerId.slice(0, 8);
        out.push({
          projectName: proj,
          filePath,
          relativePath: toPosixRelative(syncDir, filePath),
          frontmatter: parsed.frontmatter,
          bodyLength: parsed.bodyLength,
          fileSize: stat.size,
          hasCleanFrontmatter: parsed.hasCleanFrontmatter,
          hasIdSuffix: f.endsWith(`-${idPrefix}.md`),
        });
      } catch {
        continue;
      }
    }
  }

  return out;
}

export async function planDeduplicate(syncDir: string): Promise<DeduplicatePlan> {
  const scanned = await scanConversationFiles(syncDir);
  const byId = new Map<string, ScannedConversationFile[]>();

  for (const item of scanned) {
    const cid = item.frontmatter.composerId;
    const list = byId.get(cid);
    if (list) list.push(item);
    else byId.set(cid, [item]);
  }

  const groups: DeduplicateGroupPlan[] = [];
  let filesToRemove = 0;
  let bytesToReclaim = 0;

  for (const [composerId, files] of byId.entries()) {
    if (files.length < 2) continue;
    files.sort((a, b) => compareConversationCopies(b, a));
    const keep = files[0];
    const remove = files.slice(1);
    filesToRemove += remove.length;
    for (const r of remove) bytesToReclaim += r.fileSize;

    groups.push({
      composerId,
      keep: {
        relativePath: keep.relativePath,
        lastUpdatedAt: keep.frontmatter.lastUpdatedAt,
        bodyLength: keep.bodyLength,
      },
      remove: remove.map((r) => ({
        filePath: r.filePath,
        relativePath: r.relativePath,
        lastUpdatedAt: r.frontmatter.lastUpdatedAt,
        bodyLength: r.bodyLength,
        fileSize: r.fileSize,
      })),
    });
  }

  return {
    totalFilesScanned: scanned.length,
    uniqueSessions: byId.size,
    duplicateGroups: groups.length,
    filesToRemove,
    bytesToReclaim,
    groups,
  };
}

export async function executeDeduplicate(
  syncDir: string,
  plan: DeduplicatePlan
): Promise<{ removed: number; failed: number }> {
  let removed = 0;
  let failed = 0;
  const touchedDirs = new Set<string>();

  for (const group of plan.groups) {
    const keepAbs = path.resolve(syncDir, group.keep.relativePath);
    const keepExists = await fs.access(keepAbs).then(() => true, () => false);
    if (!keepExists) {
      logWarn(`Deduplicate: kept file missing for ${group.composerId}, skipping group`);
      failed += group.remove.length;
      continue;
    }

    for (const dup of group.remove) {
      if (path.resolve(dup.filePath) === keepAbs) continue;
      try {
        await fs.unlink(dup.filePath);
        touchedDirs.add(path.dirname(dup.filePath));
        removed++;
      } catch (e) {
        logWarn(
          `Deduplicate: failed to unlink ${dup.relativePath}: ${e instanceof Error ? e.message : e}`
        );
        failed++;
      }
    }
  }

  for (const dir of touchedDirs) {
    try {
      const remaining = await fs.readdir(dir);
      if (remaining.length === 0) {
        await fs.rmdir(dir);
      }
    } catch {
      /* ignore */
    }
  }

  logInfo(`Deduplicate: removed ${removed} duplicate files (${failed} failed)`);
  return { removed, failed };
}
