import { SqliteReader, isSqliteEngineAvailable } from "./sqlite-reader";
import {
  WorkspaceStorageIndex,
  inferWorkspaceFromComposerData,
  loadWorkspaceStorageIndex,
  parseWorkspaceUri,
  resolveGlobalStateDbPath,
} from "../utils/workspace-resolver";
import { logDebug, logWarn } from "../utils/logger";

/* eslint-disable @typescript-eslint/no-explicit-any */

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const TITLE_FROM_USER_MAX = 40;

export interface ComposerMeta {
  composerId: string;
  name: string;
  createdAt: number;
  lastUpdatedAt: number;
  mode: string;
  workspacePath?: string;
  workspaceUri?: string;
  workspaceScheme?: string;
}

export interface ComposerBubble {
  type: number; // 1 = user, 2 = assistant
  text: string;
  thinking?: string;
}

export interface ComposerDetailResult {
  meta: ComposerMeta;
  bubbles: ComposerBubble[];
}

const LIST_COMPOSERS_SQL = `
SELECT
  substr(key, 14) AS id,
  json_extract(value, '$.name') AS name,
  COALESCE(json_extract(value, '$.createdAt'), 0) AS createdAt,
  COALESCE(
    json_extract(value, '$.lastUpdatedAt'),
    json_extract(value, '$.conversationCheckpointLastUpdatedAt'),
    json_extract(value, '$.createdAt'),
    0
  ) AS updatedAt,
  COALESCE(
    json_extract(value, '$.unifiedMode'),
    json_extract(value, '$.forceMode'),
    'unknown'
  ) AS mode,
  COALESCE(json_extract(value, '$.isDraft'), 0) AS isDraft,
  CASE WHEN json_extract(value, '$.subagentInfo') IS NOT NULL THEN 1 ELSE 0 END AS isSubagent,
  COALESCE(
    json_array_length(value, '$.fullConversationHeadersOnly'),
    json_array_length(value, '$.conversation'),
    0
  ) AS msgCount,
  json_extract(value, '$.workspaceIdentifier.id') AS wsId,
  COALESCE(
    json_extract(value, '$.workspaceIdentifier.configPath.external'),
    json_extract(value, '$.workspaceIdentifier.configPath.path'),
    json_extract(value, '$.workspaceIdentifier.uri.external'),
    json_extract(value, '$.workspaceIdentifier.uri.path'),
    json_extract(value, '$.workspaceIdentifier.folderUri.external'),
    json_extract(value, '$.workspaceIdentifier.folderUri.path')
  ) AS wsUri
FROM cursorDiskKV
WHERE key LIKE 'composerData:%'
  AND value IS NOT NULL
  AND json_valid(value)
`;

export class ComposerDbReader {
  private metaCache: ComposerMeta[] | null = null;
  private activeReader: SqliteReader | null = null;

  get available(): boolean {
    return isSqliteEngineAvailable() && resolveGlobalStateDbPath() !== null;
  }

  /** Call before the next sync cycle to force a fresh DB read. */
  invalidateCache(): void {
    this.metaCache = null;
  }

  /**
   * Runs a callback with a single shared SqliteReader instance so large state.vscdb
   * databases are opened once per sync cycle instead of once per conversation.
   */
  async withSession<T>(fn: () => Promise<T>): Promise<T> {
    if (this.activeReader) {
      return fn();
    }
    const dbPath = resolveGlobalStateDbPath();
    if (!dbPath) {
      return fn();
    }
    const reader = new SqliteReader(dbPath);
    this.activeReader = reader;
    try {
      return await fn();
    } finally {
      this.activeReader = null;
      reader.close();
    }
  }

  private async runWithReader<T>(fn: (reader: SqliteReader) => Promise<T>, fallback: T): Promise<T> {
    if (this.activeReader) {
      return fn(this.activeReader);
    }
    const dbPath = resolveGlobalStateDbPath();
    if (!dbPath) return fallback;
    const reader = new SqliteReader(dbPath);
    try {
      return await fn(reader);
    } finally {
      reader.close();
    }
  }

