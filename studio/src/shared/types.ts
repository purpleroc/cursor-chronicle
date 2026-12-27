export type SourceTool = "cursor" | "codex" | "chatgpt" | "claude-code" | "markdown";

export type SourceKind = "cursor-chronicle" | "codex-home" | "ai-archive" | "markdown-dir";

export type KnowledgeType = "runbook" | "adr" | "pattern" | "project_summary" | "thought";

export type KnowledgeStatus = "draft" | "approved" | "archived";

export type ConversationStatus = "active" | "archived" | "deleted";

export type LlmProviderType = "openai-compatible" | "anthropic";

export const DEFAULT_TAG_TAXONOMY = [
  "排障",
  "需求开发",
  "架构重构",
  "安全审计",
  "技术调研",
  "配置运维",
  "闲聊问答",
] as const;

export interface DataSourceRecord {
  id: number;
  name: string;
  kind: SourceKind;
  detectedKind?: SourceKind | null;
  rootPath: string;
  enabled: boolean;
  lastScanAt: number | null;
  lastFileCount: number;
  lastError: string | null;
  createdAt: number;
}

export interface ProjectSummary {
  id: number;
  canonicalKey: string;
  displayName: string;
  gitRemote: string | null;
  workspacePaths: string[];
  aliases: string[];
  description: string | null;
  conversationCount: number;
  sourceTools: SourceTool[];
  hostnames: string[];
  firstActivityAt: number | null;
  lastActivityAt: number | null;
  approvedKnowledgeCount: number;
}

export interface DuplicateProjectSuggestion {
  reason: string;
  suggestedTargetId: number;
  suggestedTargetName: string;
  projects: Array<{
    id: number;
    displayName: string;
    conversationCount: number;
    sourceTools: SourceTool[];
  }>;
}

export interface AiProjectMergeSuggestion {
  suggestedTargetId: number;
  suggestedTargetName: string;
  confidence: "high" | "medium" | "low";
  reason: string;
  projects: Array<{
    id: number;
    displayName: string;
    conversationCount: number;
    sourceTools: SourceTool[];
  }>;
}

export interface AiMixedBucketNotice {
  projectId: number;
  displayName: string;
  conversationCount: number;
  reason: string;
}

export interface AiProjectRenameSuggestion {
  projectId: number;
  currentName: string;
  suggestedName: string;
  shouldRename: boolean;
  description: string;
  conversationCount: number;
  reason: string;
}

export interface AiProjectAuditResult {
  projectProfiles: AiProjectRenameSuggestion[];
  mergeGroups: AiProjectMergeSuggestion[];
  mixedBuckets: AiMixedBucketNotice[];
  model: string;
}

export interface AiConversationReassignSuggestion {
  conversationId: string;
  title: string;
  createdAt: number;
  sourceTool: SourceTool;
  targetProjectId: number;
  targetProjectName: string;
  confidence: "high" | "medium" | "low";
  reason: string;
}

export interface ConversationSourceRecord {
  id: number;
  conversationId: string;
  dataSourceId: number;
  dataSourceName: string;
  sourceTool: SourceTool;
  filePath: string;
  rawProjectName: string;
  workspacePath: string | null;
  hostname: string;
  machineId: string | null;
  originKind: string;
  createdAt: number;
  lastUpdatedAt: number;
  fileSize: number;
  turnCount: number;
  isCanonical: boolean;
}

export interface ConversationListItem {
  id: string;
  externalId: string;
  sourceTool: SourceTool;
  projectId: number;
  projectName: string;
  title: string;
  aiTitle: string | null;
  hostname: string;
  originKind: string;
  createdAt: number;
  lastUpdatedAt: number;
  turnCount: number;
  charCount: number;
  toolUseCount: number;
  duplicateCount: number;
  hostnames: string[];
  primaryTag: string | null;
  tags: string[];
  summary: string | null;
  outcome: string | null;
  valueScore: number | null;
  analyzedAt: number | null;
  status: ConversationStatus;
  snippet?: string;
}

export interface ConversationTurn {
  role: "user" | "assistant";
  timestamp?: string;
  text: string;
  tools?: Array<{ name: string; preview: string }>;
}

export interface ConversationDetail extends ConversationListItem {
  canonicalFilePath: string;
  workspacePath: string | null;
  gitRemote: string | null;
  turns: ConversationTurn[];
  rawMarkdown: string;
  sources: ConversationSourceRecord[];
  knowledgeCards: KnowledgeCardRecord[];
}

