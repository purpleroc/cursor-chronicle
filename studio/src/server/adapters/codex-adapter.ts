import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { decompress } from "fzstd";
import type { ConversationTurn } from "../../shared/types.js";
import { stripInjectionNoise } from "../services/sanitizer.js";
import type {
  NormalizedConversation,
  ScannedFileDescriptor,
  SourceAdapter,
} from "./types.js";

interface CodexIndexEntry {
  id: string;
  thread_name?: string;
  updated_at?: string;
}

export class CodexAdapter implements SourceAdapter {
  readonly kind = "codex-home" as const;
  readonly tool = "codex" as const;

  private indexCache = new Map<string, { mtimeMs: number; map: Map<string, CodexIndexEntry> }>();

  listFiles(rootPath: string): ScannedFileDescriptor[] {
    const dirsToScan: string[] = [];
    const sessionsDir = path.join(rootPath, "sessions");
    const archivedDir = path.join(rootPath, "archived_sessions");

    if (fs.existsSync(sessionsDir)) dirsToScan.push(sessionsDir);
    if (fs.existsSync(archivedDir)) dirsToScan.push(archivedDir);
    if (dirsToScan.length === 0) dirsToScan.push(rootPath);

    const results: ScannedFileDescriptor[] = [];
    const walk = (dir: string, depth: number): void => {
      if (depth > 6) return;
      let entries: fs.Dirent[];
      try {
        entries = fs.readdirSync(dir, { withFileTypes: true });
      } catch {
        return;
      }
      for (const e of entries) {
        if (e.name.startsWith(".")) continue;
        const abs = path.join(dir, e.name);
        if (e.isDirectory()) {
          walk(abs, depth + 1);
        } else if (
          e.isFile() &&
          (e.name.endsWith(".jsonl") || e.name.endsWith(".jsonl.zst")) &&
          e.name !== "session_index.jsonl" &&
          e.name !== "history.jsonl"
        ) {
          try {
            const st = fs.statSync(abs);
            results.push({ filePath: abs, mtimeMs: Math.floor(st.mtimeMs), size: st.size });
          } catch {
            /* ignore */
          }
        }
      }
    };

    for (const d of dirsToScan) walk(d, 0);
    return results;
  }

