import {
  Archive,
  CheckSquare,
  FolderInput,
  GitMerge,
  Play,
  RotateCcw,
  Sparkles,
  Square,
  Tag,
  Trash2,
  X,
} from "lucide-react";
import { useState } from "react";
import {
  DEFAULT_TAG_TAXONOMY,
  type BatchAnalysisStatus,
  type ConversationStatus,
  type ProjectSummary,
  type TagFacet,
} from "../../shared/types";
import { api } from "../api";
import { BatchProgressCard } from "./BatchProgressCard";

interface BatchActionBarProps {
  currentStatus: ConversationStatus;
  visibleIds: string[];
  selectedIds: string[];
  selectedConversations?: Array<{ id: string; title: string }>;
  activeProject: ProjectSummary | null;
  projects: ProjectSummary[];
  availableTags: TagFacet[];
  batchStatus: BatchAnalysisStatus | null;
  onToggleSelectAll: () => void;
  onClearSelection: () => void;
  onBatchStatusChange: (status: BatchAnalysisStatus) => void;
  onViewAnalyzed?: () => void;
  onStatusMutated?: (
    ids: string[],
    prevStatus: ConversationStatus,
    nextStatus: ConversationStatus
  ) => void;
  onMutated: (feedback: string) => void;
  onError: (err: string) => void;
}

