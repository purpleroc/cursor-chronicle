import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import fastifyStatic from "@fastify/static";
import Fastify from "fastify";
import { openStudioDb } from "./db/database.js";
import { CsrfManager, registerSecurityHooks } from "./security.js";
import { ConversationAnalyzer } from "./services/analyzer.js";
import { AutoPipelineService } from "./services/auto-pipeline.js";
import { ConversationIndexer } from "./services/indexer.js";
import { registerAiHubRoutes } from "./routes/ai-hub.js";
import { registerConversationRoutes } from "./routes/conversations.js";
import { registerKnowledgeRoutes } from "./routes/knowledge.js";
import { registerOverviewRoutes } from "./routes/overview.js";
import { registerProfileRoutes } from "./routes/profile.js";
import { registerProjectRoutes } from "./routes/projects.js";
import { registerSettingsRoutes } from "./routes/settings.js";
import { registerSourceRoutes } from "./routes/sources.js";

const HOST = "127.0.0.1";
const PORT = Number(process.env.PORT) || 4189;

async function main(): Promise<void> {
  const db = openStudioDb();
  const analyzer = new ConversationAnalyzer(db);
  const autoPipeline = new AutoPipelineService(db, analyzer);
  const csrf = new CsrfManager();

  const app = Fastify({ logger: false });
  registerSecurityHooks(app, csrf);

  app.get("/api/health", async () => ({ ok: true }));
  app.get("/api/csrf-token", async () => ({ token: csrf.getToken() }));

  registerSourceRoutes(app, db);
  registerProjectRoutes(app, db, analyzer);
  registerConversationRoutes(app, db, analyzer);
  registerKnowledgeRoutes(app, db);
  registerOverviewRoutes(app, db);
  registerAiHubRoutes(app, db);
  registerProfileRoutes(app, db);
  registerSettingsRoutes(app, db, analyzer, autoPipeline);

  // Serve built web bundle when available
  const currentDir = path.dirname(fileURLToPath(import.meta.url));
  const webDistDir = path.resolve(currentDir, "../web");
  if (fs.existsSync(path.join(webDistDir, "index.html"))) {
    await app.register(fastifyStatic, {
      root: webDistDir,
      prefix: "/",
    });
    app.setNotFoundHandler((req, reply) => {
      if (req.url.startsWith("/api/")) {
        return reply.code(404).send({ error: "API 路由不存在。" });
      }
      return reply.sendFile("index.html");
    });
  }

  await app.listen({ host: HOST, port: PORT });
  console.log(`[Chronicle Studio] Server listening at http://${HOST}:${PORT}`);
  autoPipeline.start();

  // If DB has zero conversations yet, kick off initial background scan of default sources
  const convCount = (db.prepare("SELECT COUNT(*) AS cnt FROM conversations").get() as { cnt: number }).cnt;
  if (convCount === 0) {
    setImmediate(() => {
      try {
        const indexer = new ConversationIndexer(db);
        const reports = indexer.scanAllEnabled(false);
        const total = reports.reduce((sum, r) => sum + r.conversationsUpserted, 0);
        console.log(`[Chronicle Studio] Initial scan finished: ${total} conversations indexed.`);
      } catch (err) {
        console.error("[Chronicle Studio] Initial scan error:", err);
      }
    });
  }
}

main().catch((err) => {
  console.error("[Chronicle Studio] Fatal startup error:", err);
  process.exit(1);
});