  parseFile(filePath: string, rootPath: string): NormalizedConversation[] {
    let rawText: string;
    try {
      if (filePath.endsWith(".zst")) {
        const compressed = fs.readFileSync(filePath);
        const decompressed = decompress(compressed);
        rawText = Buffer.from(decompressed).toString("utf8");
      } else {
        rawText = fs.readFileSync(filePath, "utf8");
      }
    } catch {
      return [];
    }

    const lines = rawText.split(/\r?\n/);
    let sessionId = "";
    let cwd: string | null = null;
    let firstTs = 0;
    let lastTs = 0;
    let originator = "Codex";
    let toolUseCount = 0;
    const turns: ConversationTurn[] = [];

    for (const line of lines) {
      if (!line.trim()) continue;
      let obj: Record<string, unknown>;
      try {
        obj = JSON.parse(line) as Record<string, unknown>;
      } catch {
        continue;
      }

      const lineTs = typeof obj.timestamp === "string" ? Date.parse(obj.timestamp) : NaN;
      if (!Number.isNaN(lineTs)) {
        if (!firstTs || lineTs < firstTs) firstTs = lineTs;
        if (lineTs > lastTs) lastTs = lineTs;
      }

      const type = obj.type;
      const payload = (obj.payload ?? {}) as Record<string, unknown>;

      if (type === "session_meta") {
        sessionId =
          String(payload.id || payload.session_id || sessionId || "").trim();
        if (typeof payload.cwd === "string" && payload.cwd.trim()) {
          cwd = payload.cwd.trim();
        }
        if (typeof payload.originator === "string" && payload.originator.trim()) {
          originator = payload.originator.trim();
        }
        if (typeof payload.timestamp === "string") {
          const metaTs = Date.parse(payload.timestamp);
          if (!Number.isNaN(metaTs) && (!firstTs || metaTs < firstTs)) firstTs = metaTs;
        }
        continue;
      }

      if (type === "turn_context" && !cwd && typeof payload.cwd === "string" && payload.cwd.trim()) {
        cwd = payload.cwd.trim();
        continue;
      }

      if (type !== "response_item") continue;

      const pType = payload.type;
      if (pType === "custom_tool_call" || pType === "function_call") {
        toolUseCount += 1;
        const toolName = String(payload.name || "tool");
        const previewSource =
          typeof payload.input === "string"
            ? payload.input
            : typeof payload.arguments === "string"
              ? payload.arguments
              : "";
        const lastTurn = turns[turns.length - 1];
        if (lastTurn && lastTurn.role === "assistant") {
          if (!lastTurn.tools) lastTurn.tools = [];
          if (lastTurn.tools.length < 30) {
            lastTurn.tools.push({ name: toolName, preview: previewSource.slice(0, 220) });
          }
        }
        continue;
      }

      if (pType === "message") {
        const role = payload.role === "user" ? "user" : payload.role === "assistant" ? "assistant" : null;
        if (!role) continue;
        const contentItems = Array.isArray(payload.content)
          ? (payload.content as Array<Record<string, unknown>>)
          : [];
        const textParts: string[] = [];
        for (const item of contentItems) {
          if (
            (item.type === "input_text" || item.type === "output_text" || item.type === "text") &&
            typeof item.text === "string"
          ) {
            textParts.push(item.text);
          }
        }
        const cleaned = cleanCodexText(textParts.join("\n"));
        if (!cleaned) continue;

        turns.push({
          role,
          timestamp: typeof obj.timestamp === "string" ? obj.timestamp : undefined,
          text: cleaned,
        });
      }
    }

    if (turns.length === 0) return [];

    const stat = fs.statSync(filePath);
    const fileStem = path.basename(filePath).replace(/\.jsonl(\.zst)?$/i, "");
    const externalId = sessionId || fileStem;
    const indexMap = this.loadSessionIndex(rootPath);
    const idxEntry = indexMap.get(externalId);

    const firstUserText = turns.find((t) => t.role === "user")?.text || "";
    const title =
      idxEntry?.thread_name?.trim() ||
      firstUserText.replace(/\s+/g, " ").trim().slice(0, 64) ||
      fileStem;

    const createdAt = firstTs || Math.floor(stat.birthtimeMs || stat.mtimeMs);
    const idxUpdated = idxEntry?.updated_at ? Date.parse(idxEntry.updated_at) : NaN;
    const lastUpdatedAt = Math.max(
      lastTs || 0,
      !Number.isNaN(idxUpdated) ? idxUpdated : 0,
      Math.floor(stat.mtimeMs)
    );

    const rawProjectName = cwd
      ? path.basename(cwd.replace(/\/+$/, "")) || "codex-general"
      : "codex-general";

    const searchableText = turns
      .map((t) => `${t.role === "user" ? "User" : "Assistant"}: ${t.text}`)
      .join("\n\n");

    const rawMarkdown = renderTurnsAsMarkdown(title, createdAt, turns, originator);
    const contentHash = crypto
      .createHash("sha256")
      .update(searchableText)
      .digest("hex")
      .slice(0, 32);

    return [{
      externalId,
      sourceTool: "codex",
      rawProjectName,
      workspacePath: cwd,
      gitRemote: null,
      hostname: os.hostname() || "local",
      machineId: null,
      originKind: "local",
      title,
      createdAt,
      lastUpdatedAt,
      turns,
      toolUseCount,
      charCount: searchableText.length,
      contentHash,
      searchableText,
      rawMarkdown,
    }];
  }

  private loadSessionIndex(rootPath: string): Map<string, CodexIndexEntry> {
    const idxPath = path.join(rootPath, "session_index.jsonl");
    if (!fs.existsSync(idxPath)) return new Map();

    try {
      const st = fs.statSync(idxPath);
      const cached = this.indexCache.get(idxPath);
      if (cached && cached.mtimeMs === st.mtimeMs) {
        return cached.map;
      }

      const map = new Map<string, CodexIndexEntry>();
      const raw = fs.readFileSync(idxPath, "utf8");
      for (const line of raw.split(/\r?\n/)) {
        if (!line.trim()) continue;
        try {
          const entry = JSON.parse(line) as CodexIndexEntry;
          if (entry.id) map.set(entry.id, entry);
        } catch {
          /* ignore malformed line */
        }
      }
      this.indexCache.set(idxPath, { mtimeMs: st.mtimeMs, map });
      return map;
    } catch {
      return new Map();
    }
  }
}

function cleanCodexText(raw: string): string {
  return stripInjectionNoise(raw);
}

function renderTurnsAsMarkdown(
  title: string,
  createdAt: number,
  turns: ConversationTurn[],
  originator: string
): string {
  const parts: string[] = [
    `# ${title} (${new Date(createdAt).toISOString()})`,
    `<!-- Source: ${originator} -->`,
    "",
  ];
  for (const t of turns) {
    parts.push("---", "");
    parts.push(t.role === "user" ? "**User**" : "**Assistant**", "");
    if (t.timestamp) parts.push(`_${t.timestamp}_`, "");
    if (t.text) parts.push(t.text, "");
    if (t.tools && t.tools.length > 0) {
      parts.push(
        `<details><summary>Tools (${t.tools.length})</summary>\n\n${t.tools
          .map((tool) => `- \`${tool.name}\`: ${tool.preview.replace(/\n/g, " ")}`)
          .join("\n")}\n\n</details>`,
        ""
      );
    }
  }
  return parts.join("\n").trim();
}
