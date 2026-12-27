import type { FastifyInstance } from "fastify";
import { z } from "zod";
import type { StudioDb } from "../db/database.js";
import { ProfileService } from "../services/profile-service.js";

const updateProfileSchema = z.object({
  manualRules: z.string().max(30_000).optional(),
  aiCompiledProfile: z.string().max(30_000).optional(),
});

const captureMemorySchema = z.object({
  type: z.enum(["thought", "runbook", "adr", "pattern"]).optional(),
  title: z.string().trim().min(1).max(200),
  content: z.string().trim().min(1).max(50_000),
  projectId: z.number().int().positive().nullable().optional(),
  tags: z.array(z.string().trim().min(1).max(40)).max(12).optional(),
  status: z.enum(["approved", "draft"]).optional(),
});

const recallMemorySchema = z.object({
  query: z.string().trim().min(1).max(300),
  projectQuery: z.string().trim().max(160).optional(),
  tokenBudget: z.number().int().min(600).max(12_000).optional(),
  includeDrafts: z.boolean().optional(),
});

export function registerProfileRoutes(app: FastifyInstance, db: StudioDb): void {
  const profileService = new ProfileService(db);

  app.get<{ Querystring: { days?: string } }>("/api/profile", async (req) => {
    const days = req.query.days ? Number(req.query.days) : 14;
    return profileService.buildProfileSnapshot(Number.isFinite(days) ? days : 14);
  });

  app.put("/api/profile", async (req, reply) => {
    const parsed = updateProfileSchema.safeParse(req.body ?? {});
    if (!parsed.success) {
      return reply.code(400).send({ error: "个人画像参数无效。" });
    }
    profileService.updateProfile(parsed.data);
    return profileService.buildProfileSnapshot(14);
  });

  app.post("/api/profile/compile", async (_req, reply) => {
    try {
      return await profileService.compileProfileWithAi();
    } catch (err) {
      return reply.code(400).send({ error: err instanceof Error ? err.message : String(err) });
    }
  });

  app.post("/api/memory/capture", async (req, reply) => {
    const parsed = captureMemorySchema.safeParse(req.body);
    if (!parsed.success) {
      return reply.code(400).send({ error: "随手记忆参数无效，请填写标题与内容。" });
    }
    try {
      const card = profileService.captureMemory({
        ...parsed.data,
        status: parsed.data.status ?? "approved",
      });
      return { card };
    } catch (err) {
      return reply.code(400).send({ error: err instanceof Error ? err.message : String(err) });
    }
  });

  app.post("/api/memory/recall", async (req, reply) => {
    const parsed = recallMemorySchema.safeParse(req.body ?? {});
    if (!parsed.success) {
      return reply.code(400).send({ error: "请输入有效的检索关键词。" });
    }
    try {
      return profileService.buildContextBundleDetailed(parsed.data.query, {
        projectQuery: parsed.data.projectQuery,
        tokenBudget: parsed.data.tokenBudget,
        includeDrafts: parsed.data.includeDrafts,
      });
    } catch (err) {
      return reply.code(400).send({ error: err instanceof Error ? err.message : String(err) });
    }
  });
}
