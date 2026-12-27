import {
  BookOpen,
  Brain,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  Clock,
  MessageSquare,
  Sparkles,
  Star,
} from "lucide-react";
import { useState } from "react";
import type { AiRunLogRecord, AiRunMode, KnowledgeType } from "../../shared/types";
import { formatDateTime, knowledgeTypeLabel } from "../utils/format";

interface AiRunLedgerProps {
  runs: AiRunLogRecord[];
  onOpenConversation: (id: string) => void;
  onApproveKnowledge: (cardId: number) => Promise<void>;
  onOpenKnowledge: () => void;
}

const MODE_META: Record<AiRunMode, { label: string; className: string }> = {
  tag: {
    label: "AI 打标 & 主题",
    className: "border-indigo-500/40 bg-indigo-500/15 text-indigo-200",
  },
  distill: {
    label: "知识卡片提炼",
    className: "border-emerald-500/40 bg-emerald-500/15 text-emerald-200",
  },
  project_summary: {
    label: "工程演进总结",
    className: "border-cyan-500/40 bg-cyan-500/15 text-cyan-200",
  },
  profile_compile: {
    label: "个人画像编译",
    className: "border-purple-500/40 bg-purple-500/15 text-purple-200",
  },
  auto_pipeline: {
    label: "自动增量流水线",
    className: "border-amber-500/40 bg-amber-500/15 text-amber-200",
  },
};

