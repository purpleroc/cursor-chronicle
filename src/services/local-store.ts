import { promises as fs } from "node:fs";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { expandUserPath } from "../utils/local-path";
import { buildConversationFilename, sanitizeFilenamePart } from "../utils/file-naming";
import { logDebug, logInfo } from "../utils/logger";
import type { ComposerMeta } from "./composer-db-reader";
import {
  compareConversationCopies,
  extractRemoteHostFromUri,
  FRONTMATTER_VERSION,
  getLocalHostname,
  parseFrontmatter,
  parseFrontmatterDetailed,
  serializeFrontmatter,
  type ChronicleFrontmatter,
  type ComparableConversationCopy,
  type ConversationOrigin,
  type ConversationSource,
} from "./frontmatter";
import {
  executeDeduplicate,
  planDeduplicate,
  scanConversationFiles,
  toPosixRelative,
  type DeduplicatePlan,
  type ScannedConversationFile,
} from "./conversation-dedup";
import { isSafeSkillDirName, SkillsStore } from "./skills-store";
import { GitRepoService } from "./git-repo";

export {
  isSafeSkillDirName,
  parseFrontmatter,
  type ChronicleFrontmatter,
  type ConversationOrigin,
  type ConversationSource,
  type DeduplicatePlan,
};

export interface LocalConversationEntry {
  projectName: string;
  filePath: string;
  displayName: string;
  frontmatter: ChronicleFrontmatter;
}

interface ChronicleIndexEntry {
  relativePath: string;
  lastUpdatedAt: number;
  bodyLength?: number;
  origin?: ConversationOrigin;
}

interface ChronicleIndex {
  conversations: Record<string, ChronicleIndexEntry>;
}

export class LocalStore {
  private syncSubdir = "local";
  private indexCache: ChronicleIndex | null = null;
  readonly skills: SkillsStore;
  readonly git: GitRepoService;

  constructor(private readonly getRootPath: () => string) {
    this.skills = new SkillsStore(() => this.getSyncDir());
    this.git = new GitRepoService(() => this.getSyncDir(), this.skills);
  }

  /** Plugin home directory (e.g. ~/.cursor-chronicle). */
  getRoot(): string {
    return expandUserPath(this.getRootPath().trim() || "~/.cursor-chronicle");
  }

  setSyncSubdir(name: string): void {
    const next = sanitizeFilenamePart(name) || "local";
    if (next !== this.syncSubdir) {
      this.syncSubdir = next;
      this.indexCache = null;
    }
    logDebug(`LocalStore.setSyncSubdir: ${this.syncSubdir}`);
  }

  getSyncSubdir(): string {
    return this.syncSubdir;
  }

  /** Git-synced subdirectory (e.g. ~/.cursor-chronicle/<repo-name>). */
  getSyncDir(): string {
    return path.join(this.getRoot(), this.syncSubdir);
  }

  /** Non-synced local runtime metadata folder inside the active sync dir. */
  metaDir(): string {
    return path.join(this.getSyncDir(), ".chronicle");
  }

  conversationsDir(): string {
    return path.join(this.getSyncDir(), "conversations");
  }

  private indexPath(): string {
    return path.join(this.metaDir(), "index.json");
  }

  private legacyIndexPath(): string {
    return path.join(this.getSyncDir(), "chronicle-index.json");
  }

