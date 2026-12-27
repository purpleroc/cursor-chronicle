import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { KnowledgeType, SourceTool, WikiExportResult } from "../../shared/types.js";
import type { StudioDb } from "../db/database.js";
import { ProfileService } from "./profile-service.js";

const FORBIDDEN_ROOTS = new Set([
  "/",
  "/System",
  "/usr",
  "/etc",
  "/bin",
  "/sbin",
  "/var",
  "/Library",
  "/Applications",
]);

const KNOWLEDGE_FILES: Array<{ type: Exclude<KnowledgeType, "project_summary">; file: string; heading: string }> = [
  { type: "runbook", file: "runbooks.md", heading: "排障 Runbook 与踩坑录汇总" },
  { type: "adr", file: "adrs.md", heading: "架构与技术决策 (ADR) 汇总" },
  { type: "pattern", file: "patterns.md", heading: "可复用模式与规范汇总" },
  { type: "thought", file: "thoughts.md", heading: "随手记忆与个人偏好结论汇总" },
];

interface ExportProjectRow {
  id: number;
  display_name: string;
  git_remote: string | null;
  description: string | null;
}

interface ExportConvRow {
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
}

interface ExportCardRow {
  id: number;
  project_id: number | null;
  project_name: string | null;
  type: KnowledgeType;
  title: string;
  content: string;
  status: string;
  updated_at: number;
}

export class WikiExporter {
  constructor(private readonly db: StudioDb) {}

  exportAll(rawTargetDir: string, options?: { includeDrafts?: boolean }): WikiExportResult {
    const includeDrafts = options?.includeDrafts !== false;
    const targetDir = this.resolveAndValidateExportDir(rawTargetDir);

    const projectsDir = path.join(targetDir, "projects");
    const monthsDir = path.join(targetDir, "by-month");
    const knowledgeDir = path.join(targetDir, "knowledge");
    fs.mkdirSync(projectsDir, { recursive: true });
    fs.mkdirSync(monthsDir, { recursive: true });
    fs.mkdirSync(knowledgeDir, { recursive: true });

    const projects = this.db
      .prepare(
        `SELECT p.id, p.display_name, p.git_remote, p.description
         FROM projects p
         ORDER BY (SELECT COUNT(*) FROM conversations c WHERE c.project_id = p.id AND c.status = 'active') DESC, p.display_name ASC`
      )
      .all() as ExportProjectRow[];

    const conversations = this.db
      .prepare(
        `SELECT
           c.id, c.project_id, p.display_name AS project_name,
           COALESCE(NULLIF(c.ai_title, ''), c.title) AS display_title,
           c.title AS original_title,
           CASE WHEN c.ai_title IS NOT NULL AND c.ai_title != '' THEN 1 ELSE 0 END AS has_ai_title,
           c.summary, c.primary_tag, c.outcome, c.value_score,
           c.source_tool, c.hostname, c.created_at
         FROM conversations c
         JOIN projects p ON p.id = c.project_id
         WHERE c.status = 'active'
         ORDER BY c.created_at DESC`
      )
      .all() as ExportConvRow[];

    const statuses = includeDrafts ? ["approved", "draft"] : ["approved"];
    const ph = statuses.map(() => "?").join(",");
    const cards = this.db
      .prepare(
        `SELECT k.id, k.project_id, p.display_name AS project_name,
                k.type, k.title, k.content, k.status, k.updated_at
         FROM knowledge_cards k
         LEFT JOIN projects p ON p.id = k.project_id
         WHERE k.status IN (${ph})
         ORDER BY k.updated_at DESC`
      )
      .all(...statuses) as ExportCardRow[];

    const convsByProject = new Map<number, ExportConvRow[]>();
    const convsByMonth = new Map<string, ExportConvRow[]>();
    for (const c of conversations) {
      const pList = convsByProject.get(c.project_id) ?? [];
      pList.push(c);
      convsByProject.set(c.project_id, pList);

      const month = formatMonthKey(c.created_at);
      const mList = convsByMonth.get(month) ?? [];
      mList.push(c);
      convsByMonth.set(month, mList);
    }

    const cardsByProject = new Map<number, ExportCardRow[]>();
    for (const card of cards) {
      if (card.project_id == null) continue;
      const list = cardsByProject.get(card.project_id) ?? [];
      list.push(card);
      cardsByProject.set(card.project_id, list);
    }

    // 1. Export per-project Markdown files (with unique safe filenames)
    const usedSlugs = new Set<string>();
    const projectIndexRows: Array<{
      project: ExportProjectRow;
      fileName: string;
      convCount: number;
      hasSummary: boolean;
      lastDate: string;
    }> = [];

    for (const proj of projects) {
      const pConvs = convsByProject.get(proj.id) ?? [];
      const pCards = cardsByProject.get(proj.id) ?? [];
      if (pConvs.length === 0 && pCards.length === 0) continue;

      const fileName = `${allocateUniqueSlug(proj.display_name, proj.id, usedSlugs)}.md`;
      const summaryCards = pCards.filter((c) => c.type === "project_summary");
      const detailCards = pCards.filter((c) => c.type !== "project_summary");
      const tools = Array.from(new Set(pConvs.map((c) => c.source_tool)));
      const lastDate = pConvs[0] ? formatDate(pConvs[0].created_at) : "-";

      const lines: string[] = [
        `# ${proj.display_name}`,
        "",
        `> 会话数：**${pConvs.length}** · 工具来源：${tools.join(" / ") || "-"} · 最近活跃：${lastDate}${
          proj.git_remote ? ` · Git：\`${proj.git_remote}\`` : ""
        }`,
      ];
      if (proj.description) {
        lines.push("", `**工程定位**：${proj.description}`);
      }

      if (summaryCards.length > 0) {
        const latest = summaryCards[0];
        lines.push("", "## 项目演进总结", "", latest.content.trim());
      }

      if (detailCards.length > 0) {
        lines.push("", "## 沉淀知识卡片（排障 / 决策 / 规范）");
        for (const card of detailCards) {
          const badge = card.status === "draft" ? " *(草稿)*" : "";
          lines.push("", `### [${cardTypeLabel(card.type)}] ${card.title}${badge}`, "", card.content.trim());
        }
      }

