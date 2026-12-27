import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import type { ConversationTurn } from "../../shared/types.js";
import { stripInjectionNoise } from "../services/sanitizer.js";
import type {
  NormalizedConversation,
  ScannedFileDescriptor,
  SourceAdapter,
} from "./types.js";

interface ParsedFrontmatter {
  composerId?: string;
  lastUpdatedAt?: number;
  createdAt?: number;
  workspaceUri?: string;
  workspacePath?: string;
  gitRemote?: string;
  source?: string;
  hostname?: string;
  remoteHost?: string;
  origin?: string;
  machineId?: string;
}

const HEADING_RE = /^#\s+(.+?)\s*\((\d{4}-\d{2}-\d{2}\s+\d{2}:\d{2}:\d{2}Z)\)\s*$/m;
const HEADING_PLAIN_RE = /^#\s+(.+)$/m;
const SESSION_COMMENT_RE = /<!--\s*Session:\s*([^\s>]+)\s*-->/;
const SOURCE_COMMENT_RE = /<!--\s*Source:\s*(.*?)\s*-->/;
const FILENAME_TS_RE = /^(\d{4}-\d{2}-\d{2})_(\d{2})-(\d{2})-(\d{2})Z-/;
const TURN_TS_RE = /<timestamp>([^<]+)<\/timestamp>/;
const TOOL_DETAILS_RE = /<details>\s*<summary>Tool:\s*([^<]+)<\/summary>([\s\S]*?)<\/details>/g;

export class CursorChronicleAdapter implements SourceAdapter {
  readonly kind = "cursor-chronicle" as const;
  readonly tool = "cursor" as const;

  listFiles(rootPath: string): ScannedFileDescriptor[] {
    const convRoot = fs.existsSync(path.join(rootPath, "conversations"))
      ? path.join(rootPath, "conversations")
      : rootPath;

    const results: ScannedFileDescriptor[] = [];
    const walk = (dir: string, depth: number): void => {
      if (depth > 4) return;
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
        } else if (e.isFile() && e.name.endsWith(".md")) {
          try {
            const st = fs.statSync(abs);
            results.push({ filePath: abs, mtimeMs: Math.floor(st.mtimeMs), size: st.size });
          } catch {
            /* skip unreadable */
          }
        }
      }
    };
    walk(convRoot, 0);
    return results;
  }

  parseFile(filePath: string, rootPath: string): NormalizedConversation[] {
    let raw: string;
    try {
      raw = fs.readFileSync(filePath, "utf8");
    } catch {
      return [];
    }

    const normalized = raw.replace(/\r\n/g, "\n");
    const { fm, body } = splitFrontmatter(normalized);

    const convRoot = fs.existsSync(path.join(rootPath, "conversations"))
      ? path.join(rootPath, "conversations")
      : rootPath;
    const rel = path.relative(convRoot, filePath);
    const parts = rel.split(path.sep).filter(Boolean);
    const folderProject = parts.length >= 2 ? parts[0] : "general";
    const fileName = path.basename(filePath, ".md");

    const sessionCommentId = body.match(SESSION_COMMENT_RE)?.[1]?.trim();
    const externalId =
      fm.composerId ||
      sessionCommentId ||
      crypto.createHash("sha1").update(rel).digest("hex").slice(0, 24);

    // Fix legacy JSONL workspacePath pollution:
    // Early plugin versions wrote the *current window's* workspacePath onto all scanned JSONLs.
    // If Source comment reveals `.cursor/projects/<encoded>/`, verify whether workspacePath matches.
    const sourceComment = body.match(SOURCE_COMMENT_RE)?.[1]?.trim() || "";
    let workspacePath = fm.workspacePath?.trim() || null;
    if (workspacePath && sourceComment.includes(".cursor/projects/")) {
      const encodedMatch = sourceComment.match(/\.cursor\/projects\/([^/]+)\//);
      if (encodedMatch) {
        const encoded = encodedMatch[1].toLowerCase();
        const wsTail = path.basename(workspacePath).toLowerCase().replace(/[^a-z0-9]/g, "");
        const encClean = encoded.replace(/[^a-z0-9]/g, "");
        if (wsTail && !encClean.endsWith(wsTail)) {
          workspacePath = null;
        }
      }
    }

    const headingMatch = body.match(HEADING_RE);
    let title = headingMatch?.[1]?.trim() || body.match(HEADING_PLAIN_RE)?.[1]?.trim() || fileName;
    title = title.replace(/\s+/g, " ").trim() || "Untitled";

    let createdAt = fm.createdAt ?? 0;
    if (!createdAt && headingMatch?.[2]) {
      const parsed = Date.parse(headingMatch[2].replace(" ", "T"));
      if (!Number.isNaN(parsed)) createdAt = parsed;
    }
    if (!createdAt) {
      const fts = fileName.match(FILENAME_TS_RE);
      if (fts) {
        const parsed = Date.parse(`${fts[1]}T${fts[2]}:${fts[3]}:${fts[4]}Z`);
        if (!Number.isNaN(parsed)) createdAt = parsed;
      }
    }
    const stat = fs.statSync(filePath);
    const lastUpdatedAt = fm.lastUpdatedAt && fm.lastUpdatedAt > 0
      ? fm.lastUpdatedAt
      : Math.floor(stat.mtimeMs);
    if (!createdAt) {
      createdAt = Math.min(lastUpdatedAt, Math.floor(stat.mtimeMs));
    }

    const { turns, toolUseCount } = parseChronicleTurns(body);
    const searchableText = turns
      .map((t) => `${t.role === "user" ? "User" : "Assistant"}: ${t.text}`)
      .join("\n\n");
    const charCount = searchableText.length;
    const contentHash = crypto.createHash("sha256").update(body).digest("hex").slice(0, 32);

    let originKind = fm.source || "local";
    if (fm.remoteHost || (fm.workspaceUri && !fm.workspaceUri.startsWith("file:"))) {
      originKind = "remote";
    }

    return [{
      externalId,
      sourceTool: "cursor",
      rawProjectName: folderProject,
      workspacePath,
      gitRemote: fm.gitRemote?.trim() || null,
      hostname: fm.hostname?.trim() || "unknown",
      machineId: fm.machineId?.trim() || fm.remoteHost?.trim() || null,
      originKind,
      title,
      createdAt,
      lastUpdatedAt,
      turns,
      toolUseCount,
      charCount,
      contentHash,
      searchableText,
      rawMarkdown: body.trim(),
    }];
  }
}

