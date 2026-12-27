import { promises as fs } from "node:fs";
import { createHash } from "node:crypto";
import path from "node:path";
import type { RemoteSkillMeta } from "../models";
import { parseDescriptionFromSkillMd } from "../utils/skill-md";
import { logDebug, logWarn } from "../utils/logger";

export function isSafeSkillDirName(name: string): boolean {
  return Boolean(name)
    && name === name.trim()
    && name !== "."
    && name !== ".."
    && !name.includes("/")
    && !name.includes("\\")
    && !name.includes("\0");
}

function md5(buf: Buffer | string): string {
  return createHash("md5").update(buf).digest("hex");
}

export class SkillsStore {
  constructor(private readonly getSyncDir: () => string) {}

  skillsDir(): string {
    return path.join(this.getSyncDir(), "skills");
  }

  indexPath(): string {
    return path.join(this.skillsDir(), "skills-index.json");
  }

  syncedSkillDir(skillDirName: string): string {
    if (!isSafeSkillDirName(skillDirName)) {
      throw new Error("无效的 skill 目录名。");
    }
    return path.join(this.skillsDir(), skillDirName);
  }

  async syncedSkillExists(skillDirName: string): Promise<boolean> {
    if (!isSafeSkillDirName(skillDirName)) return false;
    try {
      await fs.access(path.join(this.syncedSkillDir(skillDirName), "SKILL.md"));
      return true;
    } catch {
      return false;
    }
  }

  async writePublishSkill(skillDirName: string, relativeFile: string, content: string): Promise<boolean> {
    const baseDir = this.syncedSkillDir(skillDirName);
    const outPath = path.resolve(baseDir, relativeFile);
    const rel = path.relative(baseDir, outPath);
    if (rel.startsWith("..") || path.isAbsolute(rel)) {
      throw new Error(`非法 skill 文件路径: ${relativeFile}`);
    }

    // Avoid dirtying mtime or writing unchanged files
    try {
      const prev = await fs.readFile(outPath, "utf8");
      if (prev === content) return false;
    } catch {
      /* new file */
    }

    await fs.mkdir(path.dirname(outPath), { recursive: true });
    await fs.writeFile(outPath, content, "utf8");
    return true;
  }

  /**
   * Removes stale files inside a skill directory that no longer exist in the local skill.
   * Only called for skills that exist on the current machine (never deletes skills from other machines).
   */
  async pruneDeletedFilesInSkill(skillDirName: string, liveRelativeFiles: string[]): Promise<number> {
    const baseDir = this.syncedSkillDir(skillDirName);
    const existing = await this.listSkillRelativeFiles(baseDir);
    const liveSet = new Set(liveRelativeFiles);
    let removed = 0;

    for (const rel of existing) {
      if (!liveSet.has(rel)) {
        const abs = path.resolve(baseDir, rel);
        try {
          await fs.unlink(abs);
          removed++;
        } catch {
          /* ignore */
        }
      }
    }
    return removed;
  }

  async readPublishSkillsIndex(): Promise<string | null> {
    try {
      return await fs.readFile(this.indexPath(), "utf8");
    } catch {
      return null;
    }
  }

  async writePublishSkillsIndex(jsonContent: string): Promise<void> {
    await fs.mkdir(this.skillsDir(), { recursive: true });
    await fs.writeFile(this.indexPath(), jsonContent, "utf8");
  }

