import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import {
  CallToolRequestSchema,
  ListToolsRequestSchema,
} from "@modelcontextprotocol/sdk/types.js";
import { buildFtsMatchQuery, openStudioDb } from "../server/db/database.js";
import { ProfileService } from "../server/services/profile-service.js";

const db = openStudioDb();
const profileService = new ProfileService(db);

const server = new Server(
  {
    name: "chronicle-memory",
    version: "0.2.0",
  },
  {
    capabilities: {
      tools: {},
    },
  }
);

server.setRequestHandler(ListToolsRequestSchema, async () => ({
  tools: [
    {
      name: "get_profile",
      description:
        "获取用户的长期个人工程上下文画像（人工原则与偏好 + AI 编译画像 + 近期活跃项目与已内化随手记忆），适合新对话开场快速了解用户背景与红线。",
      inputSchema: {
        type: "object",
        properties: {
          days: { type: "number", description: "统计近期活跃焦点的天数窗口，默认 14" },
        },
      },
    },
    {
      name: "capture_memory",
      description:
        "将当前对话中形成的关键结论、架构决策、排障踩坑或个人偏好主动写入 Chronicle 个人记忆库（默认立即生效 approved），供未来跨工具会话持续召回。",
      inputSchema: {
        type: "object",
        properties: {
          title: { type: "string", description: "简洁清晰的标题（10~40字）" },
          content: { type: "string", description: "Markdown 正文（结论、根因、解法或偏好说明）" },
          type: {
            type: "string",
            enum: ["thought", "runbook", "adr", "pattern"],
            description: "记忆类型：thought（随手结论/偏好，默认）、runbook（排障踩坑）、adr（架构决策）、pattern（复用规范）",
          },
          project: {
            type: "string",
            description: "可选：关联的工程名或当前工作目录绝对路径（不填则存为全局个人记忆）",
          },
          tags: {
            type: "array",
            items: { type: "string" },
            description: "可选：关键词标签数组",
          },
        },
        required: ["title", "content"],
      },
    },
    {
      name: "get_context_bundle",
      description:
        "按主题与 Token 预算打包返回高信噪比上下文证据包（个人长期约束 + 命中知识卡片 + 历史会话摘要及原始证据片段），避免纯摘要丢失关键细节。",
      inputSchema: {
        type: "object",
        properties: {
          query: { type: "string", description: "检索主题或关键词（支持中英文）" },
          project: { type: "string", description: "可选：限定工程名或工作目录路径" },
          tokenBudget: { type: "number", description: "返回内容 Token 预算上限，默认 3500，范围 600~12000" },
          includeDrafts: { type: "boolean", description: "是否包含尚未审核的知识草稿，默认 false" },
        },
        required: ["query"],
      },
    },
    {
      name: "search_recent",
      description:
        "按时间窗口回顾最近 N 天跨工具（Cursor / Codex / ChatGPT）的会话主题与新沉淀记忆，用于续接近期工作上下文。",
      inputSchema: {
        type: "object",
        properties: {
          days: { type: "number", description: "回溯天数，默认 7，最大 90" },
          project: { type: "string", description: "可选：限定工程名或工作目录路径" },
          limit: { type: "number", description: "返回条数上限，默认 20，最大 50" },
        },
      },
    },
    {
      name: "list_projects",
      description:
        "列出 Chronicle 记忆库中所有已归并的工程项目、定位描述、会话数和已审核知识数量。",
      inputSchema: {
        type: "object",
        properties: {
          limit: { type: "number", description: "返回数量上限，默认 30" },
        },
      },
    },
    {
      name: "get_project_context",
      description:
        "按工程名或本地工作目录路径（cwd）获取该工程的已内化知识（架构决策 ADR、排障 Runbook、工程规范、项目总结）及近期会话时间线。",
      inputSchema: {
        type: "object",
        properties: {
          project: {
            type: "string",
            description: "工程名或当前工作目录绝对路径（例如 /Users/.../my-repo 或 my-repo）",
          },
          includeDrafts: {
            type: "boolean",
            description: "是否包含尚未审核的草稿知识卡片，默认 false（仅返回 approved）",
          },
        },
        required: ["project"],
      },
    },
    {
      name: "search_memory",
      description:
        "全文检索历史 AI 会话（Cursor / Codex / ChatGPT）与已沉淀知识卡片，用于查找过往排障方案、技术决策与实现思路。",
      inputSchema: {
        type: "object",
        properties: {
          query: { type: "string", description: "搜索关键词（支持中英文）" },
          project: { type: "string", description: "可选：限定工程名" },
          tag: { type: "string", description: "可选：限定标签（如 排障 / 需求开发 / 安全审计）" },
          limit: { type: "number", description: "返回条数，默认 10，最大 25" },
        },
        required: ["query"],
      },
    },
    {
      name: "get_conversation_detail",
      description: "按会话 ID 读取精简后的历史对话正文与多端溯源信息。",
      inputSchema: {
        type: "object",
        properties: {
          conversationId: {
            type: "string",
            description: "search_memory / search_recent / get_project_context 返回的会话 ID",
          },
          maxChars: { type: "number", description: "最大返回字符数，默认 8000" },
        },
        required: ["conversationId"],
      },
    },
  ],
}));

