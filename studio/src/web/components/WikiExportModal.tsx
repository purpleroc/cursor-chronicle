import { CheckCircle2, FolderOpen, FolderOutput, X } from "lucide-react";
import { useEffect, useState } from "react";
import type { WikiExportResult } from "../../shared/types";
import { api } from "../api";
import { DirectoryPickerModal } from "./DirectoryPickerModal";

interface WikiExportModalProps {
  open: boolean;
  defaultDir: string | null;
  onClose: () => void;
  onExported: (result: WikiExportResult) => void;
}

export function WikiExportModal({
  open,
  defaultDir,
  onClose,
  onExported,
}: WikiExportModalProps) {
  const [targetDir, setTargetDir] = useState(defaultDir || "~/Documents/Chronicle-Wiki");
  const [includeDrafts, setIncludeDrafts] = useState(true);
  const [pickerOpen, setPickerOpen] = useState(false);
  const [exporting, setExporting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<WikiExportResult | null>(null);

  useEffect(() => {
    if (open) {
      setTargetDir(defaultDir || "~/Documents/Chronicle-Wiki");
      setError(null);
      setResult(null);
    }
  }, [open, defaultDir]);

  if (!open) return null;

  const handleExport = async () => {
    if (!targetDir.trim()) return;
    setExporting(true);
    setError(null);
    try {
      const res = await api.exportWiki({
        targetDir: targetDir.trim(),
        includeDrafts,
      });
      setResult(res);
      onExported(res);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setExporting(false);
    }
  };

  return (
    <>
      <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-4 backdrop-blur-xs">
        <div className="w-full max-w-xl rounded-2xl border border-slate-700 bg-slate-900 shadow-2xl">
          <div className="flex items-center justify-between border-b border-slate-800 px-5 py-4">
            <div className="flex items-center gap-2">
              <FolderOutput className="h-4 w-4 text-emerald-400" />
              <h3 className="text-sm font-semibold text-white">
                一键导出本地 Markdown 知识库目录
              </h3>
            </div>
            <button
              type="button"
              onClick={onClose}
              className="rounded-lg p-1 text-slate-400 hover:bg-slate-800 hover:text-white"
            >
              <X className="h-4 w-4" />
            </button>
          </div>

          <div className="space-y-4 p-5 text-xs">
            <p className="leading-relaxed text-slate-300">
              将所有工程的<strong className="text-white">演进总结、全量会话标题目录、按月清单与知识卡片</strong>一次性导出为干净的 Markdown 文件夹，可直接用 Obsidian / VS Code / Typora 翻阅，也可随时作为 AI 上下文引用。
            </p>

            <div>
              <label className="mb-1.5 block font-medium text-slate-300">
                导出目标目录（若末级目录不存在会自动创建）
              </label>
              <div className="flex gap-2">
                <input
                  type="text"
                  value={targetDir}
                  onChange={(e) => setTargetDir(e.target.value)}
                  placeholder="~/Documents/Chronicle-Wiki"
                  className="flex-1 rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 font-mono text-xs text-slate-100 focus:border-emerald-500 focus:outline-none"
                />
                <button
                  type="button"
                  onClick={() => setPickerOpen(true)}
                  className="inline-flex items-center gap-1.5 rounded-lg border border-slate-700 bg-slate-800 px-3 py-2 text-xs text-slate-200 hover:bg-slate-700"
                >
                  <FolderOpen className="h-3.5 w-3.5" />
                  浏览选择
                </button>
              </div>
              <p className="mt-1 text-[11px] text-slate-500">
                安全保护：禁止导出到原始 Cursor / Codex / AI-Archive 数据源目录，绝不修改任何原始对话文件。
              </p>
            </div>

            <label className="flex items-center gap-2 text-slate-300">
              <input
                type="checkbox"
                checked={includeDrafts}
                onChange={(e) => setIncludeDrafts(e.target.checked)}
                className="rounded border-slate-600 bg-slate-950"
              />
              包含「待审核草稿 (Draft)」状态的项目总结与知识卡片（推荐开启）
            </label>

            <div className="rounded-lg border border-slate-800 bg-slate-950/80 p-3 font-mono text-[11px] leading-relaxed text-slate-400">
              <div>{targetDir.trim() || "~/Documents/Chronicle-Wiki"}/</div>
              <div>├── USER_PROFILE.md <span className="text-slate-500"># 个人长期上下文画像（人工原则 + AI 编译画像）</span></div>
              <div>├── README.md <span className="text-slate-500"># 总览索引（按工程 + 按月导航表）</span></div>
              <div>├── projects/*.md <span className="text-slate-500"># 每工程一份：定位 + 总结 + 全量会话标题清单</span></div>
              <div>├── by-month/YYYY-MM.md <span className="text-slate-500"># 按月全量会话标题清单（周报/月报神器）</span></div>
              <div>└── knowledge/ <span className="text-slate-500"># runbooks.md / adrs.md / patterns.md / thoughts.md</span></div>
            </div>

            {error && (
              <div className="rounded-lg border border-rose-500/40 bg-rose-500/10 px-3 py-2 text-rose-300">
                {error}
              </div>
            )}

            {result && (
              <div className="space-y-1 rounded-lg border border-emerald-500/40 bg-emerald-500/10 px-3.5 py-2.5 text-emerald-200">
                <div className="flex items-center gap-1.5 font-medium">
                  <CheckCircle2 className="h-4 w-4 text-emerald-400" />
                  导出成功！
                </div>
                <div className="font-mono text-[11px] text-emerald-300/90">{result.targetDir}</div>
                <div className="text-[11px] text-emerald-300/80">
                  已写入 {result.projectFiles} 份工程档案、{result.monthFiles} 份月度清单、
                  {result.knowledgeFiles} 份知识汇总，共涵盖 {result.totalConversations} 条会话与{" "}
                  {result.totalCards} 张知识卡片。
                </div>
              </div>
            )}
          </div>

          <div className="flex items-center justify-end gap-2 border-t border-slate-800 px-5 py-3.5">
            <button
              type="button"
              onClick={onClose}
              className="rounded-lg border border-slate-700 px-3.5 py-1.5 text-xs text-slate-300 hover:bg-slate-800"
            >
              关闭
            </button>
            <button
              type="button"
              disabled={exporting || !targetDir.trim()}
              onClick={() => void handleExport()}
              className="inline-flex items-center gap-1.5 rounded-lg bg-emerald-600 px-4 py-1.5 text-xs font-medium text-white hover:bg-emerald-500 disabled:opacity-50"
            >
              <FolderOutput className="h-3.5 w-3.5" />
              {exporting ? "正在导出..." : result ? "重新导出刷新" : "立即导出全部总结"}
            </button>
          </div>
        </div>
      </div>

      <DirectoryPickerModal
        open={pickerOpen}
        title="选择 Markdown 知识库导出目录"
        onClose={() => setPickerOpen(false)}
        onSelect={(selected) => {
          setTargetDir(selected);
          setPickerOpen(false);
        }}
      />
    </>
  );
}
