import type { ProjectMemoryFormat } from "../../shared/types.js";
import type { StudioDb } from "../db/database.js";

const TYPE_LABELS: Record<string, string> = {
  runbook: "排障 Runbook / 踩坑录",
  adr: "架构与设计决策 (ADR)",
  pattern: "可复用模式与规范",
  project_summary: "项目演进摘要",
  thought: "随手记忆 / 偏好结论",
};

export interface ExportResult {
  filename: string;
  format: ProjectMemoryFormat;
  content: string;
  cardCount: number;
}

export class KnowledgeExporter {
  constructor(private readonly db: StudioDb) {}

  exportProjectMemory(
    projectId: number,
    format: ProjectMemoryFormat,
    includeDrafts = false
  ): ExportResult {
    const project = this.db
      .prepare("SELECT id, display_name, git_remote, description FROM projects WHERE id = ?")
      .get(projectId) as
      | { id: number; display_name: string; git_remote: string | null; description: string | null }
      | undefined;

    if (!project) {
      throw new Error("项目不存在。");
    }

    const statuses = includeDrafts ? ["approved", "draft"] : ["approved"];
    const placeholders = statuses.map(() => "?").join(",");

    const cards = this.db
      .prepare(
        `SELECT id, type, title, content, tags_json, status, updated_at
         FROM knowledge_cards
         WHERE project_id = ? AND status IN (${placeholders})
         ORDER BY
           CASE type WHEN 'project_summary' THEN 0 WHEN 'adr' THEN 1 WHEN 'runbook' THEN 2 ELSE 3 END,
           updated_at DESC
         LIMIT 40`
      )
      .all(projectId, ...statuses) as Array<{
      id: number;
      type: string;
      title: string;
      content: string;
      tags_json: string;
      status: string;
      updated_at: number;
    }>;

    const recentHighValue = this.db
      .prepare(
        `SELECT COALESCE(NULLIF(ai_title, ''), title) AS title, primary_tag, summary, created_at, source_tool, hostname
         FROM conversations
         WHERE project_id = ? AND status = 'active' AND summary IS NOT NULL AND summary != ''
         ORDER BY COALESCE(value_score, 3) DESC, created_at DESC
         LIMIT 12`
      )
      .all(projectId) as Array<{
      title: string;
      primary_tag: string | null;
      summary: string;
      created_at: number;
      source_tool: string;
      hostname: string;
    }>;

    const grouped = new Map<string, typeof cards>();
    for (const c of cards) {
      const arr = grouped.get(c.type) ?? [];
      arr.push(c);
      grouped.set(c.type, arr);
    }

    const sections: string[] = [];
    sections.push(`# ${project.display_name} — 工程记忆与沉淀知识`);
    if (project.git_remote) sections.push(`> Git Repo: \`${project.git_remote}\``);
    if (project.description) sections.push(`\n${project.description}`);
    sections.push(
      `> 由 Chronicle Studio 自动生成 (${new Date().toISOString().slice(0, 10)}) · 共 ${cards.length} 条知识卡片`
    );

    if (cards.length === 0 && recentHighValue.length === 0) {
      sections.push(
        "\n> 暂无已审核（Approved）的知识卡片。请先在 Chronicle Studio 中提炼并审核知识卡片，或勾选「包含草稿」后导出。"
      );
    }

    for (const type of ["project_summary", "adr", "runbook", "pattern", "thought"]) {
      const list = grouped.get(type);
      if (!list || list.length === 0) continue;
      sections.push(`\n## ${TYPE_LABELS[type] || type}`);
      for (const item of list) {
        const draftBadge = item.status === "draft" ? " *(Draft)*" : "";
        sections.push(`\n### ${item.title}${draftBadge}\n\n${item.content.trim()}`);
      }
    }

    if (recentHighValue.length > 0) {
      sections.push("\n## 近期关键会话脉络");
      for (const c of recentHighValue) {
        const date = new Date(c.created_at).toISOString().slice(0, 10);
        const tag = c.primary_tag ? `[${c.primary_tag}]` : "";
        sections.push(`- **${date}** ${tag} ${c.title}：${c.summary}`);
      }
    }

    const body = sections.join("\n").trim() + "\n";

    if (format === "cursor-mdc") {
      const mdc = [
        "---",
        `description: "${project.display_name} 工程历史记忆、架构决策与排障踩坑录 (Chronicle Studio)"`,
        "alwaysApply: false",
        "---",
        "",
        body,
      ].join("\n");
      return {
        filename: "chronicle-memory.mdc",
        format,
        content: mdc,
        cardCount: cards.length,
      };
    }

    if (format === "prompt-pack") {
      const prompt = [
        "以下是我在当前工程中沉淀的历史工程记忆、架构约束与排障踩坑录，请在回答或修改代码时优先遵循这些上下文：",
        "",
        "<project_memory>",
        body.trim(),
        "</project_memory>",
        "",
        "请确认你已理解以上背景，接下来我将描述本次任务：",
        "",
      ].join("\n");
      return {
        filename: `${project.display_name}-context-prompt.md`,
        format,
        content: prompt,
        cardCount: cards.length,
      };
    }

    return {
      filename: format === "claude-md" ? "CLAUDE.md" : "AGENTS.md",
      format,
      content: body,
      cardCount: cards.length,
    };
  }

  exportCardsPromptPack(cardIds: number[]): string {
    if (cardIds.length === 0) return "";
    const cleanIds = cardIds.map((n) => Math.floor(Number(n))).filter((n) => n > 0);
    if (cleanIds.length === 0) return "";
    const placeholders = cleanIds.map(() => "?").join(",");

    const rows = this.db
      .prepare(
        `SELECT k.title, k.type, k.content, p.display_name AS project_name
         FROM knowledge_cards k
         LEFT JOIN projects p ON p.id = k.project_id
         WHERE k.id IN (${placeholders})
         ORDER BY k.updated_at DESC`
      )
      .all(...cleanIds) as Array<{
      title: string;
      type: string;
      content: string;
      project_name: string | null;
    }>;

    const blocks = rows.map((r) => {
      const scope = r.project_name ? `[${r.project_name}] ` : "";
      return `### ${scope}${r.title} (${TYPE_LABELS[r.type] || r.type})\n\n${r.content.trim()}`;
    });

    return [
      "以下是从我过往 AI 工程会话中沉淀的复用知识，请作为本次任务的参考背景：",
      "",
      "<chronicle_knowledge>",
      blocks.join("\n\n---\n\n"),
      "</chronicle_knowledge>",
      "",
    ].join("\n");
  }
}
