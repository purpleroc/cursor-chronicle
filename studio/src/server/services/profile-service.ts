import path from "node:path";
import type {
  KnowledgeCardRecord,
  KnowledgeStatus,
  KnowledgeType,
  MemoryRecallResult,
  PersonalProfileRecord,
  ProfileSnapshot,
} from "../../shared/types.js";
import { getAutomationConfig, loadStudioConfig } from "../config.js";
import { buildFtsMatchQuery, syncKnowledgeFts, type StudioDb } from "../db/database.js";
import { recordAiRun } from "./ai-run-logger.js";
import { LlmClient } from "./llm-client.js";
import { normalizeProjectToken } from "./project-unifier.js";
import { sanitizeForExternalLlm } from "./sanitizer.js";

export interface CaptureMemoryInput {
  type?: Exclude<KnowledgeType, "project_summary">;
  title: string;
  content: string;
  projectId?: number | null;
  projectQuery?: string | null;
  tags?: string[];
  status?: KnowledgeStatus;
}

export interface ContextBundleOptions {
  projectQuery?: string;
  tokenBudget?: number;
  includeDrafts?: boolean;
}

export class ProfileService {
  private readonly llm = new LlmClient();

  constructor(private readonly db: StudioDb) {}

  getProfile(): PersonalProfileRecord {
    const row = this.db
      .prepare(
        `SELECT manual_rules, ai_compiled_profile, compiled_at, compiled_model, updated_at
         FROM personal_profile
         WHERE id = 1`
      )
      .get() as
      | {
          manual_rules: string;
          ai_compiled_profile: string;
          compiled_at: number | null;
          compiled_model: string | null;
          updated_at: number;
        }
      | undefined;

    if (!row) {
      const now = Date.now();
      this.db
        .prepare(
          `INSERT OR IGNORE INTO personal_profile (id, manual_rules, ai_compiled_profile, updated_at)
           VALUES (1, '', '', ?)`
        )
        .run(now);
      return {
        manualRules: "",
        aiCompiledProfile: "",
        compiledAt: null,
        compiledModel: null,
        updatedAt: now,
      };
    }

    return {
      manualRules: row.manual_rules,
      aiCompiledProfile: row.ai_compiled_profile,
      compiledAt: row.compiled_at,
      compiledModel: row.compiled_model,
      updatedAt: row.updated_at,
    };
  }

  updateProfile(patch: { manualRules?: string; aiCompiledProfile?: string }): PersonalProfileRecord {
    const current = this.getProfile();
    const now = Date.now();
    const manualRules =
      patch.manualRules !== undefined ? patch.manualRules.slice(0, 30_000) : current.manualRules;
    const aiCompiledProfile =
      patch.aiCompiledProfile !== undefined
        ? patch.aiCompiledProfile.slice(0, 30_000)
        : current.aiCompiledProfile;

    this.db
      .prepare(
        `UPDATE personal_profile
         SET manual_rules = ?, ai_compiled_profile = ?, updated_at = ?
         WHERE id = 1`
      )
      .run(manualRules, aiCompiledProfile, now);

    return this.getProfile();
  }

