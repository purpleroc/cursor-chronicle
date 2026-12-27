import type { KnowledgeType, SourceKind, SourceTool } from "../../shared/types";

export function formatDateTime(ms: number | null | undefined): string {
  if (!ms) return "-";
  const d = new Date(ms);
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

export function formatDateKey(ms: number): string {
  const d = new Date(ms);
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

export function formatTimeOnly(ms: number): string {
  const d = new Date(ms);
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

export function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
}

export function toolBadgeStyle(tool: SourceTool): { label: string; className: string } {
  switch (tool) {
    case "cursor":
      return { label: "Cursor", className: "bg-sky-500/15 text-sky-300 border-sky-500/30" };
    case "codex":
      return { label: "Codex", className: "bg-emerald-500/15 text-emerald-300 border-emerald-500/30" };
    case "chatgpt":
      return { label: "ChatGPT", className: "bg-teal-500/15 text-teal-300 border-teal-500/30" };
    case "claude-code":
      return { label: "Claude", className: "bg-amber-500/15 text-amber-300 border-amber-500/30" };
    default:
      return { label: "Markdown", className: "bg-slate-500/15 text-slate-300 border-slate-500/30" };
  }
}

export function sourceKindLabel(kind: SourceKind | null): string {
  switch (kind) {
    case "cursor-chronicle":
      return "Cursor Chronicle 仓库";
    case "codex-home":
      return "Codex 本地目录 (~/.codex)";
    case "ai-archive":
      return "AI-Archive 归档 (Codex/ChatGPT)";
    case "markdown-dir":
      return "通用 Markdown 目录";
    default:
      return "未识别";
  }
}

export function tagBadgeClass(tag: string | null): string {
  switch (tag) {
    case "排障":
      return "bg-rose-500/15 text-rose-300 border-rose-500/30";
    case "需求开发":
      return "bg-indigo-500/15 text-indigo-300 border-indigo-500/30";
    case "架构重构":
      return "bg-violet-500/15 text-violet-300 border-violet-500/30";
    case "安全审计":
      return "bg-amber-500/15 text-amber-300 border-amber-500/30";
    case "技术调研":
      return "bg-cyan-500/15 text-cyan-300 border-cyan-500/30";
    case "配置运维":
      return "bg-teal-500/15 text-teal-300 border-teal-500/30";
    case "闲聊问答":
      return "bg-slate-500/15 text-slate-300 border-slate-500/30";
    default:
      return "bg-slate-700/40 text-slate-300 border-slate-600/40";
  }
}

export function knowledgeTypeLabel(type: KnowledgeType): { label: string; className: string } {
  switch (type) {
    case "runbook":
      return { label: "排障 Runbook", className: "bg-rose-500/15 text-rose-300 border-rose-500/30" };
    case "adr":
      return { label: "架构决策 ADR", className: "bg-violet-500/15 text-violet-300 border-violet-500/30" };
    case "pattern":
      return { label: "规范 / Pattern", className: "bg-cyan-500/15 text-cyan-300 border-cyan-500/30" };
    case "project_summary":
      return { label: "项目时间线总结", className: "bg-emerald-500/15 text-emerald-300 border-emerald-500/30" };
    case "thought":
      return { label: "随手记忆 / 偏好", className: "bg-amber-500/15 text-amber-300 border-amber-500/30" };
  }
}