  async listAll(): Promise<ComposerMeta[]> {
    if (this.metaCache) return this.metaCache;

    const dbPath = resolveGlobalStateDbPath();
    if (!dbPath) {
      logDebug("ComposerDbReader.listAll: state.vscdb not found");
      return [];
    }

    const wsIndex = await loadWorkspaceStorageIndex();

    const results = await this.runWithReader(async (reader) => {
      const fromKv = await this.listFromCursorDiskKv(reader, wsIndex);
      if (fromKv.length > 0) {
        logDebug(`ComposerDbReader.listAll: loaded ${fromKv.length} composers from cursorDiskKV`);
        return fromKv;
      }
      const fromHeaders = await this.listFromLegacyHeaders(reader, wsIndex);
      logDebug(`ComposerDbReader.listAll: loaded ${fromHeaders.length} composers from legacy composerHeaders`);
      return fromHeaders;
    }, []);

    this.metaCache = results;
    return results;
  }

  private async listFromCursorDiskKv(
    reader: SqliteReader,
    wsIndex: WorkspaceStorageIndex
  ): Promise<ComposerMeta[]> {
    const rows = await reader.queryRows(LIST_COMPOSERS_SQL);
    const results: ComposerMeta[] = [];

    for (const r of rows) {
      const id = (r.id || "").trim();
      if (!UUID_RE.test(id)) continue;
      if (Number(r.isDraft) === 1 || Number(r.isSubagent) === 1) continue;
      if (Number(r.msgCount) <= 0) continue;

      const rawUri =
        wsIndex.composerIdToUri.get(id) ||
        (r.wsUri ? r.wsUri.trim() : "") ||
        (r.wsId ? wsIndex.wsIdToUri.get(r.wsId.trim()) : "") ||
        "";
      const ws = parseWorkspaceUri(rawUri);

      const createdAt = Number(r.createdAt) || 0;
      const lastUpdatedAt = Number(r.updatedAt) || createdAt;
      const name = (r.name || "").trim();

      results.push({
        composerId: id,
        name,
        createdAt,
        lastUpdatedAt,
        mode: (r.mode || "unknown").trim(),
        workspacePath: ws.workspacePath,
        workspaceUri: ws.workspaceUri,
        workspaceScheme: ws.workspaceScheme,
      });
    }

    return results;
  }

  private async listFromLegacyHeaders(
    reader: SqliteReader,
    wsIndex: WorkspaceStorageIndex
  ): Promise<ComposerMeta[]> {
    const raw = await reader.querySingle(
      "SELECT value FROM ItemTable WHERE key=?",
      ["composer.composerHeaders"]
    );
    if (!raw) return [];

    try {
      const parsed = JSON.parse(raw);
      const all: any[] = parsed.allComposers ?? (Array.isArray(parsed) ? parsed : []);
      const results: ComposerMeta[] = [];

      for (const h of all) {
        if (!h?.composerId || !UUID_RE.test(h.composerId) || h.subagentInfo || h.isDraft) continue;
        const rawUri =
          wsIndex.composerIdToUri.get(h.composerId) ||
          h.workspaceIdentifier?.uri?.external ||
          h.workspaceIdentifier?.uri?.fsPath ||
          "";
        const ws = parseWorkspaceUri(rawUri);
        const createdAt = Number(h.createdAt) || 0;
        results.push({
          composerId: h.composerId,
          name: typeof h.name === "string" ? h.name.trim() : "",
          createdAt,
          lastUpdatedAt: Number(h.lastUpdatedAt) || createdAt,
          mode: h.unifiedMode ?? h.forceMode ?? "unknown",
          workspacePath: ws.workspacePath,
          workspaceUri: ws.workspaceUri,
          workspaceScheme: ws.workspaceScheme,
        });
      }
      return results;
    } catch (e) {
      logWarn(`ComposerDbReader.listFromLegacyHeaders failed: ${e instanceof Error ? e.message : e}`);
      return [];
    }
  }

  async readBubbles(composerId: string): Promise<ComposerBubble[]> {
    if (!UUID_RE.test(composerId)) return [];
    const detail = await this.readConversationDetail({
      composerId,
      name: "",
      createdAt: 0,
      lastUpdatedAt: 0,
      mode: "unknown",
    });
    return detail.bubbles;
  }

