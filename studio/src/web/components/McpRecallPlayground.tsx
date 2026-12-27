import { Check, Copy, Radio, Search, Sparkles } from "lucide-react";
import { useState } from "react";
import type { MemoryRecallResult } from "../../shared/types";
import { api } from "../api";
import { SafeMarkdown } from "./SafeMarkdown";

interface McpRecallPlaygroundProps {
  projects: Array<{ id: number; displayName: string }>;
  approvedCardsCount: number;
  draftCardsCount: number;
}

export function McpRecallPlayground({
  projects,
  approvedCardsCount,
  draftCardsCount,
}: McpRecallPlaygroundProps) {
  const [query, setQuery] = useState("");
  const [projectQuery, setProjectQuery] = useState("");
  const [includeDrafts, setIncludeDrafts] = useState(approvedCardsCount === 0 && draftCardsCount > 0);
  const [tokenBudget, setTokenBudget] = useState(3500);
  const [loading, setLoading] = useState(false);
  const [result, setResult] = useState<MemoryRecallResult | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);

  const runRecall = async (overrideQuery?: string) => {
    const q = (overrideQuery ?? query).trim();
    if (!q) return;
    if (overrideQuery !== undefined) setQuery(overrideQuery);
    setLoading(true);
    setError(null);
    try {
      const res = await api.recallMemory({
        query: q,
        projectQuery: projectQuery || undefined,
        tokenBudget,
        includeDrafts,
      });
      setResult(res);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setLoading(false);
    }
  };

  const handleCopy = async () => {
    if (!result) return;
    await navigator.clipboard.writeText(result.markdown);
    setCopied(true);
    setTimeout(() => setCopied(false), 1800);
  };

  const sampleQueries = [
    "SQLite",
    "架构设计",
    "报错 排查",
    ...(projects.slice(0, 2).map((p) => p.displayName)),
  ];

  return (
    <section className="space-y-3 rounded-xl border border-emerald-500/30 bg-slate-900/70 p-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <div className="flex items-center gap-2 text-sm font-semibold text-white">
            <Radio className="h-4 w-4 text-emerald-400" />
            MCP 实时召回测试器（验证“喂回给 Cursor / Codex”的真实效果）
          </div>
          <p className="mt-0.5 text-xs text-slate-400">
            与 MCP 工具 <code className="text-emerald-300">recall_memory</code> 共用完全相同的检索逻辑：输入你想问新对话的问题，实时预览 AI 会拿到的长期记忆与原始证据包。
          </p>
        </div>
        <div className="flex items-center gap-2 text-[11px]">
          <span className="rounded-md border border-emerald-500/30 bg-emerald-500/10 px-2 py-0.5 text-emerald-300">
            已内化卡片：{approvedCardsCount}
          </span>
          {draftCardsCount > 0 && (
            <span className="rounded-md border border-amber-500/30 bg-amber-500/10 px-2 py-0.5 text-amber-300">
              草稿待审：{draftCardsCount}
            </span>
          )}
        </div>
      </div>

      <div className="flex flex-wrap items-center gap-2">
        <div className="relative min-w-[240px] flex-1">
          <Search className="pointer-events-none absolute top-2.5 left-3 h-3.5 w-3.5 text-slate-500" />
          <input
            type="text"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter") {
                e.preventDefault();
                void runRecall();
              }
            }}
            placeholder="模拟在新对话里提问，例如：WAF 告警降噪 / SQLite 大文件读取 / 鉴权方案..."
            className="w-full rounded-lg border border-slate-700 bg-slate-950 py-1.5 pr-3 pl-8 text-xs text-slate-100 placeholder:text-slate-500 focus:border-emerald-500 focus:outline-none"
          />
        </div>

        <select
          value={projectQuery}
          onChange={(e) => setProjectQuery(e.target.value)}
          className="max-w-[180px] rounded-lg border border-slate-700 bg-slate-950 px-2.5 py-1.5 text-xs text-slate-200"
        >
          <option value="">全部工程范围</option>
          {projects.slice(0, 60).map((p) => (
            <option key={p.id} value={p.displayName}>
              {p.displayName}
            </option>
          ))}
        </select>

        <select
          value={tokenBudget}
          onChange={(e) => setTokenBudget(Number(e.target.value))}
          className="rounded-lg border border-slate-700 bg-slate-950 px-2 py-1.5 text-xs text-slate-200"
          title="喂给 AI 的 Token 预算上限"
        >
          <option value={1500}>~1500 tokens</option>
          <option value={3500}>~3500 tokens</option>
          <option value={6000}>~6000 tokens</option>
        </select>

        <label className="flex cursor-pointer items-center gap-1.5 text-xs text-slate-300">
          <input
            type="checkbox"
            checked={includeDrafts}
            onChange={(e) => setIncludeDrafts(e.target.checked)}
            className="h-3.5 w-3.5 rounded border-slate-600 bg-slate-950 accent-emerald-500"
          />
          <span>含草稿卡片预览</span>
        </label>

        <button
          type="button"
          disabled={loading || !query.trim()}
          onClick={() => void runRecall()}
          className="inline-flex items-center gap-1.5 rounded-lg bg-emerald-600 px-3.5 py-1.5 text-xs font-medium text-white hover:bg-emerald-500 disabled:opacity-40"
        >
          <Sparkles className="h-3.5 w-3.5" />
          {loading ? "检索中..." : "测试召回"}
        </button>
      </div>

      {/* Quick sample chips */}
      <div className="flex flex-wrap items-center gap-1.5 text-[11px] text-slate-400">
        <span>试试搜索：</span>
        {sampleQueries.map((sq) => (
          <button
            key={sq}
            type="button"
            onClick={() => void runRecall(sq)}
            className="rounded-full border border-slate-700 bg-slate-950 px-2.5 py-0.5 text-slate-300 hover:border-emerald-500/50 hover:text-emerald-200"
          >
            {sq}
          </button>
        ))}
      </div>

      {error && (
        <div className="rounded-lg border border-rose-500/40 bg-rose-500/10 px-3 py-2 text-xs text-rose-300">
          {error}
        </div>
      )}

      {result && (
        <div className="space-y-2 rounded-lg border border-slate-800 bg-slate-950/90 p-3.5">
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-800 pb-2 text-xs">
            <div className="flex flex-wrap items-center gap-2">
              <span className="font-medium text-emerald-300">
                命中 {result.hitCards} 张知识卡片 · {result.hitConversations} 条历史会话证据
              </span>
              <span className="rounded bg-slate-800 px-2 py-0.5 font-mono text-[11px] text-slate-300">
                {result.charCount} 字 ≈ {result.estimatedTokens} tokens
              </span>
              {!result.includeDrafts && result.hitCards === 0 && draftCardsCount > 0 && (
                <span className="text-[11px] text-amber-300">
                  提示：你还有 {draftCardsCount} 张草稿未审核内化，默认 MCP 仅召回已内化卡片。
                </span>
              )}
            </div>
            <button
              type="button"
              onClick={() => void handleCopy()}
              className="inline-flex items-center gap-1 rounded border border-slate-700 bg-slate-800 px-2.5 py-1 text-[11px] text-slate-200 hover:bg-slate-700"
            >
              {copied ? <Check className="h-3 w-3 text-emerald-400" /> : <Copy className="h-3 w-3" />}
              {copied ? "已复制上下文包" : "复制粘贴给任意 AI"}
            </button>
          </div>
          <div className="max-h-[420px] overflow-y-auto pr-1">
            <SafeMarkdown content={result.markdown} />
          </div>
        </div>
      )}
    </section>
  );
}
