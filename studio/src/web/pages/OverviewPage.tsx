import {
  Archive,
  BookOpen,
  Calendar,
  ChevronDown,
  ChevronRight,
  ChevronsDownUp,
  ChevronsUpDown,
  ExternalLink,
  FolderGit2,
  FolderOutput,
  RotateCcw,
  Search,
  Sparkles,
  Star,
  Trash2,
} from "lucide-react";
import { useCallback, useEffect, useMemo, useState } from "react";
import type {
  BatchAnalysisStatus,
  ConversationStatus,
  OverviewConversationRow,
  OverviewProjectDigest,
  OverviewResponse,
} from "../../shared/types";
import { api } from "../api";
import { BatchProgressCard } from "../components/BatchProgressCard";
import { ConversationDrawer } from "../components/ConversationDrawer";
import { PersonalContextPanel } from "../components/PersonalContextPanel";
import { SafeMarkdown } from "../components/SafeMarkdown";
import { WikiExportModal } from "../components/WikiExportModal";
import { tagBadgeClass, toolBadgeStyle } from "../utils/format";

interface OverviewPageProps {
  onOpenProjectTimeline: (projectId: number) => void;
  onOpenKnowledge: () => void;
}

type GroupMode = "project" | "month";
type FilterMode = "all" | "high_value" | "pending_title";

