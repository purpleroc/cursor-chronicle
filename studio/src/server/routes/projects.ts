import fs from "node:fs";
import path from "node:path";
import type { FastifyInstance } from "fastify";
import { z } from "zod";
import type { ProjectMemoryFormat } from "../../shared/types.js";
import type { StudioDb } from "../db/database.js";
import { resolveSafeDirectoryPath } from "../security.js";
import { ConversationAnalyzer } from "../services/analyzer.js";
import { KnowledgeExporter } from "../services/knowledge-exporter.js";
import { ProjectAiAdvisor } from "../services/project-ai-advisor.js";
import { ProjectUnifier } from "../services/project-unifier.js";

const mergeSchema = z.object({
  sourceProjectIds: z.array(z.number().int().positive()).min(1),
  targetProjectId: z.number().int().positive(),
  newDisplayName: z.string().trim().min(1).max(120).optional(),
});

const reassignSchema = z.object({
  moves: z
    .array(
      z.object({
        conversationId: z.string().trim().min(1),
        targetProjectId: z.number().int().positive(),
      })
    )
    .min(1)
    .max(200),
});

const renameSchema = z.object({
  displayName: z.string().trim().min(1).max(120),
  description: z.string().max(1000).optional(),
});

const createProjectSchema = z.object({
  displayName: z.string().trim().min(1).max(120),
  description: z.string().max(1000).optional(),
});

const deleteProjectSchema = z.object({
  mode: z.enum(["archive_conversations", "soft_delete_conversations", "move_to_project"]),
  targetProjectId: z.number().int().positive().optional(),
});

const batchProfileUpdateSchema = z.object({
  updates: z
    .array(
      z.object({
        projectId: z.number().int().positive(),
        displayName: z.string().trim().min(1).max(120).optional(),
        description: z.string().max(1000).optional(),
      })
    )
    .min(1)
    .max(200),
});

const writeMemorySchema = z.object({
  format: z.enum(["agents-md", "claude-md", "cursor-mdc"]),
  targetDir: z.string().trim().min(1),
  includeDrafts: z.boolean().optional(),
});

