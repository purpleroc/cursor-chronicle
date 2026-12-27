import {
  Check,
  CheckCircle2,
  Copy,
  Edit3,
  Plus,
  Search,
  Trash2,
} from "lucide-react";
import { useCallback, useEffect, useState } from "react";
import type {
  KnowledgeCardRecord,
  KnowledgeStatus,
  KnowledgeType,
  ProjectSummary,
} from "../../shared/types";
import { api } from "../api";
import { SafeMarkdown } from "../components/SafeMarkdown";
import { formatDateTime, knowledgeTypeLabel } from "../utils/format";

export function KnowledgePage() {
  const [cards, setCards] = useState<KnowledgeCardRecord[]>([]);
  const [projects, setProjects] = useState<ProjectSummary[]>([]);
  const [statusTab, setStatusTab] = useState<"all" | KnowledgeStatus>("all");
  const [typeFilter, setTypeFilter] = useState("");
  const [projectId, setProjectId] = useState<number | "">("");
  const [query, setQuery] = useState("");
  const [selectedIds, setSelectedIds] = useState<number[]>([]);
  const [copiedPack, setCopiedPack] = useState(false);

  const [editingCard, setEditingCard] = useState<KnowledgeCardRecord | null>(null);
  const [editTitle, setEditTitle] = useState("");
  const [editContent, setEditContent] = useState("");
  const [creating, setCreating] = useState(false);
  const [newTitle, setNewTitle] = useState("");
  const [newType, setNewType] = useState<KnowledgeType>("runbook");
  const [newProjectId, setNewProjectId] = useState<number | "">("");
  const [newContent, setNewContent] = useState("");
  const [message, setMessage] = useState<string | null>(null);

  const load = useCallback(async () => {
    const [kRes, pRes] = await Promise.all([
      api.listKnowledge({
        q: query.trim() || undefined,
        projectId: projectId ? Number(projectId) : undefined,
        status: statusTab === "all" ? undefined : statusTab,
        type: typeFilter || undefined,
      }),
      api.listProjects(),
    ]);
    setCards(kRes.cards);
    setProjects(pRes.projects);
  }, [query, projectId, statusTab, typeFilter]);

  useEffect(() => {
    void load();
  }, [load]);

  const handleSetStatus = async (id: number, status: KnowledgeStatus) => {
    await api.updateKnowledge(id, { status });
    setMessage(
      status === "approved"
        ? "已审核内化（Approved）：MCP Server 与项目规则导出立即可召回。"
        : "状态已更新。"
    );
    await load();
  };

  const handleDelete = async (id: number) => {
    await api.deleteKnowledge(id);
    setSelectedIds((prev) => prev.filter((x) => x !== id));
    await load();
  };

  const handleSaveEdit = async () => {
    if (!editingCard) return;
    await api.updateKnowledge(editingCard.id, {
      title: editTitle.trim(),
      content: editContent.trim(),
    });
    setEditingCard(null);
    setMessage("知识卡片已更新。");
    await load();
  };

  const handleCreate = async () => {
    if (!newTitle.trim() || !newContent.trim()) return;
    await api.createKnowledge({
      projectId: newProjectId ? Number(newProjectId) : null,
      type: newType,
      title: newTitle.trim(),
      content: newContent.trim(),
      status: "approved",
    });
    setCreating(false);
    setNewTitle("");
    setNewContent("");
    setMessage("已手动创建并内化知识卡片。");
    await load();
  };

  const handleCopyPromptPack = async () => {
    if (selectedIds.length === 0) return;
    const res = await api.buildCardsPromptPack(selectedIds);
    await navigator.clipboard.writeText(res.content);
    setCopiedPack(true);
    setMessage(`已复制 ${selectedIds.length} 条知识卡片为「AI 上下文 Prompt 包」，可直接粘贴给任意网页版 AI。`);
    setTimeout(() => setCopiedPack(false), 2000);
  };

  const handleApproveAllDrafts = async () => {
    const res = await api.approveAllKnowledge({
      projectId: projectId ? Number(projectId) : undefined,
      type: typeFilter ? (typeFilter as KnowledgeType) : undefined,
    });
    setMessage(
      res.approved > 0
        ? `已一键审核内化 ${res.approved} 张草稿卡片：MCP Server 与规则导出立即可召回。`
        : "当前筛选条件下没有待审核草稿。"
    );
    await load();
  };

  const draftCount = cards.filter((c) => c.status === "draft").length;

  return (
    <div className="space-y-4">
      {message && (
        <div className="rounded-xl border border-emerald-500/40 bg-emerald-500/10 px-4 py-2.5 text-xs text-emerald-300">
          {message}
        </div>
      )}

      {/* Top filter & actions */}
      <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-slate-800 bg-slate-900/70 p-3.5">
        <div className="flex flex-wrap items-center gap-2">
          {(["all", "approved", "draft", "archived"] as const).map((tab) => (
            <button
              key={tab}
              type="button"
              onClick={() => setStatusTab(tab)}
              className={`rounded-lg px-3 py-1.5 text-xs font-medium ${
                statusTab === tab
                  ? "bg-indigo-600 text-white"
                  : "bg-slate-800 text-slate-300 hover:bg-slate-700"
              }`}
            >
              {tab === "all"
                ? "全部"
                : tab === "approved"
                  ? "已内化 (Approved)"
                  : tab === "draft"
                    ? "待审核草稿 (Draft)"
                    : "已归档"}
            </button>
          ))}
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {draftCount > 0 && (
            <button
              type="button"
              onClick={() => void handleApproveAllDrafts()}
              className="inline-flex items-center gap-1.5 rounded-lg border border-emerald-500/40 bg-emerald-500/15 px-3 py-1.5 text-xs font-medium text-emerald-200 hover:bg-emerald-500/25"
            >
              <CheckCircle2 className="h-3.5 w-3.5" />
              一键全部审核内化 ({draftCount})
            </button>
          )}
          {selectedIds.length > 0 && (
            <button
              type="button"
              onClick={() => void handleCopyPromptPack()}
              className="inline-flex items-center gap-1.5 rounded-lg bg-emerald-600 px-3 py-1.5 text-xs font-medium text-white hover:bg-emerald-500"
            >
              {copiedPack ? <Check className="h-3.5 w-3.5" /> : <Copy className="h-3.5 w-3.5" />}
              复制为 AI 上下文包 ({selectedIds.length})
            </button>
          )}
          <button
            type="button"
            onClick={() => setCreating((v) => !v)}
            className="inline-flex items-center gap-1.5 rounded-lg border border-indigo-500/40 bg-indigo-500/15 px-3 py-1.5 text-xs font-medium text-indigo-200 hover:bg-indigo-500/25"
          >
            <Plus className="h-3.5 w-3.5" />
            手动新建知识
          </button>
        </div>
      </div>

      {/* Search strip */}
      <div className="flex flex-wrap gap-2">
        <div className="relative min-w-[200px] flex-1">
          <Search className="pointer-events-none absolute top-2.5 left-3 h-4 w-4 text-slate-500" />
          <input
            type="text"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="检索知识标题与正文..."
            className="w-full rounded-lg border border-slate-700 bg-slate-950 py-2 pr-3 pl-9 text-xs text-slate-100 focus:border-indigo-500 focus:outline-none"
          />
        </div>
        <select
          value={projectId}
          onChange={(e) => setProjectId(e.target.value ? Number(e.target.value) : "")}
          className="rounded-lg border border-slate-700 bg-slate-950 px-2.5 py-2 text-xs text-slate-200"
        >
          <option value="">全部工程</option>
          {projects.map((p) => (
            <option key={p.id} value={p.id}>
              {p.displayName}
            </option>
          ))}
        </select>
        <select
          value={typeFilter}
          onChange={(e) => setTypeFilter(e.target.value)}
          className="rounded-lg border border-slate-700 bg-slate-950 px-2.5 py-2 text-xs text-slate-200"
        >
          <option value="">全部类型</option>
          <option value="thought">随手记忆 / 偏好</option>
          <option value="runbook">排障 Runbook</option>
          <option value="adr">架构决策 ADR</option>
          <option value="pattern">规范 / Pattern</option>
          <option value="project_summary">项目时间线总结</option>
        </select>
      </div>

      {/* Manual create box */}
      {creating && (
        <div className="space-y-3 rounded-xl border border-indigo-500/40 bg-slate-900 p-4">
          <div className="grid grid-cols-1 gap-2 sm:grid-cols-3">
            <input
              type="text"
              value={newTitle}
              onChange={(e) => setNewTitle(e.target.value)}
              placeholder="知识卡片标题"
              className="rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-xs text-white"
            />
            <select
              value={newType}
              onChange={(e) => setNewType(e.target.value as KnowledgeType)}
              className="rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-xs text-white"
            >
              <option value="thought">随手记忆 / 偏好</option>
              <option value="runbook">排障 Runbook</option>
              <option value="adr">架构决策 ADR</option>
              <option value="pattern">规范 / Pattern</option>
              <option value="project_summary">项目总结</option>
            </select>
            <select
              value={newProjectId}
              onChange={(e) => setNewProjectId(e.target.value ? Number(e.target.value) : "")}
              className="rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-xs text-white"
            >
              <option value="">全局通用知识</option>
              {projects.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.displayName}
                </option>
              ))}
            </select>
          </div>
          <textarea
            rows={5}
            value={newContent}
            onChange={(e) => setNewContent(e.target.value)}
            placeholder="输入 Markdown 正文（现象 → 根因 → 有效解法 / 约束）..."
            className="w-full rounded-lg border border-slate-700 bg-slate-950 p-3 font-mono text-xs text-white"
          />
          <div className="flex justify-end gap-2">
            <button
              type="button"
              onClick={() => setCreating(false)}
              className="rounded-lg border border-slate-700 px-3 py-1.5 text-xs text-slate-300"
            >
              取消
            </button>
            <button
              type="button"
              onClick={() => void handleCreate()}
              className="rounded-lg bg-indigo-600 px-4 py-1.5 text-xs font-medium text-white hover:bg-indigo-500"
            >
              保存并内化
            </button>
          </div>
        </div>
      )}

      {/* Cards */}
      {cards.length === 0 ? (
        <div className="rounded-xl border border-slate-800 bg-slate-900/50 py-16 text-center text-sm text-slate-400">
          暂无知识卡片。在「会话时间线」中点击任意会话的「提炼知识卡片」，或在「工程管理」中点击「AI 总结」即可生成。
        </div>
      ) : (
        <div className="space-y-3">
          {cards.map((card) => {
            const badge = knowledgeTypeLabel(card.type);
            const checked = selectedIds.includes(card.id);
            const isEditing = editingCard?.id === card.id;
            return (
              <div
                key={card.id}
                className={`rounded-xl border p-4 ${
                  checked
                    ? "border-emerald-500/60 bg-emerald-950/15"
                    : "border-slate-800 bg-slate-900/70"
                }`}
              >
                <div className="flex flex-wrap items-start justify-between gap-2">
                  <div className="flex items-start gap-2.5">
                    <input
                      type="checkbox"
                      checked={checked}
                      onChange={() =>
                        setSelectedIds((prev) =>
                          prev.includes(card.id)
                            ? prev.filter((x) => x !== card.id)
                            : [...prev, card.id]
                        )
                      }
                      className="mt-1 rounded border-slate-600 bg-slate-950"
                      title="勾选以打包复制为 Prompt 上下文"
                    />
                    <div>
                      <div className="flex flex-wrap items-center gap-2">
                        <span className={`rounded border px-2 py-0.5 text-[11px] font-medium ${badge.className}`}>
                          {badge.label}
                        </span>
                        {card.projectName && (
                          <span className="rounded bg-slate-800 px-2 py-0.5 text-xs text-slate-300">
                            {card.projectName}
                          </span>
                        )}
                        <span
                          className={`rounded px-2 py-0.5 text-[11px] ${
                            card.status === "approved"
                              ? "bg-emerald-500/15 text-emerald-300"
                              : card.status === "draft"
                                ? "bg-amber-500/15 text-amber-300"
                                : "bg-slate-700/50 text-slate-400"
                          }`}
                        >
                          {card.status === "approved"
                            ? "已内化"
                            : card.status === "draft"
                              ? "待审核草稿"
                              : "已归档"}
                        </span>
                        <span className="text-[11px] text-slate-500">
                          {formatDateTime(card.updatedAt)}
                        </span>
                      </div>
                      <h3 className="mt-1.5 text-base font-semibold text-white">{card.title}</h3>
                    </div>
                  </div>

                  <div className="flex items-center gap-1.5">
                    {card.status !== "approved" && (
                      <button
                        type="button"
                        onClick={() => void handleSetStatus(card.id, "approved")}
                        className="inline-flex items-center gap-1 rounded-md bg-emerald-600 px-2.5 py-1 text-xs font-medium text-white hover:bg-emerald-500"
                      >
                        <CheckCircle2 className="h-3.5 w-3.5" />
                        审核内化
                      </button>
                    )}
                    <button
                      type="button"
                      onClick={() => {
                        setEditingCard(card);
                        setEditTitle(card.title);
                        setEditContent(card.content);
                      }}
                      className="rounded-md border border-slate-700 p-1.5 text-slate-400 hover:bg-slate-800 hover:text-white"
                      title="编辑"
                    >
                      <Edit3 className="h-3.5 w-3.5" />
                    </button>
                    <button
                      type="button"
                      onClick={() => void handleDelete(card.id)}
                      className="rounded-md border border-slate-700 p-1.5 text-slate-400 hover:border-rose-500/40 hover:bg-rose-500/10 hover:text-rose-300"
                      title="删除"
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                    </button>
                  </div>
                </div>

                {isEditing ? (
                  <div className="mt-3 space-y-2">
                    <input
                      type="text"
                      value={editTitle}
                      onChange={(e) => setEditTitle(e.target.value)}
                      className="w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-1.5 text-sm text-white"
                    />
                    <textarea
                      rows={6}
                      value={editContent}
                      onChange={(e) => setEditContent(e.target.value)}
                      className="w-full rounded-lg border border-slate-700 bg-slate-950 p-3 font-mono text-xs text-white"
                    />
                    <div className="flex justify-end gap-2">
                      <button
                        type="button"
                        onClick={() => setEditingCard(null)}
                        className="rounded border border-slate-700 px-3 py-1 text-xs text-slate-300"
                      >
                        取消
                      </button>
                      <button
                        type="button"
                        onClick={() => void handleSaveEdit()}
                        className="rounded bg-indigo-600 px-3 py-1 text-xs text-white"
                      >
                        保存修改
                      </button>
                    </div>
                  </div>
                ) : (
                  <SafeMarkdown content={card.content} className="mt-3 pl-6" />
                )}
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}