  async compileProfileWithAi(): Promise<ProfileSnapshot> {
    const startedAt = Date.now();
    const { llm } = loadStudioConfig();
    const skipSet = new Set(llm.skipProjects.map((s) => s.toLowerCase()));

    const projects = (
      this.db
        .prepare(
          `SELECT p.id, p.display_name, p.description, COUNT(c.id) AS cnt, MAX(c.created_at) AS last_at
           FROM projects p
           JOIN conversations c ON c.project_id = p.id
           WHERE c.status = 'active'
           GROUP BY p.id
           HAVING cnt >= 2
           ORDER BY last_at DESC, cnt DESC
           LIMIT 40`
        )
        .all() as Array<{
        id: number;
        display_name: string;
        description: string | null;
        cnt: number;
        last_at: number;
      }>
    ).filter((p) => !skipSet.has(p.display_name.toLowerCase()));

    const recentConvs = (
      this.db
        .prepare(
          `SELECT COALESCE(NULLIF(c.ai_title, ''), c.title) AS title,
                  c.primary_tag, c.summary, c.created_at, p.display_name AS project_name
           FROM conversations c
           JOIN projects p ON p.id = c.project_id
           WHERE c.status = 'active' AND c.ai_title IS NOT NULL AND c.ai_title != ''
           ORDER BY c.created_at DESC
           LIMIT 80`
        )
        .all() as Array<{
        title: string;
        primary_tag: string | null;
        summary: string | null;
        created_at: number;
        project_name: string;
      }>
    ).filter((c) => !skipSet.has(c.project_name.toLowerCase()));

    const approvedCards = (
      this.db
        .prepare(
          `SELECT k.type, k.title, k.content, p.display_name AS project_name
           FROM knowledge_cards k
           LEFT JOIN projects p ON p.id = k.project_id
           WHERE k.status IN ('approved', 'draft')
           ORDER BY CASE k.status WHEN 'approved' THEN 0 ELSE 1 END, k.updated_at DESC
           LIMIT 25`
        )
        .all() as Array<{
        type: string;
        title: string;
        content: string;
        project_name: string | null;
      }>
    ).filter((k) => !k.project_name || !skipSet.has(k.project_name.toLowerCase()));

    const topTags = this.db
      .prepare(
        `SELECT primary_tag AS tag, COUNT(*) AS cnt
         FROM conversations
         WHERE status = 'active' AND primary_tag IS NOT NULL AND primary_tag != ''
         GROUP BY primary_tag
         ORDER BY cnt DESC
         LIMIT 12`
      )
      .all() as Array<{ tag: string; cnt: number }>;

    const projectBlock = projects
      .slice(0, 30)
      .map(
        (p) =>
          `- ${p.display_name} (${p.cnt}条, 最近${formatDate(p.last_at)})${p.description ? `：${p.description}` : ""}`
      )
      .join("\n");

    const convBlock = recentConvs
      .slice(0, 60)
      .map(
        (c) =>
          `- ${formatDate(c.created_at)} [${c.project_name}]${c.primary_tag ? `[${c.primary_tag}]` : ""} ${c.title}${c.summary ? ` — ${c.summary.slice(0, 80)}` : ""}`
      )
      .join("\n");

    const cardBlock = approvedCards
      .slice(0, 15)
      .map(
        (k) =>
          `- [${k.type}${k.project_name ? ` / ${k.project_name}` : ""}] ${k.title}: ${k.content.replace(/\s+/g, " ").slice(0, 140)}`
      )
      .join("\n");

    const tagBlock = topTags.map((t) => `${t.tag}(${t.cnt})`).join("、");

    const { redactSecretsForLlm } = getAutomationConfig();
    const rawUserPayload = [
      `高频任务分布：${tagBlock || "暂无"}`,
      `\n重点多会话工程（按活跃排序）：\n${projectBlock || "暂无"}`,
      `\n近期会话主题样本（近 60 条）：\n${convBlock || "暂无"}`,
      ...(cardBlock ? [`\n已沉淀知识与随手记忆样本：\n${cardBlock}`] : []),
    ].join("\n");
    const safeUserPayload = sanitizeForExternalLlm(rawUserPayload, redactSecretsForLlm).text;

    const res = await this.llm.chat(
      [
        {
          role: "system",
          content: [
            "你是一名个人工程上下文架构师。请根据用户过往跨工具（Cursor / Codex / ChatGPT）的真实工程目录、近期会话主题和知识沉淀，编译一份高信噪比、可供人类快速复盘且可供未来 AI 助手秒懂背景的《个人长期上下文画像》（Markdown 格式）。",
            "要求：",
            "1. 仅陈述有数据支撑的客观事实，严禁脑补未出现的技能或经历；",
            "2. 控制在 400~800 中文字以内，信息密度极高，全部使用清晰的小标题与要点列表；",
            "3. 固定包含以下 4 个章节：",
            "   - `## 核心身份与主线领域`（2~3 条）",
            "   - `## 重点活跃工程地图`（挑出 5~10 个核心项目及一句话定位）",
            "   - `## 常用技术栈与工程习惯`",
            "   - `## 近期攻关焦点与常见痛点`",
            "4. 直接输出 Markdown 正文，不要包裹代码块围栏。",
          ].join("\n"),
        },
        {
          role: "user",
          content: safeUserPayload,
        },
      ],
      { tier: "strong", maxTokens: 1600, temperature: 0.2 }
    );

    const compiled = res.text.trim().slice(0, 30_000);
    const now = Date.now();
    this.getProfile(); // ensure row exists
    this.db
      .prepare(
        `UPDATE personal_profile
         SET ai_compiled_profile = ?, compiled_at = ?, compiled_model = ?, updated_at = ?
         WHERE id = 1`
      )
      .run(compiled, now, res.model, now);

    try {
      recordAiRun(this.db, {
        mode: "profile_compile",
        trigger: "manual",
        model: res.model,
        totalCount: 1,
        completedCount: 1,
        failedCount: 0,
        summaryText: `编译个人长期上下文画像 USER_PROFILE（${compiled.length} 字，涵盖 ${projects.length} 个核心工程）`,
        outputs: [
          {
            kind: "profile",
            id: "personal_profile",
            title: "个人长期工程上下文画像 (USER_PROFILE)",
            subtitle: compiled.slice(0, 160),
            badge: `${compiled.length} 字`,
          },
        ],
        startedAt,
        finishedAt: now,
      });
    } catch {
      /* non-fatal */
    }

    return this.buildProfileSnapshot(14);
  }

