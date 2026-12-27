import {
  Archive,
  CheckCircle2,
  Cpu,
  Edit3,
  FileText,
  FolderGit2,
  Layers,
  RotateCcw,
  Sparkles,
  Tag,
  Trash2,
  X,
} from "lucide-react";
import { useEffect, useState } from "react";
import {
  DEFAULT_TAG_TAXONOMY,
  type ConversationDetail,
  type ConversationStatus,
  type ProjectSummary,
} from "../../shared/types";
import { api } from "../api";
import {
  formatBytes,
  formatDateTime,
  knowledgeTypeLabel,
  tagBadgeClass,
  toolBadgeStyle,
} from "../utils/format";
import { SafeMarkdown } from "./SafeMarkdown";

interface ConversationDrawerProps {
  conversationId: string | null;
  onClose: () => void;
  onUpdated: () => void;
  onStatusChanged?: (
    id: string,
    prevStatus: ConversationStatus,
    nextStatus: ConversationStatus,
    title: string
  ) => void;
}

export function ConversationDrawer({
  conversationId,
  onClose,
  onUpdated,
  onStatusChanged,
}: ConversationDrawerProps) {
  const [detail, setDetail] = useState<ConversationDetail | null>(null);
  const [projects, setProjects] = useState<ProjectSummary[]>([]);
  const [loading, setLoading] = useState(false);
  const [busyMode, setBusyMode] = useState<"tag" | "distill" | null>(null);
  const [busyStatus, setBusyStatus] = useState(false);
  const [editingTitle, setEditingTitle] = useState(false);
  const [titleDraft, setTitleDraft] = useState("");
  const [editingTags, setEditingTags] = useState(false);
  const [primaryTag, setPrimaryTag] = useState("需求开发");
  const [extraTagsInput, setExtraTagsInput] = useState("");
  const [editingMeta, setEditingMeta] = useState(false);
  const [summaryDraft, setSummaryDraft] = useState("");
  const [outcomeDraft, setOutcomeDraft] = useState("");
  const [scoreDraft, setScoreDraft] = useState<number | null>(null);
  const [showSources, setShowSources] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const load = async (id: string) => {
    setLoading(true);
    setError(null);
    try {
      const res = await api.getConversation(id);
      setDetail(res);
      setTitleDraft(res.aiTitle || res.title);
      setPrimaryTag(res.primaryTag || "需求开发");
      setExtraTagsInput(res.tags.filter((t) => t !== res.primaryTag).join(", "));
      setSummaryDraft(res.summary || "");
      setOutcomeDraft(res.outcome || "");
      setScoreDraft(res.valueScore ?? null);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    if (conversationId) {
      setMessage(null);
      setShowSources(false);
      setEditingTags(false);
      setEditingTitle(false);
      setEditingMeta(false);
      void load(conversationId);
      void api.listProjects().then((res) => setProjects(res.projects)).catch(() => {});
    } else {
      setDetail(null);
    }
  }, [conversationId]);

  const handleMoveProject = async (targetProjectId: number) => {
    if (!detail || targetProjectId === detail.projectId) return;
    setError(null);
    try {
      const res = await api.updateConversationProject(detail.id, targetProjectId);
      setMessage(`已将该会话调整到工程「${res.projectName}」。`);
      await load(detail.id);
      onUpdated();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  };

  if (!conversationId) return null;

  const handleSaveTitle = async () => {
    if (!detail) return;
    setError(null);
    try {
      await api.updateConversationTitle(detail.id, titleDraft.trim());
      setEditingTitle(false);
      setMessage("会话主题标题已更新。");
      await load(detail.id);
      onUpdated();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  };

  const handleSaveMeta = async () => {
    if (!detail) return;
    setError(null);
    try {
      await api.updateConversationMeta(detail.id, {
        summary: summaryDraft.trim() || null,
        outcome: outcomeDraft.trim() || null,
        valueScore: scoreDraft,
      });
      setEditingMeta(false);
      setMessage("会话摘要、状态与价值评分已保存。");
      await load(detail.id);
      onUpdated();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  };

  const handleSaveTags = async () => {
    if (!detail) return;
    setError(null);
    const extras = extraTagsInput
      .split(/[,，]/)
      .map((s) => s.trim())
      .filter(Boolean);
    try {
      await api.updateConversationTags(detail.id, primaryTag, extras);
      setEditingTags(false);
      setMessage("标签已更新。");
      await load(detail.id);
      onUpdated();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  };

  const handleAnalyze = async (mode: "tag" | "distill") => {
    if (!detail) return;
    setBusyMode(mode);
    setError(null);
    setMessage(null);
    try {
      const res = await api.analyzeConversation(detail.id, mode);
      if (mode === "tag") {
        setMessage("AI 打标与摘要已完成。");
      } else {
        const cnt = res.cards?.length ?? 0;
        setMessage(
          cnt > 0
            ? `已提炼 ${cnt} 条知识卡片（草稿状态），可在下方或「知识库」页面审核。`
            : "AI 分析完成：该对话暂无值得沉淀的独立知识卡片。"
        );
      }
      await load(detail.id);
      onUpdated();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusyMode(null);
    }
  };

  const handleApproveCard = async (cardId: number) => {
    if (!detail) return;
    await api.updateKnowledge(cardId, { status: "approved" });
    setMessage("知识卡片已审核内化（Approved），MCP 与导出立即可用。");
    await load(detail.id);
    onUpdated();
  };

  const handleSetStatus = async (nextStatus: ConversationStatus) => {
    if (!detail || busyStatus || detail.status === nextStatus) return;
    setBusyStatus(true);
    setError(null);
    const prevStatus = detail.status;
    const title = detail.aiTitle || detail.title;
    try {
      await api.updateConversationStatus(detail.id, nextStatus);
      onUpdated();
      onStatusChanged?.(detail.id, prevStatus, nextStatus, title);
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusyStatus(false);
    }
  };

  const toolBadge = detail ? toolBadgeStyle(detail.sourceTool) : null;

  return (
    <div className="fixed inset-0 z-40 flex justify-end bg-black/60 backdrop-blur-xs">
      <div className="flex h-full w-full max-w-4xl flex-col border-l border-slate-800 bg-slate-950 shadow-2xl">
        {/* Top bar */}
        <div className="flex items-start justify-between gap-4 border-b border-slate-800 bg-slate-900/80 px-6 py-4">
          <div className="min-w-0 flex-1">
            {detail ? (
              <>
                <div className="flex flex-wrap items-center gap-2">
                  {toolBadge && (
                    <span className={`rounded border px-2 py-0.5 text-[11px] font-medium ${toolBadge.className}`}>
                      {toolBadge.label}
                    </span>
                  )}
                  <span className="inline-flex items-center gap-1 rounded bg-slate-800 px-2 py-0.5 text-xs text-slate-300">
                    <FolderGit2 className="h-3.5 w-3.5 text-indigo-400" />
                    <select
                      value={detail.projectId}
                      onChange={(e) => void handleMoveProject(Number(e.target.value))}
                      className="max-w-[160px] cursor-pointer bg-transparent text-xs text-slate-200 focus:outline-none"
                      title="点击可将该会话调整到其他工程"
                    >
                      {projects.length === 0 ? (
                        <option value={detail.projectId} className="bg-slate-900">
                          {detail.projectName}
                        </option>
                      ) : (
                        projects.map((p) => (
                          <option key={p.id} value={p.id} className="bg-slate-900 text-slate-100">
                            {p.displayName}
                          </option>
                        ))
                      )}
                    </select>
                  </span>
                  {detail.hostnames.map((h) => (
                    <span
                      key={h}
                      className="inline-flex items-center gap-1 rounded border border-slate-700 bg-slate-900 px-2 py-0.5 font-mono text-[11px] text-slate-300"
                    >
                      <Cpu className="h-3 w-3 text-slate-400" />
                      {h}
                    </span>
                  ))}
                  {detail.duplicateCount > 1 && (
                    <button
                      type="button"
                      onClick={() => setShowSources((v) => !v)}
                      className="inline-flex items-center gap-1 rounded border border-amber-500/30 bg-amber-500/10 px-2 py-0.5 text-[11px] text-amber-300 hover:bg-amber-500/20"
                    >
                      <Layers className="h-3 w-3" />
                      已合并 {detail.duplicateCount} 份副本
                    </button>
                  )}
                  {detail.status === "archived" && (
                    <span className="rounded border border-amber-500/40 bg-amber-500/15 px-2 py-0.5 text-[11px] font-medium text-amber-200">
                      已归档
                    </span>
                  )}
                  {detail.status === "deleted" && (
                    <span className="rounded border border-rose-500/40 bg-rose-500/15 px-2 py-0.5 text-[11px] font-medium text-rose-200">
                      回收站
                    </span>
                  )}
                </div>
                {editingTitle ? (
                  <div className="mt-2 flex items-center gap-2">
                    <input
                      type="text"
                      value={titleDraft}
                      onChange={(e) => setTitleDraft(e.target.value)}
                      placeholder="输入简洁的对话主题标题（留空恢复原标题）"
                      className="flex-1 rounded-lg border border-indigo-500 bg-slate-950 px-2.5 py-1 text-sm text-white focus:outline-none"
                      autoFocus
                    />
                    <button
                      type="button"
                      onClick={() => void handleSaveTitle()}
                      className="rounded-lg bg-indigo-600 px-3 py-1 text-xs font-medium text-white hover:bg-indigo-500"
                    >
                      保存
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        setEditingTitle(false);
                        setTitleDraft(detail.aiTitle || detail.title);
                      }}
                      className="text-xs text-slate-400 hover:text-slate-200"
                    >
                      取消
                    </button>
                  </div>
                ) : (
                  <div className="mt-2 flex items-center gap-2">
                    <h2 className="text-lg font-semibold text-white">
                      {detail.aiTitle || detail.title}
                    </h2>
                    <button
                      type="button"
                      onClick={() => {
                        setTitleDraft(detail.aiTitle || detail.title);
                        setEditingTitle(true);
                      }}
                      className="rounded p-1 text-slate-500 hover:bg-slate-800 hover:text-slate-200"
                      title="修改对话主题标题"
                    >
                      <Edit3 className="h-3.5 w-3.5" />
                    </button>
                  </div>
                )}
                {detail.aiTitle && detail.aiTitle !== detail.title && (
                  <div className="mt-0.5 text-xs text-slate-500">原始标题：{detail.title}</div>
                )}
                <div className="mt-1 flex flex-wrap gap-x-4 gap-y-1 text-xs text-slate-400">
                  <span>开始：{formatDateTime(detail.createdAt)}</span>
                  <span>最后更新：{formatDateTime(detail.lastUpdatedAt)}</span>
                  <span>{detail.turnCount} 轮对话 · {detail.toolUseCount} 次工具调用</span>
                </div>
              </>
            ) : (
              <div className="text-sm text-slate-400">正在加载会话详情...</div>
            )}
          </div>
          <div className="flex shrink-0 items-center gap-1.5">
            {detail && detail.status === "active" && (
              <>
                <button
                  type="button"
                  disabled={busyStatus}
                  onClick={() => void handleSetStatus("archived")}
                  className="inline-flex items-center gap-1 rounded-lg border border-slate-700 bg-slate-800 px-2.5 py-1.5 text-xs text-slate-200 hover:border-amber-500/50 hover:text-amber-200 disabled:opacity-40"
                  title="归档会话（主页隐藏，可随时在「已归档」恢复）"
                >
                  <Archive className="h-3.5 w-3.5" />
                  归档
                </button>
                <button
                  type="button"
                  disabled={busyStatus}
                  onClick={() => void handleSetStatus("deleted")}
                  className="inline-flex items-center gap-1 rounded-lg border border-slate-700 bg-slate-800 px-2.5 py-1.5 text-xs text-slate-300 hover:border-rose-500/50 hover:text-rose-300 disabled:opacity-40"
                  title="移入回收站（全站隐藏，不删除磁盘原始文件）"
                >
                  <Trash2 className="h-3.5 w-3.5" />
                  删除
                </button>
              </>
            )}
            {detail && detail.status !== "active" && (
              <>
                <button
                  type="button"
                  disabled={busyStatus}
                  onClick={() => void handleSetStatus("active")}
                  className="inline-flex items-center gap-1 rounded-lg border border-emerald-500/40 bg-emerald-500/15 px-2.5 py-1.5 text-xs font-medium text-emerald-200 hover:bg-emerald-500/25 disabled:opacity-40"
                >
                  <RotateCcw className="h-3.5 w-3.5" />
                  恢复到正常列表
                </button>
                {detail.status === "archived" && (
                  <button
                    type="button"
                    disabled={busyStatus}
                    onClick={() => void handleSetStatus("deleted")}
                    className="inline-flex items-center gap-1 rounded-lg border border-slate-700 bg-slate-800 px-2.5 py-1.5 text-xs text-slate-300 hover:border-rose-500/50 hover:text-rose-300 disabled:opacity-40"
                  >
                    <Trash2 className="h-3.5 w-3.5" />
                    移入回收站
                  </button>
                )}
              </>
            )}
            <button
              type="button"
              onClick={onClose}
              className="rounded-lg p-1.5 text-slate-400 hover:bg-slate-800 hover:text-white"
            >
              <X className="h-5 w-5" />
            </button>
          </div>
        </div>

        {/* Action & Metadata strip */}
        {detail && (
          <div className="space-y-3 border-b border-slate-800 bg-slate-900/40 px-6 py-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex flex-wrap items-center gap-1.5">
                {detail.primaryTag && (
                  <span className={`rounded border px-2 py-0.5 text-xs font-medium ${tagBadgeClass(detail.primaryTag)}`}>
                    {detail.primaryTag}
                  </span>
                )}
                {detail.tags
                  .filter((t) => t !== detail.primaryTag)
                  .map((t) => (
                    <span
                      key={t}
                      className="rounded border border-slate-700 bg-slate-800 px-2 py-0.5 text-xs text-slate-300"
                    >
                      #{t}
                    </span>
                  ))}
                {detail.valueScore && (
                  <span className="rounded border border-emerald-500/30 bg-emerald-500/10 px-2 py-0.5 text-xs text-emerald-300">
                    价值 {detail.valueScore}/5
                  </span>
                )}
                <button
                  type="button"
                  onClick={() => setEditingTags((v) => !v)}
                  className="inline-flex items-center gap-1 rounded px-2 py-0.5 text-xs text-slate-400 hover:bg-slate-800 hover:text-slate-200"
                >
                  <Tag className="h-3 w-3" />
                  编辑标签
                </button>
                <button
                  type="button"
                  onClick={() => setEditingMeta((v) => !v)}
                  className="inline-flex items-center gap-1 rounded px-2 py-0.5 text-xs text-slate-400 hover:bg-slate-800 hover:text-slate-200"
                >
                  <Edit3 className="h-3 w-3" />
                  编辑摘要/评分
                </button>
              </div>

              <div className="flex items-center gap-2">
                <button
                  type="button"
                  disabled={busyMode !== null}
                  onClick={() => void handleAnalyze("tag")}
                  className="inline-flex items-center gap-1.5 rounded-lg border border-indigo-500/40 bg-indigo-500/15 px-3 py-1.5 text-xs font-medium text-indigo-200 hover:bg-indigo-500/25 disabled:opacity-50"
                >
                  <Sparkles className="h-3.5 w-3.5" />
                  {busyMode === "tag" ? "分析中..." : "AI 打标摘要"}
                </button>
                <button
                  type="button"
                  disabled={busyMode !== null}
                  onClick={() => void handleAnalyze("distill")}
                  className="inline-flex items-center gap-1.5 rounded-lg bg-indigo-600 px-3 py-1.5 text-xs font-medium text-white hover:bg-indigo-500 disabled:opacity-50"
                >
                  <Sparkles className="h-3.5 w-3.5" />
                  {busyMode === "distill" ? "提炼中..." : "提炼知识卡片"}
                </button>
              </div>
            </div>

            {editingTags && (
              <div className="flex flex-wrap items-center gap-2 rounded-lg border border-slate-700 bg-slate-900 p-2.5">
                <select
                  value={primaryTag}
                  onChange={(e) => setPrimaryTag(e.target.value)}
                  className="rounded border border-slate-700 bg-slate-950 px-2 py-1 text-xs text-slate-100"
                >
                  {DEFAULT_TAG_TAXONOMY.map((t) => (
                    <option key={t} value={t}>
                      {t}
                    </option>
                  ))}
                </select>
                <input
                  type="text"
                  value={extraTagsInput}
                  onChange={(e) => setExtraTagsInput(e.target.value)}
                  placeholder="附加标签，逗号分隔（如 SQLite, SSRF）"
                  className="min-w-[200px] flex-1 rounded border border-slate-700 bg-slate-950 px-2.5 py-1 text-xs text-slate-100"
                />
                <button
                  type="button"
                  onClick={() => void handleSaveTags()}
                  className="rounded bg-indigo-600 px-3 py-1 text-xs font-medium text-white hover:bg-indigo-500"
                >
                  保存
                </button>
              </div>
            )}

            {editingMeta && (
              <div className="space-y-2 rounded-lg border border-indigo-500/35 bg-slate-900 p-3 text-xs">
                <div>
                  <label className="mb-1 block text-[11px] text-slate-400">一句话核心摘要</label>
                  <textarea
                    rows={2}
                    value={summaryDraft}
                    onChange={(e) => setSummaryDraft(e.target.value)}
                    placeholder="手动编写或修正本次对话的核心结论..."
                    className="w-full rounded border border-slate-700 bg-slate-950 px-2.5 py-1.5 text-xs text-slate-100 focus:border-indigo-500 focus:outline-none"
                  />
                </div>
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex flex-wrap items-center gap-3">
                    <label className="flex items-center gap-1.5 text-slate-300">
                      <span className="text-[11px] text-slate-400">解决状态</span>
                      <select
                        value={outcomeDraft}
                        onChange={(e) => setOutcomeDraft(e.target.value)}
                        className="rounded border border-slate-700 bg-slate-950 px-2 py-1 text-xs text-slate-100"
                      >
                        <option value="">未设置</option>
                        <option value="已解决">已解决</option>
                        <option value="进行中">进行中</option>
                        <option value="未闭环">未闭环</option>
                        <option value="纯问答">纯问答</option>
                      </select>
                    </label>
                    <label className="flex items-center gap-1.5 text-slate-300">
                      <span className="text-[11px] text-slate-400">价值评分</span>
                      <select
                        value={scoreDraft ?? ""}
                        onChange={(e) =>
                          setScoreDraft(e.target.value ? Number(e.target.value) : null)
                        }
                        className="rounded border border-slate-700 bg-slate-950 px-2 py-1 text-xs text-slate-100"
                      >
                        <option value="">未评分</option>
                        <option value="5">★ 5 / 5（极高价值）</option>
                        <option value="4">★ 4 / 5（高价值）</option>
                        <option value="3">★ 3 / 5（常规）</option>
                        <option value="2">★ 2 / 5（较低）</option>
                        <option value="1">★ 1 / 5（碎片）</option>
                      </select>
                    </label>
                  </div>
                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      onClick={() => setEditingMeta(false)}
                      className="rounded px-2 py-1 text-slate-400 hover:text-slate-200"
                    >
                      取消
                    </button>
                    <button
                      type="button"
                      onClick={() => void handleSaveMeta()}
                      className="rounded bg-indigo-600 px-3 py-1 font-medium text-white hover:bg-indigo-500"
                    >
                      保存修改
                    </button>
                  </div>
                </div>
              </div>
            )}

            {detail.summary && !editingMeta && (
              <div className="rounded-lg border border-slate-800 bg-slate-900/70 px-3.5 py-2.5 text-xs text-slate-200">
                <span className="font-semibold text-indigo-300">摘要：</span>
                {detail.summary}
                {detail.outcome && (
                  <span className="ml-2 rounded bg-slate-800 px-1.5 py-0.5 text-[11px] text-slate-400">
                    {detail.outcome}
                  </span>
                )}
              </div>
            )}

            {showSources && (
              <div className="space-y-1.5 rounded-lg border border-slate-800 bg-slate-950 p-3">
                <div className="text-xs font-medium text-slate-300">
                  原始文件溯源（只读无损，共 {detail.sources.length} 份）
                </div>
                {detail.sources.map((s) => (
                  <div
                    key={s.id}
                    className="flex flex-wrap items-center justify-between gap-2 rounded border border-slate-800/80 bg-slate-900/60 px-2.5 py-1.5 text-[11px]"
                  >
                    <div className="min-w-0 flex-1">
                      <span className="mr-2 font-mono text-slate-300">
                        {s.hostname || "unknown"}
                      </span>
                      <span className="mr-2 text-slate-400">[{s.rawProjectName}]</span>
                      <span className="truncate font-mono text-slate-500">{s.filePath}</span>
                    </div>
                    <div className="flex shrink-0 items-center gap-2 text-slate-400">
                      <span>{s.turnCount} 轮 · {formatBytes(s.fileSize)}</span>
                      {s.isCanonical && (
                        <span className="rounded bg-emerald-500/20 px-1.5 py-0.5 text-emerald-300">
                          主版本
                        </span>
                      )}
                    </div>
                  </div>
                ))}
              </div>
            )}

            {message && (
              <div className="rounded-lg border border-emerald-500/40 bg-emerald-500/10 px-3 py-2 text-xs text-emerald-300">
                {message}
              </div>
            )}
            {error && (
              <div className="rounded-lg border border-rose-500/40 bg-rose-500/10 px-3 py-2 text-xs text-rose-300">
                {error}
              </div>
            )}
          </div>
        )}

        {/* Body */}
        <div className="flex-1 space-y-4 overflow-y-auto px-6 py-5">
          {loading ? (
            <div className="py-16 text-center text-sm text-slate-400">加载对话内容中...</div>
          ) : detail ? (
            <>
              {/* Linked knowledge cards */}
              {detail.knowledgeCards.length > 0 && (
                <div className="space-y-2 rounded-xl border border-indigo-500/30 bg-indigo-950/20 p-4">
                  <div className="text-xs font-semibold text-indigo-300">
                    本会话提炼的知识卡片 ({detail.knowledgeCards.length})
                  </div>
                  {detail.knowledgeCards.map((card) => {
                    const badge = knowledgeTypeLabel(card.type);
                    return (
                      <div
                        key={card.id}
                        className="rounded-lg border border-slate-800 bg-slate-900/90 p-3"
                      >
                        <div className="flex items-center justify-between gap-2">
                          <div className="flex items-center gap-2">
                            <span className={`rounded border px-1.5 py-0.5 text-[11px] ${badge.className}`}>
                              {badge.label}
                            </span>
                            <span className="text-sm font-medium text-white">{card.title}</span>
                          </div>
                          {card.status === "draft" ? (
                            <button
                              type="button"
                              onClick={() => void handleApproveCard(card.id)}
                              className="inline-flex items-center gap-1 rounded bg-emerald-600/80 px-2.5 py-1 text-xs text-white hover:bg-emerald-500"
                            >
                              <CheckCircle2 className="h-3.5 w-3.5" />
                              审核通过
                            </button>
                          ) : (
                            <span className="rounded bg-emerald-500/15 px-2 py-0.5 text-[11px] text-emerald-300">
                              已内化
                            </span>
                          )}
                        </div>
                        <SafeMarkdown content={card.content} className="mt-2" />
                      </div>
                    );
                  })}
                </div>
              )}

              {/* Turns */}
              {detail.turns.length > 0 ? (
                detail.turns.map((turn, idx) => (
                  <div
                    key={idx}
                    className={`rounded-xl border p-4 ${
                      turn.role === "user"
                        ? "border-indigo-500/25 bg-indigo-950/20"
                        : "border-slate-800 bg-slate-900/60"
                    }`}
                  >
                    <div className="mb-2 flex items-center justify-between text-xs">
                      <span
                        className={`font-semibold ${
                          turn.role === "user" ? "text-indigo-300" : "text-emerald-300"
                        }`}
                      >
                        {turn.role === "user" ? "User" : "Assistant"}
                      </span>
                      {turn.timestamp && (
                        <span className="font-mono text-[11px] text-slate-500">
                          {turn.timestamp}
                        </span>
                      )}
                    </div>
                    {turn.text && <SafeMarkdown content={turn.text} />}
                    {turn.tools && turn.tools.length > 0 && (
                      <details className="mt-2 rounded-lg border border-slate-800 bg-slate-950/70 px-3 py-2 text-xs">
                        <summary className="cursor-pointer text-slate-400">
                          <FileText className="mr-1 inline h-3.5 w-3.5" />
                          工具调用记录 ({turn.tools.length})
                        </summary>
                        <div className="mt-2 space-y-1.5 font-mono text-[11px] text-slate-400">
                          {turn.tools.map((tool, tIdx) => (
                            <div key={tIdx} className="rounded bg-slate-900 p-2">
                              <div className="font-semibold text-sky-300">{tool.name}</div>
                              {tool.preview && (
                                <div className="mt-0.5 line-clamp-3 text-slate-400">
                                  {tool.preview}
                                </div>
                              )}
                            </div>
                          ))}
                        </div>
                      </details>
                    )}
                  </div>
                ))
              ) : (
                <SafeMarkdown content={detail.rawMarkdown} />
              )}
            </>
          ) : null}
        </div>
      </div>
    </div>
  );
}
