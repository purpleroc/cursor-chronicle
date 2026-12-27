import path from "node:path";
import { fileURLToPath } from "node:url";
import type { FastifyInstance } from "fastify";
import { z } from "zod";
import {
  activateLlmProfile,
  createLlmProfile,
  deleteLlmProfile,
  getDbPath,
  loadStudioConfig,
  toPublicLlmConfig,
  toPublicProfiles,
  updateLlmOptions,
  updateLlmProfile,
} from "../config.js";
import { ConversationAnalyzer } from "../services/analyzer.js";
import { AutoPipelineService } from "../services/auto-pipeline.js";
import { LlmClient } from "../services/llm-client.js";
import { sanitizeExistingConversationIndex } from "../services/sanitizer.js";
import type { StudioDb } from "../db/database.js";

const testOrModelSchema = z.object({
  profileId: z.string().trim().min(1).max(64).optional(),
  presetId: z.string().trim().min(1).max(40).optional(),
  provider: z.enum(["openai-compatible", "anthropic"]).optional(),
  baseUrl: z.string().trim().min(1).optional(),
  apiKey: z.string().optional(),
  fastModel: z.string().trim().min(1).max(120).optional(),
  strongModel: z.string().trim().min(1).max(120).optional(),
});

const optionsSchema = z.object({
  concurrency: z.number().int().min(1).max(8).optional(),
  skipProjects: z.array(z.string().trim().min(1).max(120)).max(50).optional(),
  minCharsForAi: z.number().int().min(0).max(10000).optional(),
});

const createProfileSchema = z.object({
  name: z.string().trim().min(1).max(80),
  presetId: z.string().trim().min(1).max(40).optional(),
  provider: z.enum(["openai-compatible", "anthropic"]),
  baseUrl: z.string().trim().min(1),
  apiKey: z.string().optional(),
  fastModel: z.string().trim().min(1).max(120),
  strongModel: z.string().trim().min(1).max(120),
  activate: z.boolean().optional(),
});

const updateProfileSchema = z.object({
  name: z.string().trim().min(1).max(80).optional(),
  presetId: z.string().trim().min(1).max(40).optional(),
  provider: z.enum(["openai-compatible", "anthropic"]).optional(),
  baseUrl: z.string().trim().min(1).optional(),
  apiKey: z.string().optional(),
  clearApiKey: z.boolean().optional(),
  fastModel: z.string().trim().min(1).max(120).optional(),
  strongModel: z.string().trim().min(1).max(120).optional(),
  activate: z.boolean().optional(),
});

const batchSchema = z.object({
  mode: z.enum(["tag", "distill", "project_summary"]),
  projectId: z.number().int().positive().optional(),
  conversationIds: z.array(z.string().trim().min(1)).min(1).max(500).optional(),
  limit: z.union([z.literal("all"), z.number().int().min(1).max(10000)]).optional(),
  onlyUnanalyzed: z.boolean().optional(),
  autoClassify: z.boolean().optional(),
  minConversations: z.number().int().min(1).max(100).optional(),
});

const automationPatchSchema = z.object({
  enabled: z.boolean().optional(),
  intervalMinutes: z.number().int().min(5).max(1440).optional(),
  autoScan: z.boolean().optional(),
  autoTag: z.boolean().optional(),
  autoDistill: z.boolean().optional(),
  maxTagPerRun: z.number().int().min(0).max(200).optional(),
  maxDistillPerRun: z.number().int().min(0).max(100).optional(),
  redactSecretsForLlm: z.boolean().optional(),
});

