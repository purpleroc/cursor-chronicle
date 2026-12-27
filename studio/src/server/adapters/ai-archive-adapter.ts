import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import zlib from "node:zlib";
import type { ConversationTurn, SourceTool } from "../../shared/types.js";
import { stripInjectionNoise } from "../services/sanitizer.js";
import type {
  NormalizedConversation,
  ScannedFileDescriptor,
  SourceAdapter,
} from "./types.js";

interface ArchiveJsonlMessage {
  source?: string;
  thread?: string;
  time?: string;
  role?: string;
  text?: string;
  title?: string;
  phase?: string;
  order?: number;
  device?: string;
}

const DAILY_FILE_RE = /^(\d{4}-\d{2}-\d{2})\.md$/;
const SECTION_H2_RE = /^##\s+(Codex|ChatGPT)\s+·\s+(.+)$/;
const SESSION_ID_RE = /^会话\s*ID\s+`([^`]+)`\s*$/;
const TURN_H3_RE = /^###\s+(\d{2}:\d{2}:\d{2})[\u3000\s]+(.+)$/;
const DEVICE_TITLE_RE = /^([a-zA-Z0-9_-]{2,32})\s+·\s+(.+)$/;
const WORKSPACE_PATH_HINT_RE = /(?:在|目录|路径|workdir[=:\s]*|cwd[=:\s]*)\s*[`"']?(\/(?:Users|data|home)\/[^\s`"',;。，）)]+)/;

/**
 * Supports AI-Archive exports in both forms:
 * 1) Archive root containing `messages-*.ai.jsonl.gz` (complete multi-day conversations)
 * 2) Yearly daily-markdown folder such as `AI-Archive/2026` (`MM/YYYY-MM-DD.md`),
 *    splitting each daily file by exact `## Codex/ChatGPT · ...` + `会话 ID` markers
 *    and marking each daily slice with `isSegment: true` for chronological stitching.
 */
export class AiArchiveAdapter implements SourceAdapter {
  readonly kind = "ai-archive" as const;
  readonly tool = "codex" as const;

  listFiles(rootPath: string): ScannedFileDescriptor[] {
    // Mode 1: Prefer structured `.ai.jsonl.gz` at rootPath if present
    const gzFiles: ScannedFileDescriptor[] = [];
    try {
      const top = fs.readdirSync(rootPath, { withFileTypes: true });
      for (const e of top) {
        if (e.isFile() && e.name.endsWith(".ai.jsonl.gz")) {
          const abs = path.join(rootPath, e.name);
          const st = fs.statSync(abs);
          gzFiles.push({ filePath: abs, mtimeMs: Math.floor(st.mtimeMs), size: st.size });
        }
      }
    } catch {
      return [];
    }
    if (gzFiles.length > 0) {
      return gzFiles.sort((a, b) => a.filePath.localeCompare(b.filePath));
    }

    // Mode 2: Daily markdown files `MM/YYYY-MM-DD.md` (or `YYYY/MM/YYYY-MM-DD.md`)
    const mdFiles: ScannedFileDescriptor[] = [];
    const walk = (dir: string, depth: number): void => {
      if (depth > 3) return;
      let entries: fs.Dirent[];
      try {
        entries = fs.readdirSync(dir, { withFileTypes: true });
      } catch {
        return;
      }
      for (const e of entries) {
        if (e.name.startsWith(".") || e.name === "inbox") continue;
        const abs = path.join(dir, e.name);
        if (e.isDirectory()) {
          walk(abs, depth + 1);
        } else if (e.isFile() && DAILY_FILE_RE.test(e.name)) {
          try {
            const st = fs.statSync(abs);
            mdFiles.push({ filePath: abs, mtimeMs: Math.floor(st.mtimeMs), size: st.size });
          } catch {
            /* ignore */
          }
        }
      }
    };
    walk(rootPath, 0);
    return mdFiles.sort((a, b) => a.filePath.localeCompare(b.filePath));
  }

  parseFile(filePath: string, _rootPath: string): NormalizedConversation[] {
    if (filePath.endsWith(".ai.jsonl.gz")) {
      return this.parseJsonlGz(filePath);
    }
    if (filePath.endsWith(".md")) {
      return this.parseDailyMarkdown(filePath);
    }
    return [];
  }