export function OverviewPage({
  onOpenProjectTimeline,
  onOpenKnowledge,
}: OverviewPageProps) {
  const [data, setData] = useState<OverviewResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [groupMode, setGroupMode] = useState<GroupMode>("project");
  const [filterMode, setFilterMode] = useState<FilterMode>("all");
  const [search, setSearch] = useState("");
  const [minConvsForSummary, setMinConvsForSummary] = useState(2);

  const [expandedProjects, setExpandedProjects] = useState<Record<number, boolean>>({});
  const [expandedSummaries, setExpandedSummaries] = useState<Record<number, boolean>>({});
  const [expandedMonths, setExpandedMonths] = useState<Record<string, boolean>>({});
  const [summarizingProjectId, setSummarizingProjectId] = useState<number | null>(null);

  const [activeConvId, setActiveConvId] = useState<string | null>(null);
  const [wikiModalOpen, setWikiModalOpen] = useState(false);

  const [batch, setBatch] = useState<BatchAnalysisStatus | null>(null);
  const [cancelling, setCancelling] = useState(false);
  const [busyAction, setBusyAction] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [undoAction, setUndoAction] = useState<{
    id: string;
    prevStatus: ConversationStatus;
  } | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const [ov, st] = await Promise.all([api.getOverview(), api.getBatchStatus()]);
      setData(ov);
      setBatch(st);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  // Poll batch status while running
  useEffect(() => {
    if (!batch?.running) return;
    const timer = setInterval(() => {
      void api.getBatchStatus().then((st) => {
        setBatch(st);
        if (!st.running) {
          void api.getOverview().then(setData);
        }
      });
    }, 1500);
    return () => clearInterval(timer);
  }, [batch?.running]);

  const handleQuickStatus = async (
    id: string,
    nextStatus: ConversationStatus,
    displayTitle: string
  ) => {
    try {
      await api.updateConversationStatus(id, nextStatus);
      const label = nextStatus === "archived" ? "已归档" : "已移入回收站";
      setNotice(
        `会话「${displayTitle.slice(0, 36)}」${label}，已从当前视图隐藏（可在「项目与时间线」恢复）。`
      );
      setUndoAction({ id, prevStatus: "active" });
      const ov = await api.getOverview();
      setData(ov);
    } catch (err) {
      setUndoAction(null);
      setNotice(err instanceof Error ? err.message : String(err));
    }
  };

  const handleUndoStatus = async () => {
    if (!undoAction) return;
    const { id, prevStatus } = undoAction;
    setUndoAction(null);
    try {
      await api.updateConversationStatus(id, prevStatus);
      setNotice("已撤销操作，会话已恢复显示。");
      const ov = await api.getOverview();
      setData(ov);
    } catch (err) {
      setNotice(err instanceof Error ? err.message : String(err));
    }
  };

  const handleRunPendingTitles = async () => {
    setBusyAction(true);
    setNotice(null);
    setUndoAction(null);
    try {
      const preview = await api.previewBatchAnalysis({ mode: "tag", onlyUnanalyzed: true });
      if (preview.pendingCount === 0) {
        const reasons: string[] = [];
        if (preview.skippedShortCount > 0) {
          reasons.push(`${preview.skippedShortCount} 条短对话低于最小字数阈值（< ${preview.minCharsForAi} 字）已跳过`);
        }
        if (preview.skippedPrivacyCount > 0) {
          reasons.push(`${preview.skippedPrivacyCount} 条属于隐私跳过工程`);
        }
        setNotice(
          reasons.length > 0
            ? `暂无符合条件的待补齐会话（${reasons.join("，")}；可在「设置」调低最小字数阈值，或在列表中直接归档/删除短会话）。`
            : "全部符合条件的会话均已生成精炼标题与摘要，无需重复处理。"
        );
        return;
      }
      const st = await api.startBatchAnalysis({
        mode: "tag",
        limit: "all",
        onlyUnanalyzed: true,
        autoClassify: true,
      });
      setBatch(st);
      setNotice(
        `已启动全量补齐：共 ${preview.pendingCount} 条待生成标题（模型 ${preview.model}，同时自动聚类相关工程）。`
      );
    } catch (err) {
      setNotice(err instanceof Error ? err.message : String(err));
    } finally {
      setBusyAction(false);
    }
  };

  const handleRunBatchProjectSummaries = async () => {
    setBusyAction(true);
    setNotice(null);
    try {
      const preview = await api.previewBatchAnalysis({
        mode: "project_summary",
        onlyUnanalyzed: true,
        minConversations: minConvsForSummary,
      });
      if (preview.pendingCount === 0) {
        setNotice(`所有会话数 ≥ ${minConvsForSummary} 的工程均已生成项目演进总结。`);
        return;
      }
      const st = await api.startBatchAnalysis({
        mode: "project_summary",
        limit: "all",
        onlyUnanalyzed: true,
        minConversations: minConvsForSummary,
      });
      setBatch(st);
      setNotice(
        `已启动批量工程总结：共 ${preview.pendingCount} 个工程（会话数 ≥ ${minConvsForSummary}，按会话数从多到少依次汇总，模型 ${preview.model}）。`
      );
    } catch (err) {
      setNotice(err instanceof Error ? err.message : String(err));
    } finally {
      setBusyAction(false);
    }
  };

  const handleSummarizeSingleProject = async (projectId: number, displayName: string) => {
    setSummarizingProjectId(projectId);
    setNotice(null);
    try {
      await api.summarizeProject(projectId);
      setExpandedSummaries((prev) => ({ ...prev, [projectId]: true }));
      setNotice(`已为「${displayName}」生成/更新项目演进总结。`);
      const ov = await api.getOverview();
      setData(ov);
    } catch (err) {
      setNotice(err instanceof Error ? err.message : String(err));
    } finally {
      setSummarizingProjectId(null);
    }
  };

  const handleCancelBatch = async () => {
    setCancelling(true);
    try {
      const st = await api.cancelBatchAnalysis();
      setBatch(st);
    } finally {
      setCancelling(false);
    }
  };

  const q = search.trim().toLowerCase();

  const matchesConv = useCallback(
    (c: OverviewConversationRow): boolean => {
      if (filterMode === "high_value" && (!c.valueScore || c.valueScore < 4)) return false;
      if (filterMode === "pending_title" && c.hasAiTitle) return false;
      if (!q) return true;
      return (
        c.displayTitle.toLowerCase().includes(q) ||
        c.originalTitle.toLowerCase().includes(q) ||
        c.projectName.toLowerCase().includes(q) ||
        (c.summary?.toLowerCase().includes(q) ?? false) ||
        (c.primaryTag?.toLowerCase().includes(q) ?? false)
      );
    },
    [filterMode, q]
  );

  const filteredProjects = useMemo(() => {
    if (!data) return [];
    const list: Array<OverviewProjectDigest & { visibleConversations: OverviewConversationRow[] }> = [];
    for (const p of data.projects) {
      const projMatched =
        q.length > 0 &&
        (p.displayName.toLowerCase().includes(q) ||
          (p.description?.toLowerCase().includes(q) ?? false));
      const visible = projMatched
        ? p.conversations.filter((c) => {
            if (filterMode === "high_value" && (!c.valueScore || c.valueScore < 4)) return false;
            if (filterMode === "pending_title" && c.hasAiTitle) return false;
            return true;
          })
        : p.conversations.filter(matchesConv);
      if (visible.length > 0) {
        list.push({ ...p, visibleConversations: visible });
      }
    }
    return list;
  }, [data, filterMode, matchesConv, q]);

  const filteredMonths = useMemo(() => {
    if (!data) return [];
    return data.months
      .map((m) => ({
        ...m,
        visibleConversations: m.conversations.filter(matchesConv),
      }))
      .filter((m) => m.visibleConversations.length > 0);
  }, [data, matchesConv]);

  const allVisibleExpanded = useMemo(() => {
    if (groupMode === "project") {
      return (
        filteredProjects.length > 0 &&
        filteredProjects.every((p) => Boolean(expandedProjects[p.id]))
      );
    }
    return (
      filteredMonths.length > 0 &&
      filteredMonths.every((m) => Boolean(expandedMonths[m.month]))
    );
  }, [groupMode, filteredProjects, expandedProjects, filteredMonths, expandedMonths]);

  const handleToggleExpandAll = () => {
    if (groupMode === "project") {
      if (allVisibleExpanded) {
        setExpandedProjects({});
      } else {
        const next: Record<number, boolean> = {};
        for (const p of filteredProjects) next[p.id] = true;
        setExpandedProjects(next);
      }
    } else {
      if (allVisibleExpanded) {
        setExpandedMonths({});
      } else {
        const next: Record<string, boolean> = {};
        for (const m of filteredMonths) next[m.month] = true;
        setExpandedMonths(next);
      }
    }
  };

  if (loading && !data) {
    return (
      <div className="rounded-xl border border-slate-800 bg-slate-900/50 py-20 text-center text-sm text-slate-400">
        正在加载成果总览与会话标题目录...
      </div>
    );
  }

  const totals = data?.totals;

  return (
    <div className="space-y-4">
      {/* KPI Summary Strip */}
      {totals && (
        <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
          <div className="rounded-xl border border-slate-800 bg-slate-900/70 p-3.5">
            <div className="text-[11px] text-slate-400">已生成精炼标题会话</div>
            <div className="mt-1 flex items-baseline gap-1.5">
              <span className="text-xl font-bold text-white">{totals.aiTitledConversations}</span>
              <span className="text-xs text-slate-500">/ {totals.totalConversations}</span>
            </div>
            <div className="mt-1 text-[11px] text-slate-400">
              {totals.pendingTitleConversations > 0 ? (
                <span>
                  可 AI 补齐 {totals.pendingTitleConversations} 条
                  {totals.skippedShortTitleConversations > 0
                    ? ` · 另有 ${totals.skippedShortTitleConversations} 条 <${totals.minCharsForAi}字跳过`
                    : ""}
                </span>
              ) : totals.skippedShortTitleConversations > 0 ||
                totals.skippedPrivacyTitleConversations > 0 ? (
                <span>
                  可补齐已清零
                  {totals.skippedShortTitleConversations > 0
                    ? ` · ${totals.skippedShortTitleConversations} 条 <${totals.minCharsForAi}字已跳过`
                    : ""}
                  {totals.skippedPrivacyTitleConversations > 0
                    ? ` · ${totals.skippedPrivacyTitleConversations} 条隐私跳过`
                    : ""}
                </span>
              ) : (
                "全部会话均已提炼清晰标题"
              )}
            </div>
          </div>

          <div className="rounded-xl border border-slate-800 bg-slate-900/70 p-3.5">
            <div className="text-[11px] text-slate-400">多会话工程演进总结</div>
            <div className="mt-1 flex items-baseline gap-1.5">
              <span className="text-xl font-bold text-indigo-300">{totals.projectsWithSummary}</span>
              <span className="text-xs text-slate-500">/ {totals.multiSessionProjects} 个多会话工程</span>
            </div>
            <div className="mt-1 text-[11px] text-slate-400">
              共 {totals.totalProjects} 个活跃工程目录
            </div>
          </div>

          <button
            type="button"
            onClick={onOpenKnowledge}
            className="rounded-xl border border-slate-800 bg-slate-900/70 p-3.5 text-left transition hover:border-indigo-500/40"
          >
            <div className="flex items-center justify-between text-[11px] text-slate-400">
              <span>沉淀知识卡片（查看全部）</span>
              <BookOpen className="h-3.5 w-3.5 text-indigo-400" />
            </div>
            <div className="mt-1 flex items-baseline gap-1.5">
              <span className="text-xl font-bold text-emerald-300">{totals.totalKnowledgeCards}</span>
              <span className="text-xs text-slate-500">
                已内化 {totals.approvedKnowledgeCards} · 草稿 {totals.draftKnowledgeCards}
              </span>
            </div>
            <div className="mt-1 text-[11px] text-slate-400">
              审核内化后可被 MCP 自动召回
            </div>
          </button>

          <button
            type="button"
            onClick={() => setWikiModalOpen(true)}
            className="rounded-xl border border-emerald-500/30 bg-emerald-950/20 p-3.5 text-left transition hover:border-emerald-400/60"
          >
            <div className="flex items-center justify-between text-[11px] text-emerald-300">
              <span>本地 Markdown 知识库</span>
              <FolderOutput className="h-3.5 w-3.5" />
            </div>
            <div className="mt-1 text-sm font-semibold text-white">一键导出整套文档 →</div>
            <div className="mt-1 truncate font-mono text-[10px] text-emerald-300/75">
              {data?.lastWikiExportDir || "尚未导出（支持 Obsidian 目录）"}
            </div>
          </button>
        </div>
      )}

      {/* Personal Long-Term Context Profile & Quick Capture */}
      <PersonalContextPanel
        projects={(data?.projects ?? []).map((p) => ({ id: p.id, displayName: p.displayName }))}
        onCaptured={() => void load()}
      />

      {/* Primary Action Toolbar */}
      <div className="flex flex-wrap items-center justify-between gap-2.5 rounded-xl border border-slate-800 bg-slate-900/70 px-4 py-3">
        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            disabled={busyAction || batch?.running || (totals?.pendingTitleConversations ?? 0) === 0}
            onClick={() => void handleRunPendingTitles()}
            className="inline-flex items-center gap-1.5 rounded-lg bg-indigo-600 px-3 py-1.5 text-xs font-medium text-white hover:bg-indigo-500 disabled:opacity-40"
          >
            <Sparkles className="h-3.5 w-3.5" />
            补齐剩余标题 ({totals?.pendingTitleConversations ?? 0})
          </button>

          <div className="inline-flex items-center overflow-hidden rounded-lg border border-indigo-500/40 bg-indigo-500/10">
            <select
              value={minConvsForSummary}
              onChange={(e) => setMinConvsForSummary(Number(e.target.value))}
              className="bg-transparent px-2 py-1.5 text-xs text-indigo-200 focus:outline-none"
              title="按会话数量门槛批量汇总工程"
            >
              <option value={2} className="bg-slate-900">≥ 2 条会话</option>
              <option value={3} className="bg-slate-900">≥ 3 条会话</option>
              <option value={5} className="bg-slate-900">≥ 5 条会话</option>
              <option value={1} className="bg-slate-900">全部工程</option>
            </select>
            <button
              type="button"
              disabled={busyAction || batch?.running}
              onClick={() => void handleRunBatchProjectSummaries()}
              className="inline-flex items-center gap-1 border-l border-indigo-500/30 px-3 py-1.5 text-xs font-medium text-indigo-200 hover:bg-indigo-500/20 disabled:opacity-40"
            >
              <FolderGit2 className="h-3.5 w-3.5" />
              批量生成工程总结
            </button>
          </div>

          <button
            type="button"
            onClick={() => setWikiModalOpen(true)}
            className="inline-flex items-center gap-1.5 rounded-lg bg-emerald-600 px-3 py-1.5 text-xs font-medium text-white hover:bg-emerald-500"
          >
            <FolderOutput className="h-3.5 w-3.5" />
            一键导出 Markdown 目录
          </button>
        </div>

        <div className="text-[11px] text-slate-400">
          点击任意一行标题可直接展开完整对话与溯源
        </div>
      </div>

      {notice && (
        <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-indigo-500/40 bg-indigo-500/10 px-4 py-2.5 text-xs text-indigo-200">
          <span>{notice}</span>
          {undoAction && (
            <button
              type="button"
              onClick={() => void handleUndoStatus()}
              className="inline-flex items-center gap-1 rounded-md border border-indigo-400/40 bg-indigo-500/20 px-2.5 py-0.5 text-[11px] font-medium text-indigo-100 hover:bg-indigo-500/30"
            >
              <RotateCcw className="h-3 w-3" />
              撤销
            </button>
          )}
        </div>
      )}

      {batch && batch.total > 0 && (
        <BatchProgressCard
          status={batch}
          cancelling={cancelling}
          onCancel={() => void handleCancelBatch()}
        />
      )}

      {/* Search & View Switcher */}
      <div className="flex flex-wrap items-center justify-between gap-2.5 rounded-xl border border-slate-800 bg-slate-900/60 p-3">
        <div className="flex flex-wrap items-center gap-2">
          <div className="inline-flex rounded-lg border border-slate-700 bg-slate-950 p-0.5 text-xs">
            <button
              type="button"
              onClick={() => setGroupMode("project")}
              className={`inline-flex items-center gap-1.5 rounded-md px-3 py-1 font-medium ${
                groupMode === "project"
                  ? "bg-indigo-600 text-white"
                  : "text-slate-400 hover:text-slate-200"
              }`}
            >
              <FolderGit2 className="h-3.5 w-3.5" />
              按工程目录 ({filteredProjects.length})
            </button>
            <button
              type="button"
              onClick={() => setGroupMode("month")}
              className={`inline-flex items-center gap-1.5 rounded-md px-3 py-1 font-medium ${
                groupMode === "month"
                  ? "bg-indigo-600 text-white"
                  : "text-slate-400 hover:text-slate-200"
              }`}
            >
              <Calendar className="h-3.5 w-3.5" />
              按月份清单 ({filteredMonths.length})
            </button>
          </div>

          <div className="inline-flex rounded-lg border border-slate-700 bg-slate-950 p-0.5 text-xs">
            {(
              [
                ["all", "全部会话"],
                ["high_value", "高价值 ★4~5"],
                ["pending_title", "待补齐标题"],
              ] as const
            ).map(([key, label]) => (
              <button
                key={key}
                type="button"
                onClick={() => setFilterMode(key)}
                className={`rounded-md px-2.5 py-1 ${
                  filterMode === key
                    ? "bg-slate-800 font-medium text-white"
                    : "text-slate-400 hover:text-slate-200"
                }`}
              >
                {label}
              </button>
            ))}
          </div>

          <button
            type="button"
            disabled={
              groupMode === "project"
                ? filteredProjects.length === 0
                : filteredMonths.length === 0
            }
            onClick={handleToggleExpandAll}
            className="inline-flex items-center gap-1 rounded-lg border border-slate-700 bg-slate-950 px-2.5 py-1.5 text-xs font-medium text-slate-200 hover:bg-slate-800 hover:text-white disabled:opacity-40"
          >
            {allVisibleExpanded ? (
              <>
                <ChevronsDownUp className="h-3.5 w-3.5 text-slate-400" />
                全部收起
              </>
            ) : (
              <>
                <ChevronsUpDown className="h-3.5 w-3.5 text-indigo-400" />
                一键展开全部
              </>
            )}
          </button>
        </div>

        <div className="relative min-w-[240px] flex-1 sm:max-w-sm">
          <Search className="pointer-events-none absolute top-2 left-3 h-3.5 w-3.5 text-slate-500" />
          <input
            type="text"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="实时过滤工程名、精炼标题、摘要、标签..."
            className="w-full rounded-lg border border-slate-700 bg-slate-950 py-1.5 pr-3 pl-8 text-xs text-slate-100 placeholder-slate-500 focus:border-indigo-500 focus:outline-none"
          />
        </div>
      </div>

      {/* View A: Project Title Directory */}
      {groupMode === "project" ? (
        filteredProjects.length === 0 ? (
          <div className="rounded-xl border border-slate-800 bg-slate-900/50 py-14 text-center text-sm text-slate-400">
            没有匹配的工程或会话标题。
          </div>
        ) : (
          <div className="space-y-3">
            {filteredProjects.map((proj) => {
              const expanded = Boolean(expandedProjects[proj.id]);
              const showSummary = Boolean(expandedSummaries[proj.id]);
              return (
                <section
                  key={proj.id}
                  className="overflow-hidden rounded-xl border border-slate-800 bg-slate-900/70"
                >
                  {/* Project Header */}
                  <div
                    className={`flex flex-wrap items-center justify-between gap-2 bg-slate-900 px-4 py-3 ${
                      expanded || (showSummary && proj.summaryContent)
                        ? "border-b border-slate-800/80"
                        : ""
                    }`}
                  >
                    <div className="flex min-w-0 flex-1 items-start gap-2">
                      <button
                        type="button"
                        onClick={() =>
                          setExpandedProjects((prev) => ({ ...prev, [proj.id]: !prev[proj.id] }))
                        }
                        className="mt-0.5 rounded p-0.5 text-slate-400 hover:bg-slate-800 hover:text-white"
                        aria-label={expanded ? "收起项目" : "展开项目"}
                      >
                        {expanded ? (
                          <ChevronDown className="h-4 w-4" />
                        ) : (
                          <ChevronRight className="h-4 w-4" />
                        )}
                      </button>
                      <div className="min-w-0 flex-1">
                        <div className="flex flex-wrap items-center gap-2">
                          <button
                            type="button"
                            onClick={() =>
                              setExpandedProjects((prev) => ({
                                ...prev,
                                [proj.id]: !prev[proj.id],
                              }))
                            }
                            className="text-left text-sm font-semibold text-white hover:text-indigo-300"
                          >
                            {proj.displayName}
                          </button>
                          <span className="rounded bg-slate-800 px-1.5 py-0.5 font-mono text-[11px] text-slate-300">
                            {proj.visibleConversations.length}
                            {proj.visibleConversations.length !== proj.conversationCount
                              ? ` / ${proj.conversationCount}`
                              : ""}{" "}
                            条
                          </span>
                          {proj.sourceTools.map((t) => {
                            const tb = toolBadgeStyle(t);
                            return (
                              <span
                                key={t}
                                className={`rounded border px-1.5 py-0.5 text-[10px] ${tb.className}`}
                              >
                                {tb.label}
                              </span>
                            );
                          })}
                          {proj.summaryCardId && (
                            <button
                              type="button"
                              onClick={() =>
                                setExpandedSummaries((prev) => ({
                                  ...prev,
                                  [proj.id]: !prev[proj.id],
                                }))
                              }
                              className="rounded border border-emerald-500/40 bg-emerald-500/10 px-2 py-0.5 text-[11px] font-medium text-emerald-300 hover:bg-emerald-500/20"
                            >
                              {showSummary ? "收起项目总结 ▲" : "查看项目演进总结 ▼"}
                            </button>
                          )}
                        </div>
                        {proj.description && (
                          <p className="mt-0.5 text-xs text-slate-400">{proj.description}</p>
                        )}
                      </div>
                    </div>

                    <div className="flex items-center gap-1.5">
                      <button
                        type="button"
                        disabled={summarizingProjectId === proj.id}
                        onClick={() => void handleSummarizeSingleProject(proj.id, proj.displayName)}
                        className="inline-flex items-center gap-1 rounded-md border border-indigo-500/40 bg-indigo-500/10 px-2.5 py-1 text-[11px] font-medium text-indigo-200 hover:bg-indigo-500/20 disabled:opacity-50"
                      >
                        <Sparkles className="h-3 w-3" />
                        {summarizingProjectId === proj.id
                          ? "总结中..."
                          : proj.summaryCardId
                            ? "刷新总结"
                            : "AI 总结该项目"}
                      </button>
                      <button
                        type="button"
                        onClick={() => onOpenProjectTimeline(proj.id)}
                        className="inline-flex items-center gap-1 rounded-md border border-slate-700 px-2.5 py-1 text-[11px] text-slate-300 hover:bg-slate-800 hover:text-white"
                      >
                        <ExternalLink className="h-3 w-3" />
                        管理时间线
                      </button>
                    </div>
                  </div>

                  {/* Collapsible Project Summary */}
                  {showSummary && proj.summaryContent && (
                    <div className="border-b border-slate-800 bg-slate-950/70 px-5 py-3.5">
                      <div className="mb-2 flex items-center justify-between text-[11px] text-emerald-300">
                        <span className="font-medium">{proj.summaryTitle}</span>
                        <span className="text-slate-500">
                          {proj.summaryStatus === "approved" ? "已内化" : "草稿"}
                        </span>
                      </div>
                      <SafeMarkdown content={proj.summaryContent} />
                    </div>
                  )}

                  {/* Compact Scannable Title List */}
                  {expanded && (
                    <div className="divide-y divide-slate-800/60">
                      {proj.visibleConversations.map((c) => (
                        <CompactSessionRow
                          key={c.id}
                          item={c}
                          showProject={false}
                          onSelect={setActiveConvId}
                          onSetStatus={(nextStatus) =>
                            void handleQuickStatus(c.id, nextStatus, c.displayTitle)
                          }
                        />
                      ))}
                    </div>
                  )}
                </section>
              );
            })}
          </div>
        )
      ) : /* View B: Month Title Directory */
      filteredMonths.length === 0 ? (
        <div className="rounded-xl border border-slate-800 bg-slate-900/50 py-14 text-center text-sm text-slate-400">
          没有匹配的月度会话标题。
        </div>
      ) : (
        <div className="space-y-3">
          {filteredMonths.map((m) => {
            const expanded = Boolean(expandedMonths[m.month]);
            return (
              <section
                key={m.month}
                className="overflow-hidden rounded-xl border border-slate-800 bg-slate-900/70"
              >
                <button
                  type="button"
                  onClick={() =>
                    setExpandedMonths((prev) => ({ ...prev, [m.month]: !prev[m.month] }))
                  }
                  className={`flex w-full items-center justify-between bg-slate-900 px-4 py-3 text-left hover:bg-slate-800/50 ${
                    expanded ? "border-b border-slate-800/80" : ""
                  }`}
                >
                  <div className="flex items-center gap-2">
                    {expanded ? (
                      <ChevronDown className="h-4 w-4 text-slate-400" />
                    ) : (
                      <ChevronRight className="h-4 w-4 text-slate-400" />
                    )}
                    <span className="font-mono text-sm font-semibold text-white">{m.month}</span>
                    <span className="rounded bg-slate-800 px-2 py-0.5 text-[11px] text-slate-300">
                      {m.visibleConversations.length} 条会话 · {m.projectCount} 个工程
                    </span>
                  </div>
                </button>
                {expanded && (
                  <div className="divide-y divide-slate-800/60">
                    {m.visibleConversations.map((c) => (
                      <CompactSessionRow
                        key={c.id}
                        item={c}
                        showProject={true}
                        onSelect={setActiveConvId}
                        onSetStatus={(nextStatus) =>
                          void handleQuickStatus(c.id, nextStatus, c.displayTitle)
                        }
                      />
                    ))}
                  </div>
                )}
              </section>
            );
          })}
        </div>
      )}

      <ConversationDrawer
        conversationId={activeConvId}
        onClose={() => setActiveConvId(null)}
        onUpdated={() => void load()}
        onStatusChanged={(id, prevStatus, nextStatus, title) => {
          const label =
            nextStatus === "archived"
              ? "已归档"
              : nextStatus === "deleted"
                ? "已移入回收站"
                : "已恢复";
          setNotice(`会话「${title.slice(0, 36)}」${label}。`);
          setUndoAction({ id, prevStatus });
        }}
      />

      <WikiExportModal
        open={wikiModalOpen}
        defaultDir={data?.lastWikiExportDir ?? null}
        onClose={() => setWikiModalOpen(false)}
        onExported={(res) => {
          setData((prev) => (prev ? { ...prev, lastWikiExportDir: res.targetDir } : prev));
          setNotice(
            `Markdown 知识库已导出到 ${res.targetDir}（${res.projectFiles} 份工程文档 + ${res.monthFiles} 份月度清单）。`
          );
        }}
      />
    </div>
  );
}

