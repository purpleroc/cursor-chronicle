import type { FastifyInstance } from "fastify";
import { z } from "zod";
import type {
  ConversationDetail,
  ConversationListItem,
  ConversationSourceRecord,
  ConversationStatus,
  DashboardStats,
  KnowledgeCardRecord,
  KnowledgeStatus,
  KnowledgeType,
  SourceKind,
  SourceTool,
} from "../../shared/types.js";
import { getSourceAdapter } from "../adapters/registry.js";
import { buildFtsMatchQuery, syncConversationFts, type StudioDb } from "../db/database.js";
import { ConversationAnalyzer } from "../services/analyzer.js";

const updateTagsSchema = z.object({
  primaryTag: z.string().trim().min(1).max(40),
  tags: z.array(z.string().trim().min(1).max(40)).max(12),
});

const updateConvProjectSchema = z.object({
  projectId: z.number().int().positive(),
});

const updateConvTitleSchema = z.object({
  aiTitle: z.string().trim().max(120),
});

const batchTagsSchema = z.object({
  conversationIds: z.array(z.string().trim().min(1)).min(1).max(200),
  primaryTag: z.string().trim().min(1).max(40).optional(),
  addTags: z.array(z.string().trim().min(1).max(40)).max(12).optional(),
  removeTags: z.array(z.string().trim().min(1).max(40)).max(12).optional(),
});

const batchMoveProjectSchema = z.object({
  conversationIds: z.array(z.string().trim().min(1)).min(1).max(200),
  targetProjectId: z.number().int().positive(),
});

const updateStatusSchema = z.object({
  status: z.enum(["active", "archived", "deleted"]),
});

const batchStatusSchema = z.object({
  conversationIds: z.array(z.string().trim().min(1)).min(1).max(200),
  status: z.enum(["active", "archived", "deleted"]),
});

const updateMetaSchema = z.object({
  aiTitle: z.string().trim().max(160).nullable().optional(),
  summary: z.string().trim().max(1000).nullable().optional(),
  outcome: z.string().trim().max(40).nullable().optional(),
  valueScore: z.number().int().min(1).max(5).nullable().optional(),
});

const mergeConversationsSchema = z.object({
  sourceIds: z.array(z.string().trim().min(1)).min(1).max(30),
  targetId: z.string().trim().min(1),
  newTitle: z.string().trim().max(160).optional(),
});

