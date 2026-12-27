import { ArrowRight, Check, Sparkles } from "lucide-react";
import { useEffect, useState } from "react";
import type { AiProjectRenameSuggestion } from "../../shared/types";
import { api } from "../api";

interface Props {
  profiles: AiProjectRenameSuggestion[];
  model?: string;
  onApplied: (summary: string, appliedIds: number[]) => void;
  onError: (err: string) => void;
}

export function AiProjectProfilesPanel({ profiles, model, onApplied, onError }: Props) {
  const [selectedIds, setSelectedIds] = useState<Set<number>>(new Set());
  const [nameEdits, setNameEdits] = useState<Record<number, string>>({});
  const [descEdits, setDescEdits] = useState<Record<number, string>>({});
  const [applying, setApplying] = useState(false);

  useEffect(() => {
    setSelectedIds(new Set(profiles.map((p) => p.projectId)));
    const names: Record<number, string> = {};
    const descs: Record<number, string> = {};
    for (const p of profiles) {
      names[p.projectId] = p.suggestedName;
      descs[p.projectId] = p.description;
    }
    setNameEdits(names);
    setDescEdits(descs);
  }, [profiles]);

  if (profiles.length === 0) return null;

  const renameCount = profiles.filter((p) => p.shouldRename).length;

  const toggleId = (id: number) => {
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const handleApply = async () => {
    const ids = Array.from(selectedIds);
    if (ids.length === 0) return;
    setApplying(true);
    try {
      const updates = ids.map((projectId) => ({
        projectId,
        displayName: nameEdits[projectId]?.trim() || undefined,
        description: descEdits[projectId]?.trim() ?? "",
      }));
      const res = await api.batchUpdateProjectProfiles(updates);
      onApplied(
        `已批量更新 ${res.updated} 个工程定位说明（其中重命名 ${res.renamed} 个乱码/模糊工程）。`,
        ids
      );
    } catch (err) {
      onError(err instanceof Error ? err.message : String(err));
    } finally {
      setApplying(false);
    }
  };

  return (
    <div className="space-y-3 rounded-xl border border-emerald-500/35 bg-emerald-950/15 p-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <div className="flex items-center gap-2 text-sm font-semibold text-emerald-200">
            <Sparkles className="h-4 w-4 text-emerald-400" />
            AI 工程画像总结与更名建议（共梳理 {profiles.length} 个工程，其中建议更名 {renameCount} 个）
          </div>
          <p className="mt-0.5 text-[11px] text-slate-400">
            清晰代码仓默认保留原名并补充中文定位；乱码/哈希/临时名自动给出新名称（均可直接微调后一键应用）。
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {model && <span className="font-mono text-[11px] text-emerald-300/70">{model}</span>}
          <button
            type="button"
            onClick={() =>
              setSelectedIds(new Set(profiles.filter((p) => p.shouldRename).map((p) => p.projectId)))
            }
            className="rounded border border-slate-700 bg-slate-900 px-2 py-1 text-[11px] text-slate-300 hover:bg-slate-800"
          >
            仅选需更名 ({renameCount})
          </button>
          <button
            type="button"
            onClick={() => setSelectedIds(new Set(profiles.map((p) => p.projectId)))}
            className="rounded border border-slate-700 bg-slate-900 px-2 py-1 text-[11px] text-slate-300 hover:bg-slate-800"
          >
            全选
          </button>
          <button
            type="button"
            disabled={applying || selectedIds.size === 0}
            onClick={() => void handleApply()}
            className="inline-flex items-center gap-1 rounded-lg bg-emerald-600 px-3 py-1.5 text-xs font-medium text-white hover:bg-emerald-500 disabled:opacity-40"
          >
            <Check className="h-3.5 w-3.5" />
            {applying ? "应用中..." : `一键应用已选 (${selectedIds.size})`}
          </button>
        </div>
      </div>

      <div className="max-h-[420px] space-y-2 overflow-y-auto pr-1">
        {profiles.map((p) => {
          const checked = selectedIds.has(p.projectId);
          const editedName = nameEdits[p.projectId] ?? p.suggestedName;
          const editedDesc = descEdits[p.projectId] ?? p.description;
          const willRename = editedName.trim() !== p.currentName;

          return (
            <div
              key={p.projectId}
              className={`flex flex-wrap items-center gap-2.5 rounded-lg border px-3 py-2 text-xs transition ${
                checked
                  ? "border-emerald-500/35 bg-slate-950/85"
                  : "border-slate-800 bg-slate-950/40 opacity-60"
              }`}
            >
              <input
                type="checkbox"
                checked={checked}
                onChange={() => toggleId(p.projectId)}
                className="h-3.5 w-3.5 shrink-0 rounded border-slate-600 bg-slate-950 accent-emerald-500"
              />

              <div className="flex min-w-[260px] flex-wrap items-center gap-1.5">
                <span className="max-w-[160px] truncate font-mono text-slate-400" title={p.currentName}>
                  {p.currentName}
                </span>
                <span className="text-[10px] text-slate-500">({p.conversationCount})</span>
                <ArrowRight className="h-3 w-3 shrink-0 text-slate-600" />
                <input
                  type="text"
                  value={editedName}
                  onChange={(e) =>
                    setNameEdits((prev) => ({ ...prev, [p.projectId]: e.target.value }))
                  }
                  className={`w-40 rounded border px-2 py-1 text-xs focus:outline-none ${
                    willRename
                      ? "border-amber-500/50 bg-amber-950/30 font-semibold text-amber-200 focus:border-amber-400"
                      : "border-slate-700 bg-slate-900 text-slate-200 focus:border-indigo-500"
                  }`}
                />
                {willRename && (
                  <span className="rounded bg-amber-500/15 px-1.5 py-0.5 text-[10px] text-amber-300">
                    更名
                  </span>
                )}
              </div>

              <input
                type="text"
                value={editedDesc}
                onChange={(e) =>
                  setDescEdits((prev) => ({ ...prev, [p.projectId]: e.target.value }))
                }
                placeholder="工程定位说明..."
                className="min-w-[220px] flex-1 rounded border border-slate-800 bg-slate-900/90 px-2.5 py-1 text-xs text-slate-200 focus:border-emerald-500 focus:outline-none"
              />
            </div>
          );
        })}
      </div>
    </div>
  );
}