function splitFrontmatter(text: string): { fm: ParsedFrontmatter; body: string } {
  if (!text.startsWith("---\n")) {
    return { fm: {}, body: text };
  }

  // Compatibility: handle both standard "\n---\n" and legacy glued "\n---<!--"
  const endMatch = text.slice(4).match(/\n---(?:\n|(?=<!--)|$)/);
  if (!endMatch || endMatch.index === undefined) {
    return { fm: {}, body: text };
  }

  const block = text.slice(4, 4 + endMatch.index);
  const bodyStart = 4 + endMatch.index + endMatch[0].length;
  const body = text.slice(bodyStart);

  const map: Record<string, string> = {};
  for (const line of block.split("\n")) {
    const m = line.match(/^([a-zA-Z0-9_]+):\s*(.+)$/);
    if (m) map[m[1]] = m[2].trim();
  }

  const parseQuoted = (v: string | undefined): string | undefined => {
    if (!v) return undefined;
    try {
      const parsed = JSON.parse(v);
      return typeof parsed === "string" ? parsed : v;
    } catch {
      return v.replace(/^["']|["']$/g, "");
    }
  };

  const toNum = (v: string | undefined): number | undefined => {
    if (!v) return undefined;
    const n = Number(v);
    return Number.isFinite(n) && n > 0 ? n : undefined;
  };

  return {
    fm: {
      composerId: map.chronicleComposerId,
      lastUpdatedAt: toNum(map.chronicleLastUpdatedAt),
      createdAt: toNum(map.chronicleCreatedAt),
      workspaceUri: parseQuoted(map.chronicleWorkspaceUri),
      workspacePath: parseQuoted(map.chronicleWorkspacePath),
      gitRemote: parseQuoted(map.chronicleGitRemote),
      source: map.chronicleSource,
      hostname: map.chronicleHostname,
      remoteHost: parseQuoted(map.chronicleRemoteHost),
      origin: map.chronicleOrigin,
      machineId: map.chronicleMachineId,
    },
    body,
  };
}

export function parseChronicleTurns(body: string): {
  turns: ConversationTurn[];
  toolUseCount: number;
} {
  const segments = body.split(/\n---\n/);
  const turns: ConversationTurn[] = [];
  let toolUseCount = 0;

  for (const seg of segments) {
    const trimmed = seg.trim();
    if (!trimmed) continue;

    let role: "user" | "assistant" | null = null;
    let content = "";
    if (trimmed.startsWith("**User**")) {
      role = "user";
      content = trimmed.slice("**User**".length).trim();
    } else if (trimmed.startsWith("**Assistant**")) {
      role = "assistant";
      content = trimmed.slice("**Assistant**".length).trim();
    } else {
      continue;
    }

    const tsMatch = content.match(TURN_TS_RE);
    const timestamp = tsMatch?.[1]?.trim();
    if (tsMatch) {
      content = content.replace(TURN_TS_RE, "").trim();
    }

    const tools: Array<{ name: string; preview: string }> = [];
    content = stripInjectionNoise(
      content.replace(TOOL_DETAILS_RE, (_full, name: string, inner: string) => {
        toolUseCount += 1;
        const cleanInner = inner.replace(/```json|```/g, "").trim();
        tools.push({
          name: name.trim(),
          preview: cleanInner.slice(0, 260),
        });
        return "";
      })
    );

    if (!content && tools.length === 0) continue;
    turns.push({
      role,
      timestamp,
      text: content,
      tools: tools.length > 0 ? tools : undefined,
    });
  }

  return { turns, toolUseCount };
}
