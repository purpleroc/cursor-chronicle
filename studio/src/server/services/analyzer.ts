import {
  DEFAULT_TAG_TAXONOMY,
  type AiRunOutputItem,
  type BatchAnalysisMode,
  type BatchAnalysisPreview,
  type BatchAnalysisStatus,
  type KnowledgeCardRecord,
  type KnowledgeType,
} from "../../shared/types.js";
import { getAutomationConfig, loadStudioConfig } from "../config.js";
import { syncConversationFts, syncKnowledgeFts, type StudioDb } from "../db/database.js";
import { recordAiRun } from "./ai-run-logger.js";
import { extractJsonObject, LlmClient } from "./llm-client.js";
import { ProjectUnifier } from "./project-unifier.js";
import { sanitizeForExternalLlm } from "./sanitizer.js";

interface TaggingPayload {
  topicTitle?: string;
  primaryTag?: string;
  tags?: string[];
  summary?: string;
  outcome?: string;
  valueScore?: number;
  targetProjectId?: number | null;
  newProjectName?: string | null;
  newProjectDescription?: string | null;
}

const MESSY_BUCKET_RE =
  /^(general|unknown|code|work|chatgpt|codex-archive|codex-abc|codex-general|codex-自动任务|0?[1-9]|1[0-2]|g-p-[0-9a-f]{8,}|referenced-chatgpt-.*)$/i;

interface DistillPayload {
  cards?: Array<{
    type?: string;
    title?: string;
    content?: string;
    tags?: string[];
    confidence?: number;
  }>;
}

export class ConversationAnalyzer {
  private readonly llm = new LlmClient();
  private readonly unifier: ProjectUnifier;
  private cancelRequested = false;
  private batchStatus: BatchAnalysisStatus = {
    running: false,
    cancelled: false,
    abortedReason: null,
    mode: null,
    projectId: null,
    model: null,
    total: 0,
    completed: 0,
    skipped: 0,
    failed: 0,
    currentTitle: null,
    startedAt: null,
    finishedAt: null,
    lastError: null,
  };

  constructor(private readonly db: StudioDb) {
    this.unifier = new ProjectUnifier(db);
  }

  getBatchStatus(): BatchAnalysisStatus {
    return { ...this.batchStatus };
  }

  cancelBatchAnalysis(): BatchAnalysisStatus {
    if (this.batchStatus.running) {
      this.cancelRequested = true;
      this.batchStatus.cancelled = true;
    }
    return this.getBatchStatus();
  }