  async init(): Promise<void> {
    await fs.mkdir(this.conversationsDir(), { recursive: true });
    await fs.mkdir(this.metaDir(), { recursive: true });

    const gitignore = path.join(this.getSyncDir(), ".gitignore");
    const requiredEntries = [".DS_Store", ".chronicle/", "chronicle-index.json"];
    try {
      const existing = await fs.readFile(gitignore, "utf8");
      const lines = existing.split(/\r?\n/).map((l) => l.trim());
      const missing = requiredEntries.filter((e) => !lines.includes(e));
      if (missing.length > 0) {
        await fs.writeFile(
          gitignore,
          existing.trimEnd() + "\n" + missing.join("\n") + "\n",
          "utf8"
        );
      }
    } catch {
      await fs.writeFile(gitignore, requiredEntries.join("\n") + "\n", "utf8");
    }

    // Force LF in the sync repo to avoid Windows \r\n issues in frontmatter parsing
    const gitattributes = path.join(this.getSyncDir(), ".gitattributes");
    try {
      await fs.access(gitattributes);
    } catch {
      await fs.writeFile(gitattributes, "* text=auto eol=lf\n", "utf8");
    }

    // Migrate legacy root chronicle-index.json into .chronicle/index.json once
    const hasNewIdx = await fs.access(this.indexPath()).then(() => true, () => false);
    if (!hasNewIdx) {
      const legacyRaw = await fs.readFile(this.legacyIndexPath(), "utf8").catch(() => null);
      if (legacyRaw) {
        await fs.writeFile(this.indexPath(), legacyRaw, "utf8");
      } else {
        const empty: ChronicleIndex = { conversations: {} };
        await fs.writeFile(this.indexPath(), JSON.stringify(empty, null, 2), "utf8");
      }
    }
  }

  private async loadIndex(): Promise<ChronicleIndex> {
    if (this.indexCache) return this.indexCache;
    try {
      const raw = await fs.readFile(this.indexPath(), "utf8");
      const p = JSON.parse(raw) as ChronicleIndex;
      this.indexCache = { conversations: p.conversations ?? {} };
      return this.indexCache;
    } catch {
      this.indexCache = { conversations: {} };
      return this.indexCache;
    }
  }

  private async saveIndex(idx: ChronicleIndex): Promise<void> {
    this.indexCache = idx;
    await fs.mkdir(this.metaDir(), { recursive: true });
    await fs.writeFile(this.indexPath(), JSON.stringify(idx, null, 2), "utf8");
  }

  /**
   * Reconciles `.chronicle/index.json` against actual `.md` files on disk so that:
   *  - Fresh clones / secondary machines never recreate existing conversations as duplicates.
   *  - Deleted files are pruned from the index and re-collected cleanly.
   *  - Each composerId points to its single best existing file.
   */
  async hydrateIndex(): Promise<ChronicleIndex> {
    await this.init();
    const scanned = await scanConversationFiles(this.getSyncDir());
    const bestById = new Map<string, ScannedConversationFile>();

    for (const item of scanned) {
      const cid = item.frontmatter.composerId;
      const prev = bestById.get(cid);
      if (!prev || compareConversationCopies(item, prev) > 0) {
        bestById.set(cid, item);
      }
    }

    const reconciled: ChronicleIndex = { conversations: {} };
    for (const [cid, best] of bestById.entries()) {
      reconciled.conversations[cid] = {
        relativePath: best.relativePath,
        lastUpdatedAt: best.frontmatter.lastUpdatedAt,
        bodyLength: best.bodyLength,
        origin: best.frontmatter.origin,
      };
    }

    await this.saveIndex(reconciled);
    logDebug(
      `LocalStore.hydrateIndex: indexed ${bestById.size} unique conversations from ${scanned.length} files`
    );
    return reconciled;
  }

  async flushIndex(): Promise<void> {
    if (this.indexCache) {
      await this.saveIndex(this.indexCache);
    }
  }

  async shouldSkipConversation(meta: ComposerMeta): Promise<boolean> {
    const idx = await this.loadIndex();
    const entry = idx.conversations[meta.composerId];
    if (!entry) return false;
    if (entry.lastUpdatedAt < meta.lastUpdatedAt) return false;
    const absPath = path.resolve(this.getSyncDir(), entry.relativePath);
    return fs.access(absPath).then(() => true, () => false);
  }

  async shouldSkipJsonl(sessionId: string, lastUpdatedAt: number): Promise<boolean> {
    const idx = await this.loadIndex();
    const entry = idx.conversations[sessionId];
    if (!entry) return false;
    // Never let a raw JSONL re-scan overwrite an already-captured SQLite copy unless strictly newer by > 60s
    if (entry.origin === "sqlite" && lastUpdatedAt <= entry.lastUpdatedAt + 60_000) {
      const absPath = path.resolve(this.getSyncDir(), entry.relativePath);
      if (await fs.access(absPath).then(() => true, () => false)) {
        return true;
      }
    }
    if (entry.lastUpdatedAt < lastUpdatedAt) return false;
    const absPath = path.resolve(this.getSyncDir(), entry.relativePath);
    return fs.access(absPath).then(() => true, () => false);
  }

