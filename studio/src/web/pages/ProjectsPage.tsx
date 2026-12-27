import {
  ArrowRight,
  Cpu,
  Download,
  Edit3,
  FolderGit2,
  GitMerge,
  Plus,
  Split,
  Sparkles,
  Trash2,
  X,
} from "lucide-react";
import { useCallback, useEffect, useState } from "react";
import type {
  AiProjectAuditResult,
  DuplicateProjectSuggestion,
  ProjectDeleteMode,
  ProjectSummary,
} from "../../shared/types";
import { api } from "../api";
import { AiProjectProfilesPanel } from "../components/AiProjectProfilesPanel";
import { BucketReassignModal } from "../components/BucketReassignModal";
import { ExportMemoryModal } from "../components/ExportMemoryModal";
import { formatDateTime, toolBadgeStyle } from "../utils/format";

interface ProjectsPageProps {
  onOpenProjectTimeline: (projectId: number) => void;
}

export function ProjectsPage({ onOpenProjectTimeline }: ProjectsPageProps) {
  const [projects, setProjects] = useState<ProjectSummary[]>([]);
  const [suggestions, setSuggestions] = useState<DuplicateProjectSuggestion[]>([]);
  const [aiAudit, setAiAudit] = useState<AiProjectAuditResult | null>(null);
  const [aiAuditing, setAiAuditing] = useState(false);
  const [dismissedAiKeys, setDismissedAiKeys] = useState<Set<string>>(new Set());
  const [dismissedBucketIds, setDismissedBucketIds] = useState<Set<number>>(new Set());
  const [appliedProfileIds, setAppliedProfileIds] = useState<Set<number>>(new Set());
  const [aiNameOverrides, setAiNameOverrides] = useState<Record<string, string>>({});

  const [selectedIds, setSelectedIds] = useState<number[]>([]);
  const [mergeTargetId, setMergeTargetId] = useState<number | "">("");
  const [filter, setFilter] = useState("");
  const [exportProject, setExportProject] = useState<ProjectSummary | null>(null);
  const [reassignBucket, setReassignBucket] = useState<ProjectSummary | null>(null);
  const [summarizingId, setSummarizingId] = useState<number | null>(null);
  const [renamingId, setRenamingId] = useState<number | null>(null);
  const [renameValue, setRenameValue] = useState("");
  const [renameDescValue, setRenameDescValue] = useState("");
  const [creatingOpen, setCreatingOpen] = useState(false);
  const [newProjName, setNewProjName] = useState("");
  const [newProjDesc, setNewProjDesc] = useState("");
  const [deletingProjectId, setDeletingProjectId] = useState<number | null>(null);
  const [deleteMode, setDeleteMode] = useState<ProjectDeleteMode>("soft_delete_conversations");
  const [deleteMoveTargetId, setDeleteMoveTargetId] = useState<number | "">("");
  const [message, setMessage] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    const res = await api.listProjects();
    setProjects(res.projects);
    setSuggestions(res.suggestions);
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const toggleSelect = (id: number) => {
    setSelectedIds((prev) =>
      prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]
    );
  };

  const handleRunAiAudit = async () => {
    setAiAuditing(true);
    setError(null);
    setMessage(null);
    try {
      const res = await api.aiSuggestProjectMerges();
      setAiAudit(res);
      setDismissedAiKeys(new Set());
      setDismissedBucketIds(new Set());
      setAppliedProfileIds(new Set());
      const renameCount = res.projectProfiles.filter((p) => p.shouldRename).length;
      setMessage(
        `AI 工程梳理完成（${res.model}）：生成 ${res.projectProfiles.length} 个工程画像（建议更名 ${renameCount} 个）、${res.mergeGroups.length} 组语义重复、${res.mixedBuckets.length} 个杂烩桶。`
      );
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setAiAuditing(false);
    }
  };

  const handleMerge = async (
    sourceIds: number[],
    targetId: number,
    newDisplayName?: string,
    aiGroupKey?: string
  ) => {
    setError(null);
    setMessage(null);
    try {
      const res = await api.mergeProjects({
        sourceProjectIds: sourceIds,
        targetProjectId: targetId,
        newDisplayName,
      });
      setSelectedIds([]);
      setMergeTargetId("");
      if (aiGroupKey) {
        setDismissedAiKeys((prev) => new Set(prev).add(aiGroupKey));
      }
      setMessage(`项目合并成功，已迁移 ${res.movedConversations} 条会话并记住别名映射。`);
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  };

  const handleRename = async (id: number) => {
    if (!renameValue.trim()) return;
    setError(null);
    try {
      await api.renameProject(id, {
        displayName: renameValue.trim(),
        description: renameDescValue.trim(),
      });
      setRenamingId(null);
      setMessage("工程名称与简介已更新。");
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  };

  const handleCreateProject = async () => {
    if (!newProjName.trim()) return;
    setError(null);
    try {
      const created = await api.createProject({
        displayName: newProjName.trim(),
        description: newProjDesc.trim() || undefined,
      });
      setNewProjName("");
      setNewProjDesc("");
      setCreatingOpen(false);
      setMessage(`已手动新建工程「${created.displayName}」，可将相关会话直接归类进去。`);
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  };

  const handleConfirmDeleteProject = async (proj: ProjectSummary) => {
    setError(null);
    try {
      const res = await api.deleteProject(proj.id, {
        mode: deleteMode,
        targetProjectId:
          deleteMode === "move_to_project" && deleteMoveTargetId
            ? Number(deleteMoveTargetId)
            : undefined,
      });
      setDeletingProjectId(null);
      setDeleteMoveTargetId("");
      const actionDesc =
        deleteMode === "move_to_project"
          ? `已迁移 ${res.affectedConversations} 条会话并移除工程「${proj.displayName}」。`
          : deleteMode === "archive_conversations"
            ? `已归档工程「${proj.displayName}」下 ${res.affectedConversations} 条活跃会话${res.deletedProject ? "并删除空工程" : "（工程已从总览隐藏）"}。`
            : `已将工程「${proj.displayName}」下 ${res.affectedConversations} 条活跃会话移入回收站${res.deletedProject ? "并删除空工程" : "（原始磁盘文件不变）"}。`;
      setMessage(actionDesc);
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  };

  const handleSummarize = async (project: ProjectSummary) => {
    setSummarizingId(project.id);
    setError(null);
    setMessage(null);
    try {
      const res = await api.summarizeProject(project.id);
      setMessage(`已生成《${res.card.title}》（草稿状态），请前往「知识库」查看审核。`);
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setSummarizingId(null);
    }
  };

  const handleDeleteEmpty = async () => {
    setError(null);
    setMessage(null);
    try {
      const res = await api.deleteEmptyProjects();
      setMessage(`已清理 ${res.deleted} 个无会话的空工程。`);
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  };

  const existingProjectIds = new Set(projects.map((p) => p.id));
  const emptyProjectsCount = projects.filter(
    (p) => p.conversationCount === 0 && p.approvedKnowledgeCount === 0
  ).length;
  const visibleAiProfiles = (aiAudit?.projectProfiles ?? []).filter(
    (p) => existingProjectIds.has(p.projectId) && !appliedProfileIds.has(p.projectId)
  );
  const visibleAiGroups = (aiAudit?.mergeGroups ?? []).filter((g) => {
    const key = g.projects.map((p) => p.id).sort((a, b) => a - b).join(",");
    if (dismissedAiKeys.has(key)) return false;
    return g.projects.every((p) => existingProjectIds.has(p.id));
  });

  const visibleMixedBuckets = (aiAudit?.mixedBuckets ?? []).filter((b) => {
    if (dismissedBucketIds.has(b.projectId)) return false;
    const live = projects.find((p) => p.id === b.projectId);
    return Boolean(live && live.conversationCount > 0);
  });

  const visibleProjects = projects.filter((p) =>
    filter
      ? p.displayName.toLowerCase().includes(filter.toLowerCase()) ||
        p.aliases.some((a) => a.toLowerCase().includes(filter.toLowerCase()))
      : true
  );

  return (
    <div className="space-y-5">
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

      {/* AI Project Profiles & Rename Suggestions */}
      <AiProjectProfilesPanel
        profiles={visibleAiProfiles}
        model={aiAudit?.model}
        onApplied={(summary, appliedIds) => {
          setMessage(summary);
          setAppliedProfileIds((prev) => {
            const next = new Set(prev);
            for (const id of appliedIds) next.add(id);
            return next;
          });
          void load();
        }}
        onError={(err) => setError(err)}
      />

      {/* AI Semantic Merge Suggestions */}
      {visibleAiGroups.length > 0 && (
        <div className="rounded-xl border border-indigo-500/40 bg-indigo-950/25 p-4">
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-2 text-sm font-semibold text-indigo-200">
              <Sparkles className="h-4 w-4 text-indigo-400" />
              AI 语义识别出 {visibleAiGroups.length} 组建议合并工程（仅基于目录名与标题样本，已过滤隐私工程）
            </div>
            <span className="font-mono text-[11px] text-indigo-300/70">
              模型：{aiAudit?.model}
            </span>
          </div>

          <div className="mt-3 space-y-2.5">
            {visibleAiGroups.map((g) => {
              const key = g.projects.map((p) => p.id).sort((a, b) => a - b).join(",");
              const targetName = aiNameOverrides[key] ?? g.suggestedTargetName;
              const sourceIds = g.projects
                .map((p) => p.id)
                .filter((id) => id !== g.suggestedTargetId);
              return (
                <div
                  key={key}
                  className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-indigo-500/25 bg-slate-950/80 px-4 py-3 text-xs"
                >
                  <div className="min-w-0 flex-1 space-y-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <span
                        className={`rounded border px-1.5 py-0.5 text-[10px] font-medium ${
                          g.confidence === "high"
                            ? "border-emerald-500/30 bg-emerald-500/15 text-emerald-300"
                            : g.confidence === "medium"
                              ? "border-amber-500/30 bg-amber-500/15 text-amber-300"
                              : "border-slate-600 bg-slate-800 text-slate-300"
                        }`}
                      >
                        {g.confidence === "high"
                          ? "高置信"
                          : g.confidence === "medium"
                            ? "中置信"
                            : "低置信"}
                      </span>
                      <span className="font-semibold text-white">
                        {g.projects
                          .map((p) => `${p.displayName} (${p.conversationCount})`)
                          .join("  +  ")}
                      </span>
                    </div>
                    <div className="text-[11px] text-slate-400">AI 判断依据：{g.reason}</div>
                  </div>

                  <div className="flex flex-wrap items-center gap-2">
                    <input
                      type="text"
                      value={targetName}
                      onChange={(e) =>
                        setAiNameOverrides((prev) => ({ ...prev, [key]: e.target.value }))
                      }
                      className="w-36 rounded-md border border-slate-700 bg-slate-900 px-2 py-1 text-xs text-white"
                      title="合并后的主工程名"
                    />
                    <button
                      type="button"
                      onClick={() =>
                        void handleMerge(sourceIds, g.suggestedTargetId, targetName, key)
                      }
                      className="rounded-lg bg-indigo-600 px-3 py-1.5 font-medium text-white hover:bg-indigo-500"
                    >
                      采纳合并
                    </button>
                    <button
                      type="button"
                      onClick={() =>
                        setDismissedAiKeys((prev) => new Set(prev).add(key))
                      }
                      className="rounded-lg border border-slate-700 p-1.5 text-slate-400 hover:bg-slate-800 hover:text-white"
                      title="忽略此建议"
                    >
                      <X className="h-3.5 w-3.5" />
                    </button>
                  </div>
                </div>
              );
            })}
          </div>
        </div>
      )}

      {/* AI Detected Mixed Buckets */}
      {visibleMixedBuckets.length > 0 && (
        <div className="rounded-xl border border-cyan-500/30 bg-cyan-950/20 p-4">
          <div className="flex items-center gap-2 text-sm font-semibold text-cyan-200">
            <Split className="h-4 w-4 text-cyan-400" />
            AI 识别到 {visibleMixedBuckets.length} 个混合容器目录（建议按会话拆分归队，不要整桶合并）
          </div>
          <div className="mt-3 grid grid-cols-1 gap-2 lg:grid-cols-2">
            {visibleMixedBuckets.map((b) => {
              const fullProj = projects.find((p) => p.id === b.projectId);
              if (!fullProj) return null;
              return (
                <div
                  key={b.projectId}
                  className="flex items-center justify-between gap-3 rounded-lg border border-cyan-500/20 bg-slate-950/70 px-3.5 py-2.5 text-xs"
                >
                  <div className="min-w-0">
                    <div className="font-medium text-white">
                      {fullProj.displayName}{" "}
                      <span className="text-slate-400">({fullProj.conversationCount} 会话)</span>
                    </div>
                    <div className="mt-0.5 text-[11px] text-cyan-200/80">{b.reason}</div>
                  </div>
                  <div className="flex shrink-0 items-center gap-1.5">
                    <button
                      type="button"
                      onClick={() => setReassignBucket(fullProj)}
                      className="inline-flex items-center gap-1 rounded-lg bg-cyan-500/20 px-3 py-1.5 font-medium text-cyan-200 hover:bg-cyan-500/30"
                    >
                      <Split className="h-3.5 w-3.5" />
                      AI 拆分归队
                    </button>
                    <button
                      type="button"
                      onClick={() =>
                        setDismissedBucketIds((prev) => new Set(prev).add(b.projectId))
                      }
                      className="rounded-lg border border-slate-700 p-1.5 text-slate-400 hover:bg-slate-800 hover:text-white"
                      title="标记已完成并从列表移出"
                    >
                      <X className="h-3.5 w-3.5" />
                    </button>
                  </div>
                </div>
              );
            })}
          </div>
        </div>
      )}

      {/* Rule-based duplicate project suggestions */}
      {suggestions.length > 0 && (
        <div className="rounded-xl border border-amber-500/30 bg-amber-500/10 p-4">
          <div className="flex items-center gap-2 text-sm font-semibold text-amber-200">
            <GitMerge className="h-4 w-4" />
            规则引擎发现 {suggestions.length} 组高确定性重复项目（0 成本即时检测）
          </div>
          <div className="mt-3 grid grid-cols-1 gap-2 lg:grid-cols-2">
            {suggestions.slice(0, 8).map((s, idx) => {
              const sourceIds = s.projects
                .map((p) => p.id)
                .filter((id) => id !== s.suggestedTargetId);
              return (
                <div
                  key={idx}
                  className="flex items-center justify-between gap-3 rounded-lg border border-amber-500/20 bg-slate-950/70 px-3.5 py-2.5 text-xs"
                >
                  <div className="min-w-0">
                    <div className="font-medium text-white">
                      {s.projects.map((p) => `${p.displayName} (${p.conversationCount})`).join("  +  ")}
                    </div>
                    <div className="mt-0.5 text-[11px] text-amber-300/80">
                      {s.reason} → 建议合并到「{s.suggestedTargetName}」
                    </div>
                  </div>
                  <button
                    type="button"
                    onClick={() => void handleMerge(sourceIds, s.suggestedTargetId)}
                    className="shrink-0 rounded-lg bg-amber-500/20 px-3 py-1.5 font-medium text-amber-200 hover:bg-amber-500/30"
                  >
                    一键合并
                  </button>
                </div>
              );
            })}
          </div>
        </div>
      )}

      {/* Toolbar & Manual Merge */}
      <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-slate-800 bg-slate-900/70 p-3.5">
        <div className="flex flex-wrap items-center gap-2.5">
          <input
            type="text"
            value={filter}
            onChange={(e) => setFilter(e.target.value)}
            placeholder="搜索工程名或历史目录别名..."
            className="w-64 rounded-lg border border-slate-700 bg-slate-950 px-3 py-1.5 text-xs text-slate-100 focus:border-indigo-500 focus:outline-none"
          />

          <button
            type="button"
            onClick={() => setCreatingOpen((v) => !v)}
            className="inline-flex items-center gap-1 rounded-lg border border-emerald-500/40 bg-emerald-500/10 px-3 py-1.5 text-xs font-medium text-emerald-200 hover:bg-emerald-500/20"
          >
            <Plus className="h-3.5 w-3.5" />
            新建工程
          </button>

          <button
            type="button"
            disabled={aiAuditing}
            onClick={() => void handleRunAiAudit()}
            className="inline-flex items-center gap-1.5 rounded-lg bg-indigo-600 px-3.5 py-1.5 text-xs font-medium text-white hover:bg-indigo-500 disabled:opacity-50"
          >
            <Sparkles className={`h-3.5 w-3.5 ${aiAuditing ? "animate-pulse" : ""}`} />
            {aiAuditing ? "AI 梳理全部工程中..." : "AI 一键梳理工程名、定位与合并"}
          </button>

          {emptyProjectsCount > 0 && (
            <button
              type="button"
              onClick={() => void handleDeleteEmpty()}
              className="inline-flex items-center gap-1 rounded-lg border border-slate-700 bg-slate-800 px-3 py-1.5 text-xs text-slate-300 hover:border-rose-500/40 hover:text-rose-200"
              title="清理归类后已无会话残留的空工程"
            >
              <Trash2 className="h-3.5 w-3.5" />
              清理 {emptyProjectsCount} 个空工程
            </button>
          )}
        </div>

        {selectedIds.length >= 2 && (
          <div className="flex flex-wrap items-center gap-2">
            <span className="text-xs text-indigo-300">已勾选 {selectedIds.length} 个工程 → 合并到：</span>
            <select
              value={mergeTargetId}
              onChange={(e) => setMergeTargetId(e.target.value ? Number(e.target.value) : "")}
              className="rounded-lg border border-slate-700 bg-slate-950 px-2.5 py-1.5 text-xs text-slate-100"
            >
              <option value="">选择保留的主工程</option>
              {selectedIds.map((id) => {
                const p = projects.find((x) => x.id === id);
                return p ? (
                  <option key={p.id} value={p.id}>
                    {p.displayName} ({p.conversationCount})
                  </option>
                ) : null;
              })}
            </select>
            <button
              type="button"
              disabled={!mergeTargetId}
              onClick={() =>
                mergeTargetId &&
                void handleMerge(
                  selectedIds.filter((id) => id !== mergeTargetId),
                  Number(mergeTargetId)
                )
              }
              className="inline-flex items-center gap-1 rounded-lg bg-indigo-600 px-3 py-1.5 text-xs font-medium text-white hover:bg-indigo-500 disabled:opacity-40"
            >
              <GitMerge className="h-3.5 w-3.5" />
              执行合并
            </button>
          </div>
        )}
      </div>

      {/* Inline Manual Project Creator */}
      {creatingOpen && (
        <div className="flex flex-wrap items-end gap-2.5 rounded-xl border border-emerald-500/35 bg-emerald-950/15 p-3.5">
          <div className="min-w-[200px] flex-1">
            <label className="mb-1 block text-[11px] text-slate-400">新工程名称 *</label>
            <input
              type="text"
              value={newProjName}
              onChange={(e) => setNewProjName(e.target.value)}
              placeholder="如：安全运营与周报、个人工具箱、Agent 研究"
              className="w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-1.5 text-xs text-slate-100 focus:border-emerald-500 focus:outline-none"
              autoFocus
            />
          </div>
          <div className="min-w-[240px] flex-2">
            <label className="mb-1 block text-[11px] text-slate-400">一句话工程简介（可选）</label>
            <input
              type="text"
              value={newProjDesc}
              onChange={(e) => setNewProjDesc(e.target.value)}
              placeholder="帮助 AI 和自己快速识别该工程的定位..."
              className="w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-1.5 text-xs text-slate-100 focus:border-emerald-500 focus:outline-none"
            />
          </div>
          <div className="flex items-center gap-2">
            <button
              type="button"
              disabled={!newProjName.trim()}
              onClick={() => void handleCreateProject()}
              className="rounded-lg bg-emerald-600 px-3.5 py-1.5 text-xs font-medium text-white hover:bg-emerald-500 disabled:opacity-40"
            >
              确认新建
            </button>
            <button
              type="button"
              onClick={() => setCreatingOpen(false)}
              className="rounded-lg px-2 py-1.5 text-xs text-slate-400 hover:text-slate-200"
            >
              取消
            </button>
          </div>
        </div>
      )}

      {/* Projects Grid */}
      <div className="grid grid-cols-1 gap-3 lg:grid-cols-2">
        {visibleProjects.map((p) => {
          const checked = selectedIds.includes(p.id);
          return (
            <div
              key={p.id}
              className={`rounded-xl border p-4 transition ${
                checked
                  ? "border-indigo-500 bg-indigo-950/20"
                  : "border-slate-800 bg-slate-900/70 hover:border-slate-700"
              }`}
            >
              <div className="flex items-start justify-between gap-3">
                <div className="flex min-w-0 items-start gap-2.5">
                  <input
                    type="checkbox"
                    checked={checked}
                    onChange={() => toggleSelect(p.id)}
                    className="mt-1 rounded border-slate-600 bg-slate-950"
                    title="勾选以手动合并多个工程"
                  />
                  <div className="min-w-0">
                    {renamingId === p.id ? (
                      <div className="space-y-1.5">
                        <div className="flex items-center gap-1.5">
                          <input
                            type="text"
                            value={renameValue}
                            onChange={(e) => setRenameValue(e.target.value)}
                            placeholder="工程显示名"
                            className="w-56 rounded border border-indigo-500 bg-slate-950 px-2 py-0.5 text-sm text-white focus:outline-none"
                            autoFocus
                          />
                          <button
                            type="button"
                            onClick={() => void handleRename(p.id)}
                            className="rounded bg-indigo-600 px-2.5 py-0.5 text-xs font-medium text-white hover:bg-indigo-500"
                          >
                            保存
                          </button>
                          <button
                            type="button"
                            onClick={() => setRenamingId(null)}
                            className="text-xs text-slate-400 hover:text-slate-200"
                          >
                            取消
                          </button>
                        </div>
                        <input
                          type="text"
                          value={renameDescValue}
                          onChange={(e) => setRenameDescValue(e.target.value)}
                          placeholder="一句话工程简介（可选，清空即移除简介）"
                          className="w-full rounded border border-slate-700 bg-slate-950 px-2 py-1 text-xs text-slate-200 focus:border-indigo-500 focus:outline-none"
                        />
                      </div>
                    ) : (
                      <div className="flex items-center gap-2">
                        <FolderGit2 className="h-4 w-4 shrink-0 text-indigo-400" />
                        <h3 className="truncate text-sm font-semibold text-white">
                          {p.displayName}
                        </h3>
                        <button
                          type="button"
                          onClick={() => {
                            setRenamingId(p.id);
                            setRenameValue(p.displayName);
                            setRenameDescValue(p.description ?? "");
                          }}
                          className="text-slate-500 hover:text-slate-200"
                          title="编辑工程名称与简介"
                        >
                          <Edit3 className="h-3.5 w-3.5" />
                        </button>
                      </div>
                    )}

                    {p.description && (
                      <p className="mt-1 text-xs text-slate-300/85">{p.description}</p>
                    )}

                    <div className="mt-1.5 flex flex-wrap items-center gap-1.5">
                      {p.sourceTools.map((t) => {
                        const tb = toolBadgeStyle(t);
                        return (
                          <span
                            key={t}
                            className={`rounded border px-1.5 py-0.5 text-[10px] font-medium ${tb.className}`}
                          >
                            {tb.label}
                          </span>
                        );
                      })}
                      {p.hostnames.map((h) => (
                        <span
                          key={h}
                          className="inline-flex items-center gap-0.5 rounded bg-slate-800 px-1.5 py-0.5 font-mono text-[10px] text-slate-300"
                        >
                          <Cpu className="h-2.5 w-2.5" />
                          {h}
                        </span>
                      ))}
                    </div>
                  </div>
                </div>

                <div className="shrink-0 text-right">
                  <div className="text-sm font-semibold text-white">{p.conversationCount} 会话</div>
                  <div className="text-[11px] text-emerald-400">
                    {p.approvedKnowledgeCount} 已内化知识
                  </div>
                </div>
              </div>

              {p.aliases.length > 1 && (
                <div className="mt-2.5 truncate text-[11px] text-slate-400">
                  已归并别名：{p.aliases.join(" / ")}
                </div>
              )}

              <div className="mt-3 flex flex-wrap items-center justify-between gap-2 border-t border-slate-800/80 pt-3">
                <span className="text-[11px] text-slate-500">
                  最近活跃：{formatDateTime(p.lastActivityAt)}
                </span>

                <div className="flex flex-wrap gap-1.5">
                  <button
                    type="button"
                    onClick={() => setReassignBucket(p)}
                    className="inline-flex items-center gap-1 rounded-md border border-slate-700 bg-slate-800 px-2.5 py-1 text-xs text-slate-200 hover:bg-slate-700"
                    title="让 AI 把此目录中混杂的会话拆分归队到对应工程"
                  >
                    <Split className="h-3 w-3 text-cyan-400" />
                    拆分归队
                  </button>
                  <button
                    type="button"
                    disabled={summarizingId === p.id}
                    onClick={() => void handleSummarize(p)}
                    className="inline-flex items-center gap-1 rounded-md border border-slate-700 bg-slate-800 px-2.5 py-1 text-xs text-slate-200 hover:bg-slate-700 disabled:opacity-50"
                  >
                    <Sparkles className="h-3 w-3 text-indigo-400" />
                    {summarizingId === p.id ? "总结中..." : "AI 总结"}
                  </button>
                  <button
                    type="button"
                    onClick={() => setExportProject(p)}
                    className="inline-flex items-center gap-1 rounded-md border border-slate-700 bg-slate-800 px-2.5 py-1 text-xs text-slate-200 hover:bg-slate-700"
                  >
                    <Download className="h-3 w-3 text-emerald-400" />
                    导出记忆
                  </button>
                  <button
                    type="button"
                    onClick={() => onOpenProjectTimeline(p.id)}
                    className="inline-flex items-center gap-1 rounded-md bg-indigo-600/20 px-2.5 py-1 text-xs font-medium text-indigo-300 hover:bg-indigo-600/30"
                  >
                    时间线
                    <ArrowRight className="h-3 w-3" />
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setDeletingProjectId(deletingProjectId === p.id ? null : p.id);
                      setDeleteMode("soft_delete_conversations");
                      setDeleteMoveTargetId("");
                    }}
                    className="inline-flex items-center gap-1 rounded-md border border-slate-700 bg-slate-900 px-2 py-1 text-xs text-slate-400 hover:border-rose-500/40 hover:text-rose-300"
                    title="清理、归档或删除该工程"
                  >
                    <Trash2 className="h-3 w-3" />
                  </button>
                </div>
              </div>

              {deletingProjectId === p.id && (
                <div className="mt-3 space-y-2 rounded-lg border border-rose-500/35 bg-rose-950/20 p-3 text-xs">
                  <div className="font-medium text-rose-200">
                    清理工程「{p.displayName}」（当前 {p.conversationCount} 条活跃会话，绝不删磁盘原文件）：
                  </div>
                  <div className="flex flex-wrap gap-2">
                    <label className="flex cursor-pointer items-center gap-1 text-slate-200">
                      <input
                        type="radio"
                        name={`del-mode-${p.id}`}
                        checked={deleteMode === "soft_delete_conversations"}
                        onChange={() => setDeleteMode("soft_delete_conversations")}
                      />
                      会话移入回收站
                    </label>
                    <label className="flex cursor-pointer items-center gap-1 text-slate-200">
                      <input
                        type="radio"
                        name={`del-mode-${p.id}`}
                        checked={deleteMode === "archive_conversations"}
                        onChange={() => setDeleteMode("archive_conversations")}
                      />
                      会话全部归档
                    </label>
                    <label className="flex cursor-pointer items-center gap-1 text-slate-200">
                      <input
                        type="radio"
                        name={`del-mode-${p.id}`}
                        checked={deleteMode === "move_to_project"}
                        onChange={() => setDeleteMode("move_to_project")}
                      />
                      迁移会话到其他工程并删除
                    </label>
                  </div>
                  {deleteMode === "move_to_project" && (
                    <select
                      value={deleteMoveTargetId}
                      onChange={(e) =>
                        setDeleteMoveTargetId(e.target.value ? Number(e.target.value) : "")
                      }
                      className="w-full rounded border border-slate-700 bg-slate-950 px-2.5 py-1.5 text-xs text-slate-100"
                    >
                      <option value="">选择接收工程...</option>
                      {projects
                        .filter((other) => other.id !== p.id)
                        .map((other) => (
                          <option key={other.id} value={other.id}>
                            {other.displayName} ({other.conversationCount} 会话)
                          </option>
                        ))}
                    </select>
                  )}
                  <div className="flex items-center justify-end gap-2">
                    <button
                      type="button"
                      onClick={() => setDeletingProjectId(null)}
                      className="rounded px-2 py-1 text-slate-400 hover:text-slate-200"
                    >
                      取消
                    </button>
                    <button
                      type="button"
                      disabled={deleteMode === "move_to_project" && !deleteMoveTargetId}
                      onClick={() => void handleConfirmDeleteProject(p)}
                      className="rounded-md bg-rose-600 px-3 py-1 font-medium text-white hover:bg-rose-500 disabled:opacity-40"
                    >
                      确认执行
                    </button>
                  </div>
                </div>
              )}
            </div>
          );
        })}
      </div>

      <ExportMemoryModal project={exportProject} onClose={() => setExportProject(null)} />
      <BucketReassignModal
        sourceProject={reassignBucket}
        allProjects={projects}
        onClose={() => setReassignBucket(null)}
        onApplied={(moved, emptied) => {
          setMessage(`已将 ${moved} 条会话归队至目标工程（原时间线已完整保留）。`);
          if (emptied && reassignBucket) {
            setDismissedBucketIds((prev) => new Set(prev).add(reassignBucket.id));
          }
          void load();
        }}
      />
    </div>
  );
}