export function registerConversationRoutes(
  app: FastifyInstance,
  db: StudioDb,
  analyzer: ConversationAnalyzer
): void {
  app.get("/api/stats", async (): Promise<DashboardStats> => {
    const totals = db
      .prepare(
        `SELECT
           (SELECT COUNT(*) FROM projects) AS total_projects,
           (SELECT COUNT(*) FROM conversations WHERE status = 'active') AS total_conversations,
           (SELECT COUNT(*) FROM conversations WHERE status = 'archived') AS archived_conversations,
           (SELECT COUNT(*) FROM conversations WHERE status = 'deleted' AND merged_into_id IS NULL) AS deleted_conversations,
           (SELECT COUNT(*) FROM conversation_sources cs JOIN conversations c ON c.id = cs.conversation_id WHERE c.status = 'active') AS total_raw_files,
           (SELECT COUNT(*) FROM conversations WHERE status = 'active' AND analyzed_at IS NOT NULL) AS analyzed_conversations,
           (SELECT COUNT(*) FROM knowledge_cards WHERE status = 'approved') AS approved_knowledge,
           (SELECT COUNT(*) FROM knowledge_cards WHERE status = 'draft') AS draft_knowledge`
      )
      .get() as {
      total_projects: number;
      total_conversations: number;
      archived_conversations: number;
      deleted_conversations: number;
      total_raw_files: number;
      analyzed_conversations: number;
      approved_knowledge: number;
      draft_knowledge: number;
    };

    const toolRows = db
      .prepare("SELECT source_tool, COUNT(*) AS cnt FROM conversations WHERE status = 'active' GROUP BY source_tool")
      .all() as Array<{ source_tool: string; cnt: number }>;
    const byTool: Record<string, number> = {};
    for (const r of toolRows) byTool[r.source_tool] = r.cnt;

    const byTag = db
      .prepare(
        `SELECT COALESCE(primary_tag, '未分类') AS tag, COUNT(*) AS count
         FROM conversations
         WHERE status = 'active'
         GROUP BY COALESCE(primary_tag, '未分类')
         ORDER BY count DESC`
      )
      .all() as Array<{ tag: string; count: number }>;

    const byHost = db
      .prepare(
        `SELECT COALESCE(NULLIF(hostname, ''), 'unknown') AS hostname, COUNT(*) AS count
         FROM conversations
         WHERE status = 'active'
         GROUP BY COALESCE(NULLIF(hostname, ''), 'unknown')
         ORDER BY count DESC`
      )
      .all() as Array<{ hostname: string; count: number }>;

    return {
      totalProjects: totals.total_projects,
      totalConversations: totals.total_conversations,
      archivedConversations: totals.archived_conversations,
      deletedConversations: totals.deleted_conversations,
      totalRawFiles: totals.total_raw_files,
      dedupedFiles: Math.max(0, totals.total_raw_files - totals.total_conversations),
      analyzedConversations: totals.analyzed_conversations,
      approvedKnowledge: totals.approved_knowledge,
      draftKnowledge: totals.draft_knowledge,
      byTool,
      byTag,
      byHost,
    };
  });

  app.get<{ Querystring: { projectId?: string } }>("/api/tags", async (req) => {
    const projectId = req.query.projectId ? Number(req.query.projectId) : null;
    const filterByProject = Boolean(projectId && Number.isInteger(projectId) && projectId > 0);

    const rows = (
      filterByProject
        ? db
            .prepare(
              `SELECT
                 t.tag AS tag,
                 COUNT(DISTINCT t.conversation_id) AS count,
                 SUM(CASE WHEN c.primary_tag = t.tag THEN 1 ELSE 0 END) AS primary_cnt
               FROM (
                 SELECT ct.conversation_id, ct.tag
                 FROM conversation_tags ct
                 JOIN conversations c1 ON c1.id = ct.conversation_id
                 WHERE c1.project_id = ? AND c1.status = 'active'
                 UNION
                 SELECT id AS conversation_id, primary_tag AS tag
                 FROM conversations
                 WHERE project_id = ? AND status = 'active' AND primary_tag IS NOT NULL AND primary_tag != ''
               ) t
               JOIN conversations c ON c.id = t.conversation_id AND c.status = 'active'
               GROUP BY t.tag
               ORDER BY count DESC, primary_cnt DESC, t.tag ASC`
            )
            .all(projectId, projectId)
        : db
            .prepare(
              `SELECT
                 t.tag AS tag,
                 COUNT(DISTINCT t.conversation_id) AS count,
                 SUM(CASE WHEN c.primary_tag = t.tag THEN 1 ELSE 0 END) AS primary_cnt
               FROM (
                 SELECT conversation_id, tag FROM conversation_tags
                 UNION
                 SELECT id AS conversation_id, primary_tag AS tag
                 FROM conversations
                 WHERE status = 'active' AND primary_tag IS NOT NULL AND primary_tag != ''
               ) t
               JOIN conversations c ON c.id = t.conversation_id AND c.status = 'active'
               GROUP BY t.tag
               ORDER BY count DESC, primary_cnt DESC, t.tag ASC`
            )
            .all()
    ) as Array<{ tag: string; count: number; primary_cnt: number }>;

    return {
      tags: rows.map((r) => ({
        tag: r.tag,
        count: r.count,
        isPrimaryCount: r.primary_cnt,
      })),
    };
  });

  app.post("/api/conversations/batch/tags", async (req, reply) => {
    const parsed = batchTagsSchema.safeParse(req.body);
    if (!parsed.success) {
      return reply.code(400).send({ error: "批量标签参数无效。", details: parsed.error.flatten() });
    }
    const { conversationIds, primaryTag, addTags = [], removeTags = [] } = parsed.data;
    if (!primaryTag && addTags.length === 0 && removeTags.length === 0) {
      return reply.code(400).send({ error: "请至少指定主标签、追加标签或移除标签之一。" });
    }

    const selectConv = db.prepare("SELECT id, primary_tag FROM conversations WHERE id = ?");
    const updatePrimary = db.prepare("UPDATE conversations SET primary_tag = ? WHERE id = ?");
    const insertTag = db.prepare(
      "INSERT OR IGNORE INTO conversation_tags (conversation_id, tag, source) VALUES (?, ?, 'manual')"
    );
    const deleteTag = db.prepare(
      "DELETE FROM conversation_tags WHERE conversation_id = ? AND tag = ?"
    );

    const updatedIds: string[] = [];
    const tx = db.transaction(() => {
      for (const id of conversationIds) {
        const row = selectConv.get(id) as { id: string; primary_tag: string | null } | undefined;
        if (!row) continue;

        const nextPrimary = primaryTag ?? row.primary_tag;
        if (primaryTag) {
          updatePrimary.run(primaryTag, id);
          insertTag.run(id, primaryTag);
        }
        for (const tag of addTags) {
          insertTag.run(id, tag);
        }
        for (const tag of removeTags) {
          if (tag === nextPrimary) continue;
          deleteTag.run(id, tag);
        }
        updatedIds.push(id);
      }
    });
    tx();

    for (const id of updatedIds) {
      syncConversationFts(db, id);
    }
    return { updated: updatedIds.length };
  });

  app.post("/api/conversations/batch/project", async (req, reply) => {
    const parsed = batchMoveProjectSchema.safeParse(req.body);
    if (!parsed.success) {
      return reply.code(400).send({ error: "批量迁移参数无效。" });
    }
    const { conversationIds, targetProjectId } = parsed.data;
    const proj = db
      .prepare("SELECT id, display_name FROM projects WHERE id = ?")
      .get(targetProjectId) as { id: number; display_name: string } | undefined;
    if (!proj) {
      return reply.code(404).send({ error: "目标工程不存在。" });
    }

    const updateStmt = db.prepare("UPDATE conversations SET project_id = ? WHERE id = ?");
    const movedIds: string[] = [];
    const tx = db.transaction(() => {
      for (const id of conversationIds) {
        const res = updateStmt.run(proj.id, id);
        if (res.changes > 0) movedIds.push(id);
      }
    });
    tx();

    for (const id of movedIds) {
      syncConversationFts(db, id);
    }
    return { moved: movedIds.length, targetProjectId: proj.id, targetProjectName: proj.display_name };
  });

  app.post("/api/conversations/batch/status", async (req, reply) => {
    const parsed = batchStatusSchema.safeParse(req.body);
    if (!parsed.success) {
      return reply.code(400).send({ error: "批量状态更新参数无效。" });
    }
    const { conversationIds, status } = parsed.data;
    const now = Date.now();
    const updateStmt = db.prepare(
      "UPDATE conversations SET status = ?, status_updated_at = ? WHERE id = ?"
    );
    const updatedIds: string[] = [];
    const tx = db.transaction(() => {
      for (const id of conversationIds) {
        const res = updateStmt.run(status, now, id);
        if (res.changes > 0) updatedIds.push(id);
      }
    });
    tx();

    for (const id of updatedIds) {
      syncConversationFts(db, id);
    }
    return { updated: updatedIds.length, status };
  });

  app.patch<{ Params: { id: string } }>("/api/conversations/:id/status", async (req, reply) => {
    const id = decodeURIComponent(req.params.id);
    const parsed = updateStatusSchema.safeParse(req.body);
    if (!parsed.success) {
      return reply.code(400).send({ error: "会话状态参数无效。" });
    }
    const { status } = parsed.data;
    const now = Date.now();
    const res = db
      .prepare("UPDATE conversations SET status = ?, status_updated_at = ? WHERE id = ?")
      .run(status, now, id);
    if (res.changes === 0) {
      return reply.code(404).send({ error: "会话不存在。" });
    }
    syncConversationFts(db, id);
    return { id, status, statusUpdatedAt: now };
  });

  app.patch<{ Params: { id: string } }>("/api/conversations/:id/meta", async (req, reply) => {
    const id = decodeURIComponent(req.params.id);
    const parsed = updateMetaSchema.safeParse(req.body);
    if (!parsed.success) {
      return reply.code(400).send({ error: "会话元数据参数无效。" });
    }
    const existing = db
      .prepare(
        "SELECT id, ai_title, summary, outcome, value_score FROM conversations WHERE id = ?"
      )
      .get(id) as
      | {
          id: string;
          ai_title: string | null;
          summary: string | null;
          outcome: string | null;
          value_score: number | null;
        }
      | undefined;
    if (!existing) {
      return reply.code(404).send({ error: "会话不存在。" });
    }

    const d = parsed.data;
    const nextAiTitle =
      d.aiTitle !== undefined ? (d.aiTitle && d.aiTitle.length > 0 ? d.aiTitle : null) : existing.ai_title;
    const nextSummary =
      d.summary !== undefined ? (d.summary && d.summary.length > 0 ? d.summary : null) : existing.summary;
    const nextOutcome =
      d.outcome !== undefined ? (d.outcome && d.outcome.length > 0 ? d.outcome : null) : existing.outcome;
    const nextValueScore = d.valueScore !== undefined ? d.valueScore : existing.value_score;

    db.prepare(
      `UPDATE conversations
       SET ai_title = ?, summary = ?, outcome = ?, value_score = ?
       WHERE id = ?`
    ).run(nextAiTitle, nextSummary, nextOutcome, nextValueScore, id);
    syncConversationFts(db, id);

    return {
      ok: true,
      aiTitle: nextAiTitle,
      summary: nextSummary,
      outcome: nextOutcome,
      valueScore: nextValueScore,
    };
  });

  app.post("/api/conversations/merge", async (req, reply) => {
    const parsed = mergeConversationsSchema.safeParse(req.body);
    if (!parsed.success) {
      return reply.code(400).send({ error: "合并会话参数无效。" });
    }
    const targetId = parsed.data.targetId;
    const sourceIds = Array.from(new Set(parsed.data.sourceIds)).filter((id) => id !== targetId);
    if (sourceIds.length === 0) {
      return reply.code(400).send({ error: "请至少选择两条不同的会话进行合并。" });
    }

    const allIds = [targetId, ...sourceIds];
    const ph = allIds.map(() => "?").join(",");
    const convRows = db
      .prepare(
        `SELECT id, title, ai_title, created_at, last_updated_at,
                turn_count, char_count, tool_use_count, searchable_text, summary
         FROM conversations
         WHERE id IN (${ph})`
      )
      .all(...allIds) as Array<{
      id: string;
      title: string;
      ai_title: string | null;
      created_at: number;
      last_updated_at: number;
      turn_count: number;
      char_count: number;
      tool_use_count: number;
      searchable_text: string;
      summary: string | null;
    }>;

    const byId = new Map(convRows.map((r) => [r.id, r]));
    const target = byId.get(targetId);
    if (!target) {
      return reply.code(404).send({ error: "目标主会话不存在。" });
    }
    const validSources = sourceIds.map((id) => byId.get(id)).filter((r): r is NonNullable<typeof r> => Boolean(r));
    if (validSources.length === 0) {
      return reply.code(404).send({ error: "待合并的源会话不存在。" });
    }

    const ordered = [target, ...validSources].sort((a, b) => a.created_at - b.created_at);
    const minCreatedAt = Math.min(...ordered.map((r) => r.created_at));
    const maxUpdatedAt = Math.max(...ordered.map((r) => r.last_updated_at));
    const totalTurns = ordered.reduce((sum, r) => sum + r.turn_count, 0);
    const totalToolUses = ordered.reduce((sum, r) => sum + r.tool_use_count, 0);
    const combinedText = ordered
      .map((r) => r.searchable_text)
      .filter(Boolean)
      .join("\n\n---\n\n")
      .slice(0, 180_000);
    const nextAiTitle = parsed.data.newTitle?.trim() || target.ai_title || null;
    const now = Date.now();

    const tx = db.transaction(() => {
      // Mark target's existing sources as segments so GET /api/conversations/:id stitches all sources chronologically
      db.prepare("UPDATE conversation_sources SET is_segment = 1 WHERE conversation_id = ?").run(
        targetId
      );

      for (const src of validSources) {
        db.prepare(
          `UPDATE conversation_sources
           SET conversation_id = ?, is_canonical = 0, is_segment = 1
           WHERE conversation_id = ?`
        ).run(targetId, src.id);

        db.prepare(
          `INSERT OR IGNORE INTO conversation_tags (conversation_id, tag, source)
           SELECT ?, tag, source FROM conversation_tags WHERE conversation_id = ?`
        ).run(targetId, src.id);

        db.prepare(
          "UPDATE knowledge_cards SET conversation_id = ? WHERE conversation_id = ?"
        ).run(targetId, src.id);

        // Soft-tombstone source with merged_into_id so future rescans redirect to targetId and never resurrect it
        db.prepare(
          `UPDATE conversations
           SET status = 'deleted', status_updated_at = ?, merged_into_id = ?
           WHERE id = ?`
        ).run(now, targetId, src.id);

        // Redirect any prior conversations that had merged into src
        db.prepare("UPDATE conversations SET merged_into_id = ? WHERE merged_into_id = ?").run(
          targetId,
          src.id
        );
      }

      db.prepare(
        `UPDATE conversations
         SET ai_title = ?, created_at = ?, last_updated_at = ?,
             turn_count = ?, char_count = ?, tool_use_count = ?,
             searchable_text = ?
         WHERE id = ?`
      ).run(
        nextAiTitle,
        minCreatedAt,
        maxUpdatedAt,
        totalTurns,
        combinedText.length,
        totalToolUses,
        combinedText,
        targetId
      );
    });
    tx();

    for (const src of validSources) {
      syncConversationFts(db, src.id);
    }
    syncConversationFts(db, targetId);

    return {
      ok: true,
      targetId,
      mergedCount: validSources.length,
    };
  });

  app.get<{
    Querystring: {
      q?: string;
      status?: string;
      projectId?: string;
      tool?: string;
      hostname?: string;
      tag?: string;
      analyzed?: string;
      sort?: string;
      minValue?: string;
      from?: string;
      to?: string;
      limit?: string;
      offset?: string;
    };
  }>("/api/conversations", async (req) => {
    const q = (req.query.q || "").trim();
    const rawStatus = (req.query.status || "active").trim();
    const status: ConversationStatus =
      rawStatus === "archived" || rawStatus === "deleted" ? rawStatus : "active";
    const projectId = req.query.projectId ? Number(req.query.projectId) : null;
    const tool = req.query.tool?.trim() || null;
    const hostname = req.query.hostname?.trim() || null;
    const tag = req.query.tag?.trim() || null;
    const analyzed = req.query.analyzed?.trim() || null;
    const sort = req.query.sort === "analyzed" ? "analyzed" : "created";
    const minValue = req.query.minValue ? Number(req.query.minValue) : null;
    const fromTs = req.query.from ? Date.parse(req.query.from) : NaN;
    const toTs = req.query.to ? Date.parse(req.query.to) : NaN;
    const limit = Math.max(1, Math.min(200, Number(req.query.limit) || 60));
    const offset = Math.max(0, Number(req.query.offset) || 0);

    const where: string[] = ["c.status = ?"];
    const args: unknown[] = [status];
    if (status === "deleted") {
      where.push("c.merged_into_id IS NULL");
    }
    let joinFts = "";
    let selectSnippet = "NULL AS snippet";
    const ftsQuery = q ? buildFtsMatchQuery(q) : "";

    if (q) {
      if (status === "active" && ftsQuery) {
        joinFts = "JOIN conversation_fts f ON f.conversation_id = c.id";
        where.push("conversation_fts MATCH ?");
        args.push(ftsQuery);
        selectSnippet = "snippet(conversation_fts, 5, '[', ']', '...', 18) AS snippet";
      } else {
        // Non-active rows are excluded from FTS5; fall back to parameterized LIKE search
        const likePattern = `%${q.replace(/[%_\\]/g, "\\$&")}%`;
        where.push(
          "(c.title LIKE ? ESCAPE '\\' OR COALESCE(c.ai_title, '') LIKE ? ESCAPE '\\' OR COALESCE(c.summary, '') LIKE ? ESCAPE '\\' OR c.searchable_text LIKE ? ESCAPE '\\')"
        );
        args.push(likePattern, likePattern, likePattern, likePattern);
      }
    }

    if (projectId && Number.isInteger(projectId)) {
      where.push("c.project_id = ?");
      args.push(projectId);
    }
    if (tool) {
      where.push("c.source_tool = ?");
      args.push(tool);
    }
    if (hostname) {
      where.push(
        "(c.hostname = ? OR EXISTS (SELECT 1 FROM conversation_sources cs WHERE cs.conversation_id = c.id AND cs.hostname = ?))"
      );
      args.push(hostname, hostname);
    }
    if (tag) {
      where.push(
        "(c.primary_tag = ? OR EXISTS (SELECT 1 FROM conversation_tags ct WHERE ct.conversation_id = c.id AND ct.tag = ?))"
      );
      args.push(tag, tag);
    }
    if (analyzed === "yes") {
      where.push("c.analyzed_at IS NOT NULL");
    } else if (analyzed === "no") {
      where.push("c.analyzed_at IS NULL");
    }
    if (minValue && Number.isFinite(minValue)) {
      where.push("c.value_score >= ?");
      args.push(minValue);
    }
    if (!Number.isNaN(fromTs)) {
      where.push("c.created_at >= ?");
      args.push(fromTs);
    }
    if (!Number.isNaN(toTs)) {
      where.push("c.created_at <= ?");
      args.push(toTs + 86_400_000);
    }

    const whereSql = where.length > 0 ? `WHERE ${where.join(" AND ")}` : "";
    const orderBySql =
      sort === "analyzed"
        ? "ORDER BY COALESCE(c.analyzed_at, 0) DESC, c.created_at DESC"
        : "ORDER BY c.created_at DESC";

    const totalRow = db
      .prepare(
        `SELECT COUNT(*) AS cnt
         FROM conversations c
         ${joinFts}
         ${whereSql}`
      )
      .get(...args) as { cnt: number };

    const rows = db
      .prepare(
        `SELECT
           c.id, c.external_id, c.source_tool, c.project_id, p.display_name AS project_name,
           c.title, c.ai_title, c.hostname, c.origin_kind, c.created_at, c.last_updated_at,
           c.turn_count, c.char_count, c.tool_use_count,
           c.primary_tag, c.summary, c.outcome, c.value_score, c.analyzed_at, c.status,
           (SELECT COUNT(*) FROM conversation_sources cs WHERE cs.conversation_id = c.id) AS dup_count,
           ${selectSnippet}
         FROM conversations c
         JOIN projects p ON p.id = c.project_id
         ${joinFts}
         ${whereSql}
         ${orderBySql}
         LIMIT ? OFFSET ?`
      )
      .all(...args, limit, offset) as Array<{
      id: string;
      external_id: string;
      source_tool: SourceTool;
      project_id: number;
      project_name: string;
      title: string;
      ai_title: string | null;
      hostname: string;
      origin_kind: string;
      created_at: number;
      last_updated_at: number;
      turn_count: number;
      char_count: number;
      tool_use_count: number;
      primary_tag: string | null;
      summary: string | null;
      outcome: string | null;
      value_score: number | null;
      analyzed_at: number | null;
      status: ConversationStatus;
      dup_count: number;
      snippet: string | null;
    }>;

    const ids = rows.map((r) => r.id);
    const tagsByConv = new Map<string, string[]>();
    const hostsByConv = new Map<string, Set<string>>();

    if (ids.length > 0) {
      const ph = ids.map(() => "?").join(",");
      const tagRows = db
        .prepare(`SELECT conversation_id, tag FROM conversation_tags WHERE conversation_id IN (${ph})`)
        .all(...ids) as Array<{ conversation_id: string; tag: string }>;
      for (const tr of tagRows) {
        const arr = tagsByConv.get(tr.conversation_id) ?? [];
        arr.push(tr.tag);
        tagsByConv.set(tr.conversation_id, arr);
      }

      const hostRows = db
        .prepare(
          `SELECT DISTINCT conversation_id, hostname FROM conversation_sources WHERE conversation_id IN (${ph})`
        )
        .all(...ids) as Array<{ conversation_id: string; hostname: string }>;
      for (const hr of hostRows) {
        if (!hr.hostname || hr.hostname === "unknown") continue;
        const set = hostsByConv.get(hr.conversation_id) ?? new Set<string>();
        set.add(hr.hostname);
        hostsByConv.set(hr.conversation_id, set);
      }
    }

    const items: ConversationListItem[] = rows.map((r) => ({
      id: r.id,
      externalId: r.external_id,
      sourceTool: r.source_tool,
      projectId: r.project_id,
      projectName: r.project_name,
      title: r.title,
      aiTitle: r.ai_title,
      hostname: r.hostname,
      originKind: r.origin_kind,
      createdAt: r.created_at,
      lastUpdatedAt: r.last_updated_at,
      turnCount: r.turn_count,
      charCount: r.char_count,
      toolUseCount: r.tool_use_count,
      duplicateCount: r.dup_count,
      hostnames: Array.from(hostsByConv.get(r.id) ?? (r.hostname ? [r.hostname] : [])),
      primaryTag: r.primary_tag,
      tags: tagsByConv.get(r.id) ?? (r.primary_tag ? [r.primary_tag] : []),
      summary: r.summary,
      outcome: r.outcome,
      valueScore: r.value_score,
      analyzedAt: r.analyzed_at,
      status: r.status ?? "active",
      snippet: r.snippet ?? undefined,
    }));

    return { total: totalRow.cnt, items };
  });

  app.get<{ Params: { id: string } }>("/api/conversations/:id", async (req, reply) => {
    const id = decodeURIComponent(req.params.id);
    const row = db
      .prepare(
        `SELECT
           c.id, c.external_id, c.source_tool, c.project_id, p.display_name AS project_name,
           c.title, c.ai_title, c.canonical_file_path, c.workspace_path, c.git_remote,
           c.hostname, c.origin_kind, c.created_at, c.last_updated_at,
           c.turn_count, c.char_count, c.tool_use_count, c.searchable_text,
           c.primary_tag, c.summary, c.outcome, c.value_score, c.analyzed_at, c.status
         FROM conversations c
         JOIN projects p ON p.id = c.project_id
         WHERE c.id = ?`
      )
      .get(id) as
      | {
          id: string;
          external_id: string;
          source_tool: SourceTool;
          project_id: number;
          project_name: string;
          title: string;
          ai_title: string | null;
          canonical_file_path: string;
          workspace_path: string | null;
          git_remote: string | null;
          hostname: string;
          origin_kind: string;
          created_at: number;
          last_updated_at: number;
          turn_count: number;
          char_count: number;
          tool_use_count: number;
          searchable_text: string;
          primary_tag: string | null;
          summary: string | null;
          outcome: string | null;
          value_score: number | null;
          analyzed_at: number | null;
          status: ConversationStatus;
        }
      | undefined;

    if (!row) {
      return reply.code(404).send({ error: "会话不存在。" });
    }

    const sourceRows = db
      .prepare(
        `SELECT
           cs.id, cs.source_key, cs.conversation_id, cs.data_source_id, ds.name AS ds_name, ds.kind AS ds_kind, ds.root_path AS ds_root,
           cs.source_tool, cs.file_path, cs.raw_project_name, cs.workspace_path,
           cs.hostname, cs.machine_id, cs.origin_kind, cs.created_at, cs.last_updated_at,
           cs.file_size, cs.turn_count, cs.is_canonical, cs.is_segment
         FROM conversation_sources cs
         JOIN data_sources ds ON ds.id = cs.data_source_id
         WHERE cs.conversation_id = ?
         ORDER BY cs.is_canonical DESC, cs.created_at ASC, cs.last_updated_at DESC`
      )
      .all(id) as Array<{
      id: number;
      source_key: string;
      conversation_id: string;
      data_source_id: number;
      ds_name: string;
      ds_kind: SourceKind;
      ds_root: string;
      source_tool: SourceTool;
      file_path: string;
      raw_project_name: string;
      workspace_path: string | null;
      hostname: string;
      machine_id: string | null;
      origin_kind: string;
      created_at: number;
      last_updated_at: number;
      file_size: number;
      turn_count: number;
      is_canonical: number;
      is_segment: number;
    }>;

    // Live-parse canonical source (or chronologically stitch all daily segments if segment-only)
    let turns: ConversationDetail["turns"] = [];
    let rawMarkdown = row.searchable_text;
    const fullCopy = sourceRows.find((s) => s.is_canonical === 1 && s.is_segment === 0)
      ?? sourceRows.find((s) => s.is_segment === 0);

    if (fullCopy) {
      try {
        const adapter = getSourceAdapter(fullCopy.ds_kind);
        const parsedList = adapter.parseFile(fullCopy.file_path, fullCopy.ds_root);
        const matched = parsedList.find((p) => p.externalId === row.external_id) ?? parsedList[0];
        if (matched) {
          turns = matched.turns;
          rawMarkdown = matched.rawMarkdown;
        }
      } catch {
        /* fallback to searchable_text */
      }
    } else {
      // Stitch multi-day segments in chronological order
      const segmentSources = sourceRows
        .filter((s) => s.is_segment === 1)
        .sort((a, b) => a.created_at - b.created_at);
      const stitchedTurns: ConversationDetail["turns"] = [];
      const mdParts: string[] = [];
      for (const seg of segmentSources) {
        try {
          const adapter = getSourceAdapter(seg.ds_kind);
          const parsedList = adapter.parseFile(seg.file_path, seg.ds_root);
          const hashIdx = seg.source_key.lastIndexOf("#");
          const segExtId = hashIdx >= 0 ? seg.source_key.slice(hashIdx + 1) : null;
          const matched =
            (segExtId ? parsedList.find((p) => p.externalId === segExtId) : undefined) ??
            parsedList.find((p) => p.externalId === row.external_id) ??
            parsedList[0];
          if (matched) {
            stitchedTurns.push(...matched.turns);
            mdParts.push(matched.rawMarkdown);
          }
        } catch {
          /* skip unreadable segment */
        }
      }
      if (stitchedTurns.length > 0) {
        turns = stitchedTurns;
        rawMarkdown = mdParts.join("\n\n---\n\n");
      }
    }

    const tags = (
      db
        .prepare("SELECT tag FROM conversation_tags WHERE conversation_id = ?")
        .all(id) as Array<{ tag: string }>
    ).map((t) => t.tag);

    const cardRows = db
      .prepare(
        `SELECT k.id, k.project_id, p.display_name AS project_name, k.conversation_id,
                k.type, k.title, k.content, k.tags_json, k.status, k.confidence,
                k.created_at, k.updated_at
         FROM knowledge_cards k
         LEFT JOIN projects p ON p.id = k.project_id
         WHERE k.conversation_id = ?
         ORDER BY k.updated_at DESC`
      )
      .all(id) as Array<{
      id: number;
      project_id: number | null;
      project_name: string | null;
      conversation_id: string | null;
      type: KnowledgeType;
      title: string;
      content: string;
      tags_json: string;
      status: KnowledgeStatus;
      confidence: number | null;
      created_at: number;
      updated_at: number;
    }>;

    const sources: ConversationSourceRecord[] = sourceRows.map((s) => ({
      id: s.id,
      conversationId: s.conversation_id,
      dataSourceId: s.data_source_id,
      dataSourceName: s.ds_name,
      sourceTool: s.source_tool,
      filePath: s.file_path,
      rawProjectName: s.raw_project_name,
      workspacePath: s.workspace_path,
      hostname: s.hostname,
      machineId: s.machine_id,
      originKind: s.origin_kind,
      createdAt: s.created_at,
      lastUpdatedAt: s.last_updated_at,
      fileSize: s.file_size,
      turnCount: s.turn_count,
      isCanonical: s.is_canonical === 1,
    }));

    const knowledgeCards: KnowledgeCardRecord[] = cardRows.map((k) => ({
      id: k.id,
      projectId: k.project_id,
      projectName: k.project_name,
      conversationId: k.conversation_id,
      conversationTitle: row.title,
      type: k.type,
      title: k.title,
      content: k.content,
      tags: safeParseStringArray(k.tags_json),
      status: k.status,
      confidence: k.confidence,
      createdAt: k.created_at,
      updatedAt: k.updated_at,
    }));

    const detail: ConversationDetail = {
      id: row.id,
      externalId: row.external_id,
      sourceTool: row.source_tool,
      projectId: row.project_id,
      projectName: row.project_name,
      title: row.title,
      aiTitle: row.ai_title,
      canonicalFilePath: row.canonical_file_path,
      workspacePath: row.workspace_path,
      gitRemote: row.git_remote,
      hostname: row.hostname,
      originKind: row.origin_kind,
      createdAt: row.created_at,
      lastUpdatedAt: row.last_updated_at,
      turnCount: row.turn_count,
      charCount: row.char_count,
      toolUseCount: row.tool_use_count,
      duplicateCount: sources.length,
      hostnames: Array.from(new Set(sources.map((s) => s.hostname).filter(Boolean))),
      primaryTag: row.primary_tag,
      tags,
      summary: row.summary,
      outcome: row.outcome,
      valueScore: row.value_score,
      analyzedAt: row.analyzed_at,
      status: row.status ?? "active",
      turns,
      rawMarkdown,
      sources,
      knowledgeCards,
    };
    return detail;
  });

  app.put<{ Params: { id: string } }>("/api/conversations/:id/tags", async (req, reply) => {
    const id = decodeURIComponent(req.params.id);
    const parsed = updateTagsSchema.safeParse(req.body);
    if (!parsed.success) {
      return reply.code(400).send({ error: "标签参数无效。" });
    }

    const exists = db.prepare("SELECT id FROM conversations WHERE id = ?").get(id);
    if (!exists) return reply.code(404).send({ error: "会话不存在。" });

    const allTags = Array.from(new Set([parsed.data.primaryTag, ...parsed.data.tags]));
    const tx = db.transaction(() => {
      db.prepare("UPDATE conversations SET primary_tag = ? WHERE id = ?").run(
        parsed.data.primaryTag,
        id
      );
      db.prepare("DELETE FROM conversation_tags WHERE conversation_id = ?").run(id);
      const ins = db.prepare(
        "INSERT INTO conversation_tags (conversation_id, tag, source) VALUES (?, ?, 'manual')"
      );
      for (const t of allTags) ins.run(id, t);
    });
    tx();
    syncConversationFts(db, id);
    return { ok: true, primaryTag: parsed.data.primaryTag, tags: allTags };
  });

  app.patch<{ Params: { id: string } }>("/api/conversations/:id/project", async (req, reply) => {
    const id = decodeURIComponent(req.params.id);
    const parsed = updateConvProjectSchema.safeParse(req.body);
    if (!parsed.success) {
      return reply.code(400).send({ error: "目标工程 ID 无效。" });
    }
    const conv = db.prepare("SELECT id FROM conversations WHERE id = ?").get(id);
    if (!conv) return reply.code(404).send({ error: "会话不存在。" });
    const proj = db
      .prepare("SELECT id, display_name FROM projects WHERE id = ?")
      .get(parsed.data.projectId) as { id: number; display_name: string } | undefined;
    if (!proj) return reply.code(404).send({ error: "目标工程不存在。" });

    db.prepare("UPDATE conversations SET project_id = ? WHERE id = ?").run(proj.id, id);
    syncConversationFts(db, id);
    return { ok: true, projectId: proj.id, projectName: proj.display_name };
  });

  app.patch<{ Params: { id: string } }>("/api/conversations/:id/title", async (req, reply) => {
    const id = decodeURIComponent(req.params.id);
    const parsed = updateConvTitleSchema.safeParse(req.body);
    if (!parsed.success) {
      return reply.code(400).send({ error: "标题长度无效（最多 120 字）。" });
    }
    const conv = db.prepare("SELECT id FROM conversations WHERE id = ?").get(id);
    if (!conv) return reply.code(404).send({ error: "会话不存在。" });

    const nextTitle = parsed.data.aiTitle || null;
    db.prepare("UPDATE conversations SET ai_title = ? WHERE id = ?").run(nextTitle, id);
    syncConversationFts(db, id);
    return { ok: true, aiTitle: nextTitle };
  });

  app.post<{ Params: { id: string }; Body?: { mode?: "tag" | "distill" } }>(
    "/api/conversations/:id/analyze",
    async (req, reply) => {
      const id = decodeURIComponent(req.params.id);
      const mode = req.body?.mode === "distill" ? "distill" : "tag";
      try {
        if (mode === "distill") {
          const cards = await analyzer.distillConversationKnowledge(id);
          return { mode, cards };
        }
        const result = await analyzer.tagConversation(id);
        return { mode, result };
      } catch (err) {
        return reply.code(500).send({ error: err instanceof Error ? err.message : String(err) });
      }
    }
  );
}

function safeParseStringArray(raw: string): string[] {
  try {
    const p = JSON.parse(raw) as unknown;
    return Array.isArray(p) ? p.map(String) : [];
  } catch {
    return [];
  }
}
