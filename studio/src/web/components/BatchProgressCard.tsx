import { Square } from "lucide-react";
import type { BatchAnalysisStatus } from "../../shared/types";

interface BatchProgressCardProps {
  status: BatchAnalysisStatus;
  cancelling?: boolean;
  onCancel: () => void;
  onViewAnalyzed?: () => void;
}

export function BatchProgressCard({
  status,
  cancelling,
  onCancel,
  onViewAnalyzed,
}: BatchProgressCardProps) {
  if (status.total === 0) return null;

  const processed = status.completed + status.failed;
  const pct = Math.min(100, Math.round((processed / Math.max(1, status.total)) * 100));

  let etaLabel = "";
  if (status.running && status.startedAt && processed >= 2 && processed < status.total) {
    const elapsedMs = Date.now() - status.startedAt;
    const msPerItem = elapsedMs / processed;
    const remainingSec = Math.max(1, Math.round(((status.total - processed) * msPerItem) / 1000));
    etaLabel =
      remainingSec >= 60
        ? `约剩余 ${Math.floor(remainingSec / 60)} 分 ${remainingSec % 60} 秒`
        : `约剩余 ${remainingSec} 秒`;
  }

  const modeLabel =
    status.mode === "distill"
      ? "深度提炼知识"
      : status.mode === "project_summary"
        ? "批量生成工程总结"
        : "打标 & 生成精炼标题";
  const statusTitle = status.running
    ? status.cancelled
      ? "正在停止任务（等待当前请求结束）..."
      : `批量 AI 运行中（${modeLabel}）`
    : status.abortedReason
      ? `批量任务已自动熔断暂停（${modeLabel}）`
      : status.cancelled
        ? `批量任务已手动停止（${modeLabel}，已完成项已保存）`
        : `批量 AI 任务已完成（${modeLabel}）`;

  return (
    <div className="space-y-2 rounded-lg border border-indigo-500/30 bg-slate-950/90 px-3.5 py-2.5 text-xs">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-2">
          <span className="font-medium text-indigo-200">{statusTitle}</span>
          {status.model && (
            <span className="rounded bg-slate-800 px-1.5 py-0.5 font-mono text-[10px] text-slate-300">
              {status.model}
            </span>
          )}
          {etaLabel && <span className="text-[11px] text-slate-400">{etaLabel}</span>}
        </div>

        <div className="flex items-center gap-2">
          <span className="font-mono text-[11px] text-slate-300">
            {processed} / {status.total} ({pct}%)
            {status.failed > 0 ? ` · 失败 ${status.failed}` : ""}
            {status.skipped > 0 ? ` · 隐私跳过 ${status.skipped}` : ""}
          </span>

          {status.running && (
            <button
              type="button"
              disabled={cancelling || status.cancelled}
              onClick={onCancel}
              className="inline-flex items-center gap-1 rounded bg-rose-600/80 px-2 py-0.5 text-[11px] font-medium text-white hover:bg-rose-500 disabled:opacity-40"
            >
              <Square className="h-2.5 w-2.5 fill-current" />
              {status.cancelled ? "停止中..." : "停止任务"}
            </button>
          )}

          {!status.running && status.completed > 0 && onViewAnalyzed && (
            <button
              type="button"
              onClick={onViewAnalyzed}
              className="rounded bg-indigo-600/30 px-2 py-0.5 text-[11px] font-medium text-indigo-200 hover:bg-indigo-600/50"
            >
              查看刚分析的会话 →
            </button>
          )}
        </div>
      </div>

      {/* Progress Bar */}
      <div className="h-1.5 w-full overflow-hidden rounded-full bg-slate-800">
        <div
          className={`h-full transition-all duration-300 ${
            status.abortedReason
              ? "bg-rose-500"
              : status.running
                ? "bg-indigo-500"
                : "bg-emerald-500"
          }`}
          style={{ width: `${pct}%` }}
        />
      </div>

      {status.running && status.currentTitle && (
        <div className="truncate text-[11px] text-indigo-300/90">
          正在处理：{status.currentTitle}
        </div>
      )}

      {status.abortedReason && (
        <div className="text-[11px] text-amber-300">{status.abortedReason}</div>
      )}

      {status.lastError && (
        <div className="text-[11px] text-rose-400">最近错误：{status.lastError}</div>
      )}
    </div>
  );
}