  private parseJsonlGz(filePath: string): NormalizedConversation[] {
    let raw: string;
    try {
      const buf = fs.readFileSync(filePath);
      raw = zlib.gunzipSync(buf).toString("utf8");
    } catch {
      return [];
    }

    const groups = new Map<string, ArchiveJsonlMessage[]>();
    for (const line of raw.split(/\r?\n/)) {
      if (!line.trim()) continue;
      let msg: ArchiveJsonlMessage;
      try {
        msg = JSON.parse(line) as ArchiveJsonlMessage;
      } catch {
        continue;
      }
      if (!msg.thread || !msg.text) continue;
      const src = (msg.source || "Codex").trim();
      const key = `${src}::${msg.thread}`;
      const list = groups.get(key) ?? [];
      list.push(msg);
      groups.set(key, list);
    }

    const localHost = os.hostname() || "local";
    const results: NormalizedConversation[] = [];

    for (const msgs of groups.values()) {
      msgs.sort((a, b) => {
        const ta = a.time ? Date.parse(a.time) : 0;
        const tb = b.time ? Date.parse(b.time) : 0;
        if (ta !== tb) return ta - tb;
        return (a.order ?? 0) - (b.order ?? 0);
      });

      const first = msgs[0];
      const sourceTool: SourceTool =
        first.source?.toLowerCase() === "chatgpt" ? "chatgpt" : "codex";
      const externalId = String(first.thread);
      const device = msgs.find((m) => m.device)?.device?.trim();
      const hostname = device || localHost;

      const turns: ConversationTurn[] = [];
      let createdAt = 0;
      let lastUpdatedAt = 0;
      let title = "";
      let inferredWorkspace: string | null = null;

      for (const m of msgs) {
        const ts = m.time ? Date.parse(m.time) : NaN;
        if (!Number.isNaN(ts)) {
          if (!createdAt || ts < createdAt) createdAt = ts;
          if (ts > lastUpdatedAt) lastUpdatedAt = ts;
        }
        if (!title && m.title && m.title.trim()) {
          title = m.title.trim();
        }
        const cleaned = cleanArchiveText(m.text || "");
        if (!cleaned) continue;
        if (!inferredWorkspace && m.role === "user") {
          inferredWorkspace = extractWorkspaceHint(cleaned);
        }
        const role: "user" | "assistant" = m.role === "user" ? "user" : "assistant";
        turns.push({
          role,
          timestamp: m.time,
          text: m.phase === "commentary" ? `> *[进度]* ${cleaned}` : cleaned,
        });
      }

      if (turns.length === 0) continue;
      if (!title) {
        title =
          turns
            .find((t) => t.role === "user")
            ?.text.replace(/\s+/g, " ")
            .slice(0, 64) || externalId;
      }

      const rawProjectName = deriveArchiveProjectName(
        sourceTool,
        device,
        title,
        inferredWorkspace
      );
      const searchableText = turns
        .map((t) => `${t.role === "user" ? "User" : "Assistant"}: ${t.text}`)
        .join("\n\n");
      const rawMarkdown = renderArchiveMarkdown(title, createdAt, turns);
      const contentHash = crypto
        .createHash("sha256")
        .update(searchableText)
        .digest("hex")
        .slice(0, 32);

      results.push({
        externalId,
        sourceTool,
        rawProjectName,
        workspacePath: inferredWorkspace,
        gitRemote: null,
        hostname,
        machineId: device ? `device:${device}` : null,
        originKind: device ? "remote" : "local",
        title,
        createdAt: createdAt || Date.now(),
        lastUpdatedAt: lastUpdatedAt || createdAt || Date.now(),
        turns,
        toolUseCount: 0,
        charCount: searchableText.length,
        contentHash,
        searchableText,
        rawMarkdown,
        isSegment: false,
      });
    }

    return results;
  }

