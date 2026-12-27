import {
  FolderOpen,
  Plus,
  RefreshCw,
  Trash2,
} from "lucide-react";
import { useCallback, useEffect, useState } from "react";
import type { DataSourceRecord, ScanReport, SourceKind } from "../../shared/types";
import { api } from "../api";
import { DirectoryPickerModal } from "../components/DirectoryPickerModal";
import { formatDateTime, sourceKindLabel } from "../utils/format";

export function SourcesPage() {
  const [sources, setSources] = useState<DataSourceRecord[]>([]);
  const [pickerOpen, setPickerOpen] = useState(false);
  const [newPath, setNewPath] = useState("");
  const [newName, setNewName] = useState("");
  const [newKind, setNewKind] = useState<SourceKind>("cursor-chronicle");
  const [scanningId, setScanningId] = useState<number | "all" | null>(null);
  const [lastReports, setLastReports] = useState<ScanReport[]>([]);
  const [notice, setNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    const res = await api.listSources();
    setSources(res.sources);
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const handleAdd = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newPath.trim()) return;
    setError(null);
    setScanningId("all");
    try {
      const res = await api.addSource({
        rootPath: newPath.trim(),
        name: newName.trim() || undefined,
        kind: newKind,
      });
      setNewPath("");
      setNewName("");
      setLastReports([res.report]);
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setScanningId(null);
    }
  };

  const handleScan = async (id?: number, force = false) => {
    setError(null);
    setScanningId(id ?? "all");
    try {
      const res = await api.scanSources(id, force);
      setLastReports(res.reports);
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setScanningId(null);
    }
  };

  const handleToggle = async (s: DataSourceRecord) => {
    await api.updateSource(s.id, { enabled: !s.enabled });
    await load();
  };

  const handleChangeKind = async (s: DataSourceRecord, nextKind: SourceKind) => {
    if (nextKind === s.kind) return;
    if (
      !window.confirm(
        `确定将「${s.name}」的解析类型从「${sourceKindLabel(s.kind)}」切换为「${sourceKindLabel(nextKind)}」？\n\n切换后会自动清空该源旧的索引关联（绝不改动原始文件），随后点击「全量重扫」即可按新格式重新解析。`
      )
    ) {
      return;
    }
    setError(null);
    setNotice(null);
    try {
      await api.updateSource(s.id, { kind: nextKind });
      await load();
      setNotice(`已将「${s.name}」类型切换为「${sourceKindLabel(nextKind)}」，请点击右侧「全量重扫」重新索引。`);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  };

  const handleSwitchAndRescan = async (s: DataSourceRecord, nextKind: SourceKind) => {
    setError(null);
    setNotice(null);
    setScanningId(s.id);
    try {
      await api.updateSource(s.id, { kind: nextKind });
      const res = await api.scanSources(s.id, true);
      setLastReports(res.reports);
      await load();
      setNotice(`已将「${s.name}」切换为「${sourceKindLabel(nextKind)}」并完成全量重扫。`);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setScanningId(null);
    }
  };

  const handleDelete = async (id: number) => {
    await api.deleteSource(id);
    await load();
  };

  return (
    <div className="space-y-5">
      {/* Add Source Card */}
      <form
        onSubmit={(e) => void handleAdd(e)}
        className="space-y-3 rounded-xl border border-slate-800 bg-slate-900/70 p-5"
      >
        <div>
          <h2 className="text-base font-semibold text-white">添加本地数据源目录</h2>
          <p className="mt-0.5 text-xs text-slate-400">
            所有数据源均为<strong className="text-slate-200">只读索引</strong>，绝不修改原始对话文件。支持 Cursor Chronicle Git 目录、Codex（含 .jsonl.zst 压缩会话）及通用 Markdown 目录。
          </p>
        </div>

        <div className="grid grid-cols-1 gap-3 md:grid-cols-12">
          <div className="flex gap-2 md:col-span-6">
            <input
              type="text"
              value={newPath}
              onChange={(e) => setNewPath(e.target.value)}
              placeholder="点击右侧按钮选择目录，或输入 ~/.codex / ~/.cursor-chronicle/..."
              className="flex-1 rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 font-mono text-xs text-slate-100 focus:border-indigo-500 focus:outline-none"
            />
            <button
              type="button"
              onClick={() => setPickerOpen(true)}
              className="inline-flex shrink-0 items-center gap-1.5 rounded-lg border border-slate-700 bg-slate-800 px-3 py-2 text-xs font-medium text-slate-200 hover:bg-slate-700"
            >
              <FolderOpen className="h-4 w-4 text-amber-400" />
              浏览目录
            </button>
          </div>

          <select
            value={newKind}
            onChange={(e) => setNewKind(e.target.value as SourceKind)}
            className="rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-xs text-slate-200 md:col-span-3"
          >
            <option value="cursor-chronicle">Cursor Chronicle 仓库</option>
            <option value="ai-archive">AI-Archive 归档 (Codex/ChatGPT)</option>
            <option value="codex-home">Codex 本地目录 (~/.codex)</option>
            <option value="markdown-dir">通用 Markdown 目录</option>
          </select>

          <input
            type="text"
            value={newName}
            onChange={(e) => setNewName(e.target.value)}
            placeholder="显示名称（可选）"
            className="rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-xs text-slate-100 md:col-span-2"
          />

          <button
            type="submit"
            disabled={!newPath.trim() || scanningId !== null}
            className="inline-flex items-center justify-center gap-1 rounded-lg bg-indigo-600 px-3 py-2 text-xs font-medium text-white hover:bg-indigo-500 disabled:opacity-40 md:col-span-1"
          >
            <Plus className="h-4 w-4" />
            添加
          </button>
        </div>

        {error && (
          <div className="rounded-lg border border-rose-500/40 bg-rose-500/10 px-3 py-2 text-xs text-rose-300">
            {error}
          </div>
        )}
      </form>

      {/* Notice after kind switch */}
      {notice && (
        <div className="rounded-xl border border-amber-500/40 bg-amber-500/10 px-4 py-2.5 text-xs text-amber-200">
          {notice}
        </div>
      )}

      {/* Last Scan Report */}
      {lastReports.length > 0 && (
        <div className="rounded-xl border border-emerald-500/30 bg-emerald-500/10 p-4 text-xs text-emerald-200">
          <div className="font-semibold">最近一次扫描结果：</div>
          <div className="mt-1 space-y-1">
            {lastReports.map((r) => (
              <div key={r.dataSourceId} className="font-mono">
                源 #{r.dataSourceId}：新解析 {r.filesScanned} 文件，跳过未变化 {r.filesUnchanged}，
                主会话写入/更新 {r.conversationsUpserted}，关联重复副本 {r.duplicatesLinked}，
                耗时 {r.durationMs}ms
              </div>
            ))}
          </div>
        </div>
      )}

      {/* Existing Sources */}
      <div className="space-y-3">
        <div className="flex items-center justify-between">
          <h3 className="text-sm font-semibold text-slate-200">
            已配置数据源 ({sources.length})
          </h3>
          <button
            type="button"
            disabled={scanningId !== null}
            onClick={() => void handleScan(undefined, false)}
            className="inline-flex items-center gap-1.5 rounded-lg bg-indigo-600 px-3 py-1.5 text-xs font-medium text-white hover:bg-indigo-500 disabled:opacity-50"
          >
            <RefreshCw className={`h-3.5 w-3.5 ${scanningId === "all" ? "animate-spin" : ""}`} />
            全部增量扫描
          </button>
        </div>

        {sources.map((s) => (
          <div
            key={s.id}
            className="flex flex-wrap items-center justify-between gap-4 rounded-xl border border-slate-800 bg-slate-900/70 p-4"
          >
            <div className="min-w-0 flex-1">
              <div className="flex flex-wrap items-center gap-2">
                <span className="text-sm font-semibold text-white">{s.name}</span>
                <select
                  value={s.kind}
                  disabled={scanningId !== null}
                  onChange={(e) => void handleChangeKind(s, e.target.value as SourceKind)}
                  className="rounded border border-slate-700 bg-slate-950 px-2 py-0.5 text-[11px] text-slate-200 focus:border-indigo-500 focus:outline-none disabled:opacity-50"
                  title="切换数据源解析类型"
                >
                  <option value="cursor-chronicle">Cursor Chronicle 仓库</option>
                  <option value="ai-archive">AI-Archive 归档 (Codex/ChatGPT)</option>
                  <option value="codex-home">Codex 本地目录 (~/.codex)</option>
                  <option value="markdown-dir">通用 Markdown 目录</option>
                </select>
                {!s.enabled && (
                  <span className="rounded bg-slate-700 px-1.5 py-0.5 text-[10px] text-slate-400">
                    已停用
                  </span>
                )}
              </div>
              <div className="mt-1 truncate font-mono text-xs text-slate-400">{s.rootPath}</div>
              <div className="mt-1 flex flex-wrap gap-3 text-[11px] text-slate-500">
                <span>上次扫描：{formatDateTime(s.lastScanAt)}</span>
                <span>文件数：{s.lastFileCount}</span>
                {s.lastError && <span className="text-rose-400">错误：{s.lastError}</span>}
              </div>
              {s.detectedKind && s.detectedKind !== s.kind && (
                <div className="mt-2 flex flex-wrap items-center gap-2 rounded-lg border border-amber-500/35 bg-amber-500/10 px-2.5 py-1.5 text-[11px] text-amber-200">
                  <span>
                    检测到该目录特征更符合「<strong>{sourceKindLabel(s.detectedKind)}</strong>
                    」，当前类型可能导致按月份/日期错误归类。
                  </span>
                  <button
                    type="button"
                    disabled={scanningId !== null}
                    onClick={() => void handleSwitchAndRescan(s, s.detectedKind!)}
                    className="rounded bg-amber-500/25 px-2 py-0.5 font-medium text-amber-100 hover:bg-amber-500/35 disabled:opacity-40"
                  >
                    一键切换并全量重扫
                  </button>
                </div>
              )}
            </div>

            <div className="flex items-center gap-2">
              <button
                type="button"
                disabled={scanningId !== null}
                onClick={() => void handleScan(s.id, false)}
                className="inline-flex items-center gap-1 rounded-lg border border-slate-700 bg-slate-800 px-3 py-1.5 text-xs text-slate-200 hover:bg-slate-700 disabled:opacity-50"
              >
                <RefreshCw className={`h-3.5 w-3.5 ${scanningId === s.id ? "animate-spin" : ""}`} />
                增量扫描
              </button>
              <button
                type="button"
                disabled={scanningId !== null}
                onClick={() => void handleScan(s.id, true)}
                className="rounded-lg border border-slate-700 px-2.5 py-1.5 text-xs text-slate-300 hover:bg-slate-800 disabled:opacity-50"
              >
                全量重扫
              </button>
              <button
                type="button"
                onClick={() => void handleToggle(s)}
                className="rounded-lg border border-slate-700 px-2.5 py-1.5 text-xs text-slate-300 hover:bg-slate-800"
              >
                {s.enabled ? "停用" : "启用"}
              </button>
              <button
                type="button"
                onClick={() => void handleDelete(s.id)}
                className="rounded-lg border border-slate-700 p-1.5 text-slate-400 hover:border-rose-500/40 hover:bg-rose-500/10 hover:text-rose-300"
                title="移除数据源"
              >
                <Trash2 className="h-4 w-4" />
              </button>
            </div>
          </div>
        ))}
      </div>

      <DirectoryPickerModal
        open={pickerOpen}
        title="选择 AI 会话数据源目录"
        initialPath={newPath || undefined}
        onClose={() => setPickerOpen(false)}
        onSelect={(selectedPath, detectedKind) => {
          setNewPath(selectedPath);
          if (detectedKind) setNewKind(detectedKind);
          setPickerOpen(false);
        }}
      />
    </div>
  );
}
