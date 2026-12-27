import type {
  AiConversationReassignSuggestion,
  AiMixedBucketNotice,
  AiProjectAuditResult,
  AiProjectMergeSuggestion,
  AiProjectRenameSuggestion,
  SourceTool,
} from "../../shared/types.js";
import { loadStudioConfig } from "../config.js";
import type { StudioDb } from "../db/database.js";
import { extractJsonObject, LlmClient } from "./llm-client.js";
import { ProjectUnifier } from "./project-unifier.js";

interface RawAuditPayload {
  projectProfiles?: Array<{
    projectId?: number;
    suggestedName?: string;
    description?: string;
    reason?: string;
  }>;
  mergeGroups?: Array<{
    projectIds?: number[];
    suggestedName?: string;
    confidence?: string;
    reason?: string;
  }>;
  mixedBuckets?: Array<{
    projectId?: number;
    reason?: string;
  }>;
}

interface RawReassignPayload {
  assignments?: Array<{
    conversationId?: string;
    targetProjectId?: number;
    confidence?: string;
    reason?: string;
  }>;
}

const GENERIC_BUCKET_NAMES = new Set([
  "general",
  "unknown",
  "code",
  "work",
  "codex-archive",
  "codex-abc",
  "codex-general",
  "codex-自动任务",
  "chatgpt",
]);

/** Matches pure month / year / date archive folder names such as 01..12, 2026, 2026-05, 5月 */
const TIME_BUCKET_RE =
  /^(0?[1-9]|1[0-2]|20\d{2}|20\d{2}[-_/.](0?[1-9]|1[0-2])(-[0-3]\d)?|(20\d{2}年)?(0?[1-9]|1[0-2])月)$/i;

function isTimeOrDateBucket(name: string): boolean {
  return TIME_BUCKET_RE.test(name.trim());
}

function isProtectedContainerBucket(name: string): boolean {
  const lower = name.trim().toLowerCase();
  return GENERIC_BUCKET_NAMES.has(lower) || isTimeOrDateBucket(name);
}

function normalizeConfidence(raw: string | undefined): "high" | "medium" | "low" {
  const s = (raw || "").toLowerCase().trim();
  if (s === "high" || s === "高") return "high";
  if (s === "low" || s === "低") return "low";
  return "medium";
}

export class ProjectAiAdvisor {
  private readonly llm = new LlmClient();
  private readonly unifier: ProjectUnifier;

  constructor(private readonly db: StudioDb) {
    this.unifier = new ProjectUnifier(db);
  }