  /**
   * Deterministically rebuilds `skills/skills-index.json` from ALL skill directories
   * currently present on disk (across all machines), preserving `updatedAt` for unchanged skills.
   * Never drops skills published by other machines and eliminates index merge conflicts.
   */
  async rebuildSkillsIndexFromDisk(): Promise<boolean> {
    const skillsRoot = this.skillsDir();
    let entries;
    try {
      entries = await fs.readdir(skillsRoot, { withFileTypes: true });
    } catch {
      return false;
    }

    const prevMap = await this.loadSkillsIndexMap();
    const metas: RemoteSkillMeta[] = [];
    let anyChanged = false;

    const dirNames = entries
      .filter((e) => e.isDirectory() && isSafeSkillDirName(e.name))
      .map((e) => e.name)
      .sort((a, b) => a.localeCompare(b));

    for (const dirName of dirNames) {
      const skillDir = path.join(skillsRoot, dirName);
      const skillMdPath = path.join(skillDir, "SKILL.md");
      try {
        await fs.access(skillMdPath);
      } catch {
        continue;
      }

      const files = await this.listSkillRelativeFiles(skillDir);
      const curHashes: Record<string, string> = {};
      for (const rel of files) {
        try {
          const buf = await fs.readFile(path.join(skillDir, rel));
          curHashes[rel] = md5(buf);
        } catch {
          continue;
        }
      }

      let description = "";
      try {
        description = parseDescriptionFromSkillMd(await fs.readFile(skillMdPath, "utf8"));
      } catch {
        description = "";
      }

      const prev = prevMap.get(dirName);
      const prevHashes = prev?.fileHashes ?? {};
      const hashesMatch =
        files.length === Object.keys(prevHashes).length &&
        files.every((f) => prevHashes[f] === curHashes[f]);
      const skillChanged = !prev || !hashesMatch || description !== (prev.description ?? "");
      if (skillChanged) anyChanged = true;

      metas.push({
        name: dirName,
        description,
        updatedAt: skillChanged
          ? new Date().toISOString()
          : (prev?.updatedAt || new Date().toISOString()),
        files,
        fileHashes: curHashes,
      });
    }

    if (metas.length !== prevMap.size) {
      anyChanged = true;
    }

    if (!anyChanged && prevMap.size > 0) {
      return false;
    }

    const nextJson = JSON.stringify({ skills: metas }, null, 2) + "\n";
    const prevRaw = await this.readPublishSkillsIndex();
    if (prevRaw === nextJson) {
      return false;
    }

    await this.writePublishSkillsIndex(nextJson);
    logDebug(`SkillsStore.rebuildSkillsIndexFromDisk: wrote ${metas.length} skills`);
    return true;
  }

  async listSyncedSkills(): Promise<RemoteSkillMeta[]> {
    const skillsRoot = this.skillsDir();
    let entries;
    try {
      entries = await fs.readdir(skillsRoot, { withFileTypes: true });
    } catch {
      return [];
    }

    const indexMap = await this.loadSkillsIndexMap();
    const skills: RemoteSkillMeta[] = [];

    for (const entry of entries) {
      if (!entry.isDirectory() || !isSafeSkillDirName(entry.name)) continue;
      const skillDir = path.join(skillsRoot, entry.name);
      const skillMd = path.join(skillDir, "SKILL.md");
      try {
        await fs.access(skillMd);
      } catch {
        continue;
      }

      const existing = indexMap.get(entry.name);
      const files = existing?.files?.length
        ? existing.files
        : await this.listSkillRelativeFiles(skillDir);
      let description = existing?.description || "";
      if (!description) {
        try {
          description = parseDescriptionFromSkillMd(await fs.readFile(skillMd, "utf8"));
        } catch {
          /* ignore unreadable SKILL.md */
        }
      }

      skills.push({
        name: entry.name,
        description,
        updatedAt: existing?.updatedAt || "",
        files,
        fileHashes: existing?.fileHashes,
      });
    }

    skills.sort((a, b) => a.name.localeCompare(b.name));
    logDebug(`SkillsStore.listSyncedSkills: found ${skills.length} skills in ${skillsRoot}`);
    return skills;
  }

  async readSyncedSkillFiles(
    skillDirName: string
  ): Promise<Array<{ relativePath: string; content: Uint8Array }>> {
    if (!(await this.syncedSkillExists(skillDirName))) return [];
    const skillDir = this.syncedSkillDir(skillDirName);
    const relativePaths = await this.listSkillRelativeFiles(skillDir);
    const files: Array<{ relativePath: string; content: Uint8Array }> = [];
    for (const rel of relativePaths) {
      try {
        files.push({
          relativePath: rel,
          content: await fs.readFile(path.join(skillDir, rel)),
        });
      } catch {
        continue;
      }
    }
    return files;
  }

  private async loadSkillsIndexMap(): Promise<Map<string, RemoteSkillMeta>> {
    const map = new Map<string, RemoteSkillMeta>();
    const raw = await this.readPublishSkillsIndex();
    if (!raw) return map;
    try {
      const parsed = JSON.parse(raw) as { skills?: RemoteSkillMeta[] };
      if (Array.isArray(parsed.skills)) {
        for (const s of parsed.skills) {
          if (s?.name) map.set(s.name, s);
        }
      }
    } catch {
      logWarn("SkillsStore: corrupted skills-index.json, ignoring");
    }
    return map;
  }

  async listSkillRelativeFiles(skillDir: string): Promise<string[]> {
    const files: string[] = [];
    const walk = async (current: string): Promise<void> => {
      const entries = await fs.readdir(current, { withFileTypes: true });
      for (const entry of entries) {
        const abs = path.join(current, entry.name);
        if (entry.isDirectory()) {
          await walk(abs);
        } else if (entry.isFile()) {
          files.push(path.relative(skillDir, abs).split(path.sep).join("/"));
        }
      }
    };
    try {
      await walk(skillDir);
    } catch {
      return [];
    }
    return files.sort();
  }
}
