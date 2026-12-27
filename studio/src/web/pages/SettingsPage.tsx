import { Check, Copy, Play, Save, SlidersHorizontal, Terminal } from "lucide-react";
import { useCallback, useEffect, useState } from "react";
import type {
  BatchAnalysisStatus,
  LlmConfigPublic,
  LlmProfilePublic,
} from "../../shared/types";
import { api } from "../api";
import { AutomationPanel } from "../components/AutomationPanel";
import { BatchProgressCard } from "../components/BatchProgressCard";
import { LlmProfilesPanel } from "../components/LlmProfilesPanel";

interface Props {
  profiles: LlmProfilePublic[];
  onProfilesChange: (profiles: LlmProfilePublic[]) => void;
}

export function SettingsPage({ profiles, onProfilesChange }: Props) {
  const [dbPath, setDbPath] = useState("");
  const [mcpSnippets, setMcpSnippets] = useState<{
    cursor: string;
    codex: string;
    claudeCode: string;
  } | null>(null);

  const [concurrency, setConcurrency] = useState(3);
  const [minCharsForAi, setMinCharsForAi] = useState(240);
  const [skipProjectsInput, setSkipProjectsInput] = useState("");
  const [savingOptions, setSavingOptions] = useState(false);

  const [batchLimit, setBatchLimit] = useState<number | "all">("all");
  const [batchStatus, setBatchStatus] = useState<BatchAnalysisStatus | null>(null);
  const [cancellingBatch, setCancellingBatch] = useState(false);

  const [copiedKey, setCopiedKey] = useState<string | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const loadSettings = useCallback(async () => {
    const [res, batch] = await Promise.all([api.getSettings(), api.getBatchStatus()]);
    onProfilesChange(res.profiles);
    setDbPath(res.dbPath);
    setMcpSnippets(res.mcpSnippets);
    setConcurrency(res.llm.concurrency);
    setMinCharsForAi(res.llm.minCharsForAi);
    setSkipProjectsInput(res.llm.skipProjects.join(", "));
    setBatchStatus(batch);
  }, [onProfilesChange]);

  useEffect(() => {
    void loadSettings();
  }, [loadSettings]);

  useEffect(() => {
    if (!batchStatus?.running) return;
    const timer = setInterval(() => {
      void api.getBatchStatus().then(setBatchStatus);
    }, 1500);
    return () => clearInterval(timer);
  }, [batchStatus?.running]);

  const handleProfilesUpdated = (nextProfiles: LlmProfilePublic[], _llm: LlmConfigPublic) => {
    onProfilesChange(nextProfiles);
  };

  const handleSaveOptions = async (e: React.FormEvent) => {
    e.preventDefault();
    setSavingOptions(true);
    setError(null);
    setMessage(null);
    try {
      const skipProjects = skipProjectsInput
        .split(/[,，]/)
        .map((s) => s.trim())
        .filter(Boolean);
      await api.updateLlmOptions({
        concurrency,
        minCharsForAi,
        skipProjects,
      });
      setMessage("全局分析策略已保存（切换不同模型凭证时自动共享此策略）。");
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setSavingOptions(false);
    }
  };

  const handleStartBatch = async (mode: "tag" | "distill") => {
    setError(null);
    setMessage(null);
    try {
      if (batchLimit === "all") {
        const preview = await api.previewBatchAnalysis({ mode, onlyUnanalyzed: true });
        if (preview.pendingCount === 0) {
          setMessage("全库所有符合条件的会话都已处理完毕！");
          return;
        }
        const ok = window.confirm(
          `确认一键处理全库全部 ${preview.pendingCount} 条待处理会话？\n\n` +
            `• 当前凭证：${preview.profileName}\n` +
            `• 使用模型：${preview.model}（并发 ${preview.concurrency}）\n` +
            `\n支持随时点「停止任务」中断，已跑完的自动断点保存。`
        );
        if (!ok) return;
      }

      const status = await api.startBatchAnalysis({
        mode,
        limit: batchLimit,
        onlyUnanalyzed: true,
      });
      setBatchStatus(status);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  };

  const handleCancelBatch = async () => {
    setCancellingBatch(true);
    try {
      const status = await api.cancelBatchAnalysis();
      setBatchStatus(status);
    } finally {
      setCancellingBatch(false);
    }
  };

  const copySnippet = async (key: string, text: string) => {
    await navigator.clipboard.writeText(text);
    setCopiedKey(key);
    setTimeout(() => setCopiedKey(null), 1800);
  };

  return (
    <div className="space-y-6">
      {message && (
        <div className="rounded-xl border border-emerald-500/40 bg-emerald-500/10 px-4 py-2.5 text-xs text-emerald-300">
          {message}
        </div>
      )}
      {error && (
        <div className="rounded-xl border border-rose-500/40 bg-rose-500/10 px-4 py-2.5 text-xs text-rose-300">
          {error}
        </div>
      )}

      {/* Multi-Profile Manager */}
      <LlmProfilesPanel
        profiles={profiles}
        onUpdated={handleProfilesUpdated}
        onFeedback={(msg, err) => {
          setMessage(msg);
          setError(err);
        }}
      />

      {/* Global Shared Analysis Policy */}
      <form
        onSubmit={(e) => void handleSaveOptions(e)}
        className="space-y-3 rounded-xl border border-slate-800 bg-slate-900/70 p-5"
      >
        <div className="flex items-center justify-between gap-2">
          <div>
            <h2 className="flex items-center gap-2 text-base font-semibold text-white">
              <SlidersHorizontal className="h-4 w-4 text-slate-400" />
              全局分析与隐私策略
            </h2>
            <p className="mt-0.5 text-xs text-slate-400">
              所有凭证共享同一套并发数与隐私跳过规则，切换凭证时无需重复配置。
            </p>
          </div>
          <button
            type="submit"
            disabled={savingOptions}
            className="inline-flex items-center gap-1.5 rounded-lg border border-slate-700 bg-slate-800 px-3 py-1.5 text-xs font-medium text-slate-200 hover:bg-slate-700 disabled:opacity-50"
          >
            <Save className="h-3.5 w-3.5" />
            {savingOptions ? "保存中..." : "保存策略"}
          </button>
        </div>

        <div className="grid grid-cols-1 gap-4 md:grid-cols-12">
          <div className="md:col-span-2">
            <label className="mb-1 block text-xs text-slate-300">批量并发数 (1-8)</label>
            <input
              type="number"
              min={1}
              max={8}
              value={concurrency}
              onChange={(e) => setConcurrency(Number(e.target.value))}
              className="w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-xs text-slate-100"
            />
          </div>
          <div className="md:col-span-3">
            <label className="mb-1 block text-xs text-slate-300">最短 AI 分析字数</label>
            <input
              type="number"
              min={0}
              max={10000}
              value={minCharsForAi}
              onChange={(e) => setMinCharsForAi(Number(e.target.value))}
              className="w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-xs text-slate-100"
            />
          </div>
          <div className="md:col-span-7">
            <label className="mb-1 block text-xs text-slate-300">
              隐私跳过工程（逗号分隔，这些工程绝不发往外部模型）
            </label>
            <input
              type="text"
              value={skipProjectsInput}
              onChange={(e) => setSkipProjectsInput(e.target.value)}
              placeholder="例如：VulnGym, inner_search"
              className="w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-xs text-slate-100"
            />
          </div>
        </div>
      </form>

      {/* Background Auto-Pipeline & Privacy Sanitizer */}
      <AutomationPanel
        onFeedback={(msg, err) => {
          setMessage(msg);
          setError(err);
        }}
      />

      {/* Batch AI Runner */}
      <div className="space-y-3 rounded-xl border border-slate-800 bg-slate-900/70 p-5">
        <h2 className="text-base font-semibold text-white">一键全量 / 批量 AI 打标与知识提炼</h2>
        <p className="text-xs text-slate-400">
          使用当前启用凭证执行；自动包含未分析与缺少精炼主题的会话，跳过已提炼知识卡片、过短闲聊及隐私跳过工程，支持中途停止与断点续跑。
        </p>

        <div className="flex flex-wrap items-center gap-3">
          <label className="flex items-center gap-2 text-xs text-slate-300">
            处理范围
            <select
              value={batchLimit}
              onChange={(e) =>
                setBatchLimit(e.target.value === "all" ? "all" : Number(e.target.value))
              }
              className="rounded-lg border border-slate-700 bg-slate-950 px-2.5 py-1.5 text-xs text-white"
            >
              <option value="all">全部待处理会话 (不限)</option>
              <option value={30}>前 30 条</option>
              <option value={100}>前 100 条</option>
              <option value={300}>前 300 条</option>
            </select>
          </label>

          <button
            type="button"
            disabled={batchStatus?.running}
            onClick={() => void handleStartBatch("tag")}
            className="inline-flex items-center gap-1.5 rounded-lg bg-indigo-600 px-3.5 py-2 text-xs font-medium text-white hover:bg-indigo-500 disabled:opacity-50"
          >
            <Play className="h-3.5 w-3.5" />
            {batchLimit === "all" ? "一键全量打标 & 生成主题" : `批量打标 (${batchLimit} 条)`}
          </button>

          <button
            type="button"
            disabled={batchStatus?.running}
            onClick={() => void handleStartBatch("distill")}
            className="inline-flex items-center gap-1.5 rounded-lg border border-indigo-500/40 bg-indigo-500/15 px-3.5 py-2 text-xs font-medium text-indigo-200 hover:bg-indigo-500/25 disabled:opacity-50"
          >
            <Play className="h-3.5 w-3.5" />
            {batchLimit === "all"
              ? "一键全量提炼高价值知识 (≥4分)"
              : `批量提炼知识 (${batchLimit} 条)`}
          </button>
        </div>

        {batchStatus && (
          <BatchProgressCard
            status={batchStatus}
            cancelling={cancellingBatch}
            onCancel={() => void handleCancelBatch()}
          />
        )}
      </div>

      {/* MCP Server integration snippets */}
      {mcpSnippets && (
        <div className="space-y-4 rounded-xl border border-slate-800 bg-slate-900/70 p-5">
          <div>
            <h2 className="flex items-center gap-2 text-base font-semibold text-white">
              <Terminal className="h-4 w-4 text-emerald-400" />
              MCP 记忆服务接入（让 Cursor / Codex / Claude Code 自动召回你的内化知识）
            </h2>
            <p className="mt-0.5 text-xs text-slate-400">
              先在 <code className="text-slate-200">studio/</code> 目录执行{" "}
              <code className="text-slate-200">npm run build</code>，然后将下方配置贴入对应工具即可。本地索引库位置：
              <span className="ml-1 font-mono text-slate-300">{dbPath}</span>
            </p>
          </div>

          <SnippetBox
            title="Cursor (~/.cursor/mcp.json)"
            code={mcpSnippets.cursor}
            copied={copiedKey === "cursor"}
            onCopy={() => void copySnippet("cursor", mcpSnippets.cursor)}
          />
          <SnippetBox
            title="Codex (~/.codex/config.toml)"
            code={mcpSnippets.codex}
            copied={copiedKey === "codex"}
            onCopy={() => void copySnippet("codex", mcpSnippets.codex)}
          />
          <SnippetBox
            title="Claude Code (CLI 一键注册)"
            code={mcpSnippets.claudeCode}
            copied={copiedKey === "claude"}
            onCopy={() => void copySnippet("claude", mcpSnippets.claudeCode)}
          />
        </div>
      )}
    </div>
  );
}

function SnippetBox({
  title,
  code,
  copied,
  onCopy,
}: {
  title: string;
  code: string;
  copied: boolean;
  onCopy: () => void;
}) {
  return (
    <div className="rounded-lg border border-slate-800 bg-slate-950 p-3">
      <div className="mb-2 flex items-center justify-between">
        <span className="text-xs font-medium text-slate-300">{title}</span>
        <button
          type="button"
          onClick={onCopy}
          className="inline-flex items-center gap-1 rounded bg-slate-800 px-2 py-1 text-[11px] text-slate-200 hover:bg-slate-700"
        >
          {copied ? <Check className="h-3 w-3 text-emerald-400" /> : <Copy className="h-3 w-3" />}
          {copied ? "已复制" : "复制"}
        </button>
      </div>
      <pre className="overflow-x-auto font-mono text-xs text-emerald-300/90">{code}</pre>
    </div>
  );
}