  /**
   * Sends ONLY compact project profiles (id, name, aliases, paths, sample titles — NO raw code)
   * to the configured LLM in a single call to detect semantic duplicates & mixed buckets.
   */
  async suggestMergesWithAi(): Promise<AiProjectAuditResult> {
    const { llm } = loadStudioConfig();
    const skipSet = new Set(llm.skipProjects.map((s) => s.toLowerCase()));

    const allProjects = this.unifier
      .listProjects()
      .filter((p) => p.conversationCount > 0 && !skipSet.has(p.displayName.toLowerCase()));

    if (allProjects.length === 0) {
      return {
        projectProfiles: [],
        mergeGroups: [],
        mixedBuckets: [],
        model: llm.strongModel || llm.fastModel,
      };
    }

    const byId = new Map(allProjects.map((p) => [p.id, p]));
    const sampleStmt = this.db.prepare(
      `SELECT COALESCE(ai_title, title) AS title, summary
       FROM conversations
       WHERE project_id = ? AND status = 'active'
       ORDER BY last_updated_at DESC
       LIMIT 6`
    );

    const profiles = allProjects.slice(0, 100).map((p) => {
      const samples = (sampleStmt.all(p.id) as Array<{ title: string; summary: string | null }>).map(
        (r) => (r.summary ? `${r.title.slice(0, 40)}（${r.summary.slice(0, 45)}）` : r.title.slice(0, 55))
      );
      return {
        id: p.id,
        name: p.displayName,
        convs: p.conversationCount,
        tools: p.sourceTools,
        aliases: p.aliases.slice(0, 4),
        paths: p.workspacePaths.slice(0, 2),
        samples,
      };
    });

    const res = await this.llm.chat(
      [
        {
          role: "system",
          content: [
            "你是一名资深的软件工程项目治理专家。以下是用户在多台机器、多个 AI 工具（Cursor / Codex / ChatGPT）下收集的工程目录画像列表。",
            "请一次完成三项梳理，并严格输出 JSON（不要附加任何解释或 Markdown 围栏）：",
            "1. projectProfiles：为列表中每个有价值的工程生成定位说明与命名建议：",
            "   - description：15~36 字中文，精准概括该工程当前在干什么。",
            "   - suggestedName：遵循「保留清晰代码仓名 + 改掉乱码/哈希/模糊名」原则！",
            "     * 若原名已是清晰的代码仓库/项目名（如 waf-handler、CursorGuardServer、ctf_agent、baicizhan），suggestedName 必须原样保留原名，不要强行改名；",
            "     * 若原名是随机哈希、截断长句、临时/模糊名（如 g-p-6a198ef5...、referenced-chatgpt-...、moltbot-testaa），则根据会话内容给出清晰简洁的新工程名（4~16 字）；",
            "     * 严禁把按月份/日期归档的目录（如 01~12、2026、2026-05）当成单一项目来改名或合并！它们是按时间切分的容器，应放入 mixedBuckets。",
            "2. mergeGroups：确实属于【同一个真实工程项目】、因目录名/前缀/缩写/工具差异而分裂的多个工程组。",
            "   - 谨慎保守：不要把明显是独立仓库的工程合并；严禁把 general/unknown/code/work/ChatGPT 或 01~12 等月份日期目录放进 mergeGroups！",
            "   - 每组至少包含 2 个存在的 projectIds。",
            "3. mixedBuckets：明显是「多项目大杂烩混合桶」（如 general、unknown、code、work、Codex-Archive、ChatGPT、01~12 月份目录等），提醒用户适合按会话拆分归队。",
            'JSON 格式：{"projectProfiles":[{"projectId":1,"suggestedName":"原名或新名","description":"15~36字中文定位","reason":"简短说明"}],"mergeGroups":[{"projectIds":[1,2],"suggestedName":"推荐规范工程名","confidence":"high|medium|low","reason":"简短中文依据"}],"mixedBuckets":[{"projectId":3,"reason":"简短中文说明"}]}',
          ].join("\n"),
        },
        {
          role: "user",
          content: JSON.stringify(profiles),
        },
      ],
      { tier: "strong", maxTokens: 4000, temperature: 0.1 }
    );

    const parsed = extractJsonObject<RawAuditPayload>(res.text);

    const projectProfiles: AiProjectRenameSuggestion[] = [];
    const seenProfileIds = new Set<number>();
    for (const item of parsed.projectProfiles ?? []) {
      const pid = Number(item.projectId);
      const proj = byId.get(pid);
      if (!proj || seenProfileIds.has(pid)) continue;
      // Hard guard: never suggest renaming pure month/date archive folders as a single project
      if (isTimeOrDateBucket(proj.displayName)) continue;
      seenProfileIds.add(pid);
      const suggestedName = String(item.suggestedName || "").trim() || proj.displayName;
      const description = String(item.description || "").trim().slice(0, 140);
      if (!description && suggestedName === proj.displayName) continue;
      projectProfiles.push({
        projectId: proj.id,
        currentName: proj.displayName,
        suggestedName,
        shouldRename: suggestedName !== proj.displayName,
        description,
        conversationCount: proj.conversationCount,
        reason: String(item.reason || "").trim().slice(0, 120),
      });
    }
    // Put projects needing rename at the top
    projectProfiles.sort((a, b) => {
      if (a.shouldRename !== b.shouldRename) return a.shouldRename ? -1 : 1;
      return b.conversationCount - a.conversationCount;
    });

    const mergeGroups: AiProjectMergeSuggestion[] = [];
    const usedGroupKeys = new Set<string>();

    for (const g of parsed.mergeGroups ?? []) {
      // Hard guard: strip any month/date archive buckets or generic container buckets from mergeGroups
      const validIds = Array.from(
        new Set(
          (g.projectIds ?? [])
            .map(Number)
            .filter((id) => {
              const p = byId.get(id);
              return Boolean(p && !isProtectedContainerBucket(p.displayName));
            })
        )
      );
      if (validIds.length < 2) continue;
      const key = [...validIds].sort((a, b) => a - b).join(",");
      if (usedGroupKeys.has(key)) continue;
      usedGroupKeys.add(key);

      const members = validIds
        .map((id) => byId.get(id)!)
        .sort((a, b) => b.conversationCount - a.conversationCount);

      mergeGroups.push({
        suggestedTargetId: members[0].id,
        suggestedTargetName: (g.suggestedName || "").trim() || members[0].displayName,
        confidence: normalizeConfidence(g.confidence),
        reason: String(g.reason || "语义与会话主题高度一致").trim().slice(0, 180),
        projects: members.map((m) => ({
          id: m.id,
          displayName: m.displayName,
          conversationCount: m.conversationCount,
          sourceTools: m.sourceTools,
        })),
      });
    }

    const mixedBuckets: AiMixedBucketNotice[] = [];
    const seenBucketIds = new Set<number>();
    // Always surface pure month/date archive folders as mixed buckets with clear guidance
    for (const proj of allProjects) {
      if (isTimeOrDateBucket(proj.displayName)) {
        seenBucketIds.add(proj.id);
        mixedBuckets.push({
          projectId: proj.id,
          displayName: proj.displayName,
          conversationCount: proj.conversationCount,
          reason:
            "按月份/日期归档的目录（非单一工程），切勿整桶合并；请检查数据源类型或按会话拆分归队。",
        });
      }
    }
    for (const b of parsed.mixedBuckets ?? []) {
      const pid = Number(b.projectId);
      const proj = byId.get(pid);
      if (!proj || seenBucketIds.has(pid)) continue;
      seenBucketIds.add(pid);
      mixedBuckets.push({
        projectId: proj.id,
        displayName: proj.displayName,
        conversationCount: proj.conversationCount,
        reason: String(b.reason || "包含多个不同主题的会话，建议按会话拆分归队")
          .trim()
          .slice(0, 160),
      });
    }

    return {
      projectProfiles,
      mergeGroups,
      mixedBuckets,
      model: res.model,
    };
  }