export interface KnowledgeCardRecord {
  id: number;
  projectId: number | null;
  projectName: string | null;
  conversationId: string | null;
  conversationTitle: string | null;
  type: KnowledgeType;
  title: string;
  content: string;
  tags: string[];
  status: KnowledgeStatus;
  confidence: number | null;
  createdAt: number;
  updatedAt: number;
}

export interface LlmProfilePublic {
  id: string;
  name: string;
  presetId: string;
  provider: LlmProviderType;
  baseUrl: string;
  hasApiKey: boolean;
  apiKeyMasked: string;
  fastModel: string;
  strongModel: string;
  isActive: boolean;
  updatedAt: number;
}

export interface LlmProfileUpsert {
  name: string;
  presetId?: string;
  provider: LlmProviderType;
  baseUrl: string;
  apiKey?: string;
  clearApiKey?: boolean;
  fastModel: string;
  strongModel: string;
  activate?: boolean;
}

export interface LlmConfigPublic {
  activeProfileId: string | null;
  presetId: string;
  provider: LlmProviderType;
  baseUrl: string;
  hasApiKey: boolean;
  apiKeyMasked: string;
  fastModel: string;
  strongModel: string;
  concurrency: number;
  skipProjects: string[];
  minCharsForAi: number;
}

export interface LlmConfigUpdate {
  profileId?: string;
  presetId?: string;
  provider?: LlmProviderType;
  baseUrl?: string;
  apiKey?: string;
  clearApiKey?: boolean;
  fastModel?: string;
  strongModel?: string;
  concurrency?: number;
  skipProjects?: string[];
  minCharsForAi?: number;
}

export interface ScanReport {
  dataSourceId: number;
  filesScanned: number;
  filesUnchanged: number;
  conversationsUpserted: number;
  duplicatesLinked: number;
  errors: number;
  durationMs: number;
}

export interface TagFacet {
  tag: string;
  count: number;
  isPrimaryCount: number;
}

export type BatchAnalysisMode = "tag" | "distill" | "project_summary";

export interface BatchAnalysisStatus {
  running: boolean;
  cancelled?: boolean;
  abortedReason?: string | null;
  mode: BatchAnalysisMode | null;
  projectId?: number | null;
  model?: string | null;
  total: number;
  completed: number;
  skipped: number;
  failed: number;
  currentTitle: string | null;
  startedAt: number | null;
  finishedAt: number | null;
  lastError: string | null;
}

export interface BatchAnalysisPreview {
  mode: BatchAnalysisMode;
  pendingCount: number;
  skippedShortCount: number;
  skippedPrivacyCount: number;
  minCharsForAi: number;
  model: string;
  profileName: string;
  concurrency: number;
}

export interface OverviewConversationRow {
  id: string;
  projectId: number;
  projectName: string;
  displayTitle: string;
  originalTitle: string;
  hasAiTitle: boolean;
  summary: string | null;
  primaryTag: string | null;
  outcome: string | null;
  valueScore: number | null;
  sourceTool: SourceTool;
  hostname: string;
  createdAt: number;
  monthKey: string;
}

export interface OverviewProjectDigest {
  id: number;
  displayName: string;
  description: string | null;
  conversationCount: number;
  aiTitledCount: number;
  sourceTools: SourceTool[];
  lastActivityAt: number | null;
  summaryCardId: number | null;
  summaryTitle: string | null;
  summaryContent: string | null;
  summaryStatus: KnowledgeStatus | null;
  knowledgeCount: number;
  conversations: OverviewConversationRow[];
}

export interface OverviewMonthGroup {
  month: string;
  conversationCount: number;
  projectCount: number;
  conversations: OverviewConversationRow[];
}

export interface OverviewResponse {
  totals: {
    totalProjects: number;
    multiSessionProjects: number;
    projectsWithSummary: number;
    totalConversations: number;
    aiTitledConversations: number;
    pendingTitleConversations: number;
    skippedShortTitleConversations: number;
    skippedPrivacyTitleConversations: number;
    minCharsForAi: number;
    totalKnowledgeCards: number;
    approvedKnowledgeCards: number;
    draftKnowledgeCards: number;
  };
  projects: OverviewProjectDigest[];
  months: OverviewMonthGroup[];
  lastWikiExportDir: string | null;
}

export interface WikiExportResult {
  targetDir: string;
  projectFiles: number;
  monthFiles: number;
  knowledgeFiles: number;
  totalConversations: number;
  totalCards: number;
  exportedAt: number;
}

export interface PersonalProfileRecord {
  manualRules: string;
  aiCompiledProfile: string;
  compiledAt: number | null;
  compiledModel: string | null;
  updatedAt: number;
}