export function BatchActionBar({
  currentStatus,
  visibleIds,
  selectedIds,
  selectedConversations = [],
  activeProject,
  projects,
  availableTags,
  batchStatus,
  onToggleSelectAll,
  onClearSelection,
  onBatchStatusChange,
  onViewAnalyzed,
  onStatusMutated,
  onMutated,
  onError,
}: BatchActionBarProps) {
  const [openPanel, setOpenPanel] = useState<"none" | "tags" | "move" | "merge">("none");
  const [primaryTag, setPrimaryTag] = useState("");
  const [addTagsInput, setAddTagsInput] = useState("");
  const [removeTag, setRemoveTag] = useState("");
  const [targetProjectId, setTargetProjectId] = useState<number | "">("");
  const [mergeTargetConvId, setMergeTargetConvId] = useState("");
  const [mergeNewTitle, setMergeNewTitle] = useState("");
  const [batchLimit, setBatchLimit] = useState<number | "all">("all");
  const [autoClassify, setAutoClassify] = useState(true);
  const [rerunAnalyzed, setRerunAnalyzed] = useState(false);
  const [busy, setBusy] = useState(false);
  const [cancelling, setCancelling] = useState(false);

  const selectedCount = selectedIds.length;
  const allVisibleSelected =
    visibleIds.length > 0 && visibleIds.every((id) => selectedIds.includes(id));

  const handleApplyTags = async () => {
    if (selectedCount === 0) return;
    const addTags = addTagsInput
      .split(/[,，\s]+/)
      .map((s) => s.trim())
      .filter(Boolean);
    const removeTags = removeTag ? [removeTag] : [];
    if (!primaryTag && addTags.length === 0 && removeTags.length === 0) {
      onError("请至少选择主标签、输入追加标签或选择要移除的标签。");
      return;
    }

    setBusy(true);
    try {
      const res = await api.batchUpdateConversationTags({
        conversationIds: selectedIds,
        primaryTag: primaryTag || undefined,
        addTags: addTags.length > 0 ? addTags : undefined,
        removeTags: removeTags.length > 0 ? removeTags : undefined,
      });
      setPrimaryTag("");
      setAddTagsInput("");
      setRemoveTag("");
      setOpenPanel("none");
      onClearSelection();
      onMutated(`已批量更新 ${res.updated} 条会话的标签。`);
    } catch (err) {
      onError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  const handleMoveProject = async () => {
    if (selectedCount === 0 || !targetProjectId) return;
    setBusy(true);
    try {
      const res = await api.batchMoveConversationProject({
        conversationIds: selectedIds,
        targetProjectId: Number(targetProjectId),
      });
      setTargetProjectId("");
      setOpenPanel("none");
      onClearSelection();
      onMutated(`已将 ${res.moved} 条会话迁移至工程「${res.targetProjectName}」。`);
    } catch (err) {
      onError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  const handleMergeConversations = async () => {
    if (selectedCount < 2) return;
    const targetId = mergeTargetConvId || selectedIds[0];
    const sourceIds = selectedIds.filter((id) => id !== targetId);
    if (sourceIds.length === 0) return;
    setBusy(true);
    try {
      const res = await api.mergeConversations({
        targetId,
        sourceIds,
        newTitle: mergeNewTitle.trim() || undefined,
      });
      setMergeTargetConvId("");
      setMergeNewTitle("");
      setOpenPanel("none");
      onClearSelection();
      onMutated(
        `已将 ${res.mergedCount + 1} 条会话按时间顺序合并为 1 条逻辑会话（原始磁盘文件全部保留只读，重扫不会复活拆分）。`
      );
    } catch (err) {
      onError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  const handleBatchStatus = async (nextStatus: ConversationStatus) => {
    if (selectedCount === 0) return;
    setBusy(true);
    const targetIds = [...selectedIds];
    try {
      const res = await api.batchUpdateConversationStatus(targetIds, nextStatus);
      setOpenPanel("none");
      onClearSelection();
      if (onStatusMutated) {
        onStatusMutated(targetIds, currentStatus, nextStatus);
      } else {
        const label =
          nextStatus === "archived"
            ? "归档"
            : nextStatus === "deleted"
              ? "移入回收站"
              : "恢复到正常列表";
        onMutated(`已将 ${res.updated} 条会话${label}。`);
      }
    } catch (err) {
      onError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  const handleStartBatchAi = async (mode: "tag" | "distill") => {
    setBusy(true);
    try {
      // For "all" mode without explicit checkbox selection, show a brief cost/count confirmation first
      if (selectedCount === 0 && batchLimit === "all") {
        const preview = await api.previewBatchAnalysis({
          mode,
          projectId: activeProject?.id,
          onlyUnanalyzed: !rerunAnalyzed,
        });
        if (preview.pendingCount === 0) {
          const skipHints: string[] = [];
          if (preview.skippedShortCount > 0) {
            skipHints.push(`${preview.skippedShortCount} 条低于 ${preview.minCharsForAi} 字跳过`);
          }
          if (preview.skippedPrivacyCount > 0) {
            skipHints.push(`${preview.skippedPrivacyCount} 条隐私工程跳过`);
          }
          const suffix = skipHints.length > 0 ? `（${skipHints.join("，")}）` : "";
          onMutated(
            activeProject
              ? `工程「${activeProject.displayName}」所有符合条件的会话都已处理完毕${suffix}！`
              : `全部符合条件的会话都已处理完毕${suffix}！`
          );
          return;
        }
        const scopeText = activeProject ? `工程「${activeProject.displayName}」` : "全库所有工程";
        const actionText =
          mode === "distill"
            ? "深度提炼知识卡片"
            : autoClassify
              ? "打标、生成精炼主题、摘要 + 自动归类工程"
              : "打标、生成精炼主题与摘要（不移动工程）";
        const confirmed = window.confirm(
          `确认一键处理 ${scopeText} 的全部 ${preview.pendingCount} 条待处理会话？\n\n` +
            `• 执行模式：${actionText}\n` +
            `• 当前凭证：${preview.profileName}\n` +
            `• 使用模型：${preview.model}（并发 ${preview.concurrency}）\n` +
            (preview.skippedShortCount > 0
              ? `• 短对话跳过（< ${preview.minCharsForAi} 字）：${preview.skippedShortCount} 条\n`
              : "") +
            (preview.skippedPrivacyCount > 0
              ? `• 隐私跳过：${preview.skippedPrivacyCount} 条\n`
              : "") +
            `\n运行期间可随时点「停止任务」，已完成的结果会自动保存并支持断点续跑。`
        );
        if (!confirmed) return;
      }

      const status = await api.startBatchAnalysis({
        mode,
        conversationIds: selectedCount > 0 ? selectedIds : undefined,
        projectId: selectedCount === 0 && activeProject ? activeProject.id : undefined,
        limit: selectedCount > 0 ? selectedCount : batchLimit,
        onlyUnanalyzed: selectedCount === 0 ? !rerunAnalyzed : false,
        autoClassify,
      });
      onBatchStatusChange(status);
      if (selectedCount > 0) {
        onClearSelection();
      }
      if (status.total === 0) {
        onMutated(
          activeProject
            ? `工程「${activeProject.displayName}」暂无符合条件的待分析会话（可能已分析或被隐私跳过）。`
            : "当前没有符合条件的待分析会话。"
        );
      }
    } catch (err) {
      onError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  const handleCancelBatch = async () => {
    setCancelling(true);
    try {
      const status = await api.cancelBatchAnalysis();
      onBatchStatusChange(status);
    } finally {
      setCancelling(false);
    }
  };

  const scopeBadge =
    selectedCount > 0
      ? `已选 ${selectedCount} 条`
      : batchLimit === "all"
        ? activeProject
          ? "本工程全部"
          : "一键全部"
        : `${batchLimit}条`;

  return (
    <div className="space-y-2 rounded-xl border border-slate-800 bg-slate-900/70 p-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        {/* Left: selection & manual batch tools */}
        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            disabled={visibleIds.length === 0}
            onClick={onToggleSelectAll}
            className="inline-flex items-center gap-1.5 rounded-lg border border-slate-700 bg-slate-950 px-2.5 py-1.5 text-xs text-slate-200 hover:border-indigo-500/60 hover:text-white disabled:opacity-40"
          >
            {allVisibleSelected ? (
              <CheckSquare className="h-3.5 w-3.5 text-indigo-400" />
            ) : (
              <Square className="h-3.5 w-3.5 text-slate-400" />
            )}
            {allVisibleSelected ? "取消全选本页" : "全选本页"}
          </button>

          {selectedCount > 0 && (
            <>
              <span className="rounded-md bg-indigo-500/20 px-2 py-1 text-xs font-medium text-indigo-200">
                已选 {selectedCount} 条
              </span>

              <button
                type="button"
                onClick={() => setOpenPanel((p) => (p === "tags" ? "none" : "tags"))}
                className={`inline-flex items-center gap-1 rounded-lg border px-2.5 py-1.5 text-xs font-medium transition ${
                  openPanel === "tags"
                    ? "border-indigo-500 bg-indigo-600 text-white"
                    : "border-slate-700 bg-slate-800 text-slate-200 hover:bg-slate-700"
                }`}
              >
                <Tag className="h-3.5 w-3.5" />
                批量设标签
              </button>

              <button
                type="button"
                onClick={() => setOpenPanel((p) => (p === "move" ? "none" : "move"))}
                className={`inline-flex items-center gap-1 rounded-lg border px-2.5 py-1.5 text-xs font-medium transition ${
                  openPanel === "move"
                    ? "border-indigo-500 bg-indigo-600 text-white"
                    : "border-slate-700 bg-slate-800 text-slate-200 hover:bg-slate-700"
                }`}
              >
                <FolderInput className="h-3.5 w-3.5" />
                批量迁工程
              </button>

              {currentStatus === "active" && (
                <>
                  {selectedCount >= 2 && (
                    <button
                      type="button"
                      onClick={() => {
                        if (!mergeTargetConvId || !selectedIds.includes(mergeTargetConvId)) {
                          setMergeTargetConvId(selectedIds[0]);
                        }
                        setOpenPanel((p) => (p === "merge" ? "none" : "merge"));
                      }}
                      className={`inline-flex items-center gap-1 rounded-lg border px-2.5 py-1.5 text-xs font-medium transition ${
                        openPanel === "merge"
                          ? "border-cyan-500 bg-cyan-600 text-white"
                          : "border-cyan-500/40 bg-cyan-500/10 text-cyan-200 hover:bg-cyan-500/20"
                      }`}
                    >
                      <GitMerge className="h-3.5 w-3.5" />
                      合并为 1 条
                    </button>
                  )}
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => void handleBatchStatus("archived")}
                    className="inline-flex items-center gap-1 rounded-lg border border-amber-500/40 bg-amber-500/10 px-2.5 py-1.5 text-xs font-medium text-amber-200 hover:bg-amber-500/20 disabled:opacity-40"
                  >
                    <Archive className="h-3.5 w-3.5" />
                    批量归档
                  </button>
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => void handleBatchStatus("deleted")}
                    className="inline-flex items-center gap-1 rounded-lg border border-rose-500/40 bg-rose-500/10 px-2.5 py-1.5 text-xs font-medium text-rose-200 hover:bg-rose-500/20 disabled:opacity-40"
                  >
                    <Trash2 className="h-3.5 w-3.5" />
                    批量删除
                  </button>
                </>
              )}

              {currentStatus !== "active" && (
                <>
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => void handleBatchStatus("active")}
                    className="inline-flex items-center gap-1 rounded-lg border border-emerald-500/40 bg-emerald-500/15 px-2.5 py-1.5 text-xs font-medium text-emerald-200 hover:bg-emerald-500/25 disabled:opacity-40"
                  >
                    <RotateCcw className="h-3.5 w-3.5" />
                    批量恢复
                  </button>
                  {currentStatus === "archived" && (
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() => void handleBatchStatus("deleted")}
                      className="inline-flex items-center gap-1 rounded-lg border border-rose-500/40 bg-rose-500/10 px-2.5 py-1.5 text-xs font-medium text-rose-200 hover:bg-rose-500/20 disabled:opacity-40"
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                      批量移入回收站
                    </button>
                  )}
                </>
              )}

              <button
                type="button"
                onClick={() => {
                  onClearSelection();
                  setOpenPanel("none");
                }}
                className="inline-flex items-center gap-0.5 rounded px-1.5 py-1 text-[11px] text-slate-400 hover:text-slate-200"
              >
                <X className="h-3 w-3" />
                清空
              </button>
            </>
          )}
        </div>

        {/* Right: in-place batch AI analysis (active conversations only) */}
        {currentStatus === "active" && (
        <div className="flex flex-wrap items-center gap-2">
          <label
            className="flex cursor-pointer items-center gap-1 text-[11px] text-slate-300 hover:text-white"
            title="AI 打标时自动梳理该对话实际在做什么，并归类到最匹配的工程（必要时自动归纳新主题工程）"
          >
            <input
              type="checkbox"
              checked={autoClassify}
              onChange={(e) => setAutoClassify(e.target.checked)}
              className="h-3 w-3 rounded border-slate-600 bg-slate-950 accent-indigo-500"
            />
            <span>自动归类工程</span>
          </label>

          {selectedCount === 0 && (
            <>
              <label
                className="flex cursor-pointer items-center gap-1 text-[11px] text-slate-400 hover:text-slate-200"
                title="默认会自动包含未分析及缺少精炼主题的会话；勾选后连已有主题的也会全部重跑"
              >
                <input
                  type="checkbox"
                  checked={rerunAnalyzed}
                  onChange={(e) => setRerunAnalyzed(e.target.checked)}
                  className="h-3 w-3 rounded border-slate-600 bg-slate-950 accent-indigo-500"
                />
                <span>强制全量重跑</span>
              </label>

              <label className="flex items-center gap-1 text-[11px] text-slate-400">
                <span>范围</span>
                <select
                  value={batchLimit}
                  onChange={(e) =>
                    setBatchLimit(e.target.value === "all" ? "all" : Number(e.target.value))
                  }
                  className="rounded border border-slate-700 bg-slate-950 px-1.5 py-1 text-[11px] text-slate-200"
                >
                  <option value="all">全部待处理 (不限)</option>
                  <option value={15}>前 15 条</option>
                  <option value={30}>前 30 条</option>
                  <option value={60}>前 60 条</option>
                  <option value={100}>前 100 条</option>
                </select>
              </label>
            </>
          )}

          <button
            type="button"
            disabled={busy || batchStatus?.running}
            onClick={() => void handleStartBatchAi("tag")}
            className="inline-flex items-center gap-1 rounded-lg bg-indigo-600 px-2.5 py-1.5 text-xs font-medium text-white hover:bg-indigo-500 disabled:opacity-40"
          >
            <Sparkles className="h-3.5 w-3.5" />
            AI 打标&主题 ({scopeBadge})
          </button>

          <button
            type="button"
            disabled={busy || batchStatus?.running}
            onClick={() => void handleStartBatchAi("distill")}
            className="inline-flex items-center gap-1 rounded-lg border border-indigo-500/40 bg-indigo-500/15 px-2.5 py-1.5 text-xs font-medium text-indigo-200 hover:bg-indigo-500/25 disabled:opacity-40"
          >
            <Play className="h-3.5 w-3.5" />
            AI 提炼知识 ({scopeBadge})
          </button>
        </div>
        )}
      </div>

      {/* Expandable Batch Tag Editor */}
      {openPanel === "tags" && selectedCount > 0 && (
        <div className="grid grid-cols-1 gap-2.5 rounded-lg border border-indigo-500/30 bg-slate-950/90 p-3 md:grid-cols-12">
          <div className="md:col-span-3">
            <label className="mb-1 block text-[11px] text-slate-400">设置主标签（可选）</label>
            <select
              value={primaryTag}
              onChange={(e) => setPrimaryTag(e.target.value)}
              className="w-full rounded-lg border border-slate-700 bg-slate-900 px-2.5 py-1.5 text-xs text-slate-100"
            >
              <option value="">保持原主标签不变</option>
              {DEFAULT_TAG_TAXONOMY.map((t) => (
                <option key={t} value={t}>
                  {t}
                </option>
              ))}
            </select>
          </div>

          <div className="md:col-span-4">
            <label className="mb-1 block text-[11px] text-slate-400">
              追加标签（逗号或空格分隔）
            </label>
            <input
              type="text"
              value={addTagsInput}
              onChange={(e) => setAddTagsInput(e.target.value)}
              placeholder="如：MCP, 性能优化, SQLite"
              className="w-full rounded-lg border border-slate-700 bg-slate-900 px-2.5 py-1.5 text-xs text-slate-100 focus:border-indigo-500 focus:outline-none"
            />
          </div>

          <div className="md:col-span-3">
            <label className="mb-1 block text-[11px] text-slate-400">移除标签（可选）</label>
            <select
              value={removeTag}
              onChange={(e) => setRemoveTag(e.target.value)}
              className="w-full rounded-lg border border-slate-700 bg-slate-900 px-2.5 py-1.5 text-xs text-slate-100"
            >
              <option value="">不移除</option>
              {availableTags.map((t) => (
                <option key={t.tag} value={t.tag}>
                  {t.tag} ({t.count})
                </option>
              ))}
            </select>
          </div>

          <div className="flex items-end justify-end md:col-span-2">
            <button
              type="button"
              disabled={busy}
              onClick={() => void handleApplyTags()}
              className="w-full rounded-lg bg-indigo-600 px-3 py-1.5 text-xs font-medium text-white hover:bg-indigo-500 disabled:opacity-50"
            >
              应用到 {selectedCount} 条
            </button>
          </div>
        </div>
      )}

      {/* Expandable Batch Move Project */}
      {openPanel === "move" && selectedCount > 0 && (
        <div className="flex flex-wrap items-center gap-2.5 rounded-lg border border-indigo-500/30 bg-slate-950/90 p-3">
          <span className="text-xs text-slate-300">将已选 {selectedCount} 条会话迁移至：</span>
          <select
            value={targetProjectId}
            onChange={(e) => setTargetProjectId(e.target.value ? Number(e.target.value) : "")}
            className="min-w-[220px] flex-1 rounded-lg border border-slate-700 bg-slate-900 px-2.5 py-1.5 text-xs text-slate-100"
          >
            <option value="">选择目标工程...</option>
            {projects.map((p) => (
              <option key={p.id} value={p.id}>
                {p.displayName} ({p.conversationCount} 会话)
              </option>
            ))}
          </select>
          <button
            type="button"
            disabled={busy || !targetProjectId}
            onClick={() => void handleMoveProject()}
            className="rounded-lg bg-indigo-600 px-3.5 py-1.5 text-xs font-medium text-white hover:bg-indigo-500 disabled:opacity-40"
          >
            确认迁移
          </button>
        </div>
      )}

      {/* Expandable Manual Conversation Merge */}
      {openPanel === "merge" && selectedCount >= 2 && (
        <div className="space-y-2.5 rounded-lg border border-cyan-500/35 bg-slate-950/90 p-3">
          <div className="text-xs text-cyan-200">
            将已选 {selectedCount} 条会话按时间先后拼接为 1 条逻辑会话（原标签、知识卡片与溯源副本自动归并，磁盘原文件不动）：
          </div>
          <div className="grid grid-cols-1 gap-2 md:grid-cols-12">
            <div className="md:col-span-5">
              <label className="mb-1 block text-[11px] text-slate-400">保留为主会话</label>
              <select
                value={mergeTargetConvId || selectedIds[0]}
                onChange={(e) => setMergeTargetConvId(e.target.value)}
                className="w-full rounded-lg border border-slate-700 bg-slate-900 px-2.5 py-1.5 text-xs text-slate-100"
              >
                {selectedIds.map((id) => {
                  const found = selectedConversations.find((c) => c.id === id);
                  return (
                    <option key={id} value={id}>
                      {(found?.title || id).slice(0, 60)}
                    </option>
                  );
                })}
              </select>
            </div>
            <div className="md:col-span-5">
              <label className="mb-1 block text-[11px] text-slate-400">合并后主题标题（可选）</label>
              <input
                type="text"
                value={mergeNewTitle}
                onChange={(e) => setMergeNewTitle(e.target.value)}
                placeholder="留空则沿用主会话标题..."
                className="w-full rounded-lg border border-slate-700 bg-slate-900 px-2.5 py-1.5 text-xs text-slate-100 focus:border-cyan-500 focus:outline-none"
              />
            </div>
            <div className="flex items-end md:col-span-2">
              <button
                type="button"
                disabled={busy}
                onClick={() => void handleMergeConversations()}
                className="w-full rounded-lg bg-cyan-600 px-3 py-1.5 text-xs font-medium text-white hover:bg-cyan-500 disabled:opacity-40"
              >
                确认合并
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Live Batch AI Progress */}
      {batchStatus && (
        <BatchProgressCard
          status={batchStatus}
          cancelling={cancelling}
          onCancel={() => void handleCancelBatch()}
          onViewAnalyzed={onViewAnalyzed}
        />
      )}
    </div>
  );
}