  /**
   * Writes or updates a conversation Markdown file with anti-downgrade protection:
   *  - Reuses the existing file path for the same `composerId` (no duplicate spawning).
   *  - Compares incoming content against any existing copy via `compareConversationCopies`;
   *    refuses to overwrite a more complete or higher-quality copy (critical when two
   *    laptops share the same Remote-SSH host).
   *  - Preserves original `chronicleHostname` on in-place updates to eliminate noisy cross-host diffs.
   * Returns the written file path, or `null` if skipped to prevent downgrade.
   */
  async writeConversation(
    projectName: string,
    createdAt: Date,
    title: string,
    meta: ComposerMeta,
    bodyMarkdown: string,
    source?: ConversationSource,
    deferIndexSave = false,
    origin: ConversationOrigin = "sqlite",
    remoteHost?: string
  ): Promise<string | null> {
    await this.init();
    const safeProject = sanitizeFilenamePart(projectName);
    const targetDir = path.join(this.conversationsDir(), safeProject);
    await fs.mkdir(targetDir, { recursive: true });

    const idx = await this.loadIndex();
    const existingEntry = idx.conversations[meta.composerId];
    let filePath: string | null = null;
    let obsoletePath: string | null = null;
    let preservedHostname: string | undefined;
    let preservedRemoteHost: string | undefined;

    const candidateRemoteHost = remoteHost || extractRemoteHostFromUri(meta.workspaceUri);
    const trimmedBodyLen = bodyMarkdown.trim().length;

    if (existingEntry?.relativePath) {
      const existingAbs = path.resolve(this.getSyncDir(), existingEntry.relativePath);
      const existingRaw = await fs.readFile(existingAbs, "utf8").catch(() => null);
      if (existingRaw !== null) {
        const parsedExisting = parseFrontmatterDetailed(existingRaw);
        const existingProject = path.basename(path.dirname(existingAbs));

        if (parsedExisting) {
          preservedHostname = parsedExisting.frontmatter.hostname || undefined;
          preservedRemoteHost = parsedExisting.frontmatter.remoteHost || undefined;

          const idPrefix = meta.composerId.slice(0, 8);
          const existingComp: ComparableConversationCopy = {
            projectName: existingProject,
            relativePath: existingEntry.relativePath,
            frontmatter: parsedExisting.frontmatter,
            bodyLength: parsedExisting.bodyLength,
            hasCleanFrontmatter: parsedExisting.hasCleanFrontmatter,
            hasIdSuffix: path.basename(existingAbs).endsWith(`-${idPrefix}.md`),
          };

          const incomingComp: ComparableConversationCopy = {
            projectName: safeProject,
            relativePath: existingEntry.relativePath,
            frontmatter: {
              version: FRONTMATTER_VERSION,
              composerId: meta.composerId,
              lastUpdatedAt: meta.lastUpdatedAt,
              workspaceUri: meta.workspaceUri,
              workspacePath: meta.workspacePath,
              source: source || "local",
              hostname: preservedHostname || getLocalHostname(),
              remoteHost: candidateRemoteHost || preservedRemoteHost,
              origin,
            },
            bodyLength: trimmedBodyLen,
            hasCleanFrontmatter: true,
            hasIdSuffix: true,
          };

          // Anti-downgrade guard: never replace a superior existing copy with an inferior one
          if (compareConversationCopies(incomingComp, existingComp) <= 0) {
            logDebug(
              `LocalStore.writeConversation: skipped downgrade for ${meta.composerId} (existing=${existingComp.bodyLength}B/${existingComp.frontmatter.origin ?? "?"} vs incoming=${trimmedBodyLen}B/${origin})`
            );
            return null;
          }
        }

        const upgradingFromUnknown =
          (existingProject === "unknown" || existingProject === "general") &&
          safeProject !== "unknown" &&
          safeProject !== "general";

        if (upgradingFromUnknown) {
          obsoletePath = existingAbs;
        } else {
          filePath = existingAbs;
        }
      }
    }

    if (!filePath) {
      const baseName = buildConversationFilename(createdAt, title);
      const stem = baseName.replace(/\.md$/i, "");
      const idSuffix = meta.composerId.slice(0, 8);
      const deterministicName = stem.endsWith(`-${idSuffix}`)
        ? `${stem}.md`
        : `${stem}-${idSuffix}.md`;
      filePath = path.join(targetDir, deterministicName);
    }

    const fm: ChronicleFrontmatter = {
      version: FRONTMATTER_VERSION,
      composerId: meta.composerId,
      lastUpdatedAt: meta.lastUpdatedAt,
      workspaceUri: meta.workspaceUri,
      workspacePath: meta.workspacePath,
      source: source || "local",
      hostname: preservedHostname || getLocalHostname(),
      remoteHost: candidateRemoteHost || preservedRemoteHost,
      origin,
    };

    const full = serializeFrontmatter(fm) + "\n\n" + bodyMarkdown;
    await fs.writeFile(filePath, full, "utf8");

    if (obsoletePath && obsoletePath !== filePath) {
      await fs.unlink(obsoletePath).catch(() => {});
    }

    idx.conversations[meta.composerId] = {
      relativePath: toPosixRelative(this.getSyncDir(), filePath),
      lastUpdatedAt: meta.lastUpdatedAt,
      bodyLength: trimmedBodyLen,
      origin,
    };
    this.indexCache = idx;
    if (!deferIndexSave) {
      await this.saveIndex(idx);
    }
    return filePath;
  }

