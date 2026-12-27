import type {
  AiConversationReassignSuggestion,
  AiHubSummary,
  AiProjectAuditResult,
  AutomationConfig,
  AutomationStatus,
  BatchAnalysisMode,
  BatchAnalysisPreview,
  BatchAnalysisStatus,
  ConversationDetail,
  ConversationListItem,
  ConversationStatus,
  DashboardStats,
  DataSourceRecord,
  DirectoryBrowseResult,
  DuplicateProjectSuggestion,
  KnowledgeCardRecord,
  KnowledgeStatus,
  KnowledgeType,
  LlmConfigPublic,
  LlmConfigUpdate,
  LlmProfilePublic,
  LlmProfileUpsert,
  MemoryRecallResult,
  OverviewResponse,
  ProfileSnapshot,
  ProjectDeleteMode,
  ProjectMemoryFormat,
  ProjectSummary,
  SanitizeIndexResult,
  ScanReport,
  SourceKind,
  TagFacet,
  WikiExportResult,
} from "../shared/types";

let csrfTokenPromise: Promise<string> | null = null;

async function getCsrfToken(): Promise<string> {
  if (!csrfTokenPromise) {
    csrfTokenPromise = fetch("/api/csrf-token")
      .then((r) => r.json())
      .then((d: { token: string }) => d.token)
      .catch((err) => {
        csrfTokenPromise = null;
        throw err;
      });
  }
  return csrfTokenPromise;
}

async function apiFetch<T>(
  url: string,
  options: { method?: string; body?: unknown } = {}
): Promise<T> {
  const method = options.method || "GET";
  const headers: Record<string, string> = {};
  if (options.body !== undefined) {
    headers["Content-Type"] = "application/json";
  }
  if (method !== "GET" && method !== "HEAD") {
    headers["X-Chronicle-CSRF"] = await getCsrfToken();
  }

  const res = await fetch(url, {
    method,
    headers,
    body: options.body !== undefined ? JSON.stringify(options.body) : undefined,
  });

  if (res.status === 403 && method !== "GET") {
    // Refresh CSRF token once in case server restarted
    csrfTokenPromise = null;
    headers["X-Chronicle-CSRF"] = await getCsrfToken();
    const retry = await fetch(url, {
      method,
      headers,
      body: options.body !== undefined ? JSON.stringify(options.body) : undefined,
    });
    if (!retry.ok) {
      const errData = (await retry.json().catch(() => ({}))) as { error?: string };
      throw new Error(errData.error || `请求失败 (${retry.status})`);
    }
    return retry.json() as Promise<T>;
  }

  if (!res.ok) {
    const errData = (await res.json().catch(() => ({}))) as { error?: string };
    throw new Error(errData.error || `请求失败 (${res.status})`);
  }
  return res.json() as Promise<T>;
}