  buildProfileSnapshot(recentDays = 14): ProfileSnapshot {
    const days = Math.max(1, Math.min(365, Math.floor(recentDays)));
    const sinceMs = Date.now() - days * 24 * 60 * 60 * 1000;
    const profile = this.getProfile();

    const recentConversationCount = (
      this.db
        .prepare("SELECT COUNT(*) AS cnt FROM conversations WHERE status = 'active' AND created_at >= ?")
        .get(sinceMs) as { cnt: number }
    ).cnt;

    const recentActiveProjects = this.db
      .prepare(
        `SELECT p.id, p.display_name, p.description, COUNT(c.id) AS recent_count
         FROM projects p
         JOIN conversations c ON c.project_id = p.id
         WHERE c.status = 'active' AND c.created_at >= ?
         GROUP BY p.id
         ORDER BY recent_count DESC, MAX(c.created_at) DESC
         LIMIT 10`
      )
      .all(sinceMs) as Array<{
      id: number;
      display_name: string;
      description: string | null;
      recent_count: number;
    }>;

    const topTags = this.db
      .prepare(
        `SELECT primary_tag AS tag, COUNT(*) AS count
         FROM conversations
         WHERE status = 'active' AND primary_tag IS NOT NULL AND primary_tag != ''
         GROUP BY primary_tag
         ORDER BY count DESC
         LIMIT 8`
      )
      .all() as Array<{ tag: string; count: number }>;

    const recentThoughts = this.db
      .prepare(
        `SELECT k.id, k.type, k.title, k.content, p.display_name AS project_name, k.updated_at
         FROM knowledge_cards k
         LEFT JOIN projects p ON p.id = k.project_id
         WHERE k.status = 'approved'
         ORDER BY CASE k.type WHEN 'thought' THEN 0 WHEN 'adr' THEN 1 ELSE 2 END, k.updated_at DESC
         LIMIT 12`
      )
      .all() as Array<{
      id: number;
      type: KnowledgeType;
      title: string;
      content: string;
      project_name: string | null;
      updated_at: number;
    }>;

    const sections: string[] = [
      "# USER_PROFILE — 个人长期工程上下文",
      "",
      `> 更新时间：${new Date(profile.updatedAt).toLocaleString("zh-CN")}${
        profile.compiledAt
          ? ` · AI 画像编译于：${new Date(profile.compiledAt).toLocaleString("zh-CN")} (${profile.compiledModel || "-"})`
          : ""
      }`,
    ];

    if (profile.manualRules.trim()) {
      sections.push("", "## 个人长期原则与偏好（人工维护 · 最高优先级）", "", profile.manualRules.trim());
    }

    if (profile.aiCompiledProfile.trim()) {
      sections.push("", "## AI 编译个人画像（基于跨工具历史会话）", "", profile.aiCompiledProfile.trim());
    } else {
      sections.push(
        "",
        "## AI 编译个人画像",
        "",
        "> 尚未编译。可在 Chronicle Studio 首页点击「AI 编译个人画像」自动生成。"
      );
    }

    if (recentActiveProjects.length > 0) {
      sections.push("", `## 近 ${days} 天活跃焦点（共 ${recentConversationCount} 条会话）`, "");
      for (const p of recentActiveProjects) {
        sections.push(
          `- **${p.display_name}** (${p.recent_count} 条)${p.description ? ` — ${p.description}` : ""}`
        );
      }
    }

    if (recentThoughts.length > 0) {
      sections.push("", "## 近期已内化随手记忆与核心结论", "");
      for (const t of recentThoughts) {
        const scope = t.project_name ? `[${t.project_name}] ` : "";
        const body = t.content.replace(/\s+/g, " ").trim().slice(0, 180);
        sections.push(`- **${scope}${t.title}** (\`${t.type}\`)：${body}`);
      }
    }

    return {
      profile,
      recentDays: days,
      recentConversationCount,
      recentActiveProjects: recentActiveProjects.map((p) => ({
        id: p.id,
        displayName: p.display_name,
        description: p.description,
        recentCount: p.recent_count,
      })),
      topTags,
      recentThoughts: recentThoughts.map((t) => ({
        id: t.id,
        type: t.type,
        title: t.title,
        content: t.content,
        projectName: t.project_name,
        updatedAt: t.updated_at,
      })),
      combinedMarkdown: `${sections.join("\n").trim()}\n`,
    };
  }