server.setRequestHandler(CallToolRequestSchema, async (request) => {
  const { name, arguments: rawArgs } = request.params;
  const args = (rawArgs ?? {}) as Record<string, unknown>;

  try {
    if (name === "get_profile") {
      const days = Math.max(1, Math.min(365, Number(args.days) || 14));
      const snap = profileService.buildProfileSnapshot(days);
      return { content: [{ type: "text", text: snap.combinedMarkdown }] };
    }

    if (name === "capture_memory") {
      const rawType = String(args.type || "thought").trim();
      const type =
        rawType === "runbook" || rawType === "adr" || rawType === "pattern"
          ? rawType
          : "thought";
      const tags = Array.isArray(args.tags) ? args.tags.map((t) => String(t)) : [];
      const card = profileService.captureMemory({
        type,
        title: String(args.title || ""),
        content: String(args.content || ""),
        projectQuery: args.project ? String(args.project) : null,
        tags,
        status: "approved",
      });
      return {
        content: [
          {
            type: "text",
            text: `已写入 Chronicle 个人记忆库（id=${card.id}, type=${card.type}, status=${card.status}${
              card.projectName ? `, 工程=${card.projectName}` : ", 范围=全局"
            }）：${card.title}`,
          },
        ],
      };
    }

    if (name === "get_context_bundle") {
      const query = String(args.query || "").trim();
      const bundle = profileService.buildContextBundle(query, {
        projectQuery: args.project ? String(args.project) : undefined,
        tokenBudget: Number(args.tokenBudget) || 3500,
        includeDrafts: Boolean(args.includeDrafts),
      });
      return { content: [{ type: "text", text: bundle }] };
    }

    if (name === "search_recent") {
      const days = Math.max(1, Math.min(90, Number(args.days) || 7));
      const limit = Math.max(1, Math.min(50, Number(args.limit) || 20));
      const sinceMs = Date.now() - days * 24 * 60 * 60 * 1000;
      const projectFilter = args.project
        ? profileService.resolveProjectByQuery(String(args.project))
        : null;

      const cWhere = ["c.created_at >= ?", "c.status = 'active'"];
      const cArgs: unknown[] = [sinceMs];
      if (projectFilter) {
        cWhere.push("c.project_id = ?");
        cArgs.push(projectFilter.id);
      }

      const convs = db
        .prepare(
          `SELECT c.id, COALESCE(NULLIF(c.ai_title, ''), c.title) AS title,
                  c.source_tool, c.hostname, c.primary_tag, c.summary, c.created_at,
                  p.display_name AS project_name
           FROM conversations c
           JOIN projects p ON p.id = c.project_id
           WHERE ${cWhere.join(" AND ")}
           ORDER BY c.created_at DESC
           LIMIT ?`
        )
        .all(...cArgs, limit) as Array<{
        id: string;
        title: string;
        source_tool: string;
        hostname: string;
        primary_tag: string | null;
        summary: string | null;
        created_at: number;
        project_name: string;
      }>;

      const kWhere = ["k.updated_at >= ?", "k.status = 'approved'"];
      const kArgs: unknown[] = [sinceMs];
      if (projectFilter) {
        kWhere.push("k.project_id = ?");
        kArgs.push(projectFilter.id);
      }
      const recentCards = db
        .prepare(
          `SELECT k.id, k.type, k.title, k.content, p.display_name AS project_name, k.updated_at
           FROM knowledge_cards k
           LEFT JOIN projects p ON p.id = k.project_id
           WHERE ${kWhere.join(" AND ")}
           ORDER BY k.updated_at DESC
           LIMIT 10`
        )
        .all(...kArgs) as Array<{
        id: number;
        type: string;
        title: string;
        content: string;
        project_name: string | null;
        updated_at: number;
      }>;

      const out: string[] = [
        `# 近 ${days} 天跨工具活动与记忆回顾${projectFilter ? `（${projectFilter.display_name}）` : ""}`,
      ];
      if (recentCards.length > 0) {
        out.push("\n## 近期新沉淀记忆");
        for (const k of recentCards) {
          out.push(
            `- [${k.project_name || "全局"} · ${k.type}] **${k.title}**：${k.content.replace(/\s+/g, " ").slice(0, 160)}`
          );
        }
      }
      if (convs.length > 0) {
        out.push("\n## 近期会话主题清单");
        for (const c of convs) {
          const dt = new Date(c.created_at).toISOString().slice(0, 10);
          const tag = c.primary_tag ? `[${c.primary_tag}]` : "";
          const sum = c.summary ? ` — ${c.summary}` : "";
          out.push(
            `- ${dt} [${c.project_name}] (${c.source_tool}) ${tag} **${c.title}** (id: \`${c.id}\`)${sum}`
          );
        }
      } else {
        out.push(`\n> 近 ${days} 天暂无匹配的历史会话。`);
      }

      return { content: [{ type: "text", text: out.join("\n") }] };
    }

    if (name === "list_projects") {
      const limit = Math.max(1, Math.min(100, Number(args.limit) || 30));
      const rows = db
        .prepare(
          `SELECT p.id, p.display_name, p.description, p.git_remote, COUNT(DISTINCT c.id) AS convs,
                  MAX(c.last_updated_at) AS last_at,
                  (SELECT COUNT(*) FROM knowledge_cards k WHERE k.project_id = p.id AND k.status = 'approved') AS approved_cards
           FROM projects p
           LEFT JOIN conversations c ON c.project_id = p.id AND c.status = 'active'
           GROUP BY p.id
           ORDER BY last_at DESC, convs DESC
           LIMIT ?`
        )
        .all(limit) as Array<{
        id: number;
        display_name: string;
        description: string | null;
        git_remote: string | null;
        convs: number;
        last_at: number | null;
        approved_cards: number;
      }>;

      const text = rows
        .map((r) => {
          const dt = r.last_at ? new Date(r.last_at).toISOString().slice(0, 10) : "-";
          const desc = r.description ? ` — ${r.description}` : "";
          return `- ${r.display_name} (id=${r.id}, 会话=${r.convs}, 已审核知识=${r.approved_cards}, 最近活跃=${dt})${desc}`;
        })
        .join("\n");
      return { content: [{ type: "text", text: text || "暂无已索引的工程。" }] };
    }

    if (name === "get_project_context") {
      const projectQuery = String(args.project || "").trim();
      if (!projectQuery) {
        return { content: [{ type: "text", text: "请提供 project 参数（工程名或工作目录路径）。" }] };
      }

      const proj = profileService.resolveProjectByQuery(projectQuery);
      if (!proj) {
        return {
          content: [{ type: "text", text: `未找到与「${projectQuery}」匹配的工程记忆。可调用 list_projects 查看可用工程。` }],
        };
      }

      const includeDrafts = Boolean(args.includeDrafts);
      const statuses = includeDrafts ? ["approved", "draft"] : ["approved"];
      const ph = statuses.map(() => "?").join(",");

      const cards = db
        .prepare(
          `SELECT type, title, content, status, updated_at
           FROM knowledge_cards
           WHERE project_id = ? AND status IN (${ph})
           ORDER BY updated_at DESC
           LIMIT 20`
        )
        .all(proj.id, ...statuses) as Array<{
        type: string;
        title: string;
        content: string;
        status: string;
        updated_at: number;
      }>;

      const recentConvs = db
        .prepare(
          `SELECT id, COALESCE(NULLIF(ai_title, ''), title) AS title, source_tool, hostname, primary_tag, summary, created_at
           FROM conversations
           WHERE project_id = ? AND status = 'active'
           ORDER BY created_at DESC
           LIMIT 15`
        )
        .all(proj.id) as Array<{
        id: string;
        title: string;
        source_tool: string;
        hostname: string;
        primary_tag: string | null;
        summary: string | null;
        created_at: number;
      }>;

      const out: string[] = [`# 工程记忆：${proj.display_name}`];
      if (cards.length > 0) {
        out.push("\n## 已内化知识卡片");
        for (const c of cards) {
          out.push(`\n### [${c.type}] ${c.title}\n${c.content.trim()}`);
        }
      } else {
        out.push("\n> 暂无已审核的知识卡片，以下提供近期会话时间线供检索。");
      }

      if (recentConvs.length > 0) {
        out.push("\n## 近期会话时间线");
        for (const c of recentConvs) {
          const dt = new Date(c.created_at).toISOString().slice(0, 10);
          const tag = c.primary_tag ? `[${c.primary_tag}]` : "";
          const sum = c.summary ? ` — ${c.summary}` : "";
          out.push(`- ${dt} (${c.source_tool}/${c.hostname}) ${tag} ${c.title} (id: ${c.id})${sum}`);
        }
      }

      return { content: [{ type: "text", text: out.join("\n") }] };
    }

    if (name === "search_memory") {
      const query = String(args.query || "").trim();
      const fts = buildFtsMatchQuery(query);
      if (!fts) {
        return { content: [{ type: "text", text: "搜索关键词为空。" }] };
      }

      const limit = Math.max(1, Math.min(25, Number(args.limit) || 10));
      const projectFilter = args.project
        ? profileService.resolveProjectByQuery(String(args.project))
        : null;
      const tagFilter = args.tag ? String(args.tag).trim() : null;

      const kWhere = ["knowledge_fts MATCH ?", "k.status = 'approved'"];
      const kArgs: unknown[] = [fts];
      if (projectFilter) {
        kWhere.push("k.project_id = ?");
        kArgs.push(projectFilter.id);
      }

      const kRows = db
        .prepare(
          `SELECT k.id, k.type, k.title, k.content, p.display_name AS project_name
           FROM knowledge_cards k
           JOIN knowledge_fts kf ON kf.card_id = CAST(k.id AS TEXT)
           LEFT JOIN projects p ON p.id = k.project_id
           WHERE ${kWhere.join(" AND ")}
           LIMIT 8`
        )
        .all(...kArgs) as Array<{
        id: number;
        type: string;
        title: string;
        content: string;
        project_name: string | null;
      }>;

      const cWhere = ["conversation_fts MATCH ?", "c.status = 'active'"];
      const cArgs: unknown[] = [fts];
      if (projectFilter) {
        cWhere.push("c.project_id = ?");
        cArgs.push(projectFilter.id);
      }
      if (tagFilter) {
        cWhere.push("c.primary_tag = ?");
        cArgs.push(tagFilter);
      }

      const cRows = db
        .prepare(
          `SELECT c.id, COALESCE(NULLIF(c.ai_title, ''), c.title) AS title, c.source_tool, c.hostname, c.primary_tag, c.summary, c.created_at,
                  p.display_name AS project_name,
                  snippet(conversation_fts, 5, '[', ']', '...', 16) AS snippet
           FROM conversations c
           JOIN projects p ON p.id = c.project_id
           JOIN conversation_fts f ON f.conversation_id = c.id
           WHERE ${cWhere.join(" AND ")}
           ORDER BY c.created_at DESC
           LIMIT ?`
        )
        .all(...cArgs, limit) as Array<{
        id: string;
        title: string;
        source_tool: string;
        hostname: string;
        primary_tag: string | null;
        summary: string | null;
        created_at: number;
        project_name: string;
        snippet: string | null;
      }>;

      const out: string[] = [];
      if (kRows.length > 0) {
        out.push("## 命中的已内化知识卡片");
        for (const k of kRows) {
          out.push(
            `\n### [${k.project_name || "通用"} · ${k.type}] ${k.title}\n${k.content.slice(0, 800)}`
          );
        }
      }
      if (cRows.length > 0) {
        out.push("\n## 命中的历史会话");
        for (const c of cRows) {
          const dt = new Date(c.created_at).toISOString().slice(0, 10);
          out.push(
            `- **${c.title}** (${c.project_name} · ${c.source_tool}/${c.hostname} · ${dt} · ${c.primary_tag || "未分类"})\n  ID: \`${c.id}\`\n  ${c.summary ? `摘要: ${c.summary}\n  ` : ""}片段: ${c.snippet || ""}`
          );
        }
      }
      if (out.length === 0) {
        return { content: [{ type: "text", text: `未检索到与「${query}」相关的记忆。` }] };
      }
      return { content: [{ type: "text", text: out.join("\n") }] };
    }

    if (name === "get_conversation_detail") {
      const id = String(args.conversationId || "").trim();
      const maxChars = Math.max(500, Math.min(30_000, Number(args.maxChars) || 8000));
      const row = db
        .prepare(
          `SELECT c.id, COALESCE(NULLIF(c.ai_title, ''), c.title) AS title, c.source_tool, c.hostname, c.created_at, c.primary_tag, c.summary, c.searchable_text,
                  p.display_name AS project_name
           FROM conversations c
           JOIN projects p ON p.id = c.project_id
           WHERE c.id = ? AND c.status = 'active'`
        )
        .get(id) as
        | {
            id: string;
            title: string;
            source_tool: string;
            hostname: string;
            created_at: number;
            primary_tag: string | null;
            summary: string | null;
            searchable_text: string;
            project_name: string;
          }
        | undefined;

      if (!row) {
        return { content: [{ type: "text", text: `未找到会话: ${id}` }] };
      }

      const header = [
        `# ${row.title}`,
        `- 工程: ${row.project_name}`,
        `- 工具/主机: ${row.source_tool} / ${row.hostname}`,
        `- 时间: ${new Date(row.created_at).toISOString()}`,
        `- 分类: ${row.primary_tag || "未分类"}`,
        row.summary ? `- 摘要: ${row.summary}` : "",
        "",
      ]
        .filter(Boolean)
        .join("\n");

      return {
        content: [{ type: "text", text: `${header}\n${row.searchable_text.slice(0, maxChars)}` }],
      };
    }

    return {
      isError: true,
      content: [{ type: "text", text: `未知工具: ${name}` }],
    };
  } catch (err) {
    return {
      isError: true,
      content: [{ type: "text", text: err instanceof Error ? err.message : String(err) }],
    };
  }
});

async function main(): Promise<void> {
  const transport = new StdioServerTransport();
  await server.connect(transport);
}

main().catch((err) => {
  console.error("[chronicle-memory MCP] fatal:", err);
  process.exit(1);
});
