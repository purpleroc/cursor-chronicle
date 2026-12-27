import { ChevronUp, Folder, FolderCheck, Search, X } from "lucide-react";
import { useEffect, useState } from "react";
import type { DirectoryBrowseResult, SourceKind } from "../../shared/types";
import { api } from "../api";
import { sourceKindLabel } from "../utils/format";

interface DirectoryPickerModalProps {
  open: boolean;
  title?: string;
  initialPath?: string;
  onClose: () => void;
  onSelect: (selectedPath: string, detectedKind: SourceKind | null) => void;
}

export function DirectoryPickerModal({
  open,
  title = "选择本地目录",
  initialPath,
  onClose,
  onSelect,
}: DirectoryPickerModalProps) {
  const [data, setData] = useState<DirectoryBrowseResult | null>(null);
  const [pathInput, setPathInput] = useState(initialPath || "");
  const [filter, setFilter] = useState("");
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const loadDir = async (target?: string) => {
    setLoading(true);
    setError(null);
    try {
      const res = await api.browseDirectory(target);
      setData(res);
      setPathInput(res.currentPath);
      setFilter("");
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    if (open) {
      void loadDir(initialPath || undefined);
    }
  }, [open, initialPath]);

  if (!open) return null;

  const visibleEntries = (data?.entries ?? []).filter((e) =>
    filter ? e.name.toLowerCase().includes(filter.toLowerCase()) : true
  );

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-4 backdrop-blur-xs">
      <div className="flex max-h-[85vh] w-full max-w-2xl flex-col overflow-hidden rounded-xl border border-slate-700 bg-slate-900 shadow-2xl">
        <div className="flex items-center justify-between border-b border-slate-800 px-5 py-3.5">
          <h3 className="text-base font-semibold text-white">{title}</h3>
          <button
            type="button"
            onClick={onClose}
            className="rounded-lg p-1 text-slate-400 hover:bg-slate-800 hover:text-white"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="space-y-3 border-b border-slate-800 bg-slate-900/60 p-4">
          {/* Quick shortcuts */}
          {data?.quickPaths && (
            <div className="flex flex-wrap gap-2">
              {data.quickPaths
                .filter((q) => q.exists)
                .map((q) => (
                  <button
                    key={q.path}
                    type="button"
                    onClick={() => void loadDir(q.path)}
                    className="rounded-md border border-slate-700 bg-slate-800/80 px-2.5 py-1 text-xs text-slate-200 hover:border-indigo-500/60 hover:text-white"
                  >
                    {q.label}
                  </button>
                ))}
            </div>
          )}

          {/* Path bar */}
          <form
            onSubmit={(e) => {
              e.preventDefault();
              void loadDir(pathInput);
            }}
            className="flex gap-2"
          >
            <button
              type="button"
              disabled={!data?.parentPath || loading}
              onClick={() => data?.parentPath && void loadDir(data.parentPath)}
              className="flex items-center gap-1 rounded-lg border border-slate-700 bg-slate-800 px-2.5 py-1.5 text-xs text-slate-300 hover:bg-slate-700 disabled:opacity-40"
              title="返回上级目录"
            >
              <ChevronUp className="h-4 w-4" />
              上级
            </button>
            <input
              type="text"
              value={pathInput}
              onChange={(e) => setPathInput(e.target.value)}
              placeholder="输入绝对路径或 ~/..."
              className="flex-1 rounded-lg border border-slate-700 bg-slate-950 px-3 py-1.5 font-mono text-xs text-slate-100 focus:border-indigo-500 focus:outline-none"
            />
            <button
              type="submit"
              className="rounded-lg bg-slate-800 px-3 py-1.5 text-xs font-medium text-slate-200 hover:bg-slate-700"
            >
              跳转
            </button>
          </form>

          {/* Filter & detected kind */}
          <div className="flex items-center justify-between gap-3">
            <div className="relative flex-1">
              <Search className="pointer-events-none absolute top-2 left-2.5 h-3.5 w-3.5 text-slate-500" />
              <input
                type="text"
                value={filter}
                onChange={(e) => setFilter(e.target.value)}
                placeholder="过滤当前目录下的子文件夹..."
                className="w-full rounded-lg border border-slate-800 bg-slate-950 py-1.5 pr-3 pl-8 text-xs text-slate-200 focus:border-indigo-500 focus:outline-none"
              />
            </div>
            {data?.detectedKind && (
              <span className="inline-flex items-center gap-1 rounded-md border border-emerald-500/30 bg-emerald-500/15 px-2.5 py-1 text-xs text-emerald-300">
                <FolderCheck className="h-3.5 w-3.5" />
                自动识别：{sourceKindLabel(data.detectedKind)}
              </span>
            )}
          </div>

          {error && (
            <div className="rounded-lg border border-rose-500/40 bg-rose-500/10 px-3 py-2 text-xs text-rose-300">
              {error}
            </div>
          )}
        </div>

        {/* Folder list */}
        <div className="flex-1 overflow-y-auto p-2">
          {loading ? (
            <div className="py-12 text-center text-sm text-slate-400">正在读取目录...</div>
          ) : visibleEntries.length === 0 ? (
            <div className="py-12 text-center text-sm text-slate-500">当前目录下没有子文件夹</div>
          ) : (
            <div className="grid grid-cols-1 gap-1 sm:grid-cols-2">
              {visibleEntries.map((entry) => (
                <button
                  key={entry.path}
                  type="button"
                  onClick={() => void loadDir(entry.path)}
                  className="flex items-center gap-2 rounded-lg px-3 py-2 text-left text-xs text-slate-200 hover:bg-slate-800"
                >
                  <Folder className="h-4 w-4 shrink-0 text-amber-400/80" />
                  <span className="truncate font-mono">{entry.name}</span>
                </button>
              ))}
            </div>
          )}
        </div>

        {/* Footer */}
        <div className="flex items-center justify-between border-t border-slate-800 bg-slate-900/90 px-5 py-3">
          <div className="max-w-[65%] truncate font-mono text-xs text-slate-400">
            当前：{data?.currentPath || pathInput}
          </div>
          <div className="flex gap-2">
            <button
              type="button"
              onClick={onClose}
              className="rounded-lg border border-slate-700 px-3 py-1.5 text-xs text-slate-300 hover:bg-slate-800"
            >
              取消
            </button>
            <button
              type="button"
              disabled={!data?.currentPath}
              onClick={() => {
                if (data?.currentPath) {
                  onSelect(data.currentPath, data.detectedKind);
                }
              }}
              className="rounded-lg bg-indigo-600 px-4 py-1.5 text-xs font-medium text-white hover:bg-indigo-500 disabled:opacity-40"
            >
              选择此目录
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