      lines.push("", `## 全部会话标题目录（共 ${pConvs.length} 条）`, "");
      for (const c of pConvs) {
        lines.push(formatConversationBullet(c, false));
      }

      fs.writeFileSync(path.join(projectsDir, fileName), `${lines.join("\n").trim()}\n`, "utf8");
      projectIndexRows.push({
        project: proj,
        fileName,
        convCount: pConvs.length,
        hasSummary: summaryCards.length > 0,
        lastDate,
      });
    }

    // 2. Export per-month Markdown title directories
    const sortedMonths = Array.from(convsByMonth.keys()).sort((a, b) => b.localeCompare(a));
    for (const month of sortedMonths) {
      const mConvs = convsByMonth.get(month) ?? [];
      const byProj = new Map<string, ExportConvRow[]>();
      for (const c of mConvs) {
        const list = byProj.get(c.project_name) ?? [];
        list.push(c);
        byProj.set(c.project_name, list);
      }

      const lines: string[] = [
        `# ${month} 会话标题清单`,
        "",
        `> 本月共 **${mConvs.length}** 条会话，涉及 **${byProj.size}** 个工程。`,
      ];

      const groupedEntries = Array.from(byProj.entries()).sort((a, b) => b[1].length - a[1].length);
      for (const [projName, list] of groupedEntries) {
        lines.push("", `## ${projName} (${list.length})`, "");
        for (const c of list) {
          lines.push(formatConversationBullet(c, false));
        }
      }

      fs.writeFileSync(path.join(monthsDir, `${month}.md`), `${lines.join("\n").trim()}\n`, "utf8");
    }

    // 3. Export global knowledge rollups
    let knowledgeFiles = 0;
    for (const spec of KNOWLEDGE_FILES) {
      const list = cards.filter((c) => c.type === spec.type);
      const lines: string[] = [
        `# ${spec.heading}`,
        "",
        `> 共 **${list.length}** 条记录 · 导出时间：${formatDate(Date.now())}`,
      ];
      if (list.length === 0) {
        lines.push("", "> 暂无此类知识卡片，可在 Chronicle Studio 中对高价值会话执行提炼后重新导出。");
      } else {
        for (const card of list) {
          const scope = card.project_name ? `[${card.project_name}] ` : "";
          const badge = card.status === "draft" ? " *(草稿)*" : "";
          lines.push("", `## ${scope}${card.title}${badge}`, "", card.content.trim());
        }
      }
      fs.writeFileSync(path.join(knowledgeDir, spec.file), `${lines.join("\n").trim()}\n`, "utf8");
      knowledgeFiles += 1;
    }

    // 4. Write USER_PROFILE.md (personal long-term context)
    const profileSnapshot = new ProfileService(this.db).buildProfileSnapshot(14);
    fs.writeFileSync(path.join(targetDir, "USER_PROFILE.md"), profileSnapshot.combinedMarkdown, "utf8");

    // 5. Write top-level README.md index
    const exportedAt = Date.now();
    const aiTitledCount = conversations.filter((c) => c.has_ai_title === 1).length;
    const readmeLines: string[] = [
      "# Chronicle Studio — 工程记忆与会话总结总览",
      "",
      `> 导出时间：${new Date(exportedAt).toLocaleString("zh-CN")} · 工程数：**${projectIndexRows.length}** · 会话总数：**${conversations.length}**（已生成精炼标题：**${aiTitledCount}**） · 知识卡片：**${cards.length}**`,
      "",
      "## 目录结构",
      "- `./USER_PROFILE.md`：个人长期上下文画像（人工原则 + AI 编译画像 + 近期焦点，适合直接 `@` 喂给 AI）",
      "- `./projects/`：按工程归档的完整项目总结 + 会话标题目录",
      "- `./by-month/`：按月份归档的全量会话标题清单（适合周报 / 月报 / 年终复盘）",
      "- `./knowledge/`：全局排障踩坑录（`runbooks.md`）、架构决策（`adrs.md`）、规范模式（`patterns.md`）、随手记忆（`thoughts.md`）",
      "",
      "## 按工程索引",
      "",
      "| 工程 | 会话数 | 项目总结 | 最近活跃 | 定位 |",
      "| --- | ---: | :---: | :---: | --- |",
      ...projectIndexRows.map((row) => {
        const desc = (row.project.description || "").replace(/\|/g, "｜").replace(/\s+/g, " ").slice(0, 60);
        return `| [${escapeMdLink(row.project.display_name)}](./projects/${encodeURI(row.fileName)}) | ${row.convCount} | ${row.hasSummary ? "✅" : "—"} | ${row.lastDate} | ${desc} |`;
      }),
      "",
      "## 按月份索引",
      "",
      "| 月份 | 会话数 | 涉及工程数 |",
      "| --- | ---: | ---: |",
      ...sortedMonths.map((m) => {
        const list = convsByMonth.get(m) ?? [];
        const pCount = new Set(list.map((c) => c.project_id)).size;
        return `| [${m}](./by-month/${m}.md) | ${list.length} | ${pCount} |`;
      }),
      "",
    ];
    fs.writeFileSync(path.join(targetDir, "README.md"), readmeLines.join("\n"), "utf8");

    return {
      targetDir,
      projectFiles: projectIndexRows.length,
      monthFiles: sortedMonths.length,
      knowledgeFiles,
      totalConversations: conversations.length,
      totalCards: cards.length,
      exportedAt,
    };
  }

  private resolveAndValidateExportDir(rawPath: string): string {
    const trimmed = rawPath.trim();
    if (!trimmed || trimmed.includes("\0")) {
      throw new Error("导出目录路径无效。");
    }
    const expanded =
      trimmed === "~"
        ? os.homedir()
        : trimmed.startsWith("~/") || trimmed.startsWith("~\\")
          ? path.join(os.homedir(), trimmed.slice(2))
          : trimmed;
    const resolved = path.resolve(expanded);

    if (FORBIDDEN_ROOTS.has(resolved) || resolved === os.homedir()) {
      throw new Error("为避免污染根目录或用户主目录，请指定一个专用子目录（如 ~/Documents/Chronicle-Wiki）。");
    }

    // Never allow exporting into or overlapping any configured read-only data source directory
    const sources = this.db
      .prepare("SELECT name, root_path FROM data_sources")
      .all() as Array<{ name: string; root_path: string }>;
    for (const s of sources) {
      const srcResolved = path.resolve(s.root_path);
      if (isSameOrNested(resolved, srcResolved) || isSameOrNested(srcResolved, resolved)) {
        throw new Error(
          `安全拦截：导出目录不能与原始数据源「${s.name}」(${srcResolved}) 重叠或互相包含，请选择独立目录。`
        );
      }
    }

    if (fs.existsSync(resolved)) {
      if (!fs.statSync(resolved).isDirectory()) {
        throw new Error(`目标路径已存在且不是目录: ${resolved}`);
      }
    } else {
      const parent = path.dirname(resolved);
      if (!fs.existsSync(parent) || !fs.statSync(parent).isDirectory()) {
        throw new Error(`上级目录不存在: ${parent}`);
      }
      fs.mkdirSync(resolved, { recursive: true });
    }

    return resolved;
  }
}