export function registerProjectRoutes(
  app: FastifyInstance,
  db: StudioDb,
  analyzer: ConversationAnalyzer
): void {
  const unifier = new ProjectUnifier(db);
  const exporter = new KnowledgeExporter(db);
  const aiAdvisor = new ProjectAiAdvisor(db);

  app.get("/api/projects", async () => {
    return {
      projects: unifier.listProjects(),
      suggestions: unifier.suggestDuplicateProjects(),
    };
  });

  app.post("/api/projects", async (req, reply) => {
    const parsed = createProjectSchema.safeParse(req.body);
    if (!parsed.success) {
      return reply.code(400).send({ error: "请输入有效的工程名称（1~120 字）。" });
    }
    try {
      return unifier.createProject(parsed.data.displayName, parsed.data.description);
    } catch (err) {
      return reply.code(409).send({ error: err instanceof Error ? err.message : String(err) });
    }
  });

  app.post("/api/projects/ai-suggestions", async (_req, reply) => {
    try {
      return await aiAdvisor.suggestMergesWithAi();
    } catch (err) {
      return reply.code(400).send({ error: err instanceof Error ? err.message : String(err) });
    }
  });

  app.post<{ Params: { id: string }; Body?: { limit?: number } }>(
    "/api/projects/:id/ai-reassign",
    async (req, reply) => {
      const id = Number(req.params.id);
      if (!Number.isInteger(id) || id <= 0) {
        return reply.code(400).send({ error: "无效的项目 ID。" });
      }
      try {
        const limit = req.body?.limit ? Number(req.body.limit) : 45;
        return await aiAdvisor.suggestBucketReassignments(id, limit);
      } catch (err) {
        return reply.code(400).send({ error: err instanceof Error ? err.message : String(err) });
      }
    }
  );

  app.post("/api/projects/reassign-conversations", async (req, reply) => {
    const parsed = reassignSchema.safeParse(req.body);
    if (!parsed.success) {
      return reply.code(400).send({ error: "会话归队参数无效。" });
    }
    try {
      return unifier.reassignConversations(parsed.data.moves);
    } catch (err) {
      return reply.code(400).send({ error: err instanceof Error ? err.message : String(err) });
    }
  });

  app.post("/api/projects/batch-update", async (req, reply) => {
    const parsed = batchProfileUpdateSchema.safeParse(req.body);
    if (!parsed.success) {
      return reply.code(400).send({ error: "批量更新工程参数无效。" });
    }
    return unifier.batchUpdateProjectProfiles(parsed.data.updates);
  });

  app.delete("/api/projects/empty", async () => {
    return unifier.deleteEmptyProjects();
  });

  app.delete<{ Params: { id: string } }>("/api/projects/:id", async (req, reply) => {
    const id = Number(req.params.id);
    if (!Number.isInteger(id) || id <= 0) {
      return reply.code(400).send({ error: "无效的项目 ID。" });
    }
    const parsed = deleteProjectSchema.safeParse(req.body ?? { mode: "soft_delete_conversations" });
    if (!parsed.success) {
      return reply.code(400).send({ error: "删除工程参数无效。" });
    }
    try {
      return unifier.deleteProject(id, parsed.data.mode, parsed.data.targetProjectId);
    } catch (err) {
      return reply.code(400).send({ error: err instanceof Error ? err.message : String(err) });
    }
  });

  app.post("/api/projects/merge", async (req, reply) => {
    const parsed = mergeSchema.safeParse(req.body);
    if (!parsed.success) {
      return reply.code(400).send({ error: "合并参数无效。" });
    }
    try {
      const result = unifier.mergeProjects(
        parsed.data.sourceProjectIds,
        parsed.data.targetProjectId,
        parsed.data.newDisplayName
      );
      return result;
    } catch (err) {
      return reply.code(400).send({ error: err instanceof Error ? err.message : String(err) });
    }
  });

  app.patch<{ Params: { id: string } }>("/api/projects/:id", async (req, reply) => {
    const id = Number(req.params.id);
    if (!Number.isInteger(id) || id <= 0) {
      return reply.code(400).send({ error: "无效的项目 ID。" });
    }
    const parsed = renameSchema.safeParse(req.body);
    if (!parsed.success) {
      return reply.code(400).send({ error: "项目名称无效。" });
    }
    try {
      unifier.renameProject(id, parsed.data.displayName, parsed.data.description);
      return { ok: true };
    } catch (err) {
      return reply.code(400).send({ error: err instanceof Error ? err.message : String(err) });
    }
  });

  app.post<{ Params: { id: string } }>("/api/projects/:id/summarize", async (req, reply) => {
    const id = Number(req.params.id);
    if (!Number.isInteger(id) || id <= 0) {
      return reply.code(400).send({ error: "无效的项目 ID。" });
    }
    try {
      const card = await analyzer.generateProjectSummary(id);
      return { card };
    } catch (err) {
      return reply.code(500).send({ error: err instanceof Error ? err.message : String(err) });
    }
  });

  app.get<{
    Params: { id: string };
    Querystring: { format?: string; includeDrafts?: string };
  }>("/api/projects/:id/export", async (req, reply) => {
    const id = Number(req.params.id);
    if (!Number.isInteger(id) || id <= 0) {
      return reply.code(400).send({ error: "无效的项目 ID。" });
    }
    const format = (req.query.format || "agents-md") as ProjectMemoryFormat;
    if (!["agents-md", "claude-md", "cursor-mdc", "prompt-pack"].includes(format)) {
      return reply.code(400).send({ error: "不支持的导出格式。" });
    }
    const includeDrafts = req.query.includeDrafts === "true" || req.query.includeDrafts === "1";
    try {
      return exporter.exportProjectMemory(id, format, includeDrafts);
    } catch (err) {
      return reply.code(404).send({ error: err instanceof Error ? err.message : String(err) });
    }
  });

  app.post<{ Params: { id: string } }>("/api/projects/:id/export/write", async (req, reply) => {
    const id = Number(req.params.id);
    if (!Number.isInteger(id) || id <= 0) {
      return reply.code(400).send({ error: "无效的项目 ID。" });
    }
    const parsed = writeMemorySchema.safeParse(req.body);
    if (!parsed.success) {
      return reply.code(400).send({ error: "导出写入参数无效。" });
    }
    try {
      const targetRoot = resolveSafeDirectoryPath(parsed.data.targetDir);
      const exported = exporter.exportProjectMemory(
        id,
        parsed.data.format,
        Boolean(parsed.data.includeDrafts)
      );

      let outPath: string;
      if (parsed.data.format === "cursor-mdc") {
        const rulesDir = path.join(targetRoot, ".cursor", "rules");
        fs.mkdirSync(rulesDir, { recursive: true });
        outPath = path.join(rulesDir, exported.filename);
      } else {
        outPath = path.join(targetRoot, exported.filename);
      }

      fs.writeFileSync(outPath, exported.content, "utf8");
      return { ok: true, writtenPath: outPath, cardCount: exported.cardCount };
    } catch (err) {
      return reply.code(400).send({ error: err instanceof Error ? err.message : String(err) });
    }
  });
}