  captureMemory(input: CaptureMemoryInput): KnowledgeCardRecord {
    const title = input.title.trim().slice(0, 200);
    const content = input.content.trim().slice(0, 50_000);
    if (!title || !content) {
      throw new Error("标题与正文均不能为空。");
    }

    const type: KnowledgeType = input.type || "thought";
    const status: KnowledgeStatus = input.status || "approved";
    const tags = Array.from(
      new Set((input.tags ?? []).map((t) => t.trim()).filter(Boolean).slice(0, 12))
    );

    let projectId: number | null = input.projectId ?? null;
    let projectName: string | null = null;

    if (projectId) {
      const p = this.db
        .prepare("SELECT id, display_name FROM projects WHERE id = ?")
        .get(projectId) as { id: number; display_name: string } | undefined;
      if (p) {
        projectId = p.id;
        projectName = p.display_name;
      } else {
        projectId = null;
      }
    } else if (input.projectQuery && input.projectQuery.trim()) {
      const resolved = this.resolveProjectByQuery(input.projectQuery.trim());
      if (resolved) {
        projectId = resolved.id;
        projectName = resolved.display_name;
      }
    }

    const now = Date.now();
    const res = this.db
      .prepare(
        `INSERT INTO knowledge_cards (
           project_id, conversation_id, type, title, content, tags_json, status, confidence, created_at, updated_at
         ) VALUES (?, NULL, ?, ?, ?, ?, ?, 1.0, ?, ?)`
      )
      .run(projectId, type, title, content, JSON.stringify(tags), status, now, now);

    const cardId = Number(res.lastInsertRowid);
    syncKnowledgeFts(this.db, cardId);

    return {
      id: cardId,
      projectId,
      projectName,
      conversationId: null,
      conversationTitle: null,
      type,
      title,
      content,
      tags,
      status,
      confidence: 1.0,
      createdAt: now,
      updatedAt: now,
    };
  }

  /**
   * Evidence-oriented context pack under a configurable token budget (inspired by Memex L1/L2/L3).
   * Returns: (1) compact personal rules, (2) matched knowledge cards, (3) conversation summaries + raw evidence excerpts.
   */
  buildContextBundle(query: string, options?: ContextBundleOptions): string {
    return this.buildContextBundleDetailed(query, options).markdown;
  }

