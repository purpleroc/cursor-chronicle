import type { FastifyInstance } from "fastify";
import { z } from "zod";
import type {
  KnowledgeStatus,
  OverviewConversationRow,
  OverviewMonthGroup,
  OverviewProjectDigest,
  OverviewResponse,
  SourceTool,
} from "../../shared/types.js";
import { getLastWikiExportDir, loadStudioConfig, setLastWikiExportDir } from "../config.js";
import type { StudioDb } from "../db/database.js";
import { WikiExporter } from "../services/wiki-exporter.js";

const exportWikiSchema = z.object({
  targetDir: z.string().trim().min(1).max(600),
  includeDrafts: z.boolean().optional(),
});

export function registerOverviewRoutes(app: FastifyInstance, db: StudioDb): void {
  const wikiExporter = new WikiExporter(db);

  app.get("/api/overview", async (): Promise<OverviewResponse> => {
    const projectRows = db
      .prepare(
        `SELECT
           p.id, p.display_name, p.description,
           COUNT(c.id) AS conv_count,
           SUM(CASE WHEN c.ai_title IS NOT NULL AND c.ai_title != '' THEN 1 ELSE 0 END) AS ai_titled_count,
           MAX(c.created_at) AS last_at,
           (SELECT COUNT(*) FROM knowledge_cards k WHERE k.project_id = p.id) AS knowledge_count
         FROM projects p
         LEFT JOIN conversations c ON c.project_id = p.id AND c.status = 'active'
         GROUP BY p.id
         HAVING conv_count > 0
         ORDER BY conv_count DESC, last_at DESC`
      )
      .all() as Array<{
      id: number;
      display_name: string;
      description: string | null;
      conv_count: number;
      ai_titled_count: number | null;
      last_at: number | null;
      knowledge_count: number;
    }>;

    // Latest project_summary card per project
    const summaryRows = db
      .prepare(
        `SELECT id, project_id, title, content, status, updated_at
         FROM knowledge_cards
         WHERE type = 'project_summary' AND project_id IS NOT NULL
         ORDER BY updated_at DESC`
      )
      .all() as Array<{
      id: number;
      project_id: number;
      title: string;
      content: string;
      status: KnowledgeStatus;
      updated_at: number;
    }>;
    const summaryByProject = new Map<number, (typeof summaryRows)[number]>();
    for (const s of summaryRows) {
      if (!summaryByProject.has(s.project_id)) {
        summaryByProject.set(s.project_id, s);
      }
    }

    const convRows = db
      .prepare(
        `SELECT
           c.id, c.project_id, p.display_name AS project_name,
           COALESCE(NULLIF(c.ai_title, ''), c.title) AS display_title,
           c.title AS original_title,
           CASE WHEN c.ai_title IS NOT NULL AND c.ai_title != '' THEN 1 ELSE 0 END AS has_ai_title,
           c.summary, c.primary_tag, c.outcome, c.value_score,
           c.source_tool, c.hostname, c.created_at, c.char_count
         FROM conversations c
         JOIN projects p ON p.id = c.project_id
         WHERE c.status = 'active'
         ORDER BY c.created_at DESC`
      )
      .all() as Array<{
      id: string;
      project_id: number;
      project_name: string;
      display_title: string;
      original_title: string;
      has_ai_title: number;
      summary: string | null;
      primary_tag: string | null;
      outcome: string | null;
      value_score: number | null;
      source_tool: SourceTool;
      hostname: string;
      created_at: number;
      char_count: number;
    }>;

    const convsByProject = new Map<number, OverviewConversationRow[]>();
    const toolsByProject = new Map<number, Set<SourceTool>>();
    const convsByMonth = new Map<string, OverviewConversationRow[]>();

    for (const r of convRows) {
      const monthKey = toMonthKey(r.created_at);
      const item: OverviewConversationRow = {
        id: r.id,
        projectId: r.project_id,
        projectName: r.project_name,
        displayTitle: r.display_title,
        originalTitle: r.original_title,
        hasAiTitle: r.has_ai_title === 1,
        summary: r.summary,
        primaryTag: r.primary_tag,
        outcome: r.outcome,
        valueScore: r.value_score,
        sourceTool: r.source_tool,
        hostname: r.hostname,
        createdAt: r.created_at,
        monthKey,
      };

      const pList = convsByProject.get(r.project_id) ?? [];
      pList.push(item);
      convsByProject.set(r.project_id, pList);

      const tSet = toolsByProject.get(r.project_id) ?? new Set<SourceTool>();
      tSet.add(r.source_tool);
      toolsByProject.set(r.project_id, tSet);

      const mList = convsByMonth.get(monthKey) ?? [];
      mList.push(item);
      convsByMonth.set(monthKey, mList);
    }

    const projects: OverviewProjectDigest[] = projectRows.map((p) => {
      const sum = summaryByProject.get(p.id);
      return {
        id: p.id,
        displayName: p.display_name,
        description: p.description,
        conversationCount: p.conv_count,
        aiTitledCount: p.ai_titled_count ?? 0,
        sourceTools: Array.from(toolsByProject.get(p.id) ?? []),
        lastActivityAt: p.last_at,
        summaryCardId: sum?.id ?? null,
        summaryTitle: sum?.title ?? null,
        summaryContent: sum?.content ?? null,
        summaryStatus: sum?.status ?? null,
        knowledgeCount: p.knowledge_count,
        conversations: convsByProject.get(p.id) ?? [],
      };
    });

    const months: OverviewMonthGroup[] = Array.from(convsByMonth.entries())
      .sort((a, b) => b[0].localeCompare(a[0]))
      .map(([month, list]) => ({
        month,
        conversationCount: list.length,
        projectCount: new Set(list.map((c) => c.projectId)).size,
        conversations: list,
      }));

    const cardCounts = db
      .prepare(
        `SELECT
           COUNT(*) AS total,
           SUM(CASE WHEN status = 'approved' THEN 1 ELSE 0 END) AS approved,
           SUM(CASE WHEN status = 'draft' THEN 1 ELSE 0 END) AS draft
         FROM knowledge_cards`
      )
      .get() as { total: number; approved: number | null; draft: number | null };

    const { llm } = loadStudioConfig();
    const skipSet = new Set(llm.skipProjects.map((s) => s.toLowerCase()));
    const aiTitledConversations = convRows.filter((r) => r.has_ai_title === 1).length;
    let pendingTitleConversations = 0;
    let skippedShortTitleConversations = 0;
    let skippedPrivacyTitleConversations = 0;

    for (const r of convRows) {
      if (r.has_ai_title === 1) continue;
      if (skipSet.has(r.project_name.toLowerCase())) {
        skippedPrivacyTitleConversations += 1;
      } else if (llm.minCharsForAi > 0 && r.char_count < llm.minCharsForAi) {
        skippedShortTitleConversations += 1;
      } else {
        pendingTitleConversations += 1;
      }
    }

    return {
      totals: {
        totalProjects: projects.length,
        multiSessionProjects: projects.filter((p) => p.conversationCount >= 2).length,
        projectsWithSummary: projects.filter((p) => p.summaryCardId !== null).length,
        totalConversations: convRows.length,
        aiTitledConversations,
        pendingTitleConversations,
        skippedShortTitleConversations,
        skippedPrivacyTitleConversations,
        minCharsForAi: llm.minCharsForAi,
        totalKnowledgeCards: cardCounts.total,
        approvedKnowledgeCards: cardCounts.approved ?? 0,
        draftKnowledgeCards: cardCounts.draft ?? 0,
      },
      projects,
      months,
      lastWikiExportDir: getLastWikiExportDir(),
    };
  });

  app.post("/api/export/wiki", async (req, reply) => {
    const parsed = exportWikiSchema.safeParse(req.body);
    if (!parsed.success) {
      return reply.code(400).send({ error: "请提供有效的本地导出目录路径。" });
    }
    try {
      const result = wikiExporter.exportAll(parsed.data.targetDir, {
        includeDrafts: parsed.data.includeDrafts !== false,
      });
      setLastWikiExportDir(result.targetDir);
      return result;
    } catch (err) {
      return reply.code(400).send({ error: err instanceof Error ? err.message : String(err) });
    }
  });
}

function toMonthKey(ms: number): string {
  const d = new Date(ms);
  if (Number.isNaN(d.getTime())) return "unknown";
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}`;
}
