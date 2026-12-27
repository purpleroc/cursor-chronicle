import type {
  AiRunOutputItem,
  AutomationConfig,
  AutomationRunSummary,
  AutomationStatus,
} from "../../shared/types.js";
import {
  getAutomationConfig,
  loadStudioConfig,
  updateAutomationConfig,
} from "../config.js";
import type { StudioDb } from "../db/database.js";
import { recordAiRun } from "./ai-run-logger.js";
import { ConversationAnalyzer } from "./analyzer.js";
import { ConversationIndexer } from "./indexer.js";

export class AutoPipelineService {
  private timer: NodeJS.Timeout | null = null;
  private running = false;
  private nextRunAt: number | null = null;
  private lastRunAt: number | null = null;
  private lastDurationMs: number | null = null;
  private lastTrigger: "timer" | "manual" | null = null;
  private lastSummary: AutomationRunSummary | null = null;
  private lastError: string | null = null;

  constructor(
    private readonly db: StudioDb,
    private readonly analyzer: ConversationAnalyzer
  ) {}

  start(): void {
    this.scheduleNext();
  }

  stop(): void {
    if (this.timer) {
      clearTimeout(this.timer);
      this.timer = null;
    }
    this.nextRunAt = null;
  }

  getStatus(): AutomationStatus {
    return {
      config: getAutomationConfig(),
      running: this.running,
      nextRunAt: this.nextRunAt,
      lastRunAt: this.lastRunAt,
      lastDurationMs: this.lastDurationMs,
      lastTrigger: this.lastTrigger,
      lastSummary: this.lastSummary ? { ...this.lastSummary } : null,
      lastError: this.lastError,
    };
  }

  updateConfig(patch: Partial<AutomationConfig>): AutomationStatus {
    updateAutomationConfig(patch);
    this.scheduleNext();
    return this.getStatus();
  }

  triggerManualRun(): AutomationStatus {
    if (this.running) {
      throw new Error("自动增量流水线正在运行中，请稍候。");
    }
    void this.executeRun("manual");
    return this.getStatus();
  }

  private scheduleNext(): void {
    if (this.timer) {
      clearTimeout(this.timer);
      this.timer = null;
    }
    const cfg = getAutomationConfig();
    if (!cfg.enabled) {
      this.nextRunAt = null;
      return;
    }
    const delayMs = cfg.intervalMinutes * 60_000;
    this.nextRunAt = Date.now() + delayMs;
    this.timer = setTimeout(() => {
      this.timer = null;
      void this.executeRun("timer");
    }, delayMs);
    this.timer.unref();
  }

