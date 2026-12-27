import {
  Brain,
  Check,
  ChevronDown,
  ChevronRight,
  Copy,
  Edit3,
  Plus,
  Save,
  Sparkles,
} from "lucide-react";
import { useCallback, useEffect, useState } from "react";
import type { ProfileSnapshot } from "../../shared/types";
import { api } from "../api";
import { formatDateTime } from "../utils/format";
import { SafeMarkdown } from "./SafeMarkdown";

interface PersonalContextPanelProps {
  projects: Array<{ id: number; displayName: string }>;
  defaultExpanded?: boolean;
  onCaptured?: () => void;
}

export function PersonalContextPanel({
  projects,
  defaultExpanded = false,
  onCaptured,
}: PersonalContextPanelProps) {
  const [snapshot, setSnapshot] = useState<ProfileSnapshot | null>(null);
  const [expanded, setExpanded] = useState(defaultExpanded);
  const [quickAddOpen, setQuickAddOpen] = useState(false);

  const [manualRules, setManualRules] = useState("");
  const [compiledDraft, setCompiledDraft] = useState("");
  const [editingCompiled, setEditingCompiled] = useState(false);

  const [saving, setSaving] = useState(false);
  const [compiling, setCompiling] = useState(false);
  const [copied, setCopied] = useState(false);
  const [statusMsg, setStatusMsg] = useState<string | null>(null);

  // Quick capture state
  const [memTitle, setMemTitle] = useState("");
  const [memContent, setMemContent] = useState("");
  const [memType, setMemType] = useState<"thought" | "runbook" | "adr" | "pattern">("thought");
  const [memProjectId, setMemProjectId] = useState<number | "">("");
  const [capturing, setCapturing] = useState(false);

  const load = useCallback(async () => {
    try {
      const snap = await api.getProfile(14);
      setSnapshot(snap);
      setManualRules(snap.profile.manualRules);
      setCompiledDraft(snap.profile.aiCompiledProfile);
    } catch {
      /* ignore initial fetch error */
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const handleSaveManual = async () => {
    setSaving(true);
    setStatusMsg(null);
    try {
      const snap = await api.updateProfile({ manualRules });
      setSnapshot(snap);
      setStatusMsg("人工长期原则已保存（AI 重新编译画像时绝不会覆盖此栏）。");
    } catch (err) {
      setStatusMsg(err instanceof Error ? err.message : String(err));
    } finally {
      setSaving(false);
    }
  };

  const handleSaveCompiled = async () => {
    setSaving(true);
    setStatusMsg(null);
    try {
      const snap = await api.updateProfile({ aiCompiledProfile: compiledDraft });
      setSnapshot(snap);
      setEditingCompiled(false);
      setStatusMsg("AI 编译画像已手动微调保存。");
    } catch (err) {
      setStatusMsg(err instanceof Error ? err.message : String(err));
    } finally {
      setSaving(false);
    }
  };

  const handleCompile = async () => {
    setCompiling(true);
    setStatusMsg(null);
    setExpanded(true);
    try {
      const snap = await api.compileProfile();
      setSnapshot(snap);
      setCompiledDraft(snap.profile.aiCompiledProfile);
      setEditingCompiled(false);
      setStatusMsg("已根据你的活跃工程、高频标签与近期会话重新编译个人画像，并同步就绪于 MCP get_profile。");
    } catch (err) {
      setStatusMsg(err instanceof Error ? err.message : String(err));
    } finally {
      setCompiling(false);
    }
  };

  const handleCopyMarkdown = async () => {
    if (!snapshot) return;
    await navigator.clipboard.writeText(snapshot.combinedMarkdown);
    setCopied(true);
    setStatusMsg("已复制完整 USER_PROFILE.md，可直接粘贴给任意 AI 工具作为开场背景。");
    setTimeout(() => setCopied(false), 1800);
  };

  const handleCapture = async () => {
    if (!memTitle.trim() || !memContent.trim()) return;
    setCapturing(true);
    setStatusMsg(null);
    try {
      await api.captureMemory({
        type: memType,
        title: memTitle.trim(),
        content: memContent.trim(),
        projectId: memProjectId ? Number(memProjectId) : null,
      });
      setMemTitle("");
      setMemContent("");
      setQuickAddOpen(false);
      setStatusMsg("已写入个人记忆库并设为立即生效（Approved），MCP 与 Wiki 导出立即可用。");
      await load();
      onCaptured?.();
    } catch (err) {
      setStatusMsg(err instanceof Error ? err.message : String(err));
    } finally {
      setCapturing(false);
    }
  };

  const hasCompiled = Boolean(snapshot?.profile.aiCompiledProfile.trim());
  const hasManual = Boolean(snapshot?.profile.manualRules.trim());

  return (
    <div className="rounded-xl border border-violet-500/30 bg-gradient-to-r from-violet-950/30 via-slate-900/90 to-slate-900/90">
      {/* Compact Header Strip */}
      <div className="flex flex-wrap items-center justify-between gap-2 px-4 py-2.5">
        <button
          type="button"
          onClick={() => setExpanded((v) => !v)}
          className="flex min-w-0 items-center gap-2 text-left"
        >
          {expanded ? (
            <ChevronDown className="h-4 w-4 text-violet-300" />
          ) : (
            <ChevronRight className="h-4 w-4 text-violet-300" />
          )}
          <Brain className="h-4 w-4 text-violet-400" />
          <span className="text-xs font-semibold text-white">
            个人长期上下文画像 (USER_PROFILE.md)
          </span>
          <span className="hidden rounded bg-slate-800/90 px-1.5 py-0.5 text-[10px] text-slate-300 sm:inline">
            {hasManual ? "已设人工原则" : "待填人工原则"} ·{" "}
            {hasCompiled
              ? `画像更新于 ${formatDateTime(snapshot?.profile.compiledAt)}`
              : "尚未 AI 编译"}
          </span>
        </button>

        <div className="flex flex-wrap items-center gap-1.5">
          <button
            type="button"
            onClick={() => setQuickAddOpen((v) => !v)}
            className="inline-flex items-center gap-1 rounded-md border border-amber-500/40 bg-amber-500/15 px-2.5 py-1 text-[11px] font-medium text-amber-200 hover:bg-amber-500/25"
          >
            <Plus className="h-3 w-3" />
            随手记一条记忆
          </button>

          <button
            type="button"
            disabled={compiling}
            onClick={() => void handleCompile()}
            className="inline-flex items-center gap-1 rounded-md bg-violet-600 px-2.5 py-1 text-[11px] font-medium text-white hover:bg-violet-500 disabled:opacity-50"
          >
            <Sparkles className="h-3 w-3" />
            {compiling ? "编译中..." : hasCompiled ? "重新 AI 编译画像" : "AI 编译个人画像"}
          </button>

          <button
            type="button"
            disabled={!snapshot}
            onClick={() => void handleCopyMarkdown()}
            className="inline-flex items-center gap-1 rounded-md border border-slate-700 bg-slate-800/80 px-2.5 py-1 text-[11px] text-slate-200 hover:bg-slate-700 disabled:opacity-40"
          >
            {copied ? <Check className="h-3 w-3 text-emerald-400" /> : <Copy className="h-3 w-3" />}
            复制 USER_PROFILE.md
          </button>
        </div>
      </div>

      {statusMsg && (
        <div className="border-t border-slate-800/80 bg-slate-950/60 px-4 py-1.5 text-[11px] text-emerald-300">
          {statusMsg}
        </div>
      )}

      {/* Inline Quick Capture Drawer */}
      {quickAddOpen && (
        <div className="space-y-2.5 border-t border-slate-800 bg-slate-950/75 px-4 py-3 text-xs">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="font-medium text-amber-200">
              随手记一条结论 / 偏好 / 踩坑（与 MCP <code className="text-amber-300">capture_memory</code> 同源互通，立即生效）
            </span>
          </div>
          <div className="grid grid-cols-1 gap-2 sm:grid-cols-4">
            <input
              type="text"
              value={memTitle}
              onChange={(e) => setMemTitle(e.target.value)}
              placeholder="简短标题（如：本项目 SQL 必须参数化）"
              className="rounded-lg border border-slate-700 bg-slate-900 px-3 py-1.5 text-xs text-white sm:col-span-2"
            />
            <select
              value={memType}
              onChange={(e) =>
                setMemType(e.target.value as "thought" | "runbook" | "adr" | "pattern")
              }
              className="rounded-lg border border-slate-700 bg-slate-900 px-2.5 py-1.5 text-xs text-slate-200"
            >
              <option value="thought">随手记忆 / 偏好</option>
              <option value="runbook">排障踩坑 Runbook</option>
              <option value="adr">架构决策 ADR</option>
              <option value="pattern">可复用规范 Pattern</option>
            </select>
            <select
              value={memProjectId}
              onChange={(e) => setMemProjectId(e.target.value ? Number(e.target.value) : "")}
              className="rounded-lg border border-slate-700 bg-slate-900 px-2.5 py-1.5 text-xs text-slate-200"
            >
              <option value="">全局个人记忆</option>
              {projects.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.displayName}
                </option>
              ))}
            </select>
          </div>
          <textarea
            rows={3}
            value={memContent}
            onChange={(e) => setMemContent(e.target.value)}
            placeholder="写下你的结论、偏好、踩坑根因或规范约束（支持 Markdown）..."
            className="w-full rounded-lg border border-slate-700 bg-slate-900 p-2.5 font-mono text-xs text-slate-100"
          />
          <div className="flex justify-end gap-2">
            <button
              type="button"
              onClick={() => setQuickAddOpen(false)}
              className="rounded-md border border-slate-700 px-3 py-1 text-xs text-slate-300"
            >
              取消
            </button>
            <button
              type="button"
              disabled={capturing || !memTitle.trim() || !memContent.trim()}
              onClick={() => void handleCapture()}
              className="rounded-md bg-amber-600 px-3.5 py-1 text-xs font-medium text-white hover:bg-amber-500 disabled:opacity-40"
            >
              {capturing ? "写入中..." : "立即写入记忆库"}
            </button>
          </div>
        </div>
      )}

      {/* Expanded Dual-Layer Profile View */}
      {expanded && (
        <div className="grid grid-cols-1 gap-4 border-t border-slate-800 p-4 lg:grid-cols-2">
          {/* Left: Manual Rules (Protected) */}
          <div className="flex flex-col space-y-2 rounded-lg border border-slate-800 bg-slate-950/70 p-3.5">
            <div className="flex items-center justify-between">
              <div>
                <h4 className="text-xs font-semibold text-white">
                  人工长期原则与偏好（最高优先级）
                </h4>
                <p className="text-[11px] text-slate-400">
                  AI 永远不会覆盖此区域；每次 MCP <code className="text-slate-300">get_profile</code> 与 Wiki 导出都会置顶带上。
                </p>
              </div>
              <button
                type="button"
                disabled={saving}
                onClick={() => void handleSaveManual()}
                className="inline-flex items-center gap-1 rounded-md bg-indigo-600 px-2.5 py-1 text-[11px] font-medium text-white hover:bg-indigo-500 disabled:opacity-40"
              >
                <Save className="h-3 w-3" />
                保存原则
              </button>
            </div>
            <textarea
              rows={9}
              value={manualRules}
              onChange={(e) => setManualRules(e.target.value)}
              placeholder={"例如：\n- 全程简体中文交流，先给多角色分析与方案确认再改代码\n- 严禁拼接 SQL、严禁硬编码密钥、改动需清理无用旧逻辑\n- 常用技术栈：Node.js / TypeScript / Python / 安全运营自动化"}
              className="w-full flex-1 rounded-lg border border-slate-800 bg-slate-900 p-2.5 font-mono text-xs leading-relaxed text-slate-100 focus:border-indigo-500 focus:outline-none"
            />
          </div>

          {/* Right: AI Compiled Profile */}
          <div className="flex flex-col space-y-2 rounded-lg border border-slate-800 bg-slate-950/70 p-3.5">
            <div className="flex items-center justify-between">
              <div>
                <h4 className="text-xs font-semibold text-white">
                  AI 自动编译画像（跨工具事实提炼）
                </h4>
                <p className="text-[11px] text-slate-400">
                  基于你的活跃多会话工程、高频标签与近期会话主题自动生成，支持随时微调。
                </p>
              </div>
              {hasCompiled && (
                <button
                  type="button"
                  onClick={() => setEditingCompiled((v) => !v)}
                  className="inline-flex items-center gap-1 rounded-md border border-slate-700 px-2 py-1 text-[11px] text-slate-300 hover:bg-slate-800"
                >
                  <Edit3 className="h-3 w-3" />
                  {editingCompiled ? "预览" : "微调"}
                </button>
              )}
            </div>

            {editingCompiled ? (
              <div className="flex flex-1 flex-col gap-2">
                <textarea
                  rows={8}
                  value={compiledDraft}
                  onChange={(e) => setCompiledDraft(e.target.value)}
                  className="w-full flex-1 rounded-lg border border-slate-800 bg-slate-900 p-2.5 font-mono text-xs text-slate-100 focus:border-violet-500 focus:outline-none"
                />
                <div className="flex justify-end">
                  <button
                    type="button"
                    disabled={saving}
                    onClick={() => void handleSaveCompiled()}
                    className="rounded-md bg-violet-600 px-3 py-1 text-[11px] font-medium text-white hover:bg-violet-500"
                  >
                    保存微调
                  </button>
                </div>
              </div>
            ) : hasCompiled ? (
              <div className="max-h-72 overflow-y-auto rounded-lg border border-slate-800/70 bg-slate-900/70 p-3">
                <SafeMarkdown content={snapshot!.profile.aiCompiledProfile} />
              </div>
            ) : (
              <div className="flex flex-1 flex-col items-center justify-center rounded-lg border border-dashed border-slate-800 py-10 text-center text-xs text-slate-400">
                <p>尚未编译个人画像。</p>
                <p className="mt-1 text-[11px] text-slate-500">
                  点击右上角「AI 编译个人画像」，自动从你 1,400+ 条历史会话中提炼长期上下文。
                </p>
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