  private parseDailyMarkdown(filePath: string): NormalizedConversation[] {
    let raw: string;
    try {
      raw = fs.readFileSync(filePath, "utf8");
    } catch {
      return [];
    }

    const baseName = path.basename(filePath);
    const dateMatch = baseName.match(DAILY_FILE_RE);
    const dateStr = dateMatch?.[1] || "2026-01-01";
    const lines = raw.replace(/\r\n/g, "\n").split("\n");

    // Identify exact conversation section starts: `## (Codex|ChatGPT) · ...` followed shortly by `会话 ID `...``
    interface SectionStart {
      lineIndex: number;
      bodyStartIndex: number;
      sourceLabel: "Codex" | "ChatGPT";
      rawHeadingRest: string;
      sessionId: string;
    }

    const sections: SectionStart[] = [];
    for (let i = 0; i < lines.length; i++) {
      const h2 = lines[i].match(SECTION_H2_RE);
      if (!h2) continue;

      let sessionId: string | null = null;
      let bodyStart = i + 1;
      for (let k = i + 1; k <= Math.min(lines.length - 1, i + 4); k++) {
        const trimmed = lines[k].trim();
        if (!trimmed) continue;
        const sid = trimmed.match(SESSION_ID_RE);
        if (sid) {
          sessionId = sid[1].trim();
          bodyStart = k + 1;
        }
        break;
      }
      if (!sessionId) continue;

      sections.push({
        lineIndex: i,
        bodyStartIndex: bodyStart,
        sourceLabel: h2[1] as "Codex" | "ChatGPT",
        rawHeadingRest: h2[2].trim(),
        sessionId,
      });
    }

    const localHost = os.hostname() || "local";
    const results: NormalizedConversation[] = [];

    for (let sIdx = 0; sIdx < sections.length; sIdx++) {
      const sec = sections[sIdx];
      let endLine = sIdx + 1 < sections.length ? sections[sIdx + 1].lineIndex : lines.length;
      // Strip trailing `---` separator before next section
      while (endLine > sec.bodyStartIndex && (!lines[endLine - 1].trim() || lines[endLine - 1].trim() === "---")) {
        endLine -= 1;
      }

      const secLines = lines.slice(sec.bodyStartIndex, endLine);
      const sourceTool: SourceTool = sec.sourceLabel === "ChatGPT" ? "chatgpt" : "codex";

      let device: string | undefined;
      let title = sec.rawHeadingRest;
      const devMatch = sec.rawHeadingRest.match(DEVICE_TITLE_RE);
      if (devMatch) {
        device = devMatch[1];
        title = devMatch[2].trim();
      }

      const turns: ConversationTurn[] = [];
      let currentRole: "user" | "assistant" | null = null;
      let currentSpeaker = "";
      let currentTs = "";
      let currentBuf: string[] = [];
      let firstTs = 0;
      let lastTs = 0;
      let inferredWorkspace: string | null = null;

      const flushTurn = () => {
        if (!currentRole) return;
        const text = cleanArchiveText(currentBuf.join("\n"));
        if (text) {
          if (!inferredWorkspace && currentRole === "user") {
            inferredWorkspace = extractWorkspaceHint(text);
          }
          const prefixed =
            currentSpeaker.includes("进度")
              ? `> *[进度]* ${text}`
              : currentSpeaker.includes("自动任务通知")
                ? `> *[自动任务通知]*\n\n${text}`
                : text;
          turns.push({
            role: currentRole,
            timestamp: currentTs || undefined,
            text: prefixed,
          });
        }
        currentRole = null;
        currentBuf = [];
      };

      for (const line of secLines) {
        const h3 = line.match(TURN_H3_RE);
        if (h3) {
          flushTurn();
          const timePart = h3[1];
          const speaker = h3[2].trim();
          const iso = `${dateStr}T${timePart}+08:00`;
          const parsedTs = Date.parse(iso);
          if (!Number.isNaN(parsedTs)) {
            if (!firstTs || parsedTs < firstTs) firstTs = parsedTs;
            if (parsedTs > lastTs) lastTs = parsedTs;
          }
          currentRole = speaker === "我" ? "user" : "assistant";
          currentSpeaker = speaker;
          currentTs = iso;
          currentBuf = [];
        } else if (currentRole) {
          currentBuf.push(line);
        }
      }
      flushTurn();

      if (turns.length === 0) continue;

      const fallbackTs = Date.parse(`${dateStr}T00:00:00+08:00`) || Date.now();
      const createdAt = firstTs || fallbackTs;
      const lastUpdatedAt = lastTs || createdAt;
      const hostname = device || localHost;
      const rawProjectName = deriveArchiveProjectName(
        sourceTool,
        device,
        title,
        inferredWorkspace
      );
      const searchableText = turns
        .map((t) => `${t.role === "user" ? "User" : "Assistant"}: ${t.text}`)
        .join("\n\n");
      const rawMarkdown = renderArchiveMarkdown(title, createdAt, turns);
      const contentHash = crypto
        .createHash("sha256")
        .update(searchableText)
        .digest("hex")
        .slice(0, 32);

      results.push({
        externalId: sec.sessionId,
        sourceTool,
        rawProjectName,
        workspacePath: inferredWorkspace,
        gitRemote: null,
        hostname,
        machineId: device ? `device:${device}` : null,
        originKind: device ? "remote" : "local",
        title: title || sec.sessionId,
        createdAt,
        lastUpdatedAt,
        turns,
        toolUseCount: 0,
        charCount: searchableText.length,
        contentHash,
        searchableText,
        rawMarkdown,
        isSegment: true,
      });
    }

    return results;
  }
}

function cleanArchiveText(raw: string): string {
  return stripInjectionNoise(
    raw
      .trim()
      .replace(/^<!\[CDATA\[/, "")
      .replace(/\]\]>$/, "")
  );
}

function extractWorkspaceHint(text: string): string | null {
  const m = text.match(WORKSPACE_PATH_HINT_RE);
  if (!m) return null;
  const candidate = m[1].replace(/[.,;:`"']+$/, "");
  if (candidate.split("/").filter(Boolean).length >= 3) {
    return candidate;
  }
  return null;
}

function deriveArchiveProjectName(
  tool: SourceTool,
  device: string | undefined,
  title: string,
  workspacePath: string | null
): string {
  if (workspacePath) {
    const base = path.basename(workspacePath.replace(/\/+$/, ""));
    if (base) return base;
  }
  if (tool === "chatgpt") return "ChatGPT";
  if (title === "自动任务") return "Codex-自动任务";
  if (device) return `Codex-${device}`;
  return "Codex-Archive";
}

function renderArchiveMarkdown(
  title: string,
  createdAt: number,
  turns: ConversationTurn[]
): string {
  const parts: string[] = [`# ${title} (${new Date(createdAt).toISOString()})`, ""];
  for (const t of turns) {
    parts.push("---", "");
    parts.push(t.role === "user" ? "**User**" : "**Assistant**", "");
    if (t.timestamp) parts.push(`_${t.timestamp}_`, "");
    parts.push(t.text, "");
  }
  return parts.join("\n").trim();
}
