import type { FastifyInstance } from "fastify";
import type { StudioDb } from "../db/database.js";
import { buildAiHubSummary } from "../services/ai-run-logger.js";

export function registerAiHubRoutes(app: FastifyInstance, db: StudioDb): void {
  app.get("/api/ai-hub", async () => {
    return buildAiHubSummary(db);
  });
}
