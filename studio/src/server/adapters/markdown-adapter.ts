import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { ConversationTurn } from "../../shared/types.js";
import type {
  NormalizedConversation,
  ScannedFileDescriptor,
  SourceAdapter,
} from "./types.js";
import { parseChronicleTurns } from "./cursor-adapter.js";

export class MarkdownDirAdapter implements SourceAdapter {
  readonly kind = "markdown-dir" as const;
  readonly tool = "markdown" as const;

  listFiles(rootPath: string): ScannedFileDescriptor[] {
    const results: ScannedFileDescriptor[] = [];
    const walk = (dir: string, depth: number): void => {
      if (depth > 5) return;
      let entries: fs.Dirent[];
      try {
        entries = fs.readdirSync(dir, { withFileTypes: true });
      } catch {
        return;
      }
      for (const e of entries) {
        if (e.name.startsWith(".") || e.name === "node_modules") continue;
        const abs = path.join(dir, e.name);
        if (e.isDirectory()) {
          walk(abs, depth + 1);
        } else if (e.isFile() && e.name.endsWith(".md")) {
          try {
            const st = fs.statSync(abs);
            results.push({ filePath: abs, mtimeMs: Math.floor(st.mtimeMs), size: st.size });
          } catch {
            /* ignore */
          }
        }
      }
    };
    walk(rootPath, 0);
    return results;
  }

  parseFile(filePath: string, rootPath: string): NormalizedConversation[] {
    let raw: string;
    try {
      raw = fs.readFileSync(filePath, "utf8");
    } catch {
      return [];
    }

    const normalized = raw.replace(/\r\n/g, "\n").trim();
    if (!normalized) return [];

    const rel = path.relative(rootPath, filePath);
    const parts = rel.split(path.sep).filter(Boolean);
    const rawProjectName = parts.length >= 2 ? parts[0] : path.basename(rootPath) || "markdown";
    const fileStem = path.basename(filePath, ".md");
    const heading = normalized.match(/^#\s+(.+)$/m)?.[1]?.trim();
    const title = heading || fileStem;

    const { turns: parsedTurns, toolUseCount } = parseChronicleTurns(normalized);
    const turns: ConversationTurn[] =
      parsedTurns.length > 0
        ? parsedTurns
        : [{ role: "user", text: normalized }];

    const stat = fs.statSync(filePath);
    const createdAt = Math.floor(stat.birthtimeMs > 0 ? stat.birthtimeMs : stat.mtimeMs);
    const lastUpdatedAt = Math.floor(stat.mtimeMs);
    const externalId = crypto.createHash("sha1").update(rel).digest("hex").slice(0, 24);
    const contentHash = crypto.createHash("sha256").update(normalized).digest("hex").slice(0, 32);

    return [{
      externalId,
      sourceTool: "markdown",
      rawProjectName,
      workspacePath: null,
      gitRemote: null,
      hostname: os.hostname() || "local",
      machineId: null,
      originKind: "local",
      title,
      createdAt,
      lastUpdatedAt,
      turns,
      toolUseCount,
      charCount: normalized.length,
      contentHash,
      searchableText: normalized,
      rawMarkdown: normalized,
    }];
  }
}
