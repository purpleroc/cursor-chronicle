import { ArrowRight, Check, RefreshCw, Sparkles, X } from "lucide-react";
import { useEffect, useState } from "react";
import type {
  AiConversationReassignSuggestion,
  ProjectSummary,
} from "../../shared/types";
import { api } from "../api";
import { formatDateTime, toolBadgeStyle } from "../utils/format";

interface BucketReassignModalProps {
  sourceProject: ProjectSummary | null;
  allProjects: ProjectSummary[];
  onClose: () => void;
  onApplied: (movedCount: number, bucketEmptied?: boolean) => void;
}

export function BucketReassignModal({
  sourceProject,
  allProjects,
  onClose,
  onApplied,
}: BucketReassignModalProps) {
  const [loading, setLoading] = useState(false);
  const [applying, setApplying] = useState(false);
  const [limit, setLimit] = useState(45);
  const [scannedCount, setScannedCount] = useState(0);
  const [remainingTotal, setRemainingTotal] = useState(0);
  const [totalMovedSession, setTotalMovedSession] = useState(0);
  const [modelUsed, setModelUsed] = useState("");
  const [suggestions, setSuggestions] = useState<AiConversationReassignSuggestion[]>([]);
  const [checkedMap, setCheckedMap] = useState<Record<string, boolean>>({});
  const [targetOverrides, setTargetOverrides] = useState<Record<string, number>>({});
  const [notice, setNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const runAiAnalyze = async (project: ProjectSummary, scanLimit: number) => {
    setLoading(true);
    setError(null);
    setNotice(null);
    setSuggestions([]);
    try {
      const res = await api.aiSuggestBucketReassign(project.id, scanLimit);
      setSuggestions(res.suggestions);
      setScannedCount(res.scannedCount);
      setRemainingTotal(res.remainingTotal);
      setModelUsed(res.model);

      const initialChecked: Record<string, boolean> = {};
      const initialTargets: Record<string, number> = {};
      for (const s of res.suggestions) {
        initialChecked[s.conversationId] = s.confidence === "high";
        initialTargets[s.conversationId] = s.targetProjectId;
      }
      setCheckedMap(initialChecked);
      setTargetOverrides(initialTargets);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    if (sourceProject) {
      setTotalMovedSession(0);
      setRemainingTotal(sourceProject.conversationCount);
      void runAiAnalyze(sourceProject, limit);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sourceProject?.id]);

  if (!sourceProject) return null;

  const targetChoices = allProjects.filter((p) => p.id !== sourceProject.id);
  const selectedMoves = suggestions
    .filter((s) => checkedMap[s.conversationId])
    .map((s) => ({
      conversationId: s.conversationId,
      targetProjectId: targetOverrides[s.conversationId] ?? s.targetProjectId,
    }));

  const handleApply = async () => {
    if (selectedMoves.length === 0) return;
    setApplying(true);
    setError(null);
    setNotice(null);
    try {
      const res = await api.reassignConversations(selectedMoves);
      const movedIdSet = new Set(selectedMoves.map((m) => m.conversationId));
      const nextSuggestions = suggestions.filter((s) => !movedIdSet.has(s.conversationId));
      const nextRemaining = Math.max(0, remainingTotal - res.moved);

      setSuggestions(nextSuggestions);
      setCheckedMap((prev) => {
        const next = { ...prev };
        for (const id of movedIdSet) delete next[id];
        return next;
      });
      setRemainingTotal(nextRemaining);
      setTotalMovedSession((prev) => prev + res.moved);

      const emptied = nextRemaining === 0;
      onApplied(res.moved, emptied);

      if (emptied) {
        onClose();
      } else {
        setNotice(
          `已成功归队 ${res.moved} 条并从列表移除，当前目录还剩 ${nextRemaining} 条会话。`
        );
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setApplying(false);
    }
  };

  const confidenceBadge = (c: "high" | "medium" | "low") => {
    if (c === "high") return "bg-emerald-500/15 text-emerald-300 border-emerald-500/30";
    if (c === "medium") return "bg-amber-500/15 text-amber-300 border-amber-500/30";
    return "bg-slate-600/20 text-slate-300 border-slate-600/40";
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-4 backdrop-blur-xs">
      <div className="flex max-h-[88vh] w-full max-w-4xl flex-col overflow-hidden rounded-xl border border-slate-700 bg-slate-900 shadow-2xl">
        <div className="flex items-center justify-between border-b border-slate-800 px-5 py-3.5">
          <div>
            <h3 className="flex items-center gap-2 text-base font-semibold text-white">
              <Sparkles className="h-4 w-4 text-indigo-400" />
              AI 会话级拆分归队 — {sourceProject.displayName}
              <span className="rounded-full bg-slate-800 px-2 py-0.5 font-mono text-xs text-slate-300">
                当前剩余 {remainingTotal} 条
              </span>
            </h3>
            <p className="mt-0.5 text-xs text-slate-400">
              已归队的会话会立即移出此列表（完整保留原时间线），可连续识别下一批直到拆分完毕。
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="rounded-lg p-1 text-slate-400 hover:bg-slate-800 hover:text-white"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-800 bg-slate-900/60 px-5 py-3 text-xs">
          <div className="flex items-center gap-2 text-slate-300">
            <span>本次分析最近</span>
            <input
              type="number"
              min={10}
              max={80}
              value={limit}
              onChange={(e) => setLimit(Number(e.target.value))}
              className="w-16 rounded border border-slate-700 bg-slate-950 px-2 py-1 text-xs text-white"
            />
            <span>条未归队会话</span>
            <button
              type="button"
              disabled={loading || remainingTotal === 0}
              onClick={() => void runAiAnalyze(sourceProject, limit)}
              className="inline-flex items-center gap-1 rounded-lg border border-indigo-500/40 bg-indigo-500/15 px-2.5 py-1 text-indigo-200 hover:bg-indigo-500/25 disabled:opacity-50"
            >
              <RefreshCw className={`h-3 w-3 ${loading ? "animate-spin" : ""}`} />
              {loading ? "AI 识别中..." : "识别下一批"}
            </button>
          </div>
          {!loading && scannedCount > 0 && (
            <span className="text-slate-400">
              本批扫描 {scannedCount} 条 · 待确认 {suggestions.length} 条
              {totalMovedSession > 0 ? ` · 本次已归队 ${totalMovedSession} 条` : ""}
              （{modelUsed}）
            </span>
          )}
        </div>

        {notice && (
          <div className="mx-5 mt-3 flex flex-wrap items-center justify-between gap-2 rounded-lg border border-emerald-500/40 bg-emerald-500/10 px-3 py-2 text-xs text-emerald-300">
            <span>{notice}</span>
            {remainingTotal > 0 && suggestions.length === 0 && (
              <button
                type="button"
                disabled={loading}
                onClick={() => void runAiAnalyze(sourceProject, limit)}
                className="rounded bg-emerald-600/30 px-2.5 py-1 font-medium text-emerald-200 hover:bg-emerald-600/40"
              >
                继续识别下一批 →
              </button>
            )}
          </div>
        )}

        {error && (
          <div className="mx-5 mt-3 rounded-lg border border-rose-500/40 bg-rose-500/10 px-3 py-2 text-xs text-rose-300">
            {error}
          </div>
        )}

        <div className="flex-1 overflow-y-auto p-4">
          {loading ? (
            <div className="py-16 text-center text-sm text-slate-400">
              AI 正在分析「{sourceProject.displayName}」中剩余会话的主题与工程匹配关系...
            </div>
          ) : suggestions.length === 0 ? (
            <div className="space-y-3 py-14 text-center text-sm text-slate-400">
              <div>
                {totalMovedSession > 0
                  ? `本批可归队会话已全部处理完成（累计归队 ${totalMovedSession} 条）。`
                  : "当前批次未发现可明确归队到其他工程的会话。"}
              </div>
              {remainingTotal > 0 && (
                <button
                  type="button"
                  onClick={() => void runAiAnalyze(sourceProject, limit)}
                  className="inline-flex items-center gap-1.5 rounded-lg border border-indigo-500/40 bg-indigo-500/15 px-3.5 py-1.5 text-xs font-medium text-indigo-200 hover:bg-indigo-500/25"
                >
                  <RefreshCw className="h-3.5 w-3.5" />
                  扫描剩余 {remainingTotal} 条中的下一批
                </button>
              )}
            </div>
          ) : (
            <div className="space-y-2">
              {suggestions.map((s) => {
                const tb = toolBadgeStyle(s.sourceTool);
                const checked = Boolean(checkedMap[s.conversationId]);
                return (
                  <div
                    key={s.conversationId}
                    className={`flex flex-wrap items-center justify-between gap-3 rounded-lg border p-3 text-xs ${
                      checked
                        ? "border-indigo-500/50 bg-indigo-950/20"
                        : "border-slate-800 bg-slate-950/60"
                    }`}
                  >
                    <div className="flex min-w-0 flex-1 items-start gap-2.5">
                      <input
                        type="checkbox"
                        checked={checked}
                        onChange={() =>
                          setCheckedMap((prev) => ({
                            ...prev,
                            [s.conversationId]: !prev[s.conversationId],
                          }))
                        }
                        className="mt-1 rounded border-slate-600 bg-slate-950"
                      />
                      <div className="min-w-0 flex-1">
                        <div className="flex flex-wrap items-center gap-1.5">
                          <span className={`rounded border px-1.5 py-0.5 text-[10px] ${tb.className}`}>
                            {tb.label}
                          </span>
                          <span
                            className={`rounded border px-1.5 py-0.5 text-[10px] ${confidenceBadge(s.confidence)}`}
                          >
                            {s.confidence === "high"
                              ? "高置信"
                              : s.confidence === "medium"
                                ? "中置信"
                                : "低置信"}
                          </span>
                          <span className="text-[11px] text-slate-500">
                            {formatDateTime(s.createdAt)}
                          </span>
                        </div>
                        <div className="mt-1 truncate font-medium text-white">{s.title}</div>
                        <div className="mt-0.5 text-[11px] text-slate-400">依据：{s.reason}</div>
                      </div>
                    </div>

                    <div className="flex shrink-0 items-center gap-2">
                      <ArrowRight className="h-3.5 w-3.5 text-slate-500" />
                      <select
                        value={targetOverrides[s.conversationId] ?? s.targetProjectId}
                        onChange={(e) =>
                          setTargetOverrides((prev) => ({
                            ...prev,
                            [s.conversationId]: Number(e.target.value),
                          }))
                        }
                        className="max-w-[180px] rounded-lg border border-slate-700 bg-slate-900 px-2.5 py-1.5 text-xs text-slate-100"
                      >
                        {targetChoices.map((p) => (
                          <option key={p.id} value={p.id}>
                            {p.displayName} ({p.conversationCount})
                          </option>
                        ))}
                      </select>
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>

        <div className="flex items-center justify-between border-t border-slate-800 px-5 py-3">
          <div className="flex items-center gap-3 text-xs text-slate-400">
            <span>已勾选 {selectedMoves.length} / {suggestions.length} 条</span>
            {suggestions.length > 0 && (
              <button
                type="button"
                onClick={() => {
                  const allSelected = selectedMoves.length === suggestions.length;
                  const next: Record<string, boolean> = {};
                  for (const s of suggestions) next[s.conversationId] = !allSelected;
                  setCheckedMap(next);
                }}
                className="text-indigo-400 hover:text-indigo-300"
              >
                {selectedMoves.length === suggestions.length ? "取消全选" : "全选"}
              </button>
            )}
          </div>
          <div className="flex gap-2">
            <button
              type="button"
              onClick={onClose}
              className="rounded-lg border border-slate-700 px-3 py-1.5 text-xs text-slate-300 hover:bg-slate-800"
            >
              {totalMovedSession > 0 ? "完成关闭" : "取消"}
            </button>
            <button
              type="button"
              disabled={applying || selectedMoves.length === 0}
              onClick={() => void handleApply()}
              className="inline-flex items-center gap-1.5 rounded-lg bg-indigo-600 px-4 py-1.5 text-xs font-medium text-white hover:bg-indigo-500 disabled:opacity-40"
            >
              <Check className="h-3.5 w-3.5" />
              {applying ? "归队中..." : `确认归队 (${selectedMoves.length})`}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
