import type {
  AiHubPipelineStats,
  AiHubSummary,
  AiRunLogRecord,
  AiRunMode,
  AiRunOutputItem,
  KnowledgeCardRecord,
  KnowledgeStatus,
  KnowledgeType,
} from "../../shared/types.js";
import { loadStudioConfig } from "../config.js";
import type { StudioDb } from "../db/database.js";

export interface RecordAiRunInput {
  mode: AiRunMode;
  trigger?: "manual" | "auto";
  model: string;
  totalCount: number;
  completedCount: number;
  failedCount: number;
  createdCardsCount?: number;
  summaryText: string;
  outputs: AiRunOutputItem[];
  startedAt: number;
  finishedAt?: number;
}

const MAX_STORED_OUTPUTS = 60;

export function recordAiRun(db: StudioDb, input: RecordAiRunInput): number {
  const finishedAt = input.finishedAt ?? Date.now();
  const trimmedOutputs = input.outputs.slice(0, MAX_STORED_OUTPUTS);
  const info = db
    .prepare(
      `INSERT INTO ai_run_logs (
         mode, trigger, model, total_count, completed_count, failed_count,
         created_cards_count, summary_text, outputs_json, started_at, finished_at
       ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    )
    .run(
      input.mode,
      input.trigger ?? "manual",
      input.model || "",
      input.totalCount,
      input.completedCount,
      input.failedCount,
      input.createdCardsCount ?? 0,
      input.summaryText,
      JSON.stringify(trimmedOutputs),
      input.startedAt,
      finishedAt
    );
  return Number(info.lastInsertRowid);
}

export function listAiRuns(db: StudioDb, limit = 25): AiRunLogRecord[] {
  const safeLimit = Math.max(1, Math.min(100, Math.floor(limit)));
  const rows = db
    .prepare(
      `SELECT id, mode, trigger, model, total_count, completed_count, failed_count,
              created_cards_count, summary_text, outputs_json, started_at, finished_at
       FROM ai_run_logs
       ORDER BY finished_at DESC, id DESC
       LIMIT ?`
    )
    .all(safeLimit) as Array<{
    id: number;
    mode: AiRunMode;
    trigger: "manual" | "auto";
    model: string;
    total_count: number;
    completed_count: number;
    failed_count: number;
    created_cards_count: number;
    summary_text: string;
    outputs_json: string;
    started_at: number;
    finished_at: number;
  }>;

  // Hydrate latest knowledge card statuses so approvals reflect immediately in run history
  const knowledgeIds: number[] = [];
  const parsedByRun = new Map<number, AiRunOutputItem[]>();
  for (const r of rows) {
    let items: AiRunOutputItem[] = [];
    try {
      const parsed = JSON.parse(r.outputs_json);
      if (Array.isArray(parsed)) items = parsed as AiRunOutputItem[];
    } catch {
      items = [];
    }
    parsedByRun.set(r.id, items);
    for (const item of items) {
      if (item.kind === "knowledge") {
        const num = Number(item.id);
        if (Number.isInteger(num) && num > 0) knowledgeIds.push(num);
      }
    }
  }

  const cardStatusMap = new Map<number, KnowledgeStatus>();
  if (knowledgeIds.length > 0) {
    const uniq = Array.from(new Set(knowledgeIds));
    const ph = uniq.map(() => "?").join(",");
    const cardRows = db
      .prepare(`SELECT id, status FROM knowledge_cards WHERE id IN (${ph})`)
      .all(...uniq) as Array<{ id: number; status: KnowledgeStatus }>;
    for (const cr of cardRows) cardStatusMap.set(cr.id, cr.status);
  }

  return rows.map((r) => {
    const outputs = (parsedByRun.get(r.id) ?? []).map((item) => {
      if (item.kind === "knowledge") {
        const live = cardStatusMap.get(Number(item.id));
        return live ? { ...item, status: live } : item;
      }
      return item;
    });
    return {
      id: r.id,
      mode: r.mode,
      trigger: r.trigger,
      model: r.model,
      totalCount: r.total_count,
      completedCount: r.completed_count,
      failedCount: r.failed_count,
      createdCardsCount: r.created_cards_count,
      summaryText: r.summary_text,
      outputs,
      startedAt: r.started_at,
      finishedAt: r.finished_at,
    };
  });
}

export function buildAiHubSummary(db: StudioDb): AiHubSummary {
  const { llm } = loadStudioConfig();
  const skipSet = new Set(llm.skipProjects.map((s) => s.toLowerCase()));

  const convRows = db
    .prepare(
      `SELECT c.id, c.char_count, c.value_score,
              CASE WHEN c.ai_title IS NOT NULL AND c.ai_title != '' THEN 1 ELSE 0 END AS has_ai_title,
              CASE WHEN EXISTS (SELECT 1 FROM knowledge_cards k WHERE k.conversation_id = c.id) THEN 1 ELSE 0 END AS has_card,
              p.display_name AS project_name
       FROM conversations c
       JOIN projects p ON p.id = c.project_id
       WHERE c.status = 'active'`
    )
    .all() as Array<{
    id: string;
    char_count: number;
    value_score: number | null;
    has_ai_title: number;
    has_card: number;
    project_name: string;
  }>;

  let aiTitledConversations = 0;
  let pendingTitleConversations = 0;
  let skippedShortTitleConversations = 0;
  let highValueConversations = 0;
  let pendingDistillConversations = 0;

  for (const r of convRows) {
    const isSkippedProj = skipSet.has(r.project_name.toLowerCase());
    const isShort = llm.minCharsForAi > 0 && r.char_count < llm.minCharsForAi;
    if (r.has_ai_title === 1) {
      aiTitledConversations += 1;
    } else if (!isSkippedProj) {
      if (isShort) skippedShortTitleConversations += 1;
      else pendingTitleConversations += 1;
    }
    if ((r.value_score ?? 0) >= 4) {
      highValueConversations += 1;
      if (r.has_card === 0 && !isSkippedProj && !isShort) {
        pendingDistillConversations += 1;
      }
    }
  }

  const projAgg = db
    .prepare(
      `SELECT
         COUNT(*) AS active_projects,
         SUM(CASE WHEN cnt >= 2 THEN 1 ELSE 0 END) AS multi_projects,
         SUM(CASE WHEN cnt >= 2 AND has_sum = 1 THEN 1 ELSE 0 END) AS with_summary
       FROM (
         SELECT p.id, COUNT(c.id) AS cnt,
                CASE WHEN EXISTS (
                  SELECT 1 FROM knowledge_cards k WHERE k.project_id = p.id AND k.type = 'project_summary'
                ) THEN 1 ELSE 0 END AS has_sum
         FROM projects p
         JOIN conversations c ON c.project_id = p.id AND c.status = 'active'
         GROUP BY p.id
       )`
    )
    .get() as {
    active_projects: number;
    multi_projects: number | null;
    with_summary: number | null;
  };

  const kTypeRows = db
    .prepare(
      `SELECT type, status, COUNT(*) AS cnt
       FROM knowledge_cards
       GROUP BY type, status`
    )
    .all() as Array<{ type: string; status: KnowledgeStatus; cnt: number }>;

  const knowledgeByType: Record<string, { draft: number; approved: number }> = {};
  let draftKnowledgeCards = 0;
  let approvedKnowledgeCards = 0;
  for (const r of kTypeRows) {
    const entry = knowledgeByType[r.type] ?? { draft: 0, approved: 0 };
    if (r.status === "draft") {
      entry.draft += r.cnt;
      draftKnowledgeCards += r.cnt;
    } else if (r.status === "approved") {
      entry.approved += r.cnt;
      approvedKnowledgeCards += r.cnt;
    }
    knowledgeByType[r.type] = entry;
  }

  const profileRow = db
    .prepare(
      `SELECT length(manual_rules) AS manual_len, length(ai_compiled_profile) AS ai_len, compiled_at
       FROM personal_profile WHERE id = 1`
    )
    .get() as
    | { manual_len: number; ai_len: number; compiled_at: number | null }
    | undefined;

  const pipeline: AiHubPipelineStats = {
    totalActiveConversations: convRows.length,
    totalProjects: projAgg.active_projects,
    aiTitledConversations,
    pendingTitleConversations,
    skippedShortTitleConversations,
    minCharsForAi: llm.minCharsForAi,
    highValueConversations,
    pendingDistillConversations,
    multiSessionProjects: projAgg.multi_projects ?? 0,
    projectsWithSummary: projAgg.with_summary ?? 0,
    draftKnowledgeCards,
    approvedKnowledgeCards,
    knowledgeByType,
    profileCompiledAt: profileRow?.compiled_at ?? null,
    profileManualChars: profileRow?.manual_len ?? 0,
    profileAiChars: profileRow?.ai_len ?? 0,
  };

  const draftRows = db
    .prepare(
      `SELECT k.id, k.project_id, p.display_name AS project_name,
              k.conversation_id, COALESCE(NULLIF(c.ai_title, ''), c.title) AS conv_title,
              k.type, k.title, k.content, k.tags_json, k.status, k.confidence,
              k.created_at, k.updated_at
       FROM knowledge_cards k
       LEFT JOIN projects p ON p.id = k.project_id
       LEFT JOIN conversations c ON c.id = k.conversation_id
       WHERE k.status = 'draft'
       ORDER BY k.updated_at DESC
       LIMIT 40`
    )
    .all() as Array<{
    id: number;
    project_id: number | null;
    project_name: string | null;
    conversation_id: string | null;
    conv_title: string | null;
    type: KnowledgeType;
    title: string;
    content: string;
    tags_json: string;
    status: KnowledgeStatus;
    confidence: number | null;
    created_at: number;
    updated_at: number;
  }>;

  const draftCards: KnowledgeCardRecord[] = draftRows.map((k) => {
    let tags: string[] = [];
    try {
      const p = JSON.parse(k.tags_json);
      if (Array.isArray(p)) tags = p.map(String);
    } catch {
      tags = [];
    }
    return {
      id: k.id,
      projectId: k.project_id,
      projectName: k.project_name,
      conversationId: k.conversation_id,
      conversationTitle: k.conv_title,
      type: k.type,
      title: k.title,
      content: k.content,
      tags,
      status: k.status,
      confidence: k.confidence,
      createdAt: k.created_at,
      updatedAt: k.updated_at,
    };
  });

  const recentConvRows = db
    .prepare(
      `SELECT c.id, COALESCE(NULLIF(c.ai_title, ''), c.title) AS title,
              p.display_name AS project_name, c.primary_tag, c.summary,
              c.outcome, c.value_score, c.analyzed_at
       FROM conversations c
       JOIN projects p ON p.id = c.project_id
       WHERE c.status = 'active' AND c.analyzed_at IS NOT NULL
       ORDER BY c.analyzed_at DESC
       LIMIT 20`
    )
    .all() as Array<{
    id: string;
    title: string;
    project_name: string;
    primary_tag: string | null;
    summary: string | null;
    outcome: string | null;
    value_score: number | null;
    analyzed_at: number;
  }>;

  return {
    pipeline,
    recentRuns: listAiRuns(db, 25),
    draftCards,
    recentAnalyzedConversations: recentConvRows.map((r) => ({
      id: r.id,
      title: r.title,
      projectName: r.project_name,
      primaryTag: r.primary_tag,
      summary: r.summary,
      outcome: r.outcome,
      valueScore: r.value_score,
      analyzedAt: r.analyzed_at,
    })),
  };
}