  async writeConversationFromJsonl(
    projectName: string,
    createdAt: Date,
    title: string,
    sessionId: string,
    lastUpdatedAt: number,
    workspaceUri: string | undefined,
    workspacePath: string | undefined,
    bodyMarkdown: string,
    source?: ConversationSource,
    deferIndexSave = false,
    remoteHost?: string
  ): Promise<string | null> {
    const meta: ComposerMeta = {
      composerId: sessionId,
      name: title,
      createdAt: createdAt.getTime(),
      lastUpdatedAt,
      mode: "agent",
      workspaceUri,
      workspacePath,
    };
    return this.writeConversation(
      projectName,
      createdAt,
      title,
      meta,
      bodyMarkdown,
      source,
      deferIndexSave,
      "jsonl",
      remoteHost
    );
  }

  async readFileText(absPath: string): Promise<string> {
    return fs.readFile(absPath, "utf8");
  }

  async planDeduplicateConversations(): Promise<DeduplicatePlan> {
    await this.init();
    return planDeduplicate(this.getSyncDir());
  }

  async executeDeduplicateConversations(
    plan: DeduplicatePlan
  ): Promise<{ removed: number; failed: number }> {
    const res = await executeDeduplicate(this.getSyncDir(), plan);
    await this.hydrateIndex();
    return res;
  }

  async listConversations(): Promise<LocalConversationEntry[]> {
    await this.init();
    const scanned = await scanConversationFiles(this.getSyncDir());
    const out: LocalConversationEntry[] = scanned.map((s) => ({
      projectName: s.projectName,
      filePath: s.filePath,
      displayName: path.basename(s.filePath).replace(/\.md$/i, ""),
      frontmatter: s.frontmatter,
    }));
    out.sort((a, b) => b.frontmatter.lastUpdatedAt - a.frontmatter.lastUpdatedAt);
    return out;
  }

