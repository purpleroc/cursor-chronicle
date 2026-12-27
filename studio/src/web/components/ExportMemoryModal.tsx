import { Check, Copy, FolderOutput, X } from "lucide-react";
import { useEffect, useState } from "react";
import type { ProjectMemoryFormat, ProjectSummary } from "../../shared/types";
import { api } from "../api";
import { DirectoryPickerModal } from "./DirectoryPickerModal";

interface ExportMemoryModalProps {
  project: ProjectSummary | null;
  onClose: () => void;
}

const FORMAT_OPTIONS: Array<{ id: ProjectMemoryFormat; label: string; hint: string }> = [
  { id: "agents-md", label: "AGENTS.md", hint: "Codex / 通用 AI Agent 自动加载" },
  { id: "claude-md", label: "CLAUDE.md", hint: "Claude Code 项目记忆规范" },
  { id: "cursor-mdc", label: ".cursor/rules/*.mdc", hint: "Cursor 规则文件" },
  { id: "prompt-pack", label: "上下文 Prompt 包", hint: "直接复制到网页版 AI 对话" },
];

export function ExportMemoryModal({ project, onClose }: ExportMemoryModalProps) {
  const [format, setFormat] = useState<ProjectMemoryFormat>("agents-md");
  const [includeDrafts, setIncludeDrafts] = useState(false);
  const [content, setContent] = useState("");
  const [filename, setFilename] = useState("");
  const [cardCount, setCardCount] = useState(0);
  const [loading, setLoading] = useState(false);
  const [copied, setCopied] = useState(false);
  const [pickerOpen, setPickerOpen] = useState(false);
  const [writeMsg, setWriteMsg] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!project) return;
    setLoading(true);
    setError(null);
    setWriteMsg(null);
    api
      .exportProjectMemory(project.id, format, includeDrafts)
      .then((res) => {
        setContent(res.content);
        setFilename(res.filename);
        setCardCount(res.cardCount);
      })
      .catch((err) => setError(err instanceof Error ? err.message : String(err)))
      .finally(() => setLoading(false));
  }, [project, format, includeDrafts]);

  if (!project) return null;

  const handleCopy = async () => {
    await navigator.clipboard.writeText(content);
    setCopied(true);
    setTimeout(() => setCopied(false), 1800);
  };

  const handleWriteToDir = async (dir: string) => {
    setPickerOpen(false);
    if (format === "prompt-pack") return;
    setError(null);
    setWriteMsg(null);
    try {
      const res = await api.writeProjectMemory(project.id, {
        format,
        targetDir: dir,
        includeDrafts,
      });
      setWriteMsg(`已写入：${res.writtenPath}`);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  };

  return (
    <>
      <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-4 backdrop-blur-xs">
        <div className="flex max-h-[88vh] w-full max-w-3xl flex-col overflow-hidden rounded-xl border border-slate-700 bg-slate-900 shadow-2xl">
          <div className="flex items-center justify-between border-b border-slate-800 px-5 py-3.5">
            <div>
              <h3 className="text-base font-semibold text-white">
                导出项目记忆 — {project.displayName}
              </h3>
              <p className="text-xs text-slate-400">
                将沉淀知识反哺给 Codex / Cursor / Claude Code 或网页版 AI（含 {cardCount} 条知识卡片）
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

          <div className="space-y-3 border-b border-slate-800 p-4">
            <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
              {FORMAT_OPTIONS.map((opt) => (
                <button
                  key={opt.id}
                  type="button"
                  onClick={() => setFormat(opt.id)}
                  className={`rounded-lg border p-2.5 text-left transition ${
                    format === opt.id
                      ? "border-indigo-500 bg-indigo-500/15 text-white"
                      : "border-slate-700 bg-slate-950/60 text-slate-300 hover:border-slate-600"
                  }`}
                >
                  <div className="text-xs font-semibold">{opt.label}</div>
                  <div className="mt-0.5 text-[11px] text-slate-400">{opt.hint}</div>
                </button>
              ))}
            </div>

            <label className="inline-flex cursor-pointer items-center gap-2 text-xs text-slate-300">
              <input
                type="checkbox"
                checked={includeDrafts}
                onChange={(e) => setIncludeDrafts(e.target.checked)}
                className="rounded border-slate-600 bg-slate-950"
              />
              包含尚未审核的草稿知识卡片 (Draft)
            </label>

            {error && (
              <div className="rounded-lg border border-rose-500/40 bg-rose-500/10 px-3 py-2 text-xs text-rose-300">
                {error}
              </div>
            )}
            {writeMsg && (
              <div className="rounded-lg border border-emerald-500/40 bg-emerald-500/10 px-3 py-2 text-xs text-emerald-300">
                {writeMsg}
              </div>
            )}
          </div>

          <div className="flex-1 overflow-y-auto bg-slate-950 p-4">
            {loading ? (
              <div className="py-12 text-center text-sm text-slate-400">正在生成预览...</div>
            ) : (
              <pre className="whitespace-pre-wrap font-mono text-xs leading-relaxed text-slate-200">
                {content}
              </pre>
            )}
          </div>

          <div className="flex flex-wrap items-center justify-between gap-2 border-t border-slate-800 px-5 py-3">
            <span className="font-mono text-xs text-slate-400">目标文件：{filename}</span>
            <div className="flex gap-2">
              {format !== "prompt-pack" && (
                <button
                  type="button"
                  onClick={() => setPickerOpen(true)}
                  className="inline-flex items-center gap-1.5 rounded-lg border border-slate-700 bg-slate-800 px-3 py-1.5 text-xs font-medium text-slate-200 hover:bg-slate-700"
                >
                  <FolderOutput className="h-3.5 w-3.5" />
                  选择项目目录写入
                </button>
              )}
              <button
                type="button"
                onClick={() => void handleCopy()}
                className="inline-flex items-center gap-1.5 rounded-lg bg-indigo-600 px-4 py-1.5 text-xs font-medium text-white hover:bg-indigo-500"
              >
                {copied ? <Check className="h-3.5 w-3.5" /> : <Copy className="h-3.5 w-3.5" />}
                {copied ? "已复制" : "一键复制内容"}
              </button>
            </div>
          </div>
        </div>
      </div>

      <DirectoryPickerModal
        open={pickerOpen}
        title="选择要写入记忆文件的本地工程根目录"
        initialPath={project.workspacePaths[0]}
        onClose={() => setPickerOpen(false)}
        onSelect={(dir) => void handleWriteToDir(dir)}
      />
    </>
  );
}
