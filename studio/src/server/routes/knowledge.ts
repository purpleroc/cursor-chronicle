import type { FastifyInstance } from "fastify";
import { z } from "zod";
import type {
  KnowledgeCardRecord,
  KnowledgeStatus,
  KnowledgeType,
} from "../../shared/types.js";
import { buildFtsMatchQuery, syncKnowledgeFts, type StudioDb } from "../db/database.js";
import { KnowledgeExporter } from "../services/knowledge-exporter.js";

const createCardSchema = z.object({
  projectId: z.number().int().positive().nullable().optional(),
  conversationId: z.string().trim().min(1).nullable().optional(),
  type: z.enum(["runbook", "adr", "pattern", "project_summary", "thought"]),
  title: z.string().trim().min(1).max(200),
  content: z.string().trim().min(1).max(50_000),
  tags: z.array(z.string().trim().min(1).max(40)).max(12).optional(),
  status: z.enum(["draft", "approved", "archived"]).optional(),
});

const updateCardSchema = z.object({
  title: z.string().trim().min(1).max(200).optional(),
  content: z.string().trim().min(1).max(50_000).optional(),
  type: z.enum(["runbook", "adr", "pattern", "project_summary", "thought"]).optional(),
  tags: z.array(z.string().trim().min(1).max(40)).max(12).optional(),
  status: z.enum(["draft", "approved", "archived"]).optional(),
});

const promptPackSchema = z.object({
  cardIds: z.array(z.number().int().positive()).min(1).max(50),
});