  async tagConversation(
    conversationId: string,
    options?: { autoClassify?: boolean; skipRunLog?: boolean }
  ): Promise<{
    aiTitle: string;
    primaryTag: string;
    tags: string[];
    summary: string;
    outcome: string;
    valueScore: number;
    projectId: number;
    projectName: string;
    projectReclassified: boolean;
    secretsRedacted: number;
  }> {
    const startedAt = Date.now();
    const autoClassify = options?.autoClassify !== false;
    const row = this.db
      .prepare(
        `SELECT c.id, c.project_id, c.title, c.searchable_text, c.content_hash, c.turn_count,
                p.display_name AS project_name, p.description AS project_desc
         FROM conversations c
         JOIN projects p ON p.id = c.project_id
         WHERE c.id = ?`
      )
      .get(conversationId) as
      | {
          id: string;
          project_id: number;
          title: string;
          searchable_text: string;
          content_hash: string;
          turn_count: number;
          project_name: string;
          project_desc: string | null;
        }
      | undefined;

    if (!row) throw new Error("会话不存在。");

    // Live candidate project catalog (excluding generic/messy buckets so conversations move OUT of them, never INTO them)
    const candidateProjects = autoClassify
      ? (
          this.db
            .prepare(
              `SELECT p.id, p.display_name, p.description, COUNT(c.id) AS cnt
               FROM projects p
               LEFT JOIN conversations c ON c.project_id = p.id AND c.status = 'active'
               GROUP BY p.id
               HAVING cnt > 0 OR p.canonical_key LIKE 'ai:%'
               ORDER BY cnt DESC, p.updated_at DESC
               LIMIT 90`
            )
            .all() as Array<{
            id: number;
            display_name: string;
            description: string | null;
            cnt: number;
          }>
        )
          .filter((p) => !MESSY_BUCKET_RE.test(p.display_name.trim()))
          .slice(0, 75)
      : [];

    const candidateLines = candidateProjects
      .map(
        (p) =>
          `${p.id}: ${p.display_name} [${p.cnt}条]${p.description ? ` (${p.description.slice(0, 32)})` : ""}`
      )
      .join("\n");

    const { redactSecretsForLlm } = getAutomationConfig();
    const sanitized = sanitizeForExternalLlm(row.searchable_text, redactSecretsForLlm);
    const excerpt = buildCompactExcerpt(sanitized.text, 6500);
    const systemLines = [
      "你是一名资深工程记忆分析助手。请分析给定的 AI 编程对话，输出严格 JSON（不要附加任何解释或 Markdown 围栏）。",
      `primaryTag 必须从以下候选之一选择：${DEFAULT_TAG_TAXONOMY.join("、")}。`,
      "topicTitle 要求：10~24 字精炼中文主题标题，直击本次对话真正解决的问题或完成的任务，严禁包含文件路径、@引用、口语废话（如“帮我看一下”）。",
      "tags 要求：包含 primaryTag 及 2~4 个具体技术/业务关键词标签（如 WAF降噪、SQLite、MCP、软删除）。",
    ];

    if (autoClassify) {
      systemLines.push(
        "工程自动聚类规则（targetProjectId / newProjectName / newProjectDescription）：",
        "1) 优先从「已有工程目录」中自动聚类到主题最相关的多会话工程（优先选择会话数较多且定位清晰的已有项目 ID 填入 targetProjectId）；",
        "2) 若当前所在工程本身已是清晰匹配的代码仓或已聚类主题，保持其 ID 不要乱动；若当前在 code/work/unknown/月份/哈希等模糊目录，或对话明显属于另一个已有工程，则归入最匹配的已有工程 ID；",
        "3) 仅当与所有已有工程均无关时，将 targetProjectId 设为 null，并在 newProjectName 提炼一个 4~14 字可复用的新主题项目名（如「MCP 与本地工具配置」「安全运营与周报统计」「个人投资研究」），方便后续相关多条会话自动聚类进来，严禁把单次 bug 当项目名，并附 15~30 字 newProjectDescription。",
        '输出结构：{"topicTitle":"WAF 告警降噪与预筛规则优化","primaryTag":"排障","tags":["排障","WAF降噪","规则配置"],"summary":"60字以内的一句话核心摘要","outcome":"已解决|进行中|未闭环|纯问答","valueScore":4,"targetProjectId":56,"newProjectName":null,"newProjectDescription":null}'
      );
    } else {
      systemLines.push(
        '输出结构：{"topicTitle":"WAF 告警降噪与预筛规则优化","primaryTag":"排障","tags":["排障","WAF降噪","规则配置"],"summary":"60字以内的一句话核心摘要","outcome":"已解决|进行中|未闭环|纯问答","valueScore":4}'
      );
    }
    systemLines.push(
      "valueScore 为 1-5 整数（1=无复用价值的闲聊/极短改动，3=普通开发记录，4-5=含清晰根因、架构取舍或可复用方法论的高价值对话）。"
    );

    const userContent = [
      `当前工程：id=${row.project_id}, 名称=${row.project_name}${row.project_desc ? ` (${row.project_desc})` : ""}`,
      `原标题：${row.title}`,
      `轮次：${row.turn_count}`,
      ...(autoClassify && candidateLines ? ["\n已有工程目录（id: 名称）：\n" + candidateLines] : []),
      `\n对话摘录：\n${excerpt}`,
    ].join("\n");

    const res = await this.llm.chat(
      [
        { role: "system", content: systemLines.join("\n") },
        { role: "user", content: userContent },
      ],
      { tier: "fast", maxTokens: 640, temperature: 0.1 }
    );

    const parsed = extractJsonObject<TaggingPayload>(res.text);
    const aiTitle = String(parsed.topicTitle || "").trim().replace(/^["'《「]+|["'》」]+$/g, "").slice(0, 60);
    const primaryTag = normalizePrimaryTag(parsed.primaryTag);
    const tags = Array.from(
      new Set([
        primaryTag,
        ...(Array.isArray(parsed.tags)
          ? parsed.tags.map((t) => String(t).trim()).filter(Boolean).slice(0, 5)
          : []),
      ])
    );
    const summary = String(parsed.summary || "").trim().slice(0, 260);
    const outcome = String(parsed.outcome || "已解决").trim().slice(0, 32);
    const valueScore = Math.max(1, Math.min(5, Math.round(Number(parsed.valueScore) || 3)));

    let finalProjectId = row.project_id;
    if (autoClassify) {
      const targetId =
        typeof parsed.targetProjectId === "number" && Number.isInteger(parsed.targetProjectId)
          ? parsed.targetProjectId
          : null;
      const resolved = this.unifier.findOrCreateAiProject({
        targetProjectId: targetId,
        newProjectName: targetId ? null : parsed.newProjectName,
        newProjectDescription: targetId ? null : parsed.newProjectDescription,
        fallbackProjectId: row.project_id,
      });
      finalProjectId = resolved.projectId;
    }

    const now = Date.now();
    const tx = this.db.transaction(() => {
      this.db
        .prepare(
          `UPDATE conversations
           SET project_id = ?,
               ai_title = COALESCE(NULLIF(?, ''), ai_title),
               primary_tag = ?, summary = ?, outcome = ?, value_score = ?, analyzed_at = ?, analyzed_hash = ?
           WHERE id = ?`
        )
        .run(finalProjectId, aiTitle, primaryTag, summary, outcome, valueScore, now, row.content_hash, row.id);

      // Keep manual tags intact; replace rule/ai tags
      this.db
        .prepare("DELETE FROM conversation_tags WHERE conversation_id = ? AND source != 'manual'")
        .run(row.id);

      const insertTag = this.db.prepare(
        `INSERT OR IGNORE INTO conversation_tags (conversation_id, tag, source)
         VALUES (?, ?, 'ai')`
      );
      for (const t of tags) {
        insertTag.run(row.id, t);
      }
    });
    tx();
    syncConversationFts(this.db, row.id);

    const finalProjectName =
      finalProjectId === row.project_id
        ? row.project_name
        : ((
            this.db
              .prepare("SELECT display_name FROM projects WHERE id = ?")
              .get(finalProjectId) as { display_name: string } | undefined
          )?.display_name ?? row.project_name);

    const result = {
      aiTitle: aiTitle || row.title,
      primaryTag,
      tags,
      summary,
      outcome,
      valueScore,
      projectId: finalProjectId,
      projectName: finalProjectName,
      projectReclassified: finalProjectId !== row.project_id,
      secretsRedacted: sanitized.redactionCount,
    };

    if (!options?.skipRunLog) {
      recordAiRun(this.db, {
        mode: "tag",
        trigger: "manual",
        model: res.model,
        totalCount: 1,
        completedCount: 1,
        failedCount: 0,
        summaryText: `单条打标：生成主题「${result.aiTitle}」（${primaryTag} · ${valueScore}/5）`,
        outputs: [
          {
            kind: "conversation",
            id: row.id,
            title: result.aiTitle,
            subtitle: summary,
            projectName: finalProjectName,
            badge: primaryTag,
            valueScore,
          },
        ],
        startedAt,
      });
    }

    return result;
  }

  async distillConversationKnowledge(
    conversationId: string,
    options?: { skipRunLog?: boolean }
  ): Promise<KnowledgeCardRecord[]> {
    const startedAt = Date.now();
    const row = this.db
      .prepare(
        `SELECT c.id, c.project_id, c.title, c.searchable_text, p.display_name AS project_name
         FROM conversations c
         JOIN projects p ON p.id = c.project_id
         WHERE c.id = ?`
      )
      .get(conversationId) as
      | {
          id: string;
          project_id: number;
          title: string;
          searchable_text: string;
          project_name: string;
        }
      | undefined;

    if (!row) throw new Error("会话不存在。");

    const { redactSecretsForLlm } = getAutomationConfig();
    const sanitized = sanitizeForExternalLlm(row.searchable_text, redactSecretsForLlm);
    const excerpt = buildCompactExcerpt(sanitized.text, 16_000);
    const res = await this.llm.chat(
      [
        {
          role: "system",
          content: [
            "你是一名顶尖软件架构师与知识提炼专家。请从以下工程对话中提炼 1~3 条高信噪比、可被未来 AI 助手复用的知识卡片，严格输出 JSON。",
            "跳过中间试错弯路，只保留最终被验证的根因、解法、架构约束或可复用模式。",
            "type 仅允许：runbook（排障踩坑录：现象→根因→解法→避坑）、adr（架构/方案决策与约束）、pattern（可复用工作流/Prompt/编码规范）。",
            '格式：{"cards":[{"type":"runbook","title":"简洁标题","content":"Markdown 正文（精炼、可执行）","tags":["标签1"],"confidence":0.9}]}',
            '如果该对话没有值得沉淀的复用知识，返回 {"cards":[]}。',
          ].join("\n"),
        },
        {
          role: "user",
          content: `工程名：${row.project_name}\n对话标题：${row.title}\n\n对话内容：\n${excerpt}`,
        },
      ],
      { tier: "strong", maxTokens: 2000, temperature: 0.2 }
    );

    const parsed = extractJsonObject<DistillPayload>(res.text);
    const cards = Array.isArray(parsed.cards) ? parsed.cards : [];
    const created: KnowledgeCardRecord[] = [];
    const now = Date.now();

    for (const c of cards.slice(0, 4)) {
      const title = String(c.title || "").trim();
      const content = String(c.content || "").trim();
      if (!title || !content) continue;
      const type = normalizeKnowledgeType(c.type);
      const tags = Array.isArray(c.tags)
        ? c.tags.map((t) => String(t).trim()).filter(Boolean).slice(0, 6)
        : [];
      const confidence =
        typeof c.confidence === "number" && Number.isFinite(c.confidence)
          ? Math.max(0, Math.min(1, c.confidence))
          : 0.8;

      const info = this.db
        .prepare(
          `INSERT INTO knowledge_cards (
             project_id, conversation_id, type, title, content, tags_json, status, confidence, created_at, updated_at
           ) VALUES (?, ?, ?, ?, ?, ?, 'draft', ?, ?, ?)`
        )
        .run(
          row.project_id,
          row.id,
          type,
          title,
          content,
          JSON.stringify(tags),
          confidence,
          now,
          now
        );

      const cardId = Number(info.lastInsertRowid);
      syncKnowledgeFts(this.db, cardId);
      created.push({
        id: cardId,
        projectId: row.project_id,
        projectName: row.project_name,
        conversationId: row.id,
        conversationTitle: row.title,
        type,
        title,
        content,
        tags,
        status: "draft",
        confidence,
        createdAt: now,
        updatedAt: now,
      });
    }

    if (!options?.skipRunLog) {
      recordAiRun(this.db, {
        mode: "distill",
        trigger: "manual",
        model: res.model,
        totalCount: 1,
        completedCount: 1,
        failedCount: 0,
        createdCardsCount: created.length,
        summaryText:
          created.length > 0
            ? `从「${row.title.slice(0, 32)}」提炼出 ${created.length} 张知识卡片（草稿待审核）`
            : `分析「${row.title.slice(0, 32)}」完成：暂无独立知识卡片沉淀`,
        outputs: created.map((c) => ({
          kind: "knowledge" as const,
          id: String(c.id),
          title: c.title,
          subtitle: c.content.slice(0, 120),
          projectName: c.projectName,
          badge: c.type,
          status: c.status,
        })),
        startedAt,
      });
    }

    return created;
  }

  async generateProjectSummary(
    projectId: number,
    options?: { skipRunLog?: boolean }
  ): Promise<KnowledgeCardRecord> {
    const startedAt = Date.now();
    const proj = this.db
      .prepare("SELECT id, display_name, git_remote, description FROM projects WHERE id = ?")
      .get(projectId) as
      | { id: number; display_name: string; git_remote: string | null; description: string | null }
      | undefined;
    if (!proj) throw new Error("项目不存在。");

    const convs = this.db
      .prepare(
        `SELECT COALESCE(NULLIF(ai_title, ''), title) AS title,
                source_tool, hostname, created_at, primary_tag, summary, value_score
         FROM conversations
         WHERE project_id = ? AND status = 'active'
         ORDER BY created_at DESC
         LIMIT 60`
      )
      .all(projectId) as Array<{
      title: string;
      source_tool: string;
      hostname: string;
      created_at: number;
      primary_tag: string | null;
      summary: string | null;
      value_score: number | null;
    }>;

    if (convs.length === 0) {
      throw new Error("该项目暂无可总结的会话。");
    }

    const timelineLines = convs
      .reverse()
      .map((c) => {
        const date = new Date(c.created_at).toISOString().slice(0, 10);
        const tag = c.primary_tag ? `[${c.primary_tag}]` : "";
        const sum = c.summary ? ` — ${c.summary}` : "";
        return `- ${date} (${c.source_tool}/${c.hostname}) ${tag} ${c.title}${sum}`;
      })
      .join("\n");

    const { redactSecretsForLlm } = getAutomationConfig();
    const safeTimeline = sanitizeForExternalLlm(timelineLines, redactSecretsForLlm).text;

    const res = await this.llm.chat(
      [
        {
          role: "system",
          content:
            "你是一名资深技术负责人。请根据该工程的会话时间线，输出一份简洁、高信息密度的 Markdown《项目演进与工程记忆摘要》，包含：1) 核心目标与模块；2) 关键演进脉络；3) 高频踩坑与注意事项；4) 建议后续沉淀的规范。直接输出 Markdown 正文。",
        },
        {
          role: "user",
          content: `工程名：${proj.display_name}${proj.description ? `\n定位：${proj.description}` : ""}\nGit：${proj.git_remote || "未知"}\n会话数（近60条）：${convs.length}\n\n时间线：\n${safeTimeline}`,
        },
      ],
      { tier: "strong", maxTokens: 2000, temperature: 0.2 }
    );

    const now = Date.now();
    const title = `${proj.display_name} — 项目演进总结 (${new Date(now).toISOString().slice(0, 10)})`;
    const content = res.text.trim();
    const tags = ["项目总结", proj.display_name];

    // Upsert the latest project_summary card for this project to avoid accumulating stale duplicates
    const existing = this.db
      .prepare(
        `SELECT id, status, created_at
         FROM knowledge_cards
         WHERE project_id = ? AND type = 'project_summary'
         ORDER BY updated_at DESC
         LIMIT 1`
      )
      .get(proj.id) as { id: number; status: "draft" | "approved" | "archived"; created_at: number } | undefined;

    let cardId: number;
    let status: "draft" | "approved" | "archived" = "draft";
    let createdAt = now;

    if (existing) {
      cardId = existing.id;
      status = existing.status === "archived" ? "draft" : existing.status;
      createdAt = existing.created_at;
      this.db
        .prepare(
          `UPDATE knowledge_cards
           SET title = ?, content = ?, tags_json = ?, status = ?, updated_at = ?
           WHERE id = ?`
        )
        .run(title, content, JSON.stringify(tags), status, now, cardId);
    } else {
      const info = this.db
        .prepare(
          `INSERT INTO knowledge_cards (
             project_id, conversation_id, type, title, content, tags_json, status, confidence, created_at, updated_at
           ) VALUES (?, NULL, 'project_summary', ?, ?, ?, 'draft', 0.9, ?, ?)`
        )
        .run(proj.id, title, content, JSON.stringify(tags), now, now);
      cardId = Number(info.lastInsertRowid);
    }

    syncKnowledgeFts(this.db, cardId);

    const card: KnowledgeCardRecord = {
      id: cardId,
      projectId: proj.id,
      projectName: proj.display_name,
      conversationId: null,
      conversationTitle: null,
      type: "project_summary",
      title,
      content,
      tags,
      status,
      confidence: 0.9,
      createdAt,
      updatedAt: now,
    };

    if (!options?.skipRunLog) {
      recordAiRun(this.db, {
        mode: "project_summary",
        trigger: "manual",
        model: res.model,
        totalCount: 1,
        completedCount: 1,
        failedCount: 0,
        createdCardsCount: 1,
        summaryText: `生成工程「${proj.display_name}」演进总结（基于 ${convs.length} 条会话）`,
        outputs: [
          {
            kind: "knowledge",
            id: String(card.id),
            title: card.title,
            subtitle: card.content.slice(0, 140),
            projectName: proj.display_name,
            badge: "project_summary",
            status: card.status,
          },
        ],
        startedAt,
      });
    }

    return card;
  }

  private selectBatchCandidates(params: {
    mode: BatchAnalysisMode;
    projectId?: number;
    conversationIds?: string[];
    limit?: number | "all";
    onlyUnanalyzed?: boolean;
    minConversations?: number;
  }): {
    filtered: Array<{ id: string; title: string; project_name: string }>;
    skippedShortCount: number;
    skippedPrivacyCount: number;
  } {
    const { llm } = loadStudioConfig();
    const onlyUnanalyzed = params.onlyUnanalyzed !== false;
    const skipSet = new Set(llm.skipProjects.map((s) => s.toLowerCase()));

    if (params.mode === "project_summary") {
      const minConvs = Math.max(1, Math.min(100, Math.floor(params.minConversations ?? 2)));
      const where: string[] = [];
      const args: unknown[] = [];

      if (params.projectId) {
        where.push("p.id = ?");
        args.push(params.projectId);
      }
      if (onlyUnanalyzed) {
        where.push(
          "NOT EXISTS (SELECT 1 FROM knowledge_cards k WHERE k.project_id = p.id AND k.type = 'project_summary')"
        );
      }

      const whereClause = where.length > 0 ? `WHERE ${where.join(" AND ")}` : "";
      const hasNumericLimit = typeof params.limit === "number" && Number.isFinite(params.limit);
      const limitSql = hasNumericLimit ? "LIMIT ?" : "";
      const finalArgs = hasNumericLimit
        ? [...args, minConvs, Math.max(1, Math.min(500, Math.floor(params.limit as number)))]
        : [...args, minConvs];

      const rows = this.db
        .prepare(
          `SELECT p.id, p.display_name, COUNT(c.id) AS conv_cnt, MAX(c.created_at) AS last_at
           FROM projects p
           JOIN conversations c ON c.project_id = p.id AND c.status = 'active'
           ${whereClause}
           GROUP BY p.id
           HAVING conv_cnt >= ?
           ORDER BY conv_cnt DESC, last_at DESC
           ${limitSql}`
        )
        .all(...finalArgs) as Array<{
        id: number;
        display_name: string;
        conv_cnt: number;
      }>;

      const filtered = rows
        .filter((r) => !skipSet.has(r.display_name.toLowerCase()))
        .map((r) => ({
          id: String(r.id),
          title: `${r.display_name} (${r.conv_cnt} 条会话)`,
          project_name: r.display_name,
        }));
      return {
        filtered,
        skippedShortCount: 0,
        skippedPrivacyCount: rows.length - filtered.length,
      };
    }

    const where: string[] = [];
    const args: unknown[] = [];

    const explicitIds = Array.isArray(params.conversationIds)
      ? Array.from(new Set(params.conversationIds.map((s) => s.trim()).filter(Boolean))).slice(0, 500)
      : [];

    if (explicitIds.length > 0) {
      const ph = explicitIds.map(() => "?").join(",");
      where.push(`c.id IN (${ph})`);
      args.push(...explicitIds);
    } else {
      where.push("c.status = 'active'");
      if (params.projectId) {
        where.push("c.project_id = ?");
        args.push(params.projectId);
      }
      if (params.mode === "tag" && onlyUnanalyzed) {
        where.push(
          "(c.analyzed_at IS NULL OR c.analyzed_hash != c.content_hash OR c.ai_title IS NULL OR c.ai_title = '')"
        );
      }
      if (params.mode === "distill") {
        where.push("(c.value_score IS NULL OR c.value_score >= 4)");
        if (onlyUnanalyzed) {
          where.push("NOT EXISTS (SELECT 1 FROM knowledge_cards k WHERE k.conversation_id = c.id)");
        }
      }
    }

    const whereClause = where.length > 0 ? `WHERE ${where.join(" AND ")}` : "";
    const rows = this.db
      .prepare(
        `SELECT c.id, COALESCE(NULLIF(c.ai_title, ''), c.title) AS title,
                c.char_count, p.display_name AS project_name
         FROM conversations c
         JOIN projects p ON p.id = c.project_id
         ${whereClause}
         ORDER BY c.created_at DESC`
      )
      .all(...args) as Array<{
      id: string;
      title: string;
      char_count: number;
      project_name: string;
    }>;

    let skippedPrivacyCount = 0;
    let skippedShortCount = 0;
    const eligible: Array<{ id: string; title: string; project_name: string }> = [];

    for (const r of rows) {
      if (skipSet.has(r.project_name.toLowerCase())) {
        skippedPrivacyCount += 1;
        continue;
      }
      if (explicitIds.length === 0 && llm.minCharsForAi > 0 && r.char_count < llm.minCharsForAi) {
        skippedShortCount += 1;
        continue;
      }
      eligible.push({ id: r.id, title: r.title, project_name: r.project_name });
    }

    const hasNumericLimit =
      explicitIds.length === 0 && typeof params.limit === "number" && Number.isFinite(params.limit);
    const filtered = hasNumericLimit
      ? eligible.slice(0, Math.max(1, Math.min(10000, Math.floor(params.limit as number))))
      : eligible;

    return { filtered, skippedShortCount, skippedPrivacyCount };
  }

  previewBatchAnalysis(params: {
    mode: BatchAnalysisMode;
    projectId?: number;
    onlyUnanalyzed?: boolean;
    minConversations?: number;
  }): BatchAnalysisPreview {
    const cfg = loadStudioConfig();
    const activeProfile = cfg.profiles.find((p) => p.id === cfg.activeProfileId);
    const { filtered, skippedShortCount, skippedPrivacyCount } = this.selectBatchCandidates({
      mode: params.mode,
      projectId: params.projectId,
      limit: "all",
      onlyUnanalyzed: params.onlyUnanalyzed,
      minConversations: params.minConversations,
    });
    return {
      mode: params.mode,
      pendingCount: filtered.length,
      skippedShortCount,
      skippedPrivacyCount,
      minCharsForAi: cfg.llm.minCharsForAi,
      model: params.mode === "tag" ? cfg.llm.fastModel : cfg.llm.strongModel,
      profileName: activeProfile?.name || cfg.llm.presetId || "默认凭证",
      concurrency: Math.max(1, Math.min(8, cfg.llm.concurrency)),
    };
  }

  startBatchAnalysis(params: {
    mode: BatchAnalysisMode;
    projectId?: number;
    conversationIds?: string[];
    limit?: number | "all";
    onlyUnanalyzed?: boolean;
    autoClassify?: boolean;
    minConversations?: number;
  }): BatchAnalysisStatus {
    if (this.batchStatus.running) {
      throw new Error("已有批量分析任务正在运行，请等待完成或先点击停止。");
    }

    const { llm } = loadStudioConfig();
    const { filtered, skippedPrivacyCount } = this.selectBatchCandidates({
      mode: params.mode,
      projectId: params.projectId,
      conversationIds: params.conversationIds,
      limit: params.limit ?? 30,
      onlyUnanalyzed: params.onlyUnanalyzed,
      minConversations: params.minConversations,
    });

    this.cancelRequested = false;
    this.batchStatus = {
      running: filtered.length > 0,
      cancelled: false,
      abortedReason: null,
      mode: params.mode,
      projectId: params.projectId ?? null,
      model: params.mode === "tag" ? llm.fastModel : llm.strongModel,
      total: filtered.length,
      completed: 0,
      skipped: skippedPrivacyCount,
      failed: 0,
      currentTitle: null,
      startedAt: Date.now(),
      finishedAt: filtered.length === 0 ? Date.now() : null,
      lastError: null,
    };

    if (filtered.length > 0) {
      const concurrency = Math.max(1, Math.min(8, llm.concurrency));
      void this.runQueue(filtered, params.mode, concurrency, params.autoClassify !== false);
    }
    return this.getBatchStatus();
  }

  private async runQueue(
    items: Array<{ id: string; title: string }>,
    mode: BatchAnalysisMode,
    concurrency: number,
    autoClassify: boolean
  ): Promise<void> {
    const runStartedAt = this.batchStatus.startedAt ?? Date.now();
    const runModel = this.batchStatus.model ?? "";
    const collectedOutputs: AiRunOutputItem[] = [];
    let createdCardsCount = 0;

    let cursor = 0;
    let consecutiveFailures = 0;
    const MAX_CONSECUTIVE_FAILURES = 5;

    const runOne = async (id: string): Promise<void> => {
      if (mode === "tag") {
        const res = await this.tagConversation(id, { autoClassify, skipRunLog: true });
        if (collectedOutputs.length < 60) {
          collectedOutputs.push({
            kind: "conversation",
            id,
            title: res.aiTitle,
            subtitle: res.summary,
            projectName: res.projectName,
            badge: res.primaryTag,
            valueScore: res.valueScore,
          });
        }
      } else if (mode === "distill") {
        const cards = await this.distillConversationKnowledge(id, { skipRunLog: true });
        createdCardsCount += cards.length;
        for (const c of cards) {
          if (collectedOutputs.length < 60) {
            collectedOutputs.push({
              kind: "knowledge",
              id: String(c.id),
              title: c.title,
              subtitle: c.content.slice(0, 120),
              projectName: c.projectName,
              badge: c.type,
              status: c.status,
            });
          }
        }
      } else {
        const card = await this.generateProjectSummary(Number(id), { skipRunLog: true });
        createdCardsCount += 1;
        if (collectedOutputs.length < 60) {
          collectedOutputs.push({
            kind: "knowledge",
            id: String(card.id),
            title: card.title,
            subtitle: card.content.slice(0, 140),
            projectName: card.projectName,
            badge: "project_summary",
            status: card.status,
          });
        }
      }
    };

    const executeWithRetry = async (id: string): Promise<void> => {
      try {
        await runOne(id);
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        const isTransient = /429|rate.?limit|timeout|502|503|504|ECONNRESET|fetch failed/i.test(msg);
        if (!isTransient || this.cancelRequested) {
          throw err;
        }
        await sleep(1400);
        if (this.cancelRequested) throw err;
        await runOne(id);
      }
    };

    const worker = async (): Promise<void> => {
      while (cursor < items.length) {
        if (this.cancelRequested || consecutiveFailures >= MAX_CONSECUTIVE_FAILURES) {
          break;
        }
        const idx = cursor++;
        const item = items[idx];
        this.batchStatus.currentTitle = item.title;
        try {
          await executeWithRetry(item.id);
          this.batchStatus.completed += 1;
          consecutiveFailures = 0;
        } catch (err) {
          this.batchStatus.failed += 1;
          consecutiveFailures += 1;
          this.batchStatus.lastError = err instanceof Error ? err.message : String(err);
          if (consecutiveFailures >= MAX_CONSECUTIVE_FAILURES && !this.cancelRequested) {
            this.batchStatus.abortedReason = `连续失败 ${MAX_CONSECUTIVE_FAILURES} 次已自动熔断暂停，请检查 API 额度/限流或网络后继续（已完成结果已保存，支持断点续跑）。`;
            break;
          }
        }
      }
    };

    try {
      await Promise.all(
        Array.from({ length: Math.min(concurrency, Math.max(1, items.length)) }, () => worker())
      );
    } finally {
      const finishedAt = Date.now();
      this.batchStatus.running = false;
      this.batchStatus.currentTitle = null;
      this.batchStatus.finishedAt = finishedAt;

      if (this.batchStatus.completed > 0 || this.batchStatus.failed > 0) {
        const modeSummary =
          mode === "tag"
            ? `批量打标完成 ${this.batchStatus.completed}/${items.length} 条会话（新生成主题与摘要）`
            : mode === "distill"
              ? `批量知识提炼扫描 ${this.batchStatus.completed}/${items.length} 条高价值会话，新产出 ${createdCardsCount} 张知识卡片`
              : `批量生成 ${this.batchStatus.completed}/${items.length} 份工程演进总结`;
        try {
          recordAiRun(this.db, {
            mode,
            trigger: "manual",
            model: runModel,
            totalCount: items.length,
            completedCount: this.batchStatus.completed,
            failedCount: this.batchStatus.failed,
            createdCardsCount,
            summaryText: modeSummary,
            outputs: collectedOutputs,
            startedAt: runStartedAt,
            finishedAt,
          });
        } catch {
          /* non-fatal logging error */
        }
      }
    }
  }
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function buildCompactExcerpt(text: string, maxChars: number): string {
  if (text.length <= maxChars) return text;
  const headSize = Math.floor(maxChars * 0.45);
  const tailSize = Math.floor(maxChars * 0.45);
  const head = text.slice(0, headSize);
  const tail = text.slice(text.length - tailSize);
  return `${head}\n\n[... 中间省略 ${text.length - headSize - tailSize} 字符 ...]\n\n${tail}`;
}

function normalizePrimaryTag(raw: string | undefined): string {
  const s = (raw || "").trim();
  const valid = DEFAULT_TAG_TAXONOMY as readonly string[];
  if (valid.includes(s)) return s;
  if (s.includes("排障") || s.toLowerCase().includes("debug")) return "排障";
  if (s.includes("安全") || s.includes("审计")) return "安全审计";
  if (s.includes("架构") || s.includes("重构")) return "架构重构";
  if (s.includes("调研") || s.includes("分析")) return "技术调研";
  if (s.includes("配置") || s.includes("运维")) return "配置运维";
  if (s.includes("闲聊") || s.includes("问答")) return "闲聊问答";
  return "需求开发";
}

function normalizeKnowledgeType(raw: string | undefined): KnowledgeType {
  if (raw === "runbook" || raw === "adr" || raw === "pattern" || raw === "project_summary") {
    return raw;
  }
  return "pattern";
}