export const api = {
  getStats: () => apiFetch<DashboardStats>("/api/stats"),
  getOverview: () => apiFetch<OverviewResponse>("/api/overview"),
  getAiHub: () => apiFetch<AiHubSummary>("/api/ai-hub"),
  getProfile: (days = 14) =>
    apiFetch<ProfileSnapshot>(`/api/profile?days=${encodeURIComponent(String(days))}`),
  updateProfile: (payload: { manualRules?: string; aiCompiledProfile?: string }) =>
    apiFetch<ProfileSnapshot>("/api/profile", { method: "PUT", body: payload }),
  compileProfile: () =>
    apiFetch<ProfileSnapshot>("/api/profile/compile", { method: "POST", body: {} }),
  captureMemory: (payload: {
    type?: "thought" | "runbook" | "adr" | "pattern";
    title: string;
    content: string;
    projectId?: number | null;
    tags?: string[];
  }) =>
    apiFetch<{ card: KnowledgeCardRecord }>("/api/memory/capture", {
      method: "POST",
      body: payload,
    }),
  recallMemory: (payload: {
    query: string;
    projectQuery?: string;
    tokenBudget?: number;
    includeDrafts?: boolean;
  }) =>
    apiFetch<MemoryRecallResult>("/api/memory/recall", {
      method: "POST",
      body: payload,
    }),
  exportWiki: (payload: { targetDir: string; includeDrafts?: boolean }) =>
    apiFetch<WikiExportResult>("/api/export/wiki", {
      method: "POST",
      body: payload,
    }),

  listSources: () => apiFetch<{ sources: DataSourceRecord[] }>("/api/sources"),
  browseDirectory: (dirPath?: string) =>
    apiFetch<DirectoryBrowseResult>(
      `/api/fs/browse${dirPath ? `?path=${encodeURIComponent(dirPath)}` : ""}`
    ),
  addSource: (payload: { name?: string; kind?: SourceKind; rootPath: string }) =>
    apiFetch<{ id: number; report: ScanReport }>("/api/sources", {
      method: "POST",
      body: payload,
    }),
  updateSource: (id: number, payload: { enabled?: boolean; name?: string; kind?: SourceKind }) =>
    apiFetch<{ ok: boolean; kindChanged?: boolean }>(`/api/sources/${id}`, {
      method: "PATCH",
      body: payload,
    }),
  deleteSource: (id: number) =>
    apiFetch<{ ok: boolean }>(`/api/sources/${id}`, { method: "DELETE" }),
  scanSources: (dataSourceId?: number, force = false) =>
    apiFetch<{ reports: ScanReport[] }>("/api/sources/scan", {
      method: "POST",
      body: { dataSourceId, force },
    }),

  listProjects: () =>
    apiFetch<{ projects: ProjectSummary[]; suggestions: DuplicateProjectSuggestion[] }>(
      "/api/projects"
    ),
  aiSuggestProjectMerges: () =>
    apiFetch<AiProjectAuditResult>("/api/projects/ai-suggestions", {
      method: "POST",
      body: {},
    }),
  aiSuggestBucketReassign: (projectId: number, limit = 45) =>
    apiFetch<{
      suggestions: AiConversationReassignSuggestion[];
      scannedCount: number;
      remainingTotal: number;
      model: string;
    }>(`/api/projects/${projectId}/ai-reassign`, {
      method: "POST",
      body: { limit },
    }),
  reassignConversations: (moves: Array<{ conversationId: string; targetProjectId: number }>) =>
    apiFetch<{ moved: number }>("/api/projects/reassign-conversations", {
      method: "POST",
      body: { moves },
    }),
  mergeProjects: (payload: {
    sourceProjectIds: number[];
    targetProjectId: number;
    newDisplayName?: string;
  }) =>
    apiFetch<{ targetProjectId: number; movedConversations: number }>("/api/projects/merge", {
      method: "POST",
      body: payload,
    }),
  renameProject: (id: number, payload: { displayName: string; description?: string }) =>
    apiFetch<{ ok: boolean }>(`/api/projects/${id}`, { method: "PATCH", body: payload }),
  createProject: (payload: { displayName: string; description?: string }) =>
    apiFetch<{ id: number; displayName: string }>("/api/projects", {
      method: "POST",
      body: payload,
    }),
  deleteProject: (
    id: number,
    payload: { mode: ProjectDeleteMode; targetProjectId?: number }
  ) =>
    apiFetch<{ deletedProject: boolean; affectedConversations: number; mode: ProjectDeleteMode }>(
      `/api/projects/${id}`,
      { method: "DELETE", body: payload }
    ),
  batchUpdateProjectProfiles: (
    updates: Array<{ projectId: number; displayName?: string; description?: string }>
  ) =>
    apiFetch<{ updated: number; renamed: number }>("/api/projects/batch-update", {
      method: "POST",
      body: { updates },
    }),
  deleteEmptyProjects: () =>
    apiFetch<{ deleted: number }>("/api/projects/empty", { method: "DELETE" }),
  summarizeProject: (id: number) =>
    apiFetch<{ card: KnowledgeCardRecord }>(`/api/projects/${id}/summarize`, {
      method: "POST",
      body: {},
    }),
  exportProjectMemory: (id: number, format: ProjectMemoryFormat, includeDrafts: boolean) =>
    apiFetch<{ filename: string; format: ProjectMemoryFormat; content: string; cardCount: number }>(
      `/api/projects/${id}/export?format=${encodeURIComponent(format)}&includeDrafts=${includeDrafts ? "1" : "0"}`
    ),
  writeProjectMemory: (
    id: number,
    payload: { format: "agents-md" | "claude-md" | "cursor-mdc"; targetDir: string; includeDrafts: boolean }
  ) =>
    apiFetch<{ ok: boolean; writtenPath: string; cardCount: number }>(
      `/api/projects/${id}/export/write`,
      { method: "POST", body: payload }
    ),

  listConversations: (params: {
    q?: string;
    status?: ConversationStatus;
    projectId?: number;
    tool?: string;
    hostname?: string;
    tag?: string;
    analyzed?: "yes" | "no";
    sort?: "created" | "analyzed";
    minValue?: number;
    limit?: number;
    offset?: number;
  }) => {
    const sp = new URLSearchParams();
    if (params.q) sp.set("q", params.q);
    if (params.status) sp.set("status", params.status);
    if (params.projectId) sp.set("projectId", String(params.projectId));
    if (params.tool) sp.set("tool", params.tool);
    if (params.hostname) sp.set("hostname", params.hostname);
    if (params.tag) sp.set("tag", params.tag);
    if (params.analyzed) sp.set("analyzed", params.analyzed);
    if (params.sort) sp.set("sort", params.sort);
    if (params.minValue) sp.set("minValue", String(params.minValue));
    if (params.limit) sp.set("limit", String(params.limit));
    if (params.offset) sp.set("offset", String(params.offset));
    return apiFetch<{ total: number; items: ConversationListItem[] }>(
      `/api/conversations?${sp.toString()}`
    );
  },
  listTags: (projectId?: number) =>
    apiFetch<{ tags: TagFacet[] }>(
      `/api/tags${projectId ? `?projectId=${encodeURIComponent(String(projectId))}` : ""}`
    ),
  batchUpdateConversationTags: (payload: {
    conversationIds: string[];
    primaryTag?: string;
    addTags?: string[];
    removeTags?: string[];
  }) =>
    apiFetch<{ updated: number }>("/api/conversations/batch/tags", {
      method: "POST",
      body: payload,
    }),
  batchMoveConversationProject: (payload: {
    conversationIds: string[];
    targetProjectId: number;
  }) =>
    apiFetch<{ moved: number; targetProjectId: number; targetProjectName: string }>(
      "/api/conversations/batch/project",
      { method: "POST", body: payload }
    ),
  batchUpdateConversationStatus: (conversationIds: string[], status: ConversationStatus) =>
    apiFetch<{ updated: number; status: ConversationStatus }>("/api/conversations/batch/status", {
      method: "POST",
      body: { conversationIds, status },
    }),
  updateConversationStatus: (id: string, status: ConversationStatus) =>
    apiFetch<{ id: string; status: ConversationStatus; statusUpdatedAt: number }>(
      `/api/conversations/${encodeURIComponent(id)}/status`,
      { method: "PATCH", body: { status } }
    ),
  getConversation: (id: string) =>
    apiFetch<ConversationDetail>(`/api/conversations/${encodeURIComponent(id)}`),
  updateConversationTags: (id: string, primaryTag: string, tags: string[]) =>
    apiFetch<{ ok: boolean; primaryTag: string; tags: string[] }>(
      `/api/conversations/${encodeURIComponent(id)}/tags`,
      { method: "PUT", body: { primaryTag, tags } }
    ),
  updateConversationProject: (id: string, projectId: number) =>
    apiFetch<{ ok: boolean; projectId: number; projectName: string }>(
      `/api/conversations/${encodeURIComponent(id)}/project`,
      { method: "PATCH", body: { projectId } }
    ),
  updateConversationTitle: (id: string, aiTitle: string) =>
    apiFetch<{ ok: boolean; aiTitle: string | null }>(
      `/api/conversations/${encodeURIComponent(id)}/title`,
      { method: "PATCH", body: { aiTitle } }
    ),
  updateConversationMeta: (
    id: string,
    payload: {
      aiTitle?: string | null;
      summary?: string | null;
      outcome?: string | null;
      valueScore?: number | null;
    }
  ) =>
    apiFetch<{
      ok: boolean;
      aiTitle: string | null;
      summary: string | null;
      outcome: string | null;
      valueScore: number | null;
    }>(`/api/conversations/${encodeURIComponent(id)}/meta`, {
      method: "PATCH",
      body: payload,
    }),
  mergeConversations: (payload: {
    sourceIds: string[];
    targetId: string;
    newTitle?: string;
  }) =>
    apiFetch<{ ok: boolean; targetId: string; mergedCount: number }>(
      "/api/conversations/merge",
      { method: "POST", body: payload }
    ),
  analyzeConversation: (id: string, mode: "tag" | "distill") =>
    apiFetch<{ mode: string; result?: unknown; cards?: KnowledgeCardRecord[] }>(
      `/api/conversations/${encodeURIComponent(id)}/analyze`,
      { method: "POST", body: { mode } }
    ),

  listKnowledge: (params: { q?: string; projectId?: number; status?: string; type?: string }) => {
    const sp = new URLSearchParams();
    if (params.q) sp.set("q", params.q);
    if (params.projectId) sp.set("projectId", String(params.projectId));
    if (params.status) sp.set("status", params.status);
    if (params.type) sp.set("type", params.type);
    return apiFetch<{ cards: KnowledgeCardRecord[] }>(`/api/knowledge?${sp.toString()}`);
  },
  createKnowledge: (payload: {
    projectId?: number | null;
    conversationId?: string | null;
    type: KnowledgeType;
    title: string;
    content: string;
    tags?: string[];
    status?: KnowledgeStatus;
  }) => apiFetch<{ id: number }>("/api/knowledge", { method: "POST", body: payload }),
  updateKnowledge: (
    id: number,
    payload: {
      title?: string;
      content?: string;
      type?: KnowledgeType;
      tags?: string[];
      status?: KnowledgeStatus;
    }
  ) => apiFetch<{ ok: boolean }>(`/api/knowledge/${id}`, { method: "PATCH", body: payload }),
  deleteKnowledge: (id: number) =>
    apiFetch<{ ok: boolean }>(`/api/knowledge/${id}`, { method: "DELETE" }),
  approveAllKnowledge: (payload?: { projectId?: number; type?: KnowledgeType }) =>
    apiFetch<{ approved: number }>("/api/knowledge/approve-all", {
      method: "POST",
      body: payload ?? {},
    }),
  buildCardsPromptPack: (cardIds: number[]) =>
    apiFetch<{ content: string }>("/api/knowledge/prompt-pack", {
      method: "POST",
      body: { cardIds },
    }),

  getSettings: () =>
    apiFetch<{
      llm: LlmConfigPublic;
      profiles: LlmProfilePublic[];
      activeProfileId: string | null;
      dbPath: string;
      mcpSnippets: { cursor: string; codex: string; claudeCode: string };
    }>("/api/settings"),
  createLlmProfile: (payload: LlmProfileUpsert) =>
    apiFetch<{ profile: LlmProfilePublic; profiles: LlmProfilePublic[]; llm: LlmConfigPublic }>(
      "/api/settings/llm/profiles",
      { method: "POST", body: payload }
    ),
  updateLlmProfile: (id: string, payload: Partial<LlmProfileUpsert>) =>
    apiFetch<{ profile: LlmProfilePublic; profiles: LlmProfilePublic[]; llm: LlmConfigPublic }>(
      `/api/settings/llm/profiles/${encodeURIComponent(id)}`,
      { method: "PUT", body: payload }
    ),
  activateLlmProfile: (id: string) =>
    apiFetch<{ profiles: LlmProfilePublic[]; llm: LlmConfigPublic }>(
      `/api/settings/llm/profiles/${encodeURIComponent(id)}/activate`,
      { method: "POST", body: {} }
    ),
  deleteLlmProfile: (id: string) =>
    apiFetch<{ profiles: LlmProfilePublic[]; llm: LlmConfigPublic }>(
      `/api/settings/llm/profiles/${encodeURIComponent(id)}`,
      { method: "DELETE" }
    ),
  updateLlmOptions: (payload: Pick<LlmConfigUpdate, "concurrency" | "skipProjects" | "minCharsForAi">) =>
    apiFetch<{ llm: LlmConfigPublic; profiles: LlmProfilePublic[] }>("/api/settings/llm/options", {
      method: "PUT",
      body: payload,
    }),
  testLlmSettings: (payload?: LlmConfigUpdate) =>
    apiFetch<{ ok: boolean; model: string; reply: string }>("/api/settings/llm/test", {
      method: "POST",
      body: payload ?? {},
    }),
  fetchLlmModels: (payload?: LlmConfigUpdate) =>
    apiFetch<{ models: string[] }>("/api/settings/llm/models", {
      method: "POST",
      body: payload ?? {},
    }),
  getBatchStatus: () => apiFetch<BatchAnalysisStatus>("/api/analysis/batch"),
  previewBatchAnalysis: (params: {
    mode: BatchAnalysisMode;
    projectId?: number;
    onlyUnanalyzed?: boolean;
    minConversations?: number;
  }) => {
    const sp = new URLSearchParams({ mode: params.mode });
    if (params.projectId) sp.set("projectId", String(params.projectId));
    if (params.onlyUnanalyzed === false) sp.set("onlyUnanalyzed", "0");
    if (params.minConversations) sp.set("minConversations", String(params.minConversations));
    return apiFetch<BatchAnalysisPreview>(`/api/analysis/batch/preview?${sp.toString()}`);
  },
  startBatchAnalysis: (payload: {
    mode: BatchAnalysisMode;
    projectId?: number;
    conversationIds?: string[];
    limit?: number | "all";
    onlyUnanalyzed?: boolean;
    autoClassify?: boolean;
    minConversations?: number;
  }) => apiFetch<BatchAnalysisStatus>("/api/analysis/batch", { method: "POST", body: payload }),
  cancelBatchAnalysis: () =>
    apiFetch<BatchAnalysisStatus>("/api/analysis/batch/cancel", { method: "POST", body: {} }),
  getAutomationStatus: () => apiFetch<AutomationStatus>("/api/automation"),
  updateAutomationConfig: (patch: Partial<AutomationConfig>) =>
    apiFetch<AutomationStatus>("/api/automation", { method: "PUT", body: patch }),
  runAutomationNow: () =>
    apiFetch<AutomationStatus>("/api/automation/run", { method: "POST", body: {} }),
  sanitizeConversationIndex: () =>
    apiFetch<SanitizeIndexResult>("/api/maintenance/sanitize-index", { method: "POST", body: {} }),
};
