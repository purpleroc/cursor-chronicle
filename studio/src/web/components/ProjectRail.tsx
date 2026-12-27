import { ArrowUpDown, BookOpen, FolderGit2, Layers, Search } from "lucide-react";
import { useMemo, useState } from "react";
import type { ProjectSummary } from "../../shared/types";
import { toolBadgeStyle } from "../utils/format";

interface ProjectRailProps {
  projects: ProjectSummary[];
  totalConversations: number;
  selectedProjectId: number | null;
  onSelectProject: (projectId: number | null) => void;
}

export function ProjectRail({
  projects,
  totalConversations,
  selectedProjectId,
  onSelectProject,
}: ProjectRailProps) {
  const [search, setSearch] = useState("");
  const [sortBy, setSortBy] = useState<"recent" | "count">("recent");

  const visibleProjects = useMemo(() => {
    const q = search.trim().toLowerCase();
    const filtered = q
      ? projects.filter(
          (p) =>
            p.displayName.toLowerCase().includes(q) ||
            p.aliases.some((a) => a.toLowerCase().includes(q))
        )
      : projects;

    return [...filtered].sort((a, b) =>
      sortBy === "count"
        ? b.conversationCount - a.conversationCount ||
          (b.lastActivityAt ?? 0) - (a.lastActivityAt ?? 0)
        : (b.lastActivityAt ?? 0) - (a.lastActivityAt ?? 0)
    );
  }, [projects, search, sortBy]);

  return (
    <aside className="flex w-full shrink-0 flex-col rounded-xl border border-slate-800 bg-slate-900/70 lg:sticky lg:top-6 lg:max-h-[calc(100vh-3rem)] lg:w-68">
      <div className="border-b border-slate-800 p-3">
        <div className="mb-2 flex items-center justify-between">
          <span className="flex items-center gap-1.5 text-xs font-semibold text-white">
            <FolderGit2 className="h-3.5 w-3.5 text-indigo-400" />
            工程项目 ({projects.length})
          </span>
          <button
            type="button"
            onClick={() => setSortBy((s) => (s === "recent" ? "count" : "recent"))}
            className="inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-[10px] text-slate-400 hover:bg-slate-800 hover:text-slate-200"
            title="切换排序方式"
          >
            <ArrowUpDown className="h-2.5 w-2.5" />
            {sortBy === "recent" ? "按最近活跃" : "按会话数"}
          </button>
        </div>

        <div className="relative">
          <Search className="pointer-events-none absolute top-2 left-2.5 h-3.5 w-3.5 text-slate-500" />
          <input
            type="text"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="筛选工程名或别名..."
            className="w-full rounded-lg border border-slate-700/80 bg-slate-950 py-1.5 pr-2.5 pl-8 text-xs text-slate-100 placeholder:text-slate-500 focus:border-indigo-500 focus:outline-none"
          />
        </div>
      </div>

      <div className="flex-1 space-y-0.5 overflow-y-auto p-2">
        {/* All Projects entry */}
        <button
          type="button"
          onClick={() => onSelectProject(null)}
          className={`flex w-full items-center justify-between rounded-lg px-2.5 py-2 text-left text-xs transition ${
            selectedProjectId === null
              ? "bg-indigo-600/20 font-semibold text-white ring-1 ring-indigo-500/50"
              : "text-slate-300 hover:bg-slate-800/70 hover:text-white"
          }`}
        >
          <span className="flex items-center gap-2 truncate">
            <Layers className="h-3.5 w-3.5 shrink-0 text-indigo-400" />
            全部工程
          </span>
          <span className="ml-2 shrink-0 rounded-full bg-slate-800 px-1.5 py-0.5 font-mono text-[10px] text-slate-300">
            {totalConversations}
          </span>
        </button>

        <div className="my-1.5 border-t border-slate-800/80" />

        {visibleProjects.map((p) => {
          const active = selectedProjectId === p.id;
          return (
            <button
              key={p.id}
              type="button"
              onClick={() => onSelectProject(p.id)}
              className={`group w-full rounded-lg px-2.5 py-2 text-left transition ${
                active
                  ? "bg-indigo-600/20 text-white ring-1 ring-indigo-500/50"
                  : "text-slate-300 hover:bg-slate-800/70 hover:text-white"
              }`}
            >
              <div className="flex items-center justify-between gap-2">
                <span className="truncate text-xs font-medium">{p.displayName}</span>
                <span
                  className={`shrink-0 rounded-full px-1.5 py-0.5 font-mono text-[10px] ${
                    active
                      ? "bg-indigo-500/30 text-indigo-200"
                      : "bg-slate-800 text-slate-400 group-hover:text-slate-200"
                  }`}
                >
                  {p.conversationCount}
                </span>
              </div>
              {p.description && (
                <div className="mt-0.5 truncate text-[10px] text-slate-400">{p.description}</div>
              )}
              <div className="mt-1 flex items-center justify-between gap-1">
                <div className="flex flex-wrap items-center gap-1">
                  {p.sourceTools.slice(0, 3).map((t) => {
                    const tb = toolBadgeStyle(t);
                    return (
                      <span
                        key={t}
                        className={`rounded border px-1 py-0 text-[9px] leading-4 ${tb.className}`}
                      >
                        {tb.label}
                      </span>
                    );
                  })}
                </div>
                {p.approvedKnowledgeCount > 0 && (
                  <span className="inline-flex items-center gap-0.5 text-[10px] text-emerald-400">
                    <BookOpen className="h-2.5 w-2.5" />
                    {p.approvedKnowledgeCount}
                  </span>
                )}
              </div>
            </button>
          );
        })}

        {visibleProjects.length === 0 && (
          <div className="py-8 text-center text-xs text-slate-500">无匹配工程</div>
        )}
      </div>
    </aside>
  );
}