function CompactSessionRow({
  item,
  showProject,
  onSelect,
  onSetStatus,
}: {
  item: OverviewConversationRow;
  showProject: boolean;
  onSelect: (id: string) => void;
  onSetStatus: (status: ConversationStatus) => void;
}) {
  const dateLabel = formatShortDate(item.createdAt);
  const tb = toolBadgeStyle(item.sourceTool);
  return (
    <div
      role="button"
      tabIndex={0}
      onClick={() => onSelect(item.id)}
      onKeyDown={(e) => {
        if (e.key === "Enter" || e.key === " ") {
          e.preventDefault();
          onSelect(item.id);
        }
      }}
      className="group flex w-full cursor-pointer items-start gap-2.5 px-4 py-2 text-left transition hover:bg-slate-800/60"
    >
      <span className="mt-0.5 w-16 shrink-0 font-mono text-[11px] text-slate-500">
        {dateLabel}
      </span>

      <span
        className={`mt-0.5 shrink-0 rounded border px-1.5 py-0.2 text-[10px] ${tb.className}`}
      >
        {tb.label}
      </span>

      {showProject && (
        <span className="mt-0.5 max-w-[140px] shrink-0 truncate rounded bg-slate-800 px-1.5 py-0.2 text-[10px] text-slate-300">
          {item.projectName}
        </span>
      )}

      {item.primaryTag && (
        <span
          className={`mt-0.5 shrink-0 rounded border px-1.5 py-0.2 text-[10px] ${tagBadgeClass(
            item.primaryTag
          )}`}
        >
          {item.primaryTag}
        </span>
      )}

      <div className="min-w-0 flex-1">
        <div className="flex items-center gap-1.5">
          <span
            className={`truncate text-xs font-medium ${
              item.hasAiTitle ? "text-slate-100" : "text-slate-400"
            }`}
          >
            {item.displayTitle}
          </span>
          {!item.hasAiTitle && (
            <span className="shrink-0 rounded bg-amber-500/15 px-1 text-[10px] text-amber-300">
              原题
            </span>
          )}
          {item.valueScore && item.valueScore >= 4 && (
            <span className="inline-flex shrink-0 items-center gap-0.5 text-[10px] text-amber-300">
              <Star className="h-2.5 w-2.5 fill-amber-300" />
              {item.valueScore}
            </span>
          )}
        </div>
        {item.summary && (
          <p className="mt-0.5 truncate text-[11px] text-slate-400">{item.summary}</p>
        )}
      </div>

      <div
        className="flex shrink-0 items-center gap-1 opacity-100 transition sm:opacity-0 sm:group-hover:opacity-100"
        onClick={(e) => e.stopPropagation()}
      >
        <button
          type="button"
          onClick={() => onSetStatus("archived")}
          className="rounded p-1 text-slate-500 hover:bg-amber-500/15 hover:text-amber-300"
          title="归档（主页隐藏，可随时恢复）"
        >
          <Archive className="h-3.5 w-3.5" />
        </button>
        <button
          type="button"
          onClick={() => onSetStatus("deleted")}
          className="rounded p-1 text-slate-500 hover:bg-rose-500/15 hover:text-rose-300"
          title="移入回收站（不删磁盘原文件）"
        >
          <Trash2 className="h-3.5 w-3.5" />
        </button>
      </div>
    </div>
  );
}

function formatShortDate(ms: number): string {
  const d = new Date(ms);
  if (Number.isNaN(d.getTime())) return "-";
  const y = String(d.getFullYear()).slice(-2);
  const m = String(d.getMonth() + 1).padStart(2, "0");
  const day = String(d.getDate()).padStart(2, "0");
  return `${y}-${m}-${day}`;
}