export interface ProfileSnapshot {
  profile: PersonalProfileRecord;
  recentDays: number;
  recentConversationCount: number;
  recentActiveProjects: Array<{
    id: number;
    displayName: string;
    description: string | null;
    recentCount: number;
  }>;
  topTags: Array<{ tag: string; count: number }>;
  recentThoughts: Array<{
    id: number;
    type: KnowledgeType;
    title: string;
    content: string;
    projectName: string | null;
    updatedAt: number;
  }>;
  combinedMarkdown: string;
}

export interface DashboardStats {
  totalProjects: number;
  totalConversations: number;
  archivedConversations: number;
  deletedConversations: number;
  totalRawFiles: number;
  dedupedFiles: number;
  analyzedConversations: number;
  approvedKnowledge: number;
  draftKnowledge: number;
  byTool: Record<string, number>;
  byTag: Array<{ tag: string; count: number }>;
  byHost: Array<{ hostname: string; count: number }>;
}

export interface DirectoryEntryInfo {
  name: string;
  path: string;
  isDirectory: boolean;
}

export interface DirectoryBrowseResult {
  currentPath: string;
  parentPath: string | null;
  detectedKind: SourceKind | null;
  entries: DirectoryEntryInfo[];
  quickPaths: Array<{ label: string; path: string; kind: SourceKind | null; exists: boolean }>;
}

export type ProjectMemoryFormat = "agents-md" | "claude-md" | "cursor-mdc" | "prompt-pack";

export interface AutomationConfig {
  enabled: boolean;
  intervalMinutes: number;
  autoScan: boolean;
  autoTag: boolean;
  autoDistill: boolean;
  maxTagPerRun: number;
  maxDistillPerRun: number;
  redactSecretsForLlm: boolean;
}

export interface AutomationRunSummary {
  sourcesScanned: number;
  filesScanned: number;
  conversationsUpserted: number;
  tagged: number;
  distilled: number;
  secretsRedacted: number;
}

export interface AutomationStatus {
  config: AutomationConfig;
  running: boolean;
  nextRunAt: number | null;
  lastRunAt: number | null;
  lastDurationMs: number | null;
  lastTrigger: "timer" | "manual" | null;
  lastSummary: AutomationRunSummary | null;
  lastError: string | null;
}

export interface SanitizeIndexResult {
  scanned: number;
  cleaned: number;
  charsRemoved: number;
  durationMs: number;
}

export type ProjectDeleteMode =
  | "archive_conversations"
  | "soft_delete_conversations"
  | "move_to_project";

export type AiRunMode =
  | "tag"
  | "distill"
  | "project_summary"
  | "profile_compile"
  | "auto_pipeline";

export interface AiRunOutputItem {
  kind: "conversation" | "knowledge" | "profile";
  id: string;
  title: string;
  subtitle?: string | null;
  projectName?: string | null;
  badge?: string | null;
  status?: KnowledgeStatus | null;
  valueScore?: number | null;
}

export interface AiRunLogRecord {
  id: number;
  mode: AiRunMode;
  trigger: "manual" | "auto";
  model: string;
  totalCount: number;
  completedCount: number;
  failedCount: number;
  createdCardsCount: number;
  summaryText: string;
  outputs: AiRunOutputItem[];
  startedAt: number;
  finishedAt: number;
}

export interface AiHubPipelineStats {
  totalActiveConversations: number;
  totalProjects: number;
  aiTitledConversations: number;
  pendingTitleConversations: number;
  skippedShortTitleConversations: number;
  minCharsForAi: number;
  highValueConversations: number;
  pendingDistillConversations: number;
  multiSessionProjects: number;
  projectsWithSummary: number;
  draftKnowledgeCards: number;
  approvedKnowledgeCards: number;
  knowledgeByType: Record<string, { draft: number; approved: number }>;
  profileCompiledAt: number | null;
  profileManualChars: number;
  profileAiChars: number;
}

export interface AiHubSummary {
  pipeline: AiHubPipelineStats;
  recentRuns: AiRunLogRecord[];
  draftCards: KnowledgeCardRecord[];
  recentAnalyzedConversations: Array<{
    id: string;
    title: string;
    projectName: string;
    primaryTag: string | null;
    summary: string | null;
    outcome: string | null;
    valueScore: number | null;
    analyzedAt: number;
  }>;
}

export interface MemoryRecallResult {
  query: string;
  markdown: string;
  hitCards: number;
  hitConversations: number;
  charCount: number;
  estimatedTokens: number;
  includeDrafts: boolean;
}
