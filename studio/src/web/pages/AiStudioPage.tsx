import {
  ArrowRight,
  CheckCircle2,
  FolderGit2,
  Layers,
  Play,
  RefreshCw,
  Sparkles,
  Star,
  Trash2,
} from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import type {
  AiHubSummary,
  BatchAnalysisStatus,
  ProjectSummary,
} from "../../shared/types";
import { api } from "../api";
import { AiRunLedger } from "../components/AiRunLedger";
import { BatchProgressCard } from "../components/BatchProgressCard";
import { ConversationDrawer } from "../components/ConversationDrawer";
import { McpRecallPlayground } from "../components/McpRecallPlayground";
import { PersonalContextPanel } from "../components/PersonalContextPanel";
import { SafeMarkdown } from "../components/SafeMarkdown";
import { formatDateTime, knowledgeTypeLabel, tagBadgeClass } from "../utils/format";

interface AiStudioPageProps {
  onOpenKnowledge: () => void;
  onOpenTimeline: () => void;
  onOpenOverview: () => void;
}

type OutputTab = "runs" | "drafts" | "recent_convs";

export function AiStudioPage({
  onOpenKnowledge,
  onOpenTimeline,
  onOpenOverview,
}: AiStudioPageProps) {
  const [hub, setHub] = useState<AiHubSummary | null>(null);
  const [projects, setProjects] = useState<ProjectSummary[]>([]);
  const [batch, setBatch] = useState<BatchAnalysisStatus | null>(null);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [cancelling, setCancelling] = useState(false);
  const [outputTab, setOutputTab] = useState<OutputTab>("drafts");
  const [expandedDraftId, setExpandedDraftId] = useState<number | null>(null);
  const [drawerConvId, setDrawerConvId] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const prevRunningRef = useRef(false);
  const didPickInitialTabRef = useRef(false);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const [h, p, b] = await Promise.all([
        api.getAiHub(),
        api.listProjects(),
        api.getBatchStatus(),
      ]);
      setHub(h);
      setProjects(p.projects);
      setBatch(b);
      if (!didPickInitialTabRef.current) {
        didPickInitialTabRef.current = true;
        if (h.recentRuns.length > 0) setOutputTab("runs");
        else if (h.draftCards.length > 0) setOutputTab("drafts");
        else setOutputTab("recent_convs");
      }
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  useEffect(() => {
    const running = Boolean(batch?.running);
    if (prevRunningRef.current && !running) {
      setOutputTab("runs");
      void load();
    }
    prevRunningRef.current = running;
    if (!running) return;
    const timer = setInterval(() => {
      void api.getBatchStatus().then(setBatch);
    }, 1500);
    return () => clearInterval(timer);
  }, [batch?.running, load]);

  const startPipelineStep = async (
    mode: "tag" | "distill" | "project_summary",
    limit: number | "all"
  ) => {
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      const preview = await api.previewBatchAnalysis({
        mode,
        onlyUnanalyzed: true,
        minConversations: mode === "project_summary" ? 2 : undefined,
      });
      if (preview.pendingCount === 0) {
        const hints: string[] = [];
        if (preview.skippedShortCount > 0) {
          hints.push(`${preview.skippedShortCount} 条低于 ${preview.minCharsForAi} 字已跳过`);
        }
        if (preview.skippedPrivacyCount > 0) {
          hints.push(`${preview.skippedPrivacyCount} 条隐私跳过`);
        }
        setNotice(
          `当前步骤已全部处理完毕${hints.length > 0 ? `（${hints.join("，")}）` : ""}。`
        );
        return;
      }

      const actualCount =
        limit === "all" ? preview.pendingCount : Math.min(limit, preview.pendingCount);
      const label =
        mode === "tag"
          ? "AI 打标与精炼标题"
          : mode === "distill"
            ? "从高价值会话提炼知识卡片（ADR / Runbook / Pattern / Thought）"
            : "批量生成多会话工程演进总结";
      const ok = window.confirm(
        `确认启动本轮 AI 任务？\n\n` +
          `• 任务：${label}\n` +
          `• 计划处理：${actualCount} 条（共 ${preview.pendingCount} 条待处理）\n` +
          `• 凭证与模型：${preview.profileName} · ${preview.model}（并发 ${preview.concurrency}）\n\n` +
          `完成后产出清单将自动出现在下方「每轮 AI 产出记录」与「待审核草稿」。`
      );
      if (!ok) return;

      const st = await api.startBatchAnalysis({
        mode,
        limit,
        onlyUnanalyzed: true,
        autoClassify: mode === "tag",
        minConversations: mode === "project_summary" ? 2 : undefined,
      });
      setBatch(st);
      setNotice(`已启动本轮 AI 任务（共 ${st.total} 项），完成后将自动刷新产出清单。`);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  const handleApproveOne = async (cardId: number) => {
    setError(null);
    await api.updateKnowledge(cardId, { status: "approved" });
    setNotice("已审核内化（Approved）：MCP Server 与项目规则导出立即可召回。");
    await load();
  };

  const handleDeleteCard = async (cardId: number) => {
    setError(null);
    await api.deleteKnowledge(cardId);
    setNotice("已删除该草稿知识卡片。");
    await load();
  };

  const handleApproveAllDrafts = async () => {
    setBusy(true);
    setError(null);
    try {
      const res = await api.approveAllKnowledge({});
      setNotice(
        res.approved > 0
          ? `已一键审核内化 ${res.approved} 张知识卡片，现在可立即在下方「MCP 实时召回测试器」验证效果！`
          : "当前没有待审核草稿。"
      );
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  if (loading && !hub) {
    return (
      <div className="rounded-xl border border-slate-800 bg-slate-900/50 py-20 text-center text-sm text-slate-400">
        正在汇总 AI 加工流水线与产出清单...
      </div>
    );
  }

  const p = hub?.pipeline;

  return (
    <div className="space-y-5">
      {/* Intro & Refresh */}
      <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-indigo-500/30 bg-indigo-950/20 px-4 py-3">
        <div>
          <div className="flex items-center gap-2 text-sm font-semibold text-white">
            <Layers className="h-4 w-4 text-indigo-400" />
            五层记忆加工流水线：把原始聊天变成可喂回 Cursor / Codex 的工程资产
          </div>
          <p className="mt-0.5 text-xs text-slate-300/80">
            按从左到右的顺序运行每一层，下方实时展示每一轮 AI 接入的具体产出，并在页面底部直接测试 MCP 召回效果。
          </p>
        </div>
        <button
          type="button"
          onClick={() => void load()}
          className="inline-flex items-center gap-1.5 rounded-lg border border-slate-700 bg-slate-900 px-3 py-1.5 text-xs text-slate-200 hover:bg-slate-800"
        >
          <RefreshCw className={`h-3.5 w-3.5 ${loading ? "animate-spin" : ""}`} />
          刷新状态
        </button>
      </div>

      {notice && (
        <div className="rounded-xl border border-emerald-500/40 bg-emerald-500/10 px-4 py-2.5 text-xs text-emerald-300">
          {notice}
        </div>
      )}
      {error && (
        <div className="rounded-xl border border-rose-500/40 bg-rose-500/10 px-4 py-2.5 text-xs text-rose-300">
          {error}
        </div>
      )}

      {/* 5-Stage Pipeline Funnel */}
      {p && (
        <div className="grid grid-cols-1 gap-3 md:grid-cols-2 xl:grid-cols-5">
          {/* Step 1 */}
          <div className="flex flex-col justify-between rounded-xl border border-slate-800 bg-slate-900/70 p-3.5">
            <div>
              <div className="text-[11px] font-medium text-slate-400">STEP 1 · 多源原始归集</div>
              <div className="mt-1.5 text-xl font-bold text-white">
                {p.totalActiveConversations} <span className="text-xs font-normal text-slate-500">活跃会话</span>
              </div>
              <p className="mt-1 text-[11px] text-slate-400">
                分布于 {p.totalProjects} 个活跃工程目录，原始文件只读无损。
              </p>
            </div>
            <button
              type="button"
              onClick={onOpenTimeline}
              className="mt-3 inline-flex items-center justify-center gap-1 rounded-lg border border-slate-700 bg-slate-950 px-2.5 py-1.5 text-xs text-slate-200 hover:bg-slate-800"
            >
              管理会话与时间线
              <ArrowRight className="h-3 w-3" />
            </button>
          </div>

          {/* Step 2 */}
          <div className="flex flex-col justify-between rounded-xl border border-slate-800 bg-slate-900/70 p-3.5">
            <div>
              <div className="text-[11px] font-medium text-indigo-300">STEP 2 · AI 标题与打分</div>
              <div className="mt-1.5 text-xl font-bold text-white">
                {p.aiTitledConversations}
                <span className="text-xs font-normal text-slate-500"> / {p.totalActiveConversations}</span>
              </div>
              <p className="mt-1 text-[11px] text-slate-400">
                {p.pendingTitleConversations > 0
                  ? `还有 ${p.pendingTitleConversations} 条可补齐`
                  : p.skippedShortTitleConversations > 0
                    ? `可补齐已清零（${p.skippedShortTitleConversations} 条 <${p.minCharsForAi}字跳过）`
                    : "已全部生成精炼标题与摘要"}
              </p>
            </div>
            <div className="mt-3 flex gap-1.5">
              <button
                type="button"
                disabled={busy || batch?.running || p.pendingTitleConversations === 0}
                onClick={() => void startPipelineStep("tag", "all")}
                className="flex-1 inline-flex items-center justify-center gap-1 rounded-lg bg-indigo-600 px-2.5 py-1.5 text-xs font-medium text-white hover:bg-indigo-500 disabled:opacity-40"
              >
                <Sparkles className="h-3 w-3" />
                补齐 ({p.pendingTitleConversations})
              </button>
              <button
                type="button"
                onClick={onOpenOverview}
                className="rounded-lg border border-slate-700 px-2 py-1.5 text-[11px] text-slate-300 hover:bg-slate-800"
              >
                总览
              </button>
            </div>
          </div>

          {/* Step 3 */}
          <div className="flex flex-col justify-between rounded-xl border border-emerald-500/35 bg-emerald-950/15 p-3.5">
            <div>
              <div className="text-[11px] font-medium text-emerald-300">STEP 3 · 高价值知识提炼</div>
              <div className="mt-1.5 text-xl font-bold text-emerald-200">
                {p.draftKnowledgeCards + p.approvedKnowledgeCards -
                  ((p.knowledgeByType.project_summary?.draft ?? 0) +
                    (p.knowledgeByType.project_summary?.approved ?? 0))}
                <span className="text-xs font-normal text-slate-400"> 张经验卡</span>
              </div>
              <p className="mt-1 text-[11px] text-slate-300/80">
                共 {p.highValueConversations} 条 ★4~5 高价值会话，待提炼{" "}
                <strong className="text-emerald-300">{p.pendingDistillConversations}</strong> 条（产出 ADR / 排障手册 / 最佳实践）。
              </p>
            </div>
            <div className="mt-3 flex gap-1.5">
              <button
                type="button"
                disabled={busy || batch?.running || p.pendingDistillConversations === 0}
                onClick={() => void startPipelineStep("distill", 20)}
                className="flex-1 inline-flex items-center justify-center gap-1 rounded-lg bg-emerald-600 px-2.5 py-1.5 text-xs font-medium text-white hover:bg-emerald-500 disabled:opacity-40"
              >
                <Play className="h-3 w-3" />
                提炼 20 条
              </button>
              <button
                type="button"
                disabled={busy || batch?.running || p.pendingDistillConversations === 0}
                onClick={() => void startPipelineStep("distill", "all")}
                className="rounded-lg border border-emerald-500/40 bg-emerald-500/10 px-2 py-1.5 text-[11px] text-emerald-200 hover:bg-emerald-500/20 disabled:opacity-40"
              >
                全量
              </button>
            </div>
          </div>

          {/* Step 4 */}
          <div className="flex flex-col justify-between rounded-xl border border-slate-800 bg-slate-900/70 p-3.5">
            <div>
              <div className="text-[11px] font-medium text-cyan-300">STEP 4 · 工程演进总结</div>
              <div className="mt-1.5 text-xl font-bold text-white">
                {p.projectsWithSummary}
                <span className="text-xs font-normal text-slate-500"> / {p.multiSessionProjects} 多会话工程</span>
              </div>
              <p className="mt-1 text-[11px] text-slate-400">
                串联每个项目的历史对话，沉淀里程碑、架构演进与遗留问题。
              </p>
            </div>
            <button
              type="button"
              disabled={busy || batch?.running || p.projectsWithSummary >= p.multiSessionProjects}
              onClick={() => void startPipelineStep("project_summary", 10)}
              className="mt-3 inline-flex items-center justify-center gap-1 rounded-lg border border-cyan-500/40 bg-cyan-500/10 px-2.5 py-1.5 text-xs font-medium text-cyan-200 hover:bg-cyan-500/20 disabled:opacity-40"
            >
              <FolderGit2 className="h-3.5 w-3.5" />
              批量生成工程总结 (前10)
            </button>
          </div>

          {/* Step 5 */}
          <div className="flex flex-col justify-between rounded-xl border border-amber-500/35 bg-amber-950/15 p-3.5">
            <div>
              <div className="text-[11px] font-medium text-amber-300">STEP 5 · 审核内化 & 喂回 AI</div>
              <div className="mt-1.5 text-xl font-bold text-white">
                {p.approvedKnowledgeCards}
                <span className="text-xs font-normal text-amber-300">
                  {" "}已内化 · {p.draftKnowledgeCards} 待审
                </span>
              </div>
              <p className="mt-1 text-[11px] text-slate-300/80">
                仅「已内化」卡片会被 MCP Server 默认召回；个人画像
                {p.profileCompiledAt ? `已编译 (${p.profileAiChars}字)` : "尚未编译"}。
              </p>
            </div>
            <div className="mt-3 flex gap-1.5">
              <button
                type="button"
                disabled={busy || p.draftKnowledgeCards === 0}
                onClick={() => void handleApproveAllDrafts()}
                className="flex-1 inline-flex items-center justify-center gap-1 rounded-lg bg-amber-600 px-2.5 py-1.5 text-xs font-medium text-white hover:bg-amber-500 disabled:opacity-40"
              >
                <CheckCircle2 className="h-3.5 w-3.5" />
                全部内化 ({p.draftKnowledgeCards})
              </button>
              <button
                type="button"
                onClick={onOpenKnowledge}
                className="rounded-lg border border-slate-700 px-2 py-1.5 text-[11px] text-slate-200 hover:bg-slate-800"
              >
                知识库
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Live Batch Progress */}
      {batch && batch.total > 0 && (
        <BatchProgressCard
          status={batch}
          cancelling={cancelling}
          onCancel={async () => {
            setCancelling(true);
            try {
              setBatch(await api.cancelBatchAnalysis());
            } finally {
              setCancelling(false);
            }
          }}
        />
      )}

      {/* Output Inspection Tabs */}
      <section className="space-y-3 rounded-xl border border-slate-800 bg-slate-900/50 p-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="inline-flex rounded-lg border border-slate-700 bg-slate-950 p-0.5 text-xs">
            <button
              type="button"
              onClick={() => setOutputTab("runs")}
              className={`rounded-md px-3 py-1.5 font-medium transition ${
                outputTab === "runs"
                  ? "bg-indigo-600 text-white"
                  : "text-slate-400 hover:text-slate-200"
              }`}
            >
              每轮 AI 产出记录 ({hub?.recentRuns.length ?? 0})
            </button>
            <button
              type="button"
              onClick={() => setOutputTab("drafts")}
              className={`rounded-md px-3 py-1.5 font-medium transition ${
                outputTab === "drafts"
                  ? "bg-amber-600 text-white"
                  : "text-slate-400 hover:text-slate-200"
              }`}
            >
              待验收草稿知识卡 ({hub?.draftCards.length ?? 0})
            </button>
            <button
              type="button"
              onClick={() => setOutputTab("recent_convs")}
              className={`rounded-md px-3 py-1.5 font-medium transition ${
                outputTab === "recent_convs"
                  ? "bg-slate-800 text-white"
                  : "text-slate-400 hover:text-slate-200"
              }`}
            >
              近期 AI 打标产出 ({hub?.recentAnalyzedConversations.length ?? 0})
            </button>
          </div>

          {outputTab === "drafts" && (hub?.draftCards.length ?? 0) > 0 && (
            <button
              type="button"
              disabled={busy}
              onClick={() => void handleApproveAllDrafts()}
              className="inline-flex items-center gap-1 rounded-lg bg-emerald-600 px-3 py-1.5 text-xs font-medium text-white hover:bg-emerald-500 disabled:opacity-40"
            >
              <CheckCircle2 className="h-3.5 w-3.5" />
              一键全部审核内化
            </button>
          )}
        </div>

        {outputTab === "runs" && (
          <AiRunLedger
            runs={hub?.recentRuns ?? []}
            onOpenConversation={setDrawerConvId}
            onApproveKnowledge={handleApproveOne}
            onOpenKnowledge={onOpenKnowledge}
          />
        )}

        {outputTab === "drafts" && (
          <div className="space-y-2.5">
            {(hub?.draftCards.length ?? 0) === 0 ? (
              <div className="rounded-xl border border-dashed border-slate-800 py-10 text-center text-xs text-slate-400">
                当前没有待审核的草稿知识卡片。点击上方「STEP 3 提炼 20 条」即可从高价值会话中提炼可复用的 ADR、排障手册与最佳实践。
              </div>
            ) : (
              hub?.draftCards.map((card) => {
                const open = expandedDraftId === card.id;
                return (
                  <div
                    key={card.id}
                    className="rounded-xl border border-slate-800 bg-slate-900/80 p-3.5"
                  >
                    <div className="flex flex-wrap items-start justify-between gap-2">
                      <div
                        role="button"
                        tabIndex={0}
                        onClick={() => setExpandedDraftId(open ? null : card.id)}
                        onKeyDown={(e) => {
                          if (e.key === "Enter" || e.key === " ") {
                            e.preventDefault();
                            setExpandedDraftId(open ? null : card.id);
                          }
                        }}
                        className="min-w-0 flex-1 cursor-pointer"
                      >
                        <div className="flex flex-wrap items-center gap-1.5">
                          <span
                            className={`rounded border px-1.5 py-0.5 text-[10px] font-medium ${knowledgeTypeLabel(card.type).className}`}
                          >
                            {knowledgeTypeLabel(card.type).label}
                          </span>
                          {card.projectName && (
                            <span className="rounded bg-slate-800 px-1.5 py-0.5 text-[10px] text-slate-300">
                              {card.projectName}
                            </span>
                          )}
                          <span className="text-xs font-semibold text-white">{card.title}</span>
                        </div>
                        {!open && (
                          <p className="mt-1 line-clamp-2 text-[11px] text-slate-400">
                            {card.content}
                          </p>
                        )}
                      </div>

                      <div className="flex shrink-0 items-center gap-1.5">
                        <button
                          type="button"
                          onClick={() => setExpandedDraftId(open ? null : card.id)}
                          className="rounded border border-slate-700 px-2 py-1 text-[11px] text-slate-300 hover:bg-slate-800"
                        >
                          {open ? "收起全文" : "展开全文"}
                        </button>
                        <button
                          type="button"
                          onClick={() => void handleApproveOne(card.id)}
                          className="inline-flex items-center gap-1 rounded bg-emerald-600 px-2.5 py-1 text-[11px] font-medium text-white hover:bg-emerald-500"
                        >
                          <CheckCircle2 className="h-3 w-3" />
                          审核内化
                        </button>
                        <button
                          type="button"
                          onClick={() => void handleDeleteCard(card.id)}
                          className="rounded border border-slate-700 p-1 text-slate-400 hover:border-rose-500/40 hover:text-rose-300"
                          title="删除此草稿"
                        >
                          <Trash2 className="h-3.5 w-3.5" />
                        </button>
                      </div>
                    </div>

                    {open && (
                      <div className="mt-3 border-t border-slate-800 pt-3">
                        <SafeMarkdown content={card.content} />
                        <div className="mt-2 flex items-center justify-between text-[11px] text-slate-500">
                          <span>更新于：{formatDateTime(card.updatedAt)}</span>
                          {card.conversationId && (
                            <button
                              type="button"
                              onClick={() => setDrawerConvId(card.conversationId)}
                              className="text-indigo-400 hover:text-indigo-300"
                            >
                              查看来源对话 →
                            </button>
                          )}
                        </div>
                      </div>
                    )}
                  </div>
                );
              })
            )}
          </div>
        )}

        {outputTab === "recent_convs" && (
          <div className="divide-y divide-slate-800/70 rounded-xl border border-slate-800 bg-slate-950/60">
            {(hub?.recentAnalyzedConversations ?? []).map((c) => (
              <button
                key={c.id}
                type="button"
                onClick={() => setDrawerConvId(c.id)}
                className="flex w-full items-start justify-between gap-3 px-4 py-2.5 text-left hover:bg-slate-900/70"
              >
                <div className="min-w-0 flex-1">
                  <div className="flex flex-wrap items-center gap-1.5">
                    <span className="rounded bg-slate-800 px-1.5 py-0.5 text-[10px] text-slate-300">
                      {c.projectName}
                    </span>
                    {c.primaryTag && (
                      <span
                        className={`rounded border px-1.5 py-0.5 text-[10px] ${tagBadgeClass(c.primaryTag)}`}
                      >
                        {c.primaryTag}
                      </span>
                    )}
                    {c.valueScore && (
                      <span className="inline-flex items-center gap-0.5 text-[10px] text-amber-300">
                        <Star className="h-2.5 w-2.5 fill-amber-300" />
                        {c.valueScore}/5
                      </span>
                    )}
                    <span className="truncate text-xs font-medium text-white">{c.title}</span>
                  </div>
                  {c.summary && (
                    <p className="mt-0.5 line-clamp-1 text-[11px] text-slate-400">{c.summary}</p>
                  )}
                </div>
                <span className="shrink-0 font-mono text-[10px] text-slate-500">
                  {formatDateTime(c.analyzedAt)}
                </span>
              </button>
            ))}
          </div>
        )}
      </section>

      {/* Personal Profile (Explicitly Expanded) */}
      <PersonalContextPanel
        projects={projects.map((pr) => ({ id: pr.id, displayName: pr.displayName }))}
        defaultExpanded={true}
        onCaptured={() => void load()}
      />

      {/* Interactive MCP Recall Playground */}
      <McpRecallPlayground
        projects={projects.map((pr) => ({ id: pr.id, displayName: pr.displayName }))}
        approvedCardsCount={p?.approvedKnowledgeCards ?? 0}
        draftCardsCount={p?.draftKnowledgeCards ?? 0}
      />

      <ConversationDrawer
        conversationId={drawerConvId}
        onClose={() => setDrawerConvId(null)}
        onUpdated={() => void load()}
      />
    </div>
  );
}