function isSameOrNested(child: string, parent: string): boolean {
  const rel = path.relative(parent, child);
  return rel === "" || (!rel.startsWith("..") && !path.isAbsolute(rel));
}

function allocateUniqueSlug(name: string, id: number, used: Set<string>): string {
  const cleaned = name
    .trim()
    .replace(/[\\/:*?"<>|]+/g, "-")
    .replace(/\.+/g, ".")
    .replace(/^\.+|\.+$/g, "")
    .replace(/\s+/g, "-")
    .slice(0, 64);
  const base = cleaned || `project-${id}`;
  let candidate = base;
  let seq = 2;
  while (used.has(candidate.toLowerCase())) {
    candidate = `${base}-${seq++}`;
  }
  used.add(candidate.toLowerCase());
  return candidate;
}

function formatConversationBullet(c: ExportConvRow, includeProject: boolean): string {
  const date = formatDate(c.created_at);
  const tag = c.primary_tag ? `[${c.primary_tag}] ` : "";
  const proj = includeProject ? `[${c.project_name}] ` : "";
  const title = c.display_title.replace(/\s+/g, " ").trim();
  const sum = c.summary ? ` — ${c.summary.replace(/\s+/g, " ").trim()}` : "";
  const score = c.value_score && c.value_score >= 4 ? ` ★${c.value_score}` : "";
  return `- **${date}** \`${c.source_tool}\` ${proj}${tag}**${title}**${score}${sum}`;
}

function formatDate(ms: number): string {
  const d = new Date(ms);
  if (Number.isNaN(d.getTime())) return "unknown";
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, "0");
  const day = String(d.getDate()).padStart(2, "0");
  return `${y}-${m}-${day}`;
}

function formatMonthKey(ms: number): string {
  const d = new Date(ms);
  if (Number.isNaN(d.getTime())) return "unknown";
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, "0");
  return `${y}-${m}`;
}

function cardTypeLabel(type: KnowledgeType): string {
  if (type === "runbook") return "排障";
  if (type === "adr") return "决策";
  if (type === "pattern") return "规范";
  if (type === "thought") return "随手记忆";
  return "总结";
}

function escapeMdLink(text: string): string {
  return text.replace(/[\[\]|]/g, "\\$&");
}