export function registerSettingsRoutes(
  app: FastifyInstance,
  db: StudioDb,
  analyzer: ConversationAnalyzer,
  autoPipeline: AutoPipelineService
): void {
  const llmClient = new LlmClient();

  app.get("/api/settings", async () => {
    const cfg = loadStudioConfig();
    const serverDir = path.dirname(fileURLToPath(import.meta.url));
    const studioRoot = path.resolve(serverDir, "../../..");
    const mcpEntry = path.join(studioRoot, "dist", "mcp", "index.js");

    return {
      llm: toPublicLlmConfig(cfg.llm),
      profiles: toPublicProfiles(cfg.profiles, cfg.activeProfileId),
      activeProfileId: cfg.activeProfileId,
      dbPath: getDbPath(),
      mcpSnippets: {
        cursor: JSON.stringify(
          {
            mcpServers: {
              "chronicle-memory": {
                command: "node",
                args: [mcpEntry],
              },
            },
          },
          null,
          2
        ),
        codex: [
          "[mcp_servers.chronicle-memory]",
          'command = "node"',
          `args = [${JSON.stringify(mcpEntry)}]`,
        ].join("\n"),
        claudeCode: `claude mcp add chronicle-memory -- node ${JSON.stringify(mcpEntry)}`,
      },
    };
  });

  app.post("/api/settings/llm/profiles", async (req, reply) => {
    const parsed = createProfileSchema.safeParse(req.body);
    if (!parsed.success) {
      return reply.code(400).send({ error: "凭证参数无效。", details: parsed.error.flatten() });
    }
    try {
      return createLlmProfile(parsed.data);
    } catch (err) {
      return reply.code(400).send({ error: err instanceof Error ? err.message : String(err) });
    }
  });

  app.put<{ Params: { id: string } }>("/api/settings/llm/profiles/:id", async (req, reply) => {
    const parsed = updateProfileSchema.safeParse(req.body);
    if (!parsed.success) {
      return reply.code(400).send({ error: "凭证更新参数无效。", details: parsed.error.flatten() });
    }
    try {
      return updateLlmProfile(req.params.id, parsed.data);
    } catch (err) {
      return reply.code(400).send({ error: err instanceof Error ? err.message : String(err) });
    }
  });

  app.post<{ Params: { id: string } }>(
    "/api/settings/llm/profiles/:id/activate",
    async (req, reply) => {
      try {
        return activateLlmProfile(req.params.id);
      } catch (err) {
        return reply.code(404).send({ error: err instanceof Error ? err.message : String(err) });
      }
    }
  );

  app.delete<{ Params: { id: string } }>("/api/settings/llm/profiles/:id", async (req, reply) => {
    try {
      return deleteLlmProfile(req.params.id);
    } catch (err) {
      return reply.code(404).send({ error: err instanceof Error ? err.message : String(err) });
    }
  });

  app.put("/api/settings/llm/options", async (req, reply) => {
    const parsed = optionsSchema.safeParse(req.body);
    if (!parsed.success) {
      return reply.code(400).send({ error: "全局分析参数无效。" });
    }
    return updateLlmOptions(parsed.data);
  });

  app.post("/api/settings/llm/test", async (req, reply) => {
    const parsed = testOrModelSchema.safeParse(req.body ?? {});
    if (!parsed.success) {
      return reply.code(400).send({ error: "测试参数无效。" });
    }
    try {
      const result = await llmClient.testConnection(parsed.data);
      return result;
    } catch (err) {
      return reply.code(400).send({
        ok: false,
        error: err instanceof Error ? err.message : String(err),
      });
    }
  });

  app.post("/api/settings/llm/models", async (req, reply) => {
    const parsed = testOrModelSchema.safeParse(req.body ?? {});
    if (!parsed.success) {
      return reply.code(400).send({ error: "参数无效。" });
    }
    try {
      const models = await llmClient.listAvailableModels(parsed.data);
      return { models };
    } catch (err) {
      return reply.code(400).send({
        error: err instanceof Error ? err.message : String(err),
      });
    }
  });

  app.get("/api/analysis/batch", async () => {
    return analyzer.getBatchStatus();
  });

  app.get<{
    Querystring: { mode?: string; projectId?: string; onlyUnanalyzed?: string; minConversations?: string };
  }>("/api/analysis/batch/preview", async (req) => {
    const mode =
      req.query.mode === "distill"
        ? "distill"
        : req.query.mode === "project_summary"
          ? "project_summary"
          : "tag";
    const projectId = req.query.projectId ? Number(req.query.projectId) : undefined;
    const minConversations = req.query.minConversations ? Number(req.query.minConversations) : undefined;
    const onlyUnanalyzed = req.query.onlyUnanalyzed !== "0";
    return analyzer.previewBatchAnalysis({
      mode,
      projectId: projectId && Number.isInteger(projectId) ? projectId : undefined,
      onlyUnanalyzed,
      minConversations:
        minConversations && Number.isInteger(minConversations) ? minConversations : undefined,
    });
  });

  app.post("/api/analysis/batch", async (req, reply) => {
    const parsed = batchSchema.safeParse(req.body);
    if (!parsed.success) {
      return reply.code(400).send({ error: "批量任务参数无效。" });
    }
    try {
      return analyzer.startBatchAnalysis(parsed.data);
    } catch (err) {
      return reply.code(409).send({ error: err instanceof Error ? err.message : String(err) });
    }
  });

  app.post("/api/analysis/batch/cancel", async () => {
    return analyzer.cancelBatchAnalysis();
  });

  app.get("/api/automation", async () => {
    return autoPipeline.getStatus();
  });

  app.put("/api/automation", async (req, reply) => {
    const parsed = automationPatchSchema.safeParse(req.body ?? {});
    if (!parsed.success) {
      return reply.code(400).send({ error: "自动化策略参数无效。", details: parsed.error.flatten() });
    }
    return autoPipeline.updateConfig(parsed.data);
  });

  app.post("/api/automation/run", async (_req, reply) => {
    try {
      return autoPipeline.triggerManualRun();
    } catch (err) {
      return reply.code(409).send({ error: err instanceof Error ? err.message : String(err) });
    }
  });

  app.post("/api/maintenance/sanitize-index", async () => {
    return sanitizeExistingConversationIndex(db);
  });
}