export function registerKnowledgeRoutes(app: FastifyInstance, db: StudioDb): void {
  const exporter = new KnowledgeExporter(db);

  app.get<{
    Querystring: {
      q?: string;
      projectId?: string;
      status?: string;
      type?: string;
    };
  }>("/api/knowledge", async (req) => {
    const q = (req.query.q || "").trim();
    const projectId = req.query.projectId ? Number(req.query.projectId) : null;
    const status = req.query.status?.trim() || null;
    const type = req.query.type?.trim() || null;

    const where: string[] = [];
    const args: unknown[] = [];
    let joinFts = "";
    const ftsQuery = q ? buildFtsMatchQuery(q) : "";
    if (ftsQuery) {
      joinFts = "JOIN knowledge_fts kf ON kf.card_id = CAST(k.id AS TEXT)";
      where.push("knowledge_fts MATCH ?");
      args.push(ftsQuery);
    }
    if (projectId && Number.isInteger(projectId)) {
      where.push("k.project_id = ?");
      args.push(projectId);
    }
    if (status) {
      where.push("k.status = ?");
      args.push(status);
    }
    if (type) {
      where.push("k.type = ?");
      args.push(type);
    }

    const whereSql = where.length > 0 ? `WHERE ${where.join(" AND ")}` : "";
    const rows = db
      .prepare(
        `SELECT
           k.id, k.project_id, p.display_name AS project_name,
           k.conversation_id, COALESCE(NULLIF(c.ai_title, ''), c.title) AS conversation_title,
           k.type, k.title, k.content, k.tags_json, k.status, k.confidence,
           k.created_at, k.updated_at
         FROM knowledge_cards k
         LEFT JOIN projects p ON p.id = k.project_id
         LEFT JOIN conversations c ON c.id = k.conversation_id
         ${joinFts}
         ${whereSql}
         ORDER BY k.updated_at DESC
         LIMIT 200`
      )
      .all(...args) as Array<{
      id: number;
      project_id: number | null;
      project_name: string | null;
      conversation_id: string | null;
      conversation_title: string | null;
      type: KnowledgeType;
      title: string;
      content: string;
      tags_json: string;
      status: KnowledgeStatus;
      confidence: number | null;
      created_at: number;
      updated_at: number;
    }>;

    const cards: KnowledgeCardRecord[] = rows.map((r) => ({
      id: r.id,
      projectId: r.project_id,
      projectName: r.project_name,
      conversationId: r.conversation_id,
      conversationTitle: r.conversation_title,
      type: r.type,
      title: r.title,
      content: r.content,
      tags: parseTags(r.tags_json),
      status: r.status,
      confidence: r.confidence,
      createdAt: r.created_at,
      updatedAt: r.updated_at,
    }));

    return { cards };
  });

  app.post("/api/knowledge", async (req, reply) => {
    const parsed = createCardSchema.safeParse(req.body);
    if (!parsed.success) {
      return reply.code(400).send({ error: "知识卡片参数无效。" });
    }
    const now = Date.now();
    const res = db
      .prepare(
        `INSERT INTO knowledge_cards (
           project_id, conversation_id, type, title, content, tags_json, status, confidence, created_at, updated_at
         ) VALUES (?, ?, ?, ?, ?, ?, ?, 1.0, ?, ?)`
      )
      .run(
        parsed.data.projectId ?? null,
        parsed.data.conversationId ?? null,
        parsed.data.type,
        parsed.data.title,
        parsed.data.content,
        JSON.stringify(parsed.data.tags ?? []),
        parsed.data.status ?? "approved",
        now,
        now
      );
    const id = Number(res.lastInsertRowid);
    syncKnowledgeFts(db, id);
    return { id };
  });

  app.patch<{ Params: { id: string } }>("/api/knowledge/:id", async (req, reply) => {
    const id = Number(req.params.id);
    if (!Number.isInteger(id) || id <= 0) {
      return reply.code(400).send({ error: "无效的知识卡片 ID。" });
    }
    const parsed = updateCardSchema.safeParse(req.body);
    if (!parsed.success) {
      return reply.code(400).send({ error: "更新参数无效。" });
    }

    const existing = db
      .prepare("SELECT id, title, content, type, tags_json, status FROM knowledge_cards WHERE id = ?")
      .get(id) as
      | { id: number; title: string; content: string; type: string; tags_json: string; status: string }
      | undefined;
    if (!existing) {
      return reply.code(404).send({ error: "知识卡片不存在。" });
    }

    db.prepare(
      `UPDATE knowledge_cards
       SET title = ?, content = ?, type = ?, tags_json = ?, status = ?, updated_at = ?
       WHERE id = ?`
    ).run(
      parsed.data.title ?? existing.title,
      parsed.data.content ?? existing.content,
      parsed.data.type ?? existing.type,
      parsed.data.tags ? JSON.stringify(parsed.data.tags) : existing.tags_json,
      parsed.data.status ?? existing.status,
      Date.now(),
      id
    );
    syncKnowledgeFts(db, id);
    return { ok: true };
  });

  app.delete<{ Params: { id: string } }>("/api/knowledge/:id", async (req, reply) => {
    const id = Number(req.params.id);
    if (!Number.isInteger(id) || id <= 0) {
      return reply.code(400).send({ error: "无效的知识卡片 ID。" });
    }
    db.prepare("DELETE FROM knowledge_cards WHERE id = ?").run(id);
    db.prepare("DELETE FROM knowledge_fts WHERE card_id = ?").run(String(id));
    return { ok: true };
  });

  app.post("/api/knowledge/approve-all", async (req, reply) => {
    const body = (req.body ?? {}) as { projectId?: unknown; type?: unknown };
    const where = ["status = 'draft'"];
    const args: unknown[] = [];

    if (body.projectId !== undefined && body.projectId !== null) {
      const pid = Number(body.projectId);
      if (!Number.isInteger(pid) || pid <= 0) {
        return reply.code(400).send({ error: "无效的 projectId。" });
      }
      where.push("project_id = ?");
      args.push(pid);
    }
    if (
      typeof body.type === "string" &&
      ["runbook", "adr", "pattern", "project_summary", "thought"].includes(body.type)
    ) {
      where.push("type = ?");
      args.push(body.type);
    }

    const now = Date.now();
    const res = db
      .prepare(`UPDATE knowledge_cards SET status = 'approved', updated_at = ? WHERE ${where.join(" AND ")}`)
      .run(now, ...args);
    return { approved: res.changes };
  });

  app.post("/api/knowledge/prompt-pack", async (req, reply) => {
    const parsed = promptPackSchema.safeParse(req.body);
    if (!parsed.success) {
      return reply.code(400).send({ error: "请选择至少一条知识卡片。" });
    }
    const content = exporter.exportCardsPromptPack(parsed.data.cardIds);
    return { content };
  });
}

function parseTags(raw: string): string[] {
  try {
    const arr = JSON.parse(raw) as unknown;
    return Array.isArray(arr) ? arr.map(String) : [];
  } catch {
    return [];
  }
}