  async importConversationFile(
    projectName: string,
    fileName: string,
    content: string
  ): Promise<string> {
    await this.init();
    const safeProject = sanitizeFilenamePart(projectName);
    const dir = path.join(this.conversationsDir(), safeProject);
    await fs.mkdir(dir, { recursive: true });

    const existingFm = parseFrontmatter(content);
    let finalContent: string;
    let composerId: string;
    let lastUpdatedAt: number;

    if (existingFm) {
      finalContent = content;
      composerId = existingFm.composerId;
      lastUpdatedAt = existingFm.lastUpdatedAt;
    } else {
      composerId = randomUUID();
      lastUpdatedAt = Date.now();
      const fm: ChronicleFrontmatter = {
        version: FRONTMATTER_VERSION,
        composerId,
        lastUpdatedAt,
        source: "local",
        hostname: getLocalHostname(),
        origin: "import",
      };
      finalContent = serializeFrontmatter(fm) + "\n\n" + content;
    }

    const safeName = fileName.endsWith(".md") ? fileName : fileName + ".md";
    const filePath = path.join(dir, safeName);
    await fs.writeFile(filePath, finalContent, "utf8");

    const idx = await this.loadIndex();
    idx.conversations[composerId] = {
      relativePath: toPosixRelative(this.getSyncDir(), filePath),
      lastUpdatedAt,
      origin: "import",
    };
    await this.saveIndex(idx);
    logInfo(`LocalStore.importConversationFile: imported ${safeName} to ${safeProject}`);
    return filePath;
  }

  /**
   * Checks whether an orphan `~/.cursor-chronicle/local/conversations` directory contains
   * Markdown files after the user switches to a named GitHub repository directory.
   */
  async countOrphanLocalConversations(): Promise<number> {
    if (this.syncSubdir === "local") return 0;
    const orphanRoot = path.join(this.getRoot(), "local");
    const scanned = await scanConversationFiles(orphanRoot);
    return scanned.length;
  }

  /**
   * Losslessly copies conversations from the orphan `~/.cursor-chronicle/local/` folder
   * into the active repo sync dir (without overwriting superior copies), then archives
   * `local/` to `local.migrated-<ts>` so Studio won't double-scan it.
   */
  async migrateOrphanLocalConversations(): Promise<{ copied: number; skipped: number }> {
    if (this.syncSubdir === "local") return { copied: 0, skipped: 0 };
    const orphanRoot = path.join(this.getRoot(), "local");
    const orphanFiles = await scanConversationFiles(orphanRoot);
    if (orphanFiles.length === 0) return { copied: 0, skipped: 0 };

    await this.hydrateIndex();
    const idx = await this.loadIndex();
    let copied = 0;
    let skipped = 0;

    for (const item of orphanFiles) {
      const existing = idx.conversations[item.frontmatter.composerId];
      if (existing) {
        const existingAbs = path.resolve(this.getSyncDir(), existing.relativePath);
        const existingRaw = await fs.readFile(existingAbs, "utf8").catch(() => null);
        const parsed = existingRaw ? parseFrontmatterDetailed(existingRaw) : null;
        if (parsed) {
          const existingComp: ComparableConversationCopy = {
            projectName: path.basename(path.dirname(existingAbs)),
            relativePath: existing.relativePath,
            frontmatter: parsed.frontmatter,
            bodyLength: parsed.bodyLength,
            hasCleanFrontmatter: parsed.hasCleanFrontmatter,
            hasIdSuffix: path.basename(existingAbs).endsWith(`-${item.frontmatter.composerId.slice(0, 8)}.md`),
          };
          if (compareConversationCopies(item, existingComp) <= 0) {
            skipped++;
            continue;
          }
        }
      }

      const targetDir = path.join(this.conversationsDir(), sanitizeFilenamePart(item.projectName));
      await fs.mkdir(targetDir, { recursive: true });
      const targetPath = path.join(targetDir, path.basename(item.filePath));
      await fs.copyFile(item.filePath, targetPath);
      copied++;
    }

    await this.hydrateIndex();
    const archivedDir = path.join(this.getRoot(), `.local-migrated-${Date.now()}`);
    await fs.rename(orphanRoot, archivedDir).catch(() => {});
    logInfo(`LocalStore.migrateOrphanLocalConversations: copied=${copied}, skipped=${skipped}`);
    return { copied, skipped };
  }

  toRepoRelativePath(absPath: string): string {
    return toPosixRelative(this.getSyncDir(), absPath);
  }
}