export function AiRunLedger({
  runs,
  onOpenConversation,
  onApproveKnowledge,
  onOpenKnowledge,
}: AiRunLedgerProps) {
  const [expandedIds, setExpandedIds] = useState<Record<number, boolean>>(() =>
    runs[0] ? { [runs[0].id]: true } : {}
  );
  const [approvingId, setApprovingId] = useState<number | null>(null);

  if (runs.length === 0) {
    return (
      <div className="rounded-xl border border-dashed border-slate-800 bg-slate-900/40 px-6 py-10 text-center text-xs text-slate-400">
        <Sparkles className="mx-auto mb-2 h-5 w-5 text-indigo-400/70" />
        <div className="font-medium text-slate-300">尚未记录本版本之后的 AI 执行轮次</div>
        <p className="mt-1 text-slate-500">
          点击上方任意一步（如「提炼高价值知识」「补齐工程总结」「编译个人画像」），每一轮 AI 接入后的详细产出都会按时间沉淀在这里，支持逐条验收与一键内化。
        </p>
      </div>
    );
  }

  return (
    <div className="space-y-2.5">
      {runs.map((run, idx) => {
        const meta = MODE_META[run.mode] ?? MODE_META.tag;
        const expanded = expandedIds[run.id] ?? idx === 0;
        const durationSec = Math.max(1, Math.round((run.finishedAt - run.startedAt) / 1000));

        return (
          <div
            key={run.id}
            className="overflow-hidden rounded-xl border border-slate-800 bg-slate-900/70"
          >
            <button
              type="button"
              onClick={() =>
                setExpandedIds((prev) => ({ ...prev, [run.id]: !expanded }))
              }
              className="flex w-full flex-wrap items-center justify-between gap-2 px-4 py-3 text-left hover:bg-slate-800/40"
            >
              <div className="flex min-w-0 items-center gap-2">
                {expanded ? (
                  <ChevronDown className="h-4 w-4 shrink-0 text-slate-400" />
                ) : (
                  <ChevronRight className="h-4 w-4 shrink-0 text-slate-400" />
                )}
                <span className={`shrink-0 rounded border px-2 py-0.5 text-[11px] font-medium ${meta.className}`}>
                  {meta.label}
                </span>
                {run.trigger === "auto" && (
                  <span className="shrink-0 rounded bg-slate-800 px-1.5 py-0.5 text-[10px] text-slate-400">
                    后台定时
                  </span>
                )}
                <span className="truncate text-xs font-medium text-white">{run.summaryText}</span>
              </div>

              <div className="flex shrink-0 items-center gap-2.5 text-[11px] text-slate-400">
                {run.createdCardsCount > 0 && (
                  <span className="rounded bg-emerald-500/15 px-1.5 py-0.5 text-emerald-300">
                    +{run.createdCardsCount} 张卡片
                  </span>
                )}
                {run.failedCount > 0 && (
                  <span className="rounded bg-rose-500/15 px-1.5 py-0.5 text-rose-300">
                    失败 {run.failedCount}
                  </span>
                )}
                {run.model && <span className="font-mono text-slate-500">{run.model}</span>}
                <span className="inline-flex items-center gap-1 font-mono">
                  <Clock className="h-3 w-3" />
                  {formatDateTime(run.finishedAt)} ({durationSec}s)
                </span>
              </div>
            </button>

            {expanded && (
              <div className="divide-y divide-slate-800/70 border-t border-slate-800 bg-slate-950/60">
                {run.outputs.length === 0 ? (
                  <div className="px-4 py-3 text-xs text-slate-500">
                    本轮未产生新的可展示条目。
                  </div>
                ) : (
                  run.outputs.map((item, i) => (
                    <div
                      key={`${run.id}-${item.kind}-${item.id}-${i}`}
                      className="flex flex-wrap items-start justify-between gap-2 px-4 py-2.5 text-xs hover:bg-slate-900/60"
                    >
                      <div className="flex min-w-0 flex-1 items-start gap-2">
                        {item.kind === "conversation" ? (
                          <MessageSquare className="mt-0.5 h-3.5 w-3.5 shrink-0 text-indigo-400" />
                        ) : item.kind === "knowledge" ? (
                          <BookOpen className="mt-0.5 h-3.5 w-3.5 shrink-0 text-emerald-400" />
                        ) : (
                          <Brain className="mt-0.5 h-3.5 w-3.5 shrink-0 text-purple-400" />
                        )}
                        <div className="min-w-0 flex-1">
                          <div className="flex flex-wrap items-center gap-1.5">
                            {item.projectName && (
                              <span className="rounded bg-slate-800 px-1.5 py-0.5 text-[10px] text-slate-300">
                                {item.projectName}
                              </span>
                            )}
                            {item.badge && (
                              <span
                                className={`rounded border px-1.5 py-0.5 text-[10px] ${
                                  item.kind === "knowledge"
                                    ? knowledgeTypeLabel(item.badge as KnowledgeType).className
                                    : "border-slate-700 bg-slate-900 text-indigo-200"
                                }`}
                              >
                                {item.kind === "knowledge"
                                  ? knowledgeTypeLabel(item.badge as KnowledgeType).label
                                  : item.badge}
                              </span>
                            )}
                            {item.valueScore && (
                              <span className="inline-flex items-center gap-0.5 text-[10px] text-amber-300">
                                <Star className="h-2.5 w-2.5 fill-amber-300" />
                                {item.valueScore}/5
                              </span>
                            )}
                            <span className="font-medium text-slate-100">{item.title}</span>
                          </div>
                          {item.subtitle && (
                            <p className="mt-0.5 line-clamp-2 text-[11px] text-slate-400">
                              {item.subtitle}
                            </p>
                          )}
                        </div>
                      </div>

                      <div className="flex shrink-0 items-center gap-1.5">
                        {item.kind === "conversation" && (
                          <button
                            type="button"
                            onClick={() => onOpenConversation(item.id)}
                            className="rounded border border-slate-700 bg-slate-800 px-2 py-0.5 text-[11px] text-slate-200 hover:border-indigo-500/60 hover:text-white"
                          >
                            查看对话
                          </button>
                        )}
                        {item.kind === "knowledge" && (
                          <>
                            {item.status === "approved" ? (
                              <span className="inline-flex items-center gap-1 rounded bg-emerald-500/15 px-2 py-0.5 text-[11px] text-emerald-300">
                                <CheckCircle2 className="h-3 w-3" />
                                已内化
                              </span>
                            ) : (
                              <button
                                type="button"
                                disabled={approvingId === Number(item.id)}
                                onClick={async () => {
                                  const num = Number(item.id);
                                  if (!Number.isInteger(num)) return;
                                  setApprovingId(num);
                                  try {
                                    await onApproveKnowledge(num);
                                  } finally {
                                    setApprovingId(null);
                                  }
                                }}
                                className="inline-flex items-center gap-1 rounded bg-emerald-600 px-2 py-0.5 text-[11px] font-medium text-white hover:bg-emerald-500 disabled:opacity-40"
                              >
                                <CheckCircle2 className="h-3 w-3" />
                                审核内化
                              </button>
                            )}
                            <button
                              type="button"
                              onClick={onOpenKnowledge}
                              className="rounded border border-slate-700 px-2 py-0.5 text-[11px] text-slate-300 hover:bg-slate-800"
                            >
                              知识库
                            </button>
                          </>
                        )}
                      </div>
                    </div>
                  ))
                )}
              </div>
            )}
          </div>
        );
      })}
    </div>
  );
}