  /**
   * Reads conversation bubbles and enriches missing title / workspace metadata
   * from composerData in a single pass.
   */
  async readConversationDetail(meta: ComposerMeta): Promise<ComposerDetailResult> {
    if (!UUID_RE.test(meta.composerId)) {
      return { meta, bubbles: [] };
    }

    return this.runWithReader(async (reader) => {
      try {
        const raw = await reader.querySingle(
          "SELECT value FROM cursorDiskKV WHERE key=?",
          [`composerData:${meta.composerId}`]
        );
        if (!raw) return { meta, bubbles: [] };

        const data = JSON.parse(raw) as Record<string, any>;
        const bubbles = Array.isArray(data.fullConversationHeadersOnly) && data.fullConversationHeadersOnly.length > 0
          ? await this.readBubblesByRange(reader, meta.composerId, data.fullConversationHeadersOnly)
          : this.readLegacyBubbles(data);

        let enrichedMeta = meta;

        // Fill missing workspace metadata from embedded file URIs if needed
        if (!enrichedMeta.workspacePath) {
          const inferred = inferWorkspaceFromComposerData(data);
          if (inferred.workspacePath) {
            enrichedMeta = {
              ...enrichedMeta,
              workspacePath: inferred.workspacePath,
              workspaceUri: enrichedMeta.workspaceUri || inferred.workspaceUri,
              workspaceScheme: enrichedMeta.workspaceScheme || inferred.workspaceScheme,
            };
          }
        }

        // Fill missing / untitled title from first non-empty user message
        if (!enrichedMeta.name || enrichedMeta.name.toLowerCase() === "untitled") {
          const firstUser = bubbles.find((b) => b.type === 1 && b.text.trim().length > 0);
          if (firstUser) {
            const derived = firstUser.text.replace(/\s+/g, " ").trim().slice(0, TITLE_FROM_USER_MAX);
            if (derived) {
              enrichedMeta = { ...enrichedMeta, name: derived };
            }
          }
        }

        if (!enrichedMeta.name) {
          enrichedMeta = { ...enrichedMeta, name: "Untitled" };
        }

        return { meta: enrichedMeta, bubbles };
      } catch (e) {
        logWarn(`ComposerDbReader.readConversationDetail(${meta.composerId}) failed: ${e instanceof Error ? e.message : e}`);
        return { meta, bubbles: [] };
      }
    }, { meta, bubbles: [] });
  }

  /**
   * Fetches all bubbles for a composer using a single parameterized PRIMARY KEY
   * B-Tree range scan (`bubbleId:<cid>:` .. `bubbleId:<cid>;`), eliminating
   * SQL string interpolation and SQLite variable-count limits.
   */
  private async readBubblesByRange(
    reader: SqliteReader,
    composerId: string,
    headers: any[]
  ): Promise<ComposerBubble[]> {
    const startKey = `bubbleId:${composerId}:`;
    const endKey = `bubbleId:${composerId};`; // ASCII ';' === ':' + 1

    const rows = await reader.queryRows(
      "SELECT key, value FROM cursorDiskKV WHERE key >= ? AND key < ?",
      [startKey, endKey]
    );

    const byId = new Map<string, any>();
    for (const row of rows) {
      const bid = row.key.slice(startKey.length);
      if (!bid || !row.value) continue;
      try {
        byId.set(bid, JSON.parse(row.value));
      } catch {
        /* skip corrupt bubble */
      }
    }

    const result: ComposerBubble[] = [];
    for (const h of headers) {
      const b = byId.get(h?.bubbleId);
      if (!b) continue;
      const type = Number(b.type ?? 0);
      if (type !== 1 && type !== 2) continue;

      const text = typeof b.text === "string" ? b.text : "";
      const thinking = extractThinkingText(b.thinking);

      // Skip empty tool-call-only bubbles so we don't emit blank **Assistant** turns
      if (!text.trim() && !thinking) continue;

      result.push({ type, text, thinking });
    }
    return result;
  }

  private readLegacyBubbles(data: Record<string, any>): ComposerBubble[] {
    const conv: any[] = Array.isArray(data.conversation) ? data.conversation : [];
    const result: ComposerBubble[] = [];
    for (const msg of conv) {
      if (!msg) continue;
      const type = msg.type === 1 || msg.type === 2
        ? msg.type
        : (msg.role === "user" ? 1 : msg.role === "assistant" ? 2 : 0);
      if (type !== 1 && type !== 2) continue;
      const text = typeof msg.text === "string" ? msg.text : "";
      const thinking = extractThinkingText(msg.thinking);
      if (!text.trim() && !thinking) continue;
      result.push({ type, text, thinking });
    }
    return result;
  }
}

function extractThinkingText(raw: unknown): string | undefined {
  if (typeof raw === "string") {
    const trimmed = raw.trim();
    return trimmed ? raw : undefined;
  }
  if (raw && typeof raw === "object") {
    const text = (raw as { text?: unknown }).text;
    if (typeof text === "string" && text.trim()) {
      return text;
    }
  }
  return undefined;
}