  buildContextBundleDetailed(query: string, options?: ContextBundleOptions): MemoryRecallResult {
    const cleanQuery = query.trim();
    const fts = buildFtsMatchQuery(cleanQuery);
    if (!fts) {
      throw new Error("查询关键词不能为空。");
    }

    const tokenBudget = Math.max(600, Math.min(12_000, Math.floor(options?.tokenBudget ?? 3500)));
    // Conservative mixed CJK/ASCII budget (~2.6 chars per token)
    const charBudget = Math.floor(tokenBudget * 2.6);
    const project = options?.projectQuery ? this.resolveProjectByQuery(options.projectQuery) : null;
    const includeDrafts = Boolean(options?.includeDrafts);
    const statuses = includeDrafts ? ["approved", "draft"] : ["approved"];
    const statusPh = statuses.map(() => "?").join(",");

    const out: string[] = [
      `# Chronicle 上下文证据包：${cleanQuery}${project ? `（限定工程：${project.display_name}）` : ""}`,
      `> Token 预算上限：~${tokenBudget} tokens`,
    ];
    let usedChars = out.join("\n").length;

    // Layer 1: Compact manual rules reminder
    const profile = this.getProfile();
    if (profile.manualRules.trim()) {
      const rulesBlock = `\n## 个人长期约束（摘录）\n${profile.manualRules.trim().slice(0, 600)}`;
      if (usedChars + rulesBlock.length < charBudget * 0.25) {
        out.push(rulesBlock);
        usedChars += rulesBlock.length;
      }
    }

    // Layer 2: Matched knowledge cards (decisions, runbooks, thoughts)
    const kWhere = ["knowledge_fts MATCH ?", `k.status IN (${statusPh})`];
    const kArgs: unknown[] = [fts, ...statuses];
    if (project) {
      kWhere.push("k.project_id = ?");
      kArgs.push(project.id);
    }

    const kRows = this.db
      .prepare(
        `SELECT k.id, k.type, k.title, k.content, p.display_name AS project_name, k.updated_at
         FROM knowledge_cards k
         JOIN knowledge_fts kf ON kf.card_id = CAST(k.id AS TEXT)
         LEFT JOIN projects p ON p.id = k.project_id
         WHERE ${kWhere.join(" AND ")}
         ORDER BY k.updated_at DESC
         LIMIT 8`
      )
      .all(...kArgs) as Array<{
      id: number;
      type: string;
      title: string;
      content: string;
      project_name: string | null;
      updated_at: number;
    }>;

    if (kRows.length > 0) {
      out.push("\n## 命中的沉淀知识与随手记忆");
      for (const k of kRows) {
        const block = `\n### [${k.project_name || "全局"} · ${k.type}] ${k.title}\n${k.content.trim().slice(0, 1200)}`;
        if (usedChars + block.length > charBudget * 0.6) break;
        out.push(block);
        usedChars += block.length;
      }
    }

    // Layer 3: Matched conversations with raw evidence excerpts centered around matched terms
    const cWhere = ["conversation_fts MATCH ?", "c.status = 'active'"];
    const cArgs: unknown[] = [fts];
    if (project) {
      cWhere.push("c.project_id = ?");
      cArgs.push(project.id);
    }

    const cRows = this.db
      .prepare(
        `SELECT c.id, COALESCE(NULLIF(c.ai_title, ''), c.title) AS title,
                c.source_tool, c.hostname, c.primary_tag, c.summary, c.created_at,
                c.searchable_text, p.display_name AS project_name
         FROM conversations c
         JOIN projects p ON p.id = c.project_id
         JOIN conversation_fts f ON f.conversation_id = c.id
         WHERE ${cWhere.join(" AND ")}
         ORDER BY COALESCE(c.value_score, 3) DESC, c.created_at DESC
         LIMIT 8`
      )
      .all(...cArgs) as Array<{
      id: string;
      title: string;
      source_tool: string;
      hostname: string;
      primary_tag: string | null;
      summary: string | null;
      created_at: number;
      searchable_text: string;
      project_name: string;
    }>;

    if (cRows.length > 0) {
      out.push("\n## 命中历史会话与原始证据片段");
      const terms = cleanQuery
        .toLowerCase()
        .split(/\s+/)
        .map((t) => t.trim())
        .filter((t) => t.length >= 2);

      for (const c of cRows) {
        const remaining = charBudget - usedChars;
        if (remaining < 320) break;
        const evidenceWindow = Math.min(1100, Math.max(240, remaining - 220));
        const evidence = extractEvidenceWindow(c.searchable_text, terms, evidenceWindow);
        const block = [
          `\n### ${c.title} (${c.project_name} · ${c.source_tool}/${c.hostname} · ${formatDate(c.created_at)})`,
          `- 会话 ID: \`${c.id}\`${c.primary_tag ? ` · 标签: ${c.primary_tag}` : ""}`,
          ...(c.summary ? [`- 摘要: ${c.summary}`] : []),
          `- 原始证据片段:\n> ${evidence.replace(/\n+/g, "\n> ")}`,
        ].join("\n");
        if (usedChars + block.length > charBudget) break;
        out.push(block);
        usedChars += block.length;
      }
    }

    if (kRows.length === 0 && cRows.length === 0) {
      out.push(`\n> 未检索到与「${cleanQuery}」直接相关的知识卡片或历史会话。`);
    }

    const markdown = out.join("\n");
    return {
      query: cleanQuery,
      markdown,
      hitCards: kRows.length,
      hitConversations: cRows.length,
      charCount: markdown.length,
      estimatedTokens: Math.ceil(markdown.length / 2.6),
      includeDrafts,
    };
  }

