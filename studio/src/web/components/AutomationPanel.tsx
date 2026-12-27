import { Clock, Play, Save, ShieldCheck, Sparkles } from "lucide-react";
import { useCallback, useEffect, useState } from "react";
import type { AutomationConfig, AutomationStatus } from "../../shared/types";
import { api } from "../api";
import { formatDateTime } from "../utils/format";

interface Props {
  onFeedback: (msg: string | null, err: string | null) => void;
}

export function AutomationPanel({ onFeedback }: Props) {
  const [status, setStatus] = useState<AutomationStatus | null>(null);
  const [draft, setDraft] = useState<AutomationConfig | null>(null);
  const [saving, setSaving] = useState(false);
  const [runningNow, setRunningNow] = useState(false);
  const [sanitizing, setSanitizing] = useState(false);

  const loadStatus = useCallback(async (syncDraft = false) => {
    try {
      const next = await api.getAutomationStatus();
      setStatus(next);
      if (syncDraft) setDraft(next.config);
    } catch (err) {
      onFeedback(null, err instanceof Error ? err.message : String(err));
    }
  }, [onFeedback]);

  useEffect(() => {
    void loadStatus(true);
  }, [loadStatus]);

  useEffect(() => {
    if (!status?.running) return;
    const timer = setInterval(() => {
      void loadStatus(false);
    }, 1500);
    return () => clearInterval(timer);
  }, [status?.running, loadStatus]);

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!draft) return;
    setSaving(true);
    onFeedback(null, null);
    try {
      const next = await api.updateAutomationConfig(draft);
      setStatus(next);
      setDraft(next.config);
      onFeedback(
        next.config.enabled
          ? `后台自动增量流水线已开启（每 ${next.config.intervalMinutes} 分钟自动执行）。`
          : "后台自动化策略与脱敏开关已保存。",
        null
      );
    } catch (err) {
      onFeedback(null, err instanceof Error ? err.message : String(err));
    } finally {
      setSaving(false);
    }
  };

  const handleRunNow = async () => {
    setRunningNow(true);
    onFeedback(null, null);
    try {
      const next = await api.runAutomationNow();
      setStatus(next);
      onFeedback("已触发一轮增量扫描与 AI 分析流水线，完成后自动刷新状态。", null);
    } catch (err) {
      onFeedback(null, err instanceof Error ? err.message : String(err));
    } finally {
      setRunningNow(false);
    }
  };

  const handleSanitizeIndex = async () => {
    setSanitizing(true);
    onFeedback(null, null);
    try {
      const res = await api.sanitizeConversationIndex();
      onFeedback(
        `历史索引噪音清洗完成：扫描 ${res.scanned} 条会话，净化 ${res.cleaned} 条（移除 ${(res.charsRemoved / 1024).toFixed(1)} KB 系统注入标签，耗时 ${res.durationMs}ms，原始文件未修改）。`,
        null
      );
    } catch (err) {
      onFeedback(null, err instanceof Error ? err.message : String(err));
    } finally {
      setSanitizing(false);
    }
  };

  if (!draft || !status) {
    return null;
  }

  return (
    <form
      onSubmit={(e) => void handleSave(e)}
      className="space-y-4 rounded-xl border border-slate-800 bg-slate-900/70 p-5"
    >
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h2 className="flex items-center gap-2 text-base font-semibold text-white">
            <Clock className="h-4 w-4 text-sky-400" />
            后台定时自动增量流水线 & 隐私清洗
          </h2>
          <p className="mt-0.5 text-xs text-slate-400">
            后台按间隔增量扫源、自动打标归类新会话；外发外部 LLM 前自动剔除 IDE 注入噪音并脱敏 API Key / Token / 私钥。
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            disabled={sanitizing}
            onClick={() => void handleSanitizeIndex()}
            className="inline-flex items-center gap-1.5 rounded-lg border border-slate-700 bg-slate-900 px-3 py-1.5 text-xs font-medium text-slate-200 hover:bg-slate-800 disabled:opacity-50"
          >
            <Sparkles className="h-3.5 w-3.5 text-amber-400" />
            {sanitizing ? "清洗中..." : "清洗历史索引噪音"}
          </button>
          <button
            type="button"
            disabled={runningNow || status.running}
            onClick={() => void handleRunNow()}
            className="inline-flex items-center gap-1.5 rounded-lg border border-sky-500/40 bg-sky-500/15 px-3 py-1.5 text-xs font-medium text-sky-200 hover:bg-sky-500/25 disabled:opacity-50"
          >
            <Play className="h-3.5 w-3.5" />
            {status.running ? "流水线运行中..." : "立即运行一轮"}
          </button>
          <button
            type="submit"
            disabled={saving}
            className="inline-flex items-center gap-1.5 rounded-lg bg-indigo-600 px-3 py-1.5 text-xs font-medium text-white hover:bg-indigo-500 disabled:opacity-50"
          >
            <Save className="h-3.5 w-3.5" />
            {saving ? "保存中..." : "保存自动化策略"}
          </button>
        </div>
      </div>

      <div className="grid grid-cols-1 gap-4 md:grid-cols-12">
        <label className="flex items-center gap-2.5 rounded-lg border border-slate-800 bg-slate-950/70 px-3 py-2.5 text-xs text-slate-200 md:col-span-4">
          <input
            type="checkbox"
            checked={draft.enabled}
            onChange={(e) => setDraft({ ...draft, enabled: e.target.checked })}
            className="h-4 w-4 rounded border-slate-600 bg-slate-900 accent-indigo-500"
          />
          <div>
            <div className="font-medium text-white">启用后台定时调度</div>
            <div className="text-[11px] text-slate-400">
              {status.running
                ? "当前正在执行..."
                : status.nextRunAt
                  ? `下次执行：${formatDateTime(status.nextRunAt)}`
                  : "已暂停（仍可点右侧手动执行）"}
            </div>
          </div>
        </label>

        <div className="md:col-span-3">
          <label className="mb-1 block text-xs text-slate-300">执行间隔（分钟）</label>
          <select
            value={draft.intervalMinutes}
            onChange={(e) => setDraft({ ...draft, intervalMinutes: Number(e.target.value) })}
            className="w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-xs text-slate-100"
          >
            <option value={15}>每 15 分钟</option>
            <option value={30}>每 30 分钟</option>
            <option value={60}>每 1 小时</option>
            <option value={180}>每 3 小时</option>
            <option value={360}>每 6 小时</option>
            <option value={720}>每 12 小时</option>
          </select>
        </div>

        <label className="flex items-center gap-2.5 rounded-lg border border-emerald-500/30 bg-emerald-500/5 px-3 py-2.5 text-xs text-emerald-200 md:col-span-5">
          <input
            type="checkbox"
            checked={draft.redactSecretsForLlm}
            onChange={(e) => setDraft({ ...draft, redactSecretsForLlm: e.target.checked })}
            className="h-4 w-4 rounded border-emerald-500/50 bg-slate-900 accent-emerald-500"
          />
          <div>
            <div className="flex items-center gap-1 font-medium text-emerald-300">
              <ShieldCheck className="h-3.5 w-3.5" />
              外发 LLM 前自动脱敏敏感凭证（推荐开启）
            </div>
            <div className="text-[11px] text-emerald-200/70">
              自动替换为 [REDACTED]，覆盖私钥、API Key、GitHub/AWS Token、JWT、URL 密码
            </div>
          </div>
        </label>
      </div>

      <div className="grid grid-cols-1 gap-3 md:grid-cols-3">
        <label className="flex items-center gap-2 rounded-lg border border-slate-800 bg-slate-950/50 px-3 py-2 text-xs text-slate-200">
          <input
            type="checkbox"
            checked={draft.autoScan}
            onChange={(e) => setDraft({ ...draft, autoScan: e.target.checked })}
            className="h-3.5 w-3.5 accent-indigo-500"
          />
          <span>增量扫描全部已启用数据源</span>
        </label>

        <div className="flex items-center justify-between gap-2 rounded-lg border border-slate-800 bg-slate-950/50 px-3 py-2 text-xs text-slate-200">
          <label className="flex items-center gap-2">
            <input
              type="checkbox"
              checked={draft.autoTag}
              onChange={(e) => setDraft({ ...draft, autoTag: e.target.checked })}
              className="h-3.5 w-3.5 accent-indigo-500"
            />
            <span>自动打标 & 归类</span>
          </label>
          <span className="flex items-center gap-1 text-[11px] text-slate-400">
            上限
            <input
              type="number"
              min={0}
              max={200}
              value={draft.maxTagPerRun}
              onChange={(e) => setDraft({ ...draft, maxTagPerRun: Number(e.target.value) })}
              className="w-14 rounded border border-slate-700 bg-slate-900 px-1.5 py-0.5 text-center text-xs text-white"
            />
          </span>
        </div>

        <div className="flex items-center justify-between gap-2 rounded-lg border border-slate-800 bg-slate-950/50 px-3 py-2 text-xs text-slate-200">
          <label className="flex items-center gap-2">
            <input
              type="checkbox"
              checked={draft.autoDistill}
              onChange={(e) => setDraft({ ...draft, autoDistill: e.target.checked })}
              className="h-3.5 w-3.5 accent-indigo-500"
            />
            <span>自动提炼高价值卡片 (≥4分)</span>
          </label>
          <span className="flex items-center gap-1 text-[11px] text-slate-400">
            上限
            <input
              type="number"
              min={0}
              max={100}
              value={draft.maxDistillPerRun}
              onChange={(e) => setDraft({ ...draft, maxDistillPerRun: Number(e.target.value) })}
              className="w-14 rounded border border-slate-700 bg-slate-900 px-1.5 py-0.5 text-center text-xs text-white"
            />
          </span>
        </div>
      </div>

      {(status.lastRunAt || status.lastError) && (
        <div className="rounded-lg border border-slate-800 bg-slate-950/70 px-3.5 py-2.5 text-xs text-slate-300">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="text-slate-400">
              最近运行：{status.lastRunAt ? formatDateTime(status.lastRunAt) : "—"}
              {status.lastTrigger ? `（${status.lastTrigger === "manual" ? "手动触发" : "定时调度"}）` : ""}
              {status.lastDurationMs != null ? ` · 耗时 ${(status.lastDurationMs / 1000).toFixed(1)}s` : ""}
            </span>
            {status.lastSummary && (
              <span className="font-mono text-[11px] text-slate-300">
                扫源 {status.lastSummary.sourcesScanned} · 变更文件 {status.lastSummary.filesScanned} · 更新会话{" "}
                {status.lastSummary.conversationsUpserted} · 打标 {status.lastSummary.tagged} · 提炼{" "}
                {status.lastSummary.distilled} · 脱敏 {status.lastSummary.secretsRedacted}
              </span>
            )}
          </div>
          {status.lastError && (
            <div className="mt-1.5 text-[11px] text-rose-300">上次异常：{status.lastError}</div>
          )}
        </div>
      )}
    </form>
  );
}
