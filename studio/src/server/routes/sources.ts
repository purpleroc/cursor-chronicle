import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { FastifyInstance } from "fastify";
import { z } from "zod";
import type {
  DataSourceRecord,
  DirectoryBrowseResult,
  SourceKind,
} from "../../shared/types.js";
import { detectSourceKind } from "../adapters/registry.js";
import type { StudioDb } from "../db/database.js";
import { resolveSafeDirectoryPath } from "../security.js";
import { ConversationIndexer } from "../services/indexer.js";

const createSourceSchema = z.object({
  name: z.string().trim().min(1).max(120).optional(),
  kind: z.enum(["cursor-chronicle", "codex-home", "ai-archive", "markdown-dir"]).optional(),
  rootPath: z.string().trim().min(1),
});

const toggleSourceSchema = z.object({
  enabled: z.boolean().optional(),
  name: z.string().trim().min(1).max(120).optional(),
  kind: z.enum(["cursor-chronicle", "codex-home", "ai-archive", "markdown-dir"]).optional(),
});

export function registerSourceRoutes(app: FastifyInstance, db: StudioDb): void {
  const indexer = new ConversationIndexer(db);

  app.get("/api/sources", async () => {
    const rows = db
      .prepare(
        `SELECT id, name, kind, root_path, enabled, last_scan_at, last_file_count, last_error, created_at
         FROM data_sources
         ORDER BY id ASC`
      )
      .all() as Array<{
      id: number;
      name: string;
      kind: SourceKind;
      root_path: string;
      enabled: number;
      last_scan_at: number | null;
      last_file_count: number;
      last_error: string | null;
      created_at: number;
    }>;

    const sources: DataSourceRecord[] = rows.map((r) => ({
      id: r.id,
      name: r.name,
      kind: r.kind,
      detectedKind: fs.existsSync(r.root_path) ? detectSourceKind(r.root_path) : null,
      rootPath: r.root_path,
      enabled: r.enabled === 1,
      lastScanAt: r.last_scan_at,
      lastFileCount: r.last_file_count,
      lastError: r.last_error,
      createdAt: r.created_at,
    }));
    return { sources };
  });

  app.get<{ Querystring: { path?: string } }>("/api/fs/browse", async (req, reply) => {
    const home = os.homedir();
    let targetDir = home;
    if (req.query.path && req.query.path.trim()) {
      try {
        targetDir = resolveSafeDirectoryPath(req.query.path);
      } catch (err) {
        return reply.code(400).send({ error: err instanceof Error ? err.message : String(err) });
      }
    }

    const parent = path.dirname(targetDir);
    const parentPath = parent !== targetDir ? parent : null;

    let entries: DirectoryBrowseResult["entries"] = [];
    try {
      const dirents = fs.readdirSync(targetDir, { withFileTypes: true });
      entries = dirents
        .filter((d) => d.isDirectory())
        .map((d) => ({
          name: d.name,
          path: path.join(targetDir, d.name),
          isDirectory: true,
        }))
        .sort((a, b) => {
          // Put regular folders before dot-folders, except useful ones
          const aDot = a.name.startsWith(".");
          const bDot = b.name.startsWith(".");
          if (aDot !== bDot) return aDot ? 1 : -1;
          return a.name.localeCompare(b.name);
        });
    } catch (err) {
      return reply.code(403).send({
        error: `无法读取目录: ${err instanceof Error ? err.message : String(err)}`,
      });
    }

    const quickCandidates = [
      { label: "Cursor Chronicle 默认目录", path: path.join(home, ".cursor-chronicle", "cursor-sync") },
      { label: "Codex AI-Archive 目录", path: path.join(home, "Documents", "Codex") },
      { label: "Codex 本地会话 (~/.codex)", path: path.join(home, ".codex") },
      { label: "用户主目录 (~)", path: home },
    ];

    const quickPaths = quickCandidates.map((q) => {
      const exists = fs.existsSync(q.path);
      return {
        label: q.label,
        path: q.path,
        exists,
        kind: exists ? detectSourceKind(q.path) : null,
      };
    });

    const result: DirectoryBrowseResult = {
      currentPath: targetDir,
      parentPath,
      detectedKind: detectSourceKind(targetDir),
      entries,
      quickPaths,
    };
    return result;
  });

  app.post("/api/sources", async (req, reply) => {
    const parsed = createSourceSchema.safeParse(req.body);
    if (!parsed.success) {
      return reply.code(400).send({ error: "请求参数无效。", details: parsed.error.flatten() });
    }

    let resolvedPath: string;
    try {
      resolvedPath = resolveSafeDirectoryPath(parsed.data.rootPath);
    } catch (err) {
      return reply.code(400).send({ error: err instanceof Error ? err.message : String(err) });
    }

    const kind: SourceKind =
      parsed.data.kind ?? detectSourceKind(resolvedPath) ?? "markdown-dir";
    const name =
      parsed.data.name ||
      `${
        kind === "codex-home"
          ? "Codex"
          : kind === "ai-archive"
            ? "AI-Archive"
            : kind === "cursor-chronicle"
              ? "Cursor"
              : "Markdown"
      } (${path.basename(resolvedPath)})`;

    try {
      const res = db
        .prepare(
          `INSERT INTO data_sources (name, kind, root_path, enabled, created_at)
           VALUES (?, ?, ?, 1, ?)`
        )
        .run(name, kind, resolvedPath, Date.now());
      const id = Number(res.lastInsertRowid);
      const report = indexer.scanDataSource(id, false);
      return { id, name, kind, rootPath: resolvedPath, report };
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      if (msg.includes("UNIQUE")) {
        return reply.code(409).send({ error: "该目录已经在数据源列表中。" });
      }
      return reply.code(500).send({ error: msg });
    }
  });

  app.patch<{ Params: { id: string } }>("/api/sources/:id", async (req, reply) => {
    const id = Number(req.params.id);
    if (!Number.isInteger(id) || id <= 0) {
      return reply.code(400).send({ error: "无效的数据源 ID。" });
    }
    const parsed = toggleSourceSchema.safeParse(req.body);
    if (!parsed.success) {
      return reply.code(400).send({ error: "参数无效。" });
    }

    const existing = db
      .prepare("SELECT id, name, kind, enabled FROM data_sources WHERE id = ?")
      .get(id) as { id: number; name: string; kind: SourceKind; enabled: number } | undefined;
    if (!existing) {
      return reply.code(404).send({ error: "数据源不存在。" });
    }

    const nextKind = parsed.data.kind ?? existing.kind;
    const kindChanged = nextKind !== existing.kind;

    const tx = db.transaction(() => {
      db.prepare("UPDATE data_sources SET name = ?, kind = ?, enabled = ? WHERE id = ?").run(
        parsed.data.name ?? existing.name,
        nextKind,
        parsed.data.enabled === undefined ? existing.enabled : parsed.data.enabled ? 1 : 0,
        id
      );

      // If adapter kind changed, purge stale source links and orphaned conversations
      // so the next scan produces a clean index with no ghost duplicates.
      if (kindChanged) {
        const affected = db
          .prepare("SELECT DISTINCT conversation_id FROM conversation_sources WHERE data_source_id = ?")
          .all(id) as Array<{ conversation_id: string }>;

        db.prepare("DELETE FROM conversation_sources WHERE data_source_id = ?").run(id);

        for (const a of affected) {
          const rem = db
            .prepare("SELECT COUNT(*) AS cnt FROM conversation_sources WHERE conversation_id = ?")
            .get(a.conversation_id) as { cnt: number };
          if (rem.cnt === 0) {
            db.prepare("DELETE FROM conversations WHERE id = ?").run(a.conversation_id);
            db.prepare("DELETE FROM conversation_fts WHERE conversation_id = ?").run(
              a.conversation_id
            );
          }
        }

        db.prepare(
          "UPDATE data_sources SET last_scan_at = NULL, last_file_count = 0, last_error = NULL WHERE id = ?"
        ).run(id);
      }
    });
    tx();
    return { ok: true, kindChanged };
  });

  app.delete<{ Params: { id: string } }>("/api/sources/:id", async (req, reply) => {
    const id = Number(req.params.id);
    if (!Number.isInteger(id) || id <= 0) {
      return reply.code(400).send({ error: "无效的数据源 ID。" });
    }

    const tx = db.transaction(() => {
      const affected = db
        .prepare("SELECT DISTINCT conversation_id FROM conversation_sources WHERE data_source_id = ?")
        .all(id) as Array<{ conversation_id: string }>;

      db.prepare("DELETE FROM data_sources WHERE id = ?").run(id);

      for (const a of affected) {
        const rem = db
          .prepare("SELECT COUNT(*) AS cnt FROM conversation_sources WHERE conversation_id = ?")
          .get(a.conversation_id) as { cnt: number };
        if (rem.cnt === 0) {
          db.prepare("DELETE FROM conversations WHERE id = ?").run(a.conversation_id);
          db.prepare("DELETE FROM conversation_fts WHERE conversation_id = ?").run(a.conversation_id);
        }
      }
    });
    tx();
    return { ok: true };
  });

  app.post<{ Body?: { dataSourceId?: number; force?: boolean } }>("/api/sources/scan", async (req, reply) => {
    const body = (req.body ?? {}) as { dataSourceId?: number; force?: boolean };
    const force = Boolean(body.force);
    try {
      if (body.dataSourceId) {
        const report = indexer.scanDataSource(Number(body.dataSourceId), force);
        return { reports: [report] };
      }
      const reports = indexer.scanAllEnabled(force);
      return { reports };
    } catch (err) {
      return reply.code(500).send({ error: err instanceof Error ? err.message : String(err) });
    }
  });
}