  resolveProjectByQuery(query: string): { id: number; display_name: string } | null {
    const trimmed = query.trim().replace(/[/\\]+$/, "");
    if (!trimmed) return null;
    const lower = trimmed.toLowerCase();

    const byPath = this.db
      .prepare(
        `SELECT p.id, p.display_name
         FROM project_aliases a
         JOIN projects p ON p.id = a.project_id
         WHERE a.alias_key = ?`
      )
      .get(`path:${lower}`) as { id: number; display_name: string } | undefined;
    if (byPath) return byPath;

    const base = path.basename(trimmed);
    const norm = normalizeProjectToken(base);
    const byNorm = this.db
      .prepare(
        `SELECT p.id, p.display_name
         FROM project_aliases a
         JOIN projects p ON p.id = a.project_id
         WHERE a.alias_key = ? OR a.alias_key = ?`
      )
      .get(`norm:${norm}`, `raw:${base.toLowerCase()}`) as
      | { id: number; display_name: string }
      | undefined;
    if (byNorm) return byNorm;

    const byDisplay = this.db
      .prepare("SELECT id, display_name FROM projects WHERE LOWER(display_name) = ? LIMIT 1")
      .get(base.toLowerCase()) as { id: number; display_name: string } | undefined;
    if (byDisplay) return byDisplay;

    const fuzzy = this.db
      .prepare("SELECT id, display_name FROM projects WHERE LOWER(display_name) LIKE ? LIMIT 1")
      .get(`%${base.toLowerCase()}%`) as { id: number; display_name: string } | undefined;
    return fuzzy ?? null;
  }
}

function extractEvidenceWindow(text: string, terms: string[], maxChars: number): string {
  const trimmed = text.trim();
  if (trimmed.length <= maxChars) return trimmed;

  const lower = trimmed.toLowerCase();
  let hitIdx = -1;
  for (const term of terms) {
    const idx = lower.indexOf(term);
    if (idx >= 0 && (hitIdx === -1 || idx < hitIdx)) {
      hitIdx = idx;
    }
  }

  if (hitIdx < 0) {
    return `${trimmed.slice(0, maxChars)}...`;
  }

  const start = Math.max(0, hitIdx - Math.floor(maxChars * 0.3));
  const end = Math.min(trimmed.length, start + maxChars);
  const prefix = start > 0 ? "..." : "";
  const suffix = end < trimmed.length ? "..." : "";
  return `${prefix}${trimmed.slice(start, end).trim()}${suffix}`;
}

function formatDate(ms: number): string {
  const d = new Date(ms);
  if (Number.isNaN(d.getTime())) return "-";
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}