  /**
   * Analyzes conversations inside a mixed bucket (e.g. Codex-Archive, general, unknown, code)
   * and suggests which concrete existing project each conversation belongs to.
   */
  async suggestBucketReassignments(
    sourceProjectId: number,
    limit = 45
  ): Promise<{
    suggestions: AiConversationReassignSuggestion[];
    scannedCount: number;
    remainingTotal: number;
    model: string;
  }> {
    const { llm } = loadStudioConfig();
    const skipSet = new Set(llm.skipProjects.map((s) => s.toLowerCase()));

    const sourceProj = this.db
      .prepare("SELECT id, display_name FROM projects WHERE id = ?")
      .get(sourceProjectId) as { id: number; display_name: string } | undefined;
    if (!sourceProj) {
      throw new Error("源工程不存在。");
    }

    const totalRow = this.db
      .prepare("SELECT COUNT(*) AS cnt FROM conversations WHERE project_id = ? AND status = 'active'")
      .get(sourceProjectId) as { cnt: number };
    const remainingTotal = totalRow.cnt;

    const safeLimit = Math.max(1, Math.min(80, limit));
    const convRows = this.db
      .prepare(
        `SELECT id, COALESCE(ai_title, title) AS title, summary, primary_tag, created_at, source_tool
         FROM conversations
         WHERE project_id = ? AND status = 'active'
         ORDER BY created_at DESC
         LIMIT ?`
      )
      .all(sourceProjectId, safeLimit) as Array<{
      id: string;
      title: string;
      summary: string | null;
      primary_tag: string | null;
      created_at: number;
      source_tool: SourceTool;
    }>;

    if (convRows.length === 0) {
      return { suggestions: [], scannedCount: 0, remainingTotal: 0, model: llm.fastModel };
    }

    const targetProjects = this.unifier
      .listProjects()
      .filter(
        (p) =>
          p.id !== sourceProjectId &&
          p.conversationCount > 0 &&
          !skipSet.has(p.displayName.toLowerCase()) &&
          !GENERIC_BUCKET_NAMES.has(p.displayName.toLowerCase())
      )
      .slice(0, 90);

    if (targetProjects.length === 0) {
      return {
        suggestions: [],
        scannedCount: convRows.length,
        remainingTotal,
        model: llm.fastModel,
      };
    }

    const sampleStmt = this.db.prepare(
      "SELECT title FROM conversations WHERE project_id = ? AND status = 'active' ORDER BY last_updated_at DESC LIMIT 3"
    );
    const targetProfiles = targetProjects.map((p) => ({
      id: p.id,
      name: p.displayName,
      aliases: p.aliases.slice(0, 3),
      sampleTitles: (sampleStmt.all(p.id) as Array<{ title: string }>).map((r) =>
        r.title.slice(0, 45)
      ),
    }));

    const convProfiles = convRows.map((c) => ({
      id: c.id,
      title: c.title.slice(0, 90),
      tag: c.primary_tag || "",
      summary: (c.summary || "").slice(0, 120),
    }));

    const res = await this.llm.chat(
      [
        {
          role: "system",
          content: [
            "你是一名工程会话归类专家。请将「待归队会话列表」中明确属于某个「候选目标工程」的会话匹配出来，严格输出 JSON。",
            "原则：宁缺毋滥！只有当会话标题/摘要与某个目标工程明显吻合时才输出；看不出归属的闲聊或独立话题不要强行分配（直接省略）。",
            'JSON 格式：{"assignments":[{"conversationId":"...","targetProjectId":12,"confidence":"high|medium|low","reason":"简短中文依据"}]}',
          ].join("\n"),
        },
        {
          role: "user",
          content: JSON.stringify({
            sourceBucket: sourceProj.display_name,
            candidateProjects: targetProfiles,
            conversations: convProfiles,
          }),
        },
      ],
      { tier: "fast", maxTokens: 2400, temperature: 0.1 }
    );

    const parsed = extractJsonObject<RawReassignPayload>(res.text);
    const convById = new Map(convRows.map((c) => [c.id, c]));
    const projById = new Map(targetProjects.map((p) => [p.id, p]));

    const suggestions: AiConversationReassignSuggestion[] = [];
    const seenConv = new Set<string>();

    for (const a of parsed.assignments ?? []) {
      const cid = String(a.conversationId || "").trim();
      const pid = Number(a.targetProjectId);
      const conv = convById.get(cid);
      const proj = projById.get(pid);
      if (!conv || !proj || seenConv.has(cid)) continue;
      seenConv.add(cid);
      suggestions.push({
        conversationId: conv.id,
        title: conv.title,
        createdAt: conv.created_at,
        sourceTool: conv.source_tool,
        targetProjectId: proj.id,
        targetProjectName: proj.displayName,
        confidence: normalizeConfidence(a.confidence),
        reason: String(a.reason || "主题与目标工程匹配").trim().slice(0, 140),
      });
    }

    return {
      suggestions,
      scannedCount: convRows.length,
      remainingTotal,
      model: res.model,
    };
  }
}
