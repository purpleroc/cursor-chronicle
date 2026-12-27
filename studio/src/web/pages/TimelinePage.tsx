import {
  Archive,
  Clock,
  Cpu,
  Download,
  FolderGit2,
  Inbox,
  Layers,
  RefreshCw,
  RotateCcw,
  Search,
  Sparkles,
  Split,
  Tag,
  Trash2,
} from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type {
  BatchAnalysisStatus,
  ConversationListItem,
  ConversationStatus,
  DashboardStats,
  ProjectSummary,
  TagFacet,
} from "../../shared/types";
import { api } from "../api";
import { BatchActionBar } from "../components/BatchActionBar";
import { BucketReassignModal } from "../components/BucketReassignModal";
import { ConversationDrawer } from "../components/ConversationDrawer";
import { ExportMemoryModal } from "../components/ExportMemoryModal";
import { ProjectRail } from "../components/ProjectRail";
import {
  formatDateKey,
  formatDateTime,
  formatTimeOnly,
  tagBadgeClass,
  toolBadgeStyle,
} from "../utils/format";

interface TimelinePageProps {
  initialProjectId?: number | null;
  onClearInitialProject?: () => void;
}

export function TimelinePage({
  initialProjectId,
  onClearInitialProject,
}: TimelinePageProps) {
  const [stats, setStats] = useState<DashboardStats | null>(null);
  const [projects, setProjects] = useState<ProjectSummary[]>([]);
  const [tagFacets, setTagFacets] = useState<TagFacet[]>([]);
  const [items, setItems] = useState<ConversationListItem[]>([]);
  const [total, setTotal] = useState(0);
  const [loading, setLoading] = useState(false);
  const [scanning, setScanning] = useState(false);

  const [selectedProjectId, setSelectedProjectId] = useState<number | null>(
    initialProjectId ?? null
  );
  const [statusFilter, setStatusFilter] = useState<ConversationStatus>("active");
  const [query, setQuery] = useState("");
  const [debouncedQuery, setDebouncedQuery] = useState("");
  const [tool, setTool] = useState("");
  const [hostname, setHostname] = useState("");
  const [activeTag, setActiveTag] = useState("");
  const [analyzedFilter, setAnalyzedFilter] = useState<"" | "yes" | "no">("");
  const [sortBy, setSortBy] = useState<"created" | "analyzed">("created");
  const [showAllTags, setShowAllTags] = useState(false);
  const [offset, setOffset] = useState(0);

  const [selectedConvIds, setSelectedConvIds] = useState<string[]>([]);
  const [drawerConvId, setDrawerConvId] = useState<string | null>(null);
  const [batchStatus, setBatchStatus] = useState<BatchAnalysisStatus | null>(null);
  const prevBatchRunningRef = useRef(false);

  const [exportProject, setExportProject] = useState<ProjectSummary | null>(null);
  const [reassignBucket, setReassignBucket] = useState<ProjectSummary | null>(null);
  const [summarizing, setSummarizing] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const [undoAction, setUndoAction] = useState<{
    ids: string[];
    prevStatus: ConversationStatus;
  } | null>(null);
  const [error, setError] = useState<string | null>(null);

  const PAGE_SIZE = 50;

  useEffect(() => {
    if (initialProjectId) {
      setSelectedProjectId(initialProjectId);
      setActiveTag("");
      setOffset(0);
      setSelectedConvIds([]);
    }
  }, [initialProjectId]);

  useEffect(() => {
    const t = setTimeout(() => {
      setDebouncedQuery(query);
      setOffset(0);
    }, 260);
    return () => clearTimeout(t);
  }, [query]);

  const loadMeta = useCallback(async () => {
    const [s, p, b] = await Promise.all([
      api.getStats(),
      api.listProjects(),
      api.getBatchStatus(),
    ]);
    setStats(s);
    setProjects(p.projects);
    setBatchStatus(b);
  }, []);

  const loadTags = useCallback(async () => {
    const res = await api.listTags(selectedProjectId ?? undefined);
    setTagFacets(res.tags);
  }, [selectedProjectId]);

  const loadConversations = useCallback(async () => {
    setLoading(true);
    try {
      const res = await api.listConversations({
        q: debouncedQuery || undefined,
        status: statusFilter,
        projectId: selectedProjectId ?? undefined,
        tool: tool || undefined,
        hostname: hostname || undefined,
        tag: activeTag || undefined,
        analyzed: analyzedFilter || undefined,
        sort: sortBy,
        limit: PAGE_SIZE,
        offset,
      });
      setItems(res.items);
      setTotal(res.total);
    } finally {
      setLoading(false);
    }
  }, [debouncedQuery, statusFilter, selectedProjectId, tool, hostname, activeTag, analyzedFilter, sortBy, offset]);

  const refreshAll = useCallback(async () => {
    await Promise.all([loadMeta(), loadTags(), loadConversations()]);
  }, [loadMeta, loadTags, loadConversations]);

  useEffect(() => {
    void loadMeta();
  }, [loadMeta]);

  useEffect(() => {
    void loadTags();
  }, [loadTags]);

  useEffect(() => {
    void loadConversations();
  }, [loadConversations]);

  // Poll batch AI job status and auto-refresh when finished
  useEffect(() => {
    const isRunning = Boolean(batchStatus?.running);
    if (prevBatchRunningRef.current && !isRunning) {
      void refreshAll();
    }
    prevBatchRunningRef.current = isRunning;

    if (!isRunning) return;
    const timer = setInterval(() => {
      void api.getBatchStatus().then(setBatchStatus);
    }, 1500);
    return () => clearInterval(timer);
  }, [batchStatus?.running, refreshAll]);

  const activeProject = useMemo(
    () =>
      selectedProjectId !== null
        ? projects.find((p) => p.id === selectedProjectId) ?? null
        : null,
    [projects, selectedProjectId]
  );

  const handleSelectProject = (projectId: number | null) => {
    setSelectedProjectId(projectId);
    setActiveTag("");
    setOffset(0);
    setSelectedConvIds([]);
    setShowAllTags(false);
    if (projectId === null) {
      onClearInitialProject?.();
    }
  };

  const handleSwitchStatusTab = (next: ConversationStatus) => {
    if (next === statusFilter) return;
    setStatusFilter(next);
    setSelectedConvIds([]);
    setOffset(0);
  };

  const announceStatusChange = (
    ids: string[],
    prevStatus: ConversationStatus,
    nextStatus: ConversationStatus,
    singleTitle?: string
  ) => {
    const actionLabel =
      nextStatus === "archived"
        ? "已归档"
        : nextStatus === "deleted"
          ? "已移入回收站"
          : "已恢复到正常列表";
    const subject = singleTitle
      ? `会话「${singleTitle.slice(0, 36)}」`
      : `${ids.length} 条会话`;
    setError(null);
    setMessage(`${subject}${actionLabel}（磁盘原始文件保持只读不变）。`);
    setUndoAction({ ids, prevStatus });
  };

  const handleQuickRowStatus = async (
    conv: ConversationListItem,
    nextStatus: ConversationStatus
  ) => {
    setError(null);
    try {
      await api.updateConversationStatus(conv.id, nextStatus);
      setSelectedConvIds((prev) => prev.filter((id) => id !== conv.id));
      announceStatusChange([conv.id], conv.status, nextStatus, conv.aiTitle || conv.title);
      await refreshAll();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  };

  const handleUndoStatus = async () => {
    if (!undoAction) return;
    const { ids, prevStatus } = undoAction;
    setUndoAction(null);
    try {
      if (ids.length === 1) {
        await api.updateConversationStatus(ids[0], prevStatus);
      } else {
        await api.batchUpdateConversationStatus(ids, prevStatus);
      }
      setMessage(`已撤销操作，${ids.length} 条会话已还原。`);
      await refreshAll();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  };

  const handleQuickScan = async () => {
    setScanning(true);
    setError(null);
    try {
      await api.scanSources();
      await refreshAll();
      setMessage("增量同步扫描完成。");
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setScanning(false);
    }
  };

  const handleSummarizeActiveProject = async () => {
    if (!activeProject) return;
    setSummarizing(true);
    setError(null);
    setMessage(null);
    try {
      const res = await api.summarizeProject(activeProject.id);
      setMessage(`已生成《${res.card.title}》（草稿状态），可前往「内化知识库」审核发布。`);
      await loadMeta();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setSummarizing(false);
    }
  };

  const visibleIds = useMemo(() => items.map((i) => i.id), [items]);

  const toggleSelectConv = (id: string) => {
    setSelectedConvIds((prev) =>
      prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]
    );
  };

  const toggleSelectAllVisible = () => {
    const allSelected =
      visibleIds.length > 0 && visibleIds.every((id) => selectedConvIds.includes(id));
    if (allSelected) {
      setSelectedConvIds((prev) => prev.filter((id) => !visibleIds.includes(id)));
    } else {
      setSelectedConvIds((prev) => Array.from(new Set([...prev, ...visibleIds])));
    }
  };

  // Group timeline by YYYY-MM-DD while preserving exact chronological order
  const groupedByDate = useMemo(() => {
    const groups: Array<{ date: string; list: ConversationListItem[] }> = [];
    const map = new Map<string, ConversationListItem[]>();
    for (const item of items) {
      const ts = sortBy === "analyzed" && item.analyzedAt ? item.analyzedAt : item.createdAt;
      const key = formatDateKey(ts);
      let arr = map.get(key);
      if (!arr) {
        arr = [];
        map.set(key, arr);
        groups.push({ date: key, list: arr });
      }
      arr.push(item);
    }
    return groups;
  }, [items, sortBy]);

  const displayedTags = showAllTags ? tagFacets : tagFacets.slice(0, 14);

  return (
    <div className="space-y-4">
      {/* Compact KPI strip */}
      <div className="grid grid-cols-2 gap-3 lg:grid-cols-5">
        <KpiCard label="归并后工程" value={stats?.totalProjects ?? "-"} sub="按工程聚拢管理" />
        <KpiCard
          label="唯一会话"
          value={stats?.totalConversations ?? "-"}
          sub={
            stats
              ? `原始 ${stats.totalRawFiles} 文件 · 去重 ${stats.dedupedFiles}`
              : "逻辑去重保留溯源"
          }
        />
        <KpiCard
          label="多工具来源"
          value={
            stats
              ? Object.entries(stats.byTool)
                  .map(([k, v]) => `${k}:${v}`)
                  .join(" / ") || "0"
              : "-"
          }
          sub="Cursor / Codex / ChatGPT"
        />
        <KpiCard
          label="已 AI 分析"
          value={stats?.analyzedConversations ?? "-"}
          sub="打标 / 摘要 / 价值评分"
        />
        <KpiCard
          label="已内化知识"
          value={stats ? `${stats.approvedKnowledge} (+${stats.draftKnowledge} 草稿)` : "-"}
          sub="MCP & 项目规则随时可用"
        />
      </div>

      {message && (
        <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-emerald-500/40 bg-emerald-500/10 px-4 py-2 text-xs text-emerald-300">
          <span>{message}</span>
          {undoAction && (
            <button
              type="button"
              onClick={() => void handleUndoStatus()}
              className="inline-flex items-center gap-1 rounded-md border border-emerald-400/40 bg-emerald-500/20 px-2.5 py-0.5 text-[11px] font-medium text-emerald-100 hover:bg-emerald-500/30"
            >
              <RotateCcw className="h-3 w-3" />
              撤销
            </button>
          )}
        </div>
      )}
      {error && (
        <div className="rounded-xl border border-rose-500/40 bg-rose-500/10 px-4 py-2 text-xs text-rose-300">
          {error}
        </div>
      )}

      {/* Project-Centric Dual-Pane Workspace */}
      <div className="flex flex-col gap-4 lg:flex-row lg:items-start">
        {/* Left: Project Navigation Rail */}
        <ProjectRail
          projects={projects}
          totalConversations={stats?.totalConversations ?? 0}
          selectedProjectId={selectedProjectId}
          onSelectProject={handleSelectProject}
        />

        {/* Right: Project Header + Filters + Tag Bar + Batch Actions + Timeline */}
        <div className="min-w-0 flex-1 space-y-3.5">
          {/* Active Project Context Header */}
          {activeProject && (
            <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-indigo-500/30 bg-indigo-950/20 px-4 py-3">
              <div className="min-w-0">
                <div className="flex flex-wrap items-center gap-2">
                  <FolderGit2 className="h-4 w-4 shrink-0 text-indigo-400" />
                  <h2 className="truncate text-sm font-semibold text-white">
                    {activeProject.displayName}
                  </h2>
                  <span className="rounded-full bg-indigo-500/20 px-2 py-0.5 font-mono text-[11px] text-indigo-200">
                    {activeProject.conversationCount} 会话
                  </span>
                  {activeProject.sourceTools.map((t) => {
                    const tb = toolBadgeStyle(t);
                    return (
                      <span
                        key={t}
                        className={`rounded border px-1.5 py-0.5 text-[10px] font-medium ${tb.className}`}
                      >
                        {tb.label}
                      </span>
                    );
                  })}
                </div>
                {activeProject.description && (
                  <p className="mt-1 text-xs text-indigo-100/80">{activeProject.description}</p>
                )}
                <div className="mt-1 flex flex-wrap items-center gap-3 text-[11px] text-slate-400">
                  <span>最近活跃：{formatDateTime(activeProject.lastActivityAt)}</span>
                  {activeProject.aliases.length > 1 && (
                    <span className="truncate">
                      已归并别名：{activeProject.aliases.join(" / ")}
                    </span>
                  )}
                </div>
              </div>

              <div className="flex flex-wrap items-center gap-1.5">
                <button
                  type="button"
                  onClick={() => setReassignBucket(activeProject)}
                  className="inline-flex items-center gap-1 rounded-lg border border-slate-700 bg-slate-800 px-2.5 py-1.5 text-xs text-slate-200 hover:bg-slate-700"
                >
                  <Split className="h-3.5 w-3.5 text-cyan-400" />
                  拆分归队
                </button>
                <button
                  type="button"
                  disabled={summarizing}
                  onClick={() => void handleSummarizeActiveProject()}
                  className="inline-flex items-center gap-1 rounded-lg border border-slate-700 bg-slate-800 px-2.5 py-1.5 text-xs text-slate-200 hover:bg-slate-700 disabled:opacity-50"
                >
                  <Sparkles className="h-3.5 w-3.5 text-indigo-400" />
                  {summarizing ? "总结中..." : "AI 项目总结"}
                </button>
                <button
                  type="button"
                  onClick={() => setExportProject(activeProject)}
                  className="inline-flex items-center gap-1 rounded-lg border border-slate-700 bg-slate-800 px-2.5 py-1.5 text-xs text-slate-200 hover:bg-slate-700"
                >
                  <Download className="h-3.5 w-3.5 text-emerald-400" />
                  导出记忆
                </button>
              </div>
            </div>
          )}

          {/* Status View Tabs: Active / Archived / Trash */}
          <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-slate-800 bg-slate-900/60 px-3 py-2">
            <div className="inline-flex rounded-lg border border-slate-700 bg-slate-950 p-0.5 text-xs">
              <button
                type="button"
                onClick={() => handleSwitchStatusTab("active")}
                className={`inline-flex items-center gap-1.5 rounded-md px-3 py-1 font-medium transition ${
                  statusFilter === "active"
                    ? "bg-indigo-600 text-white"
                    : "text-slate-400 hover:text-slate-200"
                }`}
              >
                <Inbox className="h-3.5 w-3.5" />
                正常会话
                <span className="font-mono text-[10px] opacity-80">
                  {stats?.totalConversations ?? 0}
                </span>
              </button>
              <button
                type="button"
                onClick={() => handleSwitchStatusTab("archived")}
                className={`inline-flex items-center gap-1.5 rounded-md px-3 py-1 font-medium transition ${
                  statusFilter === "archived"
                    ? "bg-amber-600 text-white"
                    : "text-slate-400 hover:text-slate-200"
                }`}
              >
                <Archive className="h-3.5 w-3.5" />
                已归档
                <span className="font-mono text-[10px] opacity-80">
                  {stats?.archivedConversations ?? 0}
                </span>
              </button>
              <button
                type="button"
                onClick={() => handleSwitchStatusTab("deleted")}
                className={`inline-flex items-center gap-1.5 rounded-md px-3 py-1 font-medium transition ${
                  statusFilter === "deleted"
                    ? "bg-rose-600 text-white"
                    : "text-slate-400 hover:text-slate-200"
                }`}
              >
                <Trash2 className="h-3.5 w-3.5" />
                回收站
                <span className="font-mono text-[10px] opacity-80">
                  {stats?.deletedConversations ?? 0}
                </span>
              </button>
            </div>
            {statusFilter !== "active" && (
              <span className="text-[11px] text-slate-400">
                {statusFilter === "archived"
                  ? "已归档会话不在总览、检索、AI 分析与 MCP 中展示，可随时一键恢复。"
                  : "回收站为 Studio 内逻辑删除：全站隐藏且重扫不复活，绝不修改磁盘原始文件。"}
              </span>
            )}
          </div>

          {/* Search & Secondary Filters */}
          <div className="flex flex-wrap items-center gap-2 rounded-xl border border-slate-800 bg-slate-900/70 p-3">
            <div className="relative min-w-[200px] flex-1">
              <Search className="pointer-events-none absolute top-2.5 left-3 h-3.5 w-3.5 text-slate-500" />
              <input
                type="text"
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                placeholder={
                  activeProject
                    ? `在「${activeProject.displayName}」中全文检索标题、正文、摘要...`
                    : "全文检索全部会话标题、正文、摘要、报错关键词 (FTS5)..."
                }
                className="w-full rounded-lg border border-slate-700 bg-slate-950 py-1.5 pr-3 pl-8 text-xs text-slate-100 placeholder:text-slate-500 focus:border-indigo-500 focus:outline-none"
              />
            </div>

            <select
              value={tool}
              onChange={(e) => {
                setTool(e.target.value);
                setOffset(0);
              }}
              className="rounded-lg border border-slate-700 bg-slate-950 px-2.5 py-1.5 text-xs text-slate-200"
            >
              <option value="">全部工具</option>
              <option value="cursor">Cursor</option>
              <option value="codex">Codex</option>
              <option value="chatgpt">ChatGPT</option>
              <option value="markdown">Markdown</option>
            </select>

            <select
              value={hostname}
              onChange={(e) => {
                setHostname(e.target.value);
                setOffset(0);
              }}
              className="max-w-[150px] rounded-lg border border-slate-700 bg-slate-950 px-2.5 py-1.5 text-xs text-slate-200"
            >
              <option value="">全部机器</option>
              {(stats?.byHost ?? []).map((h) => (
                <option key={h.hostname} value={h.hostname}>
                  {h.hostname} ({h.count})
                </option>
              ))}
            </select>

            <div className="inline-flex rounded-lg border border-slate-700 bg-slate-950 p-0.5 text-[11px]">
              {(
                [
                  { id: "", label: "全部" },
                  { id: "yes", label: "已 AI 分析" },
                  { id: "no", label: "未分析" },
                ] as const
              ).map((opt) => (
                <button
                  key={opt.id || "all"}
                  type="button"
                  onClick={() => {
                    setAnalyzedFilter(opt.id);
                    if (opt.id === "yes" && sortBy === "created") {
                      setSortBy("analyzed");
                    } else if (opt.id !== "yes" && sortBy === "analyzed") {
                      setSortBy("created");
                    }
                    setOffset(0);
                  }}
                  className={`rounded-md px-2 py-1 transition ${
                    analyzedFilter === opt.id
                      ? "bg-indigo-600 font-medium text-white"
                      : "text-slate-400 hover:text-slate-200"
                  }`}
                >
                  {opt.label}
                </button>
              ))}
            </div>

            <select
              value={sortBy}
              onChange={(e) => {
                setSortBy(e.target.value as "created" | "analyzed");
                setOffset(0);
              }}
              className="rounded-lg border border-slate-700 bg-slate-950 px-2.5 py-1.5 text-xs text-slate-200"
              title="切换时间线排序方式"
            >
              <option value="created">按对话时间</option>
              <option value="analyzed">按最近 AI 分析</option>
            </select>

            <button
              type="button"
              disabled={scanning}
              onClick={() => void handleQuickScan()}
              className="inline-flex items-center gap-1.5 rounded-lg border border-slate-700 bg-slate-800 px-3 py-1.5 text-xs font-medium text-slate-200 hover:bg-slate-700 disabled:opacity-50"
            >
              <RefreshCw className={`h-3.5 w-3.5 ${scanning ? "animate-spin" : ""}`} />
              {scanning ? "扫描中..." : "增量刷新"}
            </button>
          </div>

          {/* Dynamic Tag Filter Strip (all real primary + sub tags with counts) */}
          {tagFacets.length > 0 && (
            <div className="flex flex-wrap items-center gap-1.5 rounded-xl border border-slate-800 bg-slate-900/50 px-3 py-2.5">
              <span className="mr-1 inline-flex items-center gap-1 text-[11px] font-medium text-slate-400">
                <Tag className="h-3 w-3 text-indigo-400" />
                标签：
              </span>
              <button
                type="button"
                onClick={() => {
                  setActiveTag("");
                  setOffset(0);
                }}
                className={`rounded-full border px-2.5 py-0.5 text-[11px] transition ${
                  activeTag === ""
                    ? "border-indigo-500 bg-indigo-600 font-medium text-white"
                    : "border-slate-700 bg-slate-950 text-slate-300 hover:border-slate-500"
                }`}
              >
                全部
              </button>
              {displayedTags.map((tf) => {
                const selected = activeTag === tf.tag;
                return (
                  <button
                    key={tf.tag}
                    type="button"
                    onClick={() => {
                      setActiveTag(selected ? "" : tf.tag);
                      setOffset(0);
                    }}
                    className={`inline-flex items-center gap-1 rounded-full border px-2.5 py-0.5 text-[11px] transition ${
                      selected
                        ? "border-indigo-400 bg-indigo-600 font-medium text-white"
                        : `${tagBadgeClass(tf.tag)} opacity-85 hover:opacity-100`
                    }`}
                  >
                    <span>{tf.tag}</span>
                    <span className="font-mono text-[10px] opacity-75">{tf.count}</span>
                  </button>
                );
              })}
              {tagFacets.length > 14 && (
                <button
                  type="button"
                  onClick={() => setShowAllTags((v) => !v)}
                  className="px-1.5 text-[11px] text-indigo-400 hover:text-indigo-300"
                >
                  {showAllTags ? "收起" : `展开全部 ${tagFacets.length} 个标签`}
                </button>
              )}
            </div>
          )}

          {/* In-Place Batch Settings & AI Analysis Bar */}
          <BatchActionBar
            currentStatus={statusFilter}
            visibleIds={visibleIds}
            selectedIds={selectedConvIds}
            selectedConversations={items
              .filter((i) => selectedConvIds.includes(i.id))
              .map((i) => ({ id: i.id, title: i.aiTitle || i.title }))}
            activeProject={activeProject}
            projects={projects}
            availableTags={tagFacets}
            batchStatus={batchStatus}
            onToggleSelectAll={toggleSelectAllVisible}
            onClearSelection={() => setSelectedConvIds([])}
            onBatchStatusChange={setBatchStatus}
            onViewAnalyzed={() => {
              setAnalyzedFilter("yes");
              setSortBy("analyzed");
              setOffset(0);
            }}
            onStatusMutated={(ids, prevStatus, nextStatus) => {
              announceStatusChange(ids, prevStatus, nextStatus);
              void refreshAll();
            }}
            onMutated={(msg) => {
              setError(null);
              setUndoAction(null);
              setMessage(msg);
              void refreshAll();
            }}
            onError={(err) => {
              setMessage(null);
              setUndoAction(null);
              setError(err);
            }}
          />

          {/* Chronological Timeline List */}
          <div className="space-y-5">
            {loading ? (
              <div className="rounded-xl border border-slate-800 bg-slate-900/50 py-16 text-center text-sm text-slate-400">
                正在加载会话时间线...
              </div>
            ) : groupedByDate.length === 0 ? (
              <div className="rounded-xl border border-slate-800 bg-slate-900/50 py-16 text-center text-sm text-slate-400">
                当前筛选条件下暂无会话记录。
              </div>
            ) : (
              groupedByDate.map((group) => (
                <div key={group.date} className="relative pl-6">
                  <div className="absolute top-2 bottom-2 left-2 w-px bg-slate-800" />
                  <div className="mb-2.5 flex items-center gap-2">
                    <span className="absolute left-0.5 h-3 w-3 rounded-full border-2 border-indigo-400 bg-slate-950" />
                    <span className="font-mono text-xs font-semibold text-indigo-300">
                      {group.date}
                    </span>
                    <span className="text-xs text-slate-500">{group.list.length} 条会话</span>
                  </div>

                  <div className="space-y-2">
                    {group.list.map((conv) => {
                      const tb = toolBadgeStyle(conv.sourceTool);
                      const checked = selectedConvIds.includes(conv.id);
                      const secondaryTags = conv.tags.filter((t) => t && t !== conv.primaryTag);

                      return (
                        <div
                          key={conv.id}
                          className={`group flex items-start gap-2.5 rounded-xl border p-3.5 transition ${
                            checked
                              ? "border-indigo-500/70 bg-indigo-950/25"
                              : "border-slate-800 bg-slate-900/70 hover:border-indigo-500/40 hover:bg-slate-900"
                          }`}
                        >
                          <input
                            type="checkbox"
                            checked={checked}
                            onChange={() => toggleSelectConv(conv.id)}
                            className="mt-1 h-3.5 w-3.5 shrink-0 cursor-pointer rounded border-slate-600 bg-slate-950 accent-indigo-500"
                            title="勾选以进行批量设置"
                          />

                          <div
                            role="button"
                            tabIndex={0}
                            onClick={() => setDrawerConvId(conv.id)}
                            onKeyDown={(e) => {
                              if (e.key === "Enter" || e.key === " ") {
                                e.preventDefault();
                                setDrawerConvId(conv.id);
                              }
                            }}
                            className="min-w-0 flex-1 cursor-pointer text-left"
                          >
                            <div className="flex flex-wrap items-center justify-between gap-2">
                              <div className="flex flex-wrap items-center gap-1.5">
                                <span className="inline-flex items-center gap-1 font-mono text-xs text-slate-400">
                                  <Clock className="h-3 w-3" />
                                  {formatTimeOnly(conv.createdAt)}
                                </span>
                                <span
                                  className={`rounded border px-1.5 py-0.5 text-[10px] font-medium ${tb.className}`}
                                >
                                  {tb.label}
                                </span>
                                {!activeProject && (
                                  <span
                                    onClick={(e) => {
                                      e.stopPropagation();
                                      handleSelectProject(conv.projectId);
                                    }}
                                    className="inline-flex items-center gap-1 rounded bg-slate-800 px-2 py-0.5 text-[11px] text-slate-200 hover:bg-indigo-600/30 hover:text-indigo-200"
                                    title="点击切换到此工程"
                                  >
                                    <FolderGit2 className="h-3 w-3 text-indigo-400" />
                                    {conv.projectName}
                                  </span>
                                )}
                                {conv.analyzedAt && (
                                  <span className="inline-flex items-center gap-0.5 rounded bg-indigo-500/15 px-1.5 py-0.5 text-[10px] text-indigo-300">
                                    <Sparkles className="h-2.5 w-2.5" />
                                    {conv.valueScore ? `AI ${conv.valueScore}/5` : "AI"}
                                  </span>
                                )}
                                {conv.outcome && (
                                  <span
                                    className={`rounded px-1.5 py-0.5 text-[10px] ${
                                      conv.outcome.includes("解决")
                                        ? "bg-emerald-500/15 text-emerald-300"
                                        : conv.outcome.includes("进行")
                                          ? "bg-amber-500/15 text-amber-300"
                                          : conv.outcome.includes("未")
                                            ? "bg-rose-500/15 text-rose-300"
                                            : "bg-slate-800 text-slate-300"
                                    }`}
                                  >
                                    {conv.outcome}
                                  </span>
                                )}
                              </div>

                              <div className="flex flex-wrap items-center gap-2 text-[11px] text-slate-400">
                                {conv.hostnames.slice(0, 2).map((h) => (
                                  <span key={h} className="inline-flex items-center gap-1 font-mono">
                                    <Cpu className="h-3 w-3 text-slate-500" />
                                    {h}
                                  </span>
                                ))}
                                {conv.duplicateCount > 1 && (
                                  <span className="inline-flex items-center gap-0.5 rounded bg-amber-500/10 px-1.5 py-0.5 text-amber-300">
                                    <Layers className="h-3 w-3" />
                                    ×{conv.duplicateCount}
                                  </span>
                                )}
                                <span>{conv.turnCount} 轮</span>
                                <span
                                  className="ml-1 inline-flex items-center gap-1 opacity-100 transition sm:opacity-0 sm:group-hover:opacity-100"
                                  onClick={(e) => e.stopPropagation()}
                                >
                                  {statusFilter === "active" && (
                                    <>
                                      <button
                                        type="button"
                                        onClick={() => void handleQuickRowStatus(conv, "archived")}
                                        className="rounded p-1 text-slate-400 hover:bg-amber-500/15 hover:text-amber-300"
                                        title="归档此会话（可随时恢复）"
                                      >
                                        <Archive className="h-3.5 w-3.5" />
                                      </button>
                                      <button
                                        type="button"
                                        onClick={() => void handleQuickRowStatus(conv, "deleted")}
                                        className="rounded p-1 text-slate-400 hover:bg-rose-500/15 hover:text-rose-300"
                                        title="移入回收站（不删磁盘原文件）"
                                      >
                                        <Trash2 className="h-3.5 w-3.5" />
                                      </button>
                                    </>
                                  )}
                                  {statusFilter !== "active" && (
                                    <>
                                      <button
                                        type="button"
                                        onClick={() => void handleQuickRowStatus(conv, "active")}
                                        className="inline-flex items-center gap-0.5 rounded border border-emerald-500/30 bg-emerald-500/10 px-1.5 py-0.5 text-[10px] font-medium text-emerald-300 hover:bg-emerald-500/20"
                                        title="恢复到正常会话列表"
                                      >
                                        <RotateCcw className="h-3 w-3" />
                                        恢复
                                      </button>
                                      {statusFilter === "archived" && (
                                        <button
                                          type="button"
                                          onClick={() => void handleQuickRowStatus(conv, "deleted")}
                                          className="rounded p-1 text-slate-400 hover:bg-rose-500/15 hover:text-rose-300"
                                          title="移入回收站"
                                        >
                                          <Trash2 className="h-3.5 w-3.5" />
                                        </button>
                                      )}
                                    </>
                                  )}
                                </span>
                              </div>
                            </div>

                            <div className="mt-1.5 flex items-baseline gap-2">
                              <span className="text-sm font-semibold text-white">
                                {conv.aiTitle || conv.title}
                              </span>
                            </div>
                            {conv.aiTitle && conv.aiTitle !== conv.title && (
                              <div className="mt-0.5 truncate text-[11px] text-slate-500">
                                原题：{conv.title}
                              </div>
                            )}

                            {conv.summary && (
                              <p className="mt-1 line-clamp-2 text-xs text-slate-400">
                                {conv.summary}
                              </p>
                            )}

                            {conv.snippet && (
                              <p className="mt-1 rounded bg-slate-950/80 px-2.5 py-1 font-mono text-[11px] text-indigo-200/80">
                                {conv.snippet}
                              </p>
                            )}

                            {/* Full Tags Row: Primary Tag + All Secondary Tags */}
                            {(conv.primaryTag || secondaryTags.length > 0) && (
                              <div className="mt-2 flex flex-wrap items-center gap-1.5">
                                {conv.primaryTag && (
                                  <span
                                    onClick={(e) => {
                                      e.stopPropagation();
                                      setActiveTag(
                                        activeTag === conv.primaryTag ? "" : conv.primaryTag || ""
                                      );
                                      setOffset(0);
                                    }}
                                    className={`rounded-md border px-2 py-0.5 text-[11px] font-medium transition hover:brightness-125 ${tagBadgeClass(conv.primaryTag)}`}
                                    title="主标签（点击按此标签筛选）"
                                  >
                                    {conv.primaryTag}
                                  </span>
                                )}
                                {secondaryTags.map((t) => (
                                  <span
                                    key={t}
                                    onClick={(e) => {
                                      e.stopPropagation();
                                      setActiveTag(activeTag === t ? "" : t);
                                      setOffset(0);
                                    }}
                                    className="rounded-md border border-slate-700/80 bg-slate-950/80 px-2 py-0.5 text-[11px] text-slate-300 transition hover:border-indigo-500/60 hover:text-indigo-200"
                                    title="点击按此标签筛选"
                                  >
                                    #{t}
                                  </span>
                                ))}
                              </div>
                            )}
                          </div>
                        </div>
                      );
                    })}
                  </div>
                </div>
              ))
            )}
          </div>

          {/* Pagination */}
          {total > PAGE_SIZE && (
            <div className="flex items-center justify-between border-t border-slate-800 pt-4 text-xs text-slate-400">
              <span>
                显示 {offset + 1} - {Math.min(offset + PAGE_SIZE, total)} / 共 {total} 条
              </span>
              <div className="flex gap-2">
                <button
                  type="button"
                  disabled={offset === 0}
                  onClick={() => setOffset(Math.max(0, offset - PAGE_SIZE))}
                  className="rounded-lg border border-slate-700 px-3 py-1.5 hover:bg-slate-800 disabled:opacity-40"
                >
                  上一页
                </button>
                <button
                  type="button"
                  disabled={offset + PAGE_SIZE >= total}
                  onClick={() => setOffset(offset + PAGE_SIZE)}
                  className="rounded-lg border border-slate-700 px-3 py-1.5 hover:bg-slate-800 disabled:opacity-40"
                >
                  下一页
                </button>
              </div>
            </div>
          )}
        </div>
      </div>

      <ConversationDrawer
        conversationId={drawerConvId}
        onClose={() => setDrawerConvId(null)}
        onUpdated={() => {
          void refreshAll();
        }}
        onStatusChanged={(id, prevStatus, nextStatus, title) => {
          announceStatusChange([id], prevStatus, nextStatus, title);
        }}
      />

      <ExportMemoryModal project={exportProject} onClose={() => setExportProject(null)} />
      <BucketReassignModal
        sourceProject={reassignBucket}
        allProjects={projects}
        onClose={() => setReassignBucket(null)}
        onApplied={(moved) => {
          setMessage(`已将 ${moved} 条会话归队至目标工程。`);
          void refreshAll();
        }}
      />
    </div>
  );
}

function KpiCard({
  label,
  value,
  sub,
}: {
  label: string;
  value: string | number;
  sub: string;
}) {
  return (
    <div className="rounded-xl border border-slate-800 bg-slate-900/70 px-4 py-3">
      <div className="text-xs text-slate-400">{label}</div>
      <div className="mt-1 truncate text-xl font-semibold text-white">{value}</div>
      <div className="mt-0.5 truncate text-[11px] text-slate-500">{sub}</div>
    </div>
  );
}
