import fs from "node:fs";
import path from "node:path";
import type { SourceKind } from "../../shared/types.js";
import { AiArchiveAdapter } from "./ai-archive-adapter.js";
import { CodexAdapter } from "./codex-adapter.js";
import { CursorChronicleAdapter } from "./cursor-adapter.js";
import { MarkdownDirAdapter } from "./markdown-adapter.js";
import type { SourceAdapter } from "./types.js";

const DAILY_MD_RE = /^\d{4}-\d{2}-\d{2}\.md$/;

const adapters: Record<SourceKind, SourceAdapter> = {
  "cursor-chronicle": new CursorChronicleAdapter(),
  "codex-home": new CodexAdapter(),
  "ai-archive": new AiArchiveAdapter(),
  "markdown-dir": new MarkdownDirAdapter(),
};

export function getSourceAdapter(kind: SourceKind): SourceAdapter {
  const adapter = adapters[kind];
  if (!adapter) {
    throw new Error(`不支持的数据源类型: ${kind}`);
  }
  return adapter;
}

export function detectSourceKind(dirPath: string): SourceKind | null {
  try {
    if (
      fs.existsSync(path.join(dirPath, "conversations")) &&
      fs.statSync(path.join(dirPath, "conversations")).isDirectory()
    ) {
      return "cursor-chronicle";
    }
    if (
      fs.existsSync(path.join(dirPath, "sessions")) &&
      (fs.existsSync(path.join(dirPath, "session_index.jsonl")) ||
        fs.existsSync(path.join(dirPath, "config.toml")) ||
        fs.existsSync(path.join(dirPath, "archived_sessions")))
    ) {
      return "codex-home";
    }

    const entries = fs.readdirSync(dirPath, { withFileTypes: true }).slice(0, 60);

    // Detect AI-Archive root (`messages-2026.ai.jsonl.gz` or `INDEX-2026.md`)
    if (
      entries.some(
        (e) =>
          e.isFile() &&
          (e.name.endsWith(".ai.jsonl.gz") || /^INDEX-\d{4}\.md$/.test(e.name))
      )
    ) {
      return "ai-archive";
    }

    // Detect AI-Archive yearly folder (`01`..`12` subdirs containing `YYYY-MM-DD.md`)
    const monthDirs = entries.filter((e) => e.isDirectory() && /^(0[1-9]|1[0-2])$/.test(e.name));
    if (monthDirs.length > 0) {
      for (const m of monthDirs.slice(0, 3)) {
        const subFiles = fs.readdirSync(path.join(dirPath, m.name)).slice(0, 10);
        if (subFiles.some((f) => DAILY_MD_RE.test(f))) {
          return "ai-archive";
        }
      }
    }

    // Detect monthly folder containing `YYYY-MM-DD.md`
    if (entries.some((e) => e.isFile() && DAILY_MD_RE.test(e.name))) {
      return "ai-archive";
    }

    if (
      entries.some(
        (e) => e.isFile() && (e.name.endsWith(".jsonl") || e.name.endsWith(".jsonl.zst"))
      )
    ) {
      return "codex-home";
    }
    if (entries.some((e) => e.isFile() && e.name.endsWith(".md"))) {
      return "markdown-dir";
    }
    for (const e of entries) {
      if (!e.isDirectory() || e.name.startsWith(".")) continue;
      const sub = fs.readdirSync(path.join(dirPath, e.name)).slice(0, 10);
      if (sub.some((f) => f.endsWith(".md"))) {
        return "cursor-chronicle";
      }
    }
  } catch {
    return null;
  }
  return null;
}