  async executeRun(trigger: "timer" | "manual"): Promise<void> {
    if (this.running) return;
    this.running = true;
    this.lastTrigger = trigger;
    this.lastError = null;
    const start = Date.now();

    const summary: AutomationRunSummary = {
      sourcesScanned: 0,
      filesScanned: 0,
      conversationsUpserted: 0,
      tagged: 0,
      distilled: 0,
      secretsRedacted: 0,
    };

    try {
      const cfg = getAutomationConfig();

      // Step 1: Incremental scan of enabled data sources
      if (cfg.autoScan) {
        const indexer = new ConversationIndexer(this.db);
        const reports = indexer.scanAllEnabled(false);
        summary.sourcesScanned = reports.length;
        for (const r of reports) {
          summary.filesScanned += r.filesScanned;
          summary.conversationsUpserted += r.conversationsUpserted;
        }
      }

      // Step 2: Incremental AI tagging & knowledge distillation (yields if manual batch is running)
      const { llm } = loadStudioConfig();
      const canRunAi =
        Boolean(llm.apiKey.trim()) && !this.analyzer.getBatchStatus().running;

      if (canRunAi && (cfg.autoTag || cfg.autoDistill)) {
        const skipSet = new Set(llm.skipProjects.map((s) => s.toLowerCase()));
        const autoOutputs: AiRunOutputItem[] = [];
        let autoCardsCreated = 0;

        if (cfg.autoTag && cfg.maxTagPerRun > 0) {
          const candidates = this.db
            .prepare(
              `SELECT c.id, p.display_name AS project_name
               FROM conversations c
               JOIN projects p ON p.id = c.project_id
               WHERE c.status = 'active'
                 AND (c.analyzed_at IS NULL OR c.ai_title IS NULL OR c.ai_title = '')
                 AND c.char_count >= ?
               ORDER BY c.created_at DESC
               LIMIT ?`
            )
            .all(llm.minCharsForAi, cfg.maxTagPerRun * 2) as Array<{
            id: string;
            project_name: string;
          }>;

          const eligible = candidates
            .filter((c) => !skipSet.has(c.project_name.toLowerCase()))
            .slice(0, cfg.maxTagPerRun);

          for (const item of eligible) {
            if (this.analyzer.getBatchStatus().running) break;
            try {
              const res = await this.analyzer.tagConversation(item.id, {
                autoClassify: true,
                skipRunLog: true,
              });
              summary.tagged += 1;
              summary.secretsRedacted += res.secretsRedacted ?? 0;
              autoOutputs.push({
                kind: "conversation",
                id: item.id,
                title: res.aiTitle,
                subtitle: res.summary,
                projectName: res.projectName,
                badge: res.primaryTag,
                valueScore: res.valueScore,
              });
            } catch (err) {
              const msg = err instanceof Error ? err.message : String(err);
              this.lastError = msg;
              // Abort AI step early on fatal auth/quota errors
              if (/(401|402|403|429|quota|balance|invalid.*key|unauthorized)/i.test(msg)) {
                break;
              }
            }
          }
        }

        if (cfg.autoDistill && cfg.maxDistillPerRun > 0 && !this.lastError) {
          const candidates = this.db
            .prepare(
              `SELECT c.id, p.display_name AS project_name
               FROM conversations c
               JOIN projects p ON p.id = c.project_id
               WHERE c.status = 'active'
                 AND c.value_score >= 4
                 AND c.char_count >= ?
                 AND NOT EXISTS (
                   SELECT 1 FROM knowledge_cards k WHERE k.conversation_id = c.id
                 )
               ORDER BY c.value_score DESC, c.created_at DESC
               LIMIT ?`
            )
            .all(llm.minCharsForAi, cfg.maxDistillPerRun * 2) as Array<{
            id: string;
            project_name: string;
          }>;

          const eligible = candidates
            .filter((c) => !skipSet.has(c.project_name.toLowerCase()))
            .slice(0, cfg.maxDistillPerRun);

          for (const item of eligible) {
            if (this.analyzer.getBatchStatus().running) break;
            try {
              const cards = await this.analyzer.distillConversationKnowledge(item.id, {
                skipRunLog: true,
              });
              summary.distilled += 1;
              autoCardsCreated += cards.length;
              for (const c of cards) {
                autoOutputs.push({
                  kind: "knowledge",
                  id: String(c.id),
                  title: c.title,
                  subtitle: c.content.slice(0, 120),
                  projectName: c.projectName,
                  badge: c.type,
                  status: c.status,
                });
              }
            } catch (err) {
              const msg = err instanceof Error ? err.message : String(err);
              this.lastError = msg;
              if (/(401|402|403|429|quota|balance|invalid.*key|unauthorized)/i.test(msg)) {
                break;
              }
            }
          }
        }

        if (summary.tagged > 0 || summary.distilled > 0) {
          try {
            recordAiRun(this.db, {
              mode: "auto_pipeline",
              trigger: trigger === "timer" ? "auto" : "manual",
              model: llm.fastModel,
              totalCount: summary.tagged + summary.distilled,
              completedCount: summary.tagged + summary.distilled,
              failedCount: 0,
              createdCardsCount: autoCardsCreated,
              summaryText: `自动增量流水线：打标 ${summary.tagged} 条、提炼 ${summary.distilled} 条（新增 ${autoCardsCreated} 张知识卡）`,
              outputs: autoOutputs,
              startedAt: start,
            });
          } catch {
            /* non-fatal */
          }
        }
      }

      this.lastSummary = summary;
      this.lastRunAt = Date.now();
      this.lastDurationMs = this.lastRunAt - start;
      console.log(
        `[Chronicle Studio] Auto-pipeline (${trigger}) finished in ${this.lastDurationMs}ms: ` +
          `sources=${summary.sourcesScanned}, upserted=${summary.conversationsUpserted}, ` +
          `tagged=${summary.tagged}, distilled=${summary.distilled}, redacted=${summary.secretsRedacted}`
      );
    } catch (err) {
      this.lastError = err instanceof Error ? err.message : String(err);
      this.lastRunAt = Date.now();
      this.lastDurationMs = this.lastRunAt - start;
      console.error("[Chronicle Studio] Auto-pipeline error:", err);
    } finally {
      this.running = false;
      this.scheduleNext();
    }
  }
}
