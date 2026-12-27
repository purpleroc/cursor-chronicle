import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { findPresetById, inferPresetIdFromBaseUrl } from "../shared/llm-presets.js";
import type {
  AutomationConfig,
  LlmConfigPublic,
  LlmConfigUpdate,
  LlmProfilePublic,
  LlmProfileUpsert,
  LlmProviderType,
} from "../shared/types.js";

export interface StoredLlmProfile {
  id: string;
  name: string;
  presetId: string;
  provider: LlmProviderType;
  baseUrl: string;
  apiKey: string;
  fastModel: string;
  strongModel: string;
  updatedAt: number;
}

export interface StoredLlmOptions {
  concurrency: number;
  skipProjects: string[];
  minCharsForAi: number;
  lastWikiExportDir?: string | null;
  automation?: Partial<AutomationConfig>;
}

export interface StoredLlmConfig {
  activeProfileId: string | null;
  presetId: string;
  provider: LlmProviderType;
  baseUrl: string;
  apiKey: string;
  fastModel: string;
  strongModel: string;
  concurrency: number;
  skipProjects: string[];
  minCharsForAi: number;
}

interface PersistedStudioConfig {
  activeProfileId?: string | null;
  profiles?: StoredLlmProfile[];
  options?: Partial<StoredLlmOptions>;
  /** Legacy single-profile field from v0.1; migrated automatically into `profiles`. */
  llm?: Partial<StoredLlmConfig>;
}

const DEFAULT_OPTIONS: StoredLlmOptions = {
  concurrency: 3,
  skipProjects: [],
  minCharsForAi: 240,
};

const DEFAULT_AUTOMATION: AutomationConfig = {
  enabled: false,
  intervalMinutes: 30,
  autoScan: true,
  autoTag: true,
  autoDistill: false,
  maxTagPerRun: 25,
  maxDistillPerRun: 10,
  redactSecretsForLlm: true,
};

function normalizeAutomation(raw?: Partial<AutomationConfig>): AutomationConfig {
  return {
    enabled: Boolean(raw?.enabled ?? DEFAULT_AUTOMATION.enabled),
    intervalMinutes: clampInt(raw?.intervalMinutes ?? DEFAULT_AUTOMATION.intervalMinutes, 5, 1440),
    autoScan: raw?.autoScan !== undefined ? Boolean(raw.autoScan) : DEFAULT_AUTOMATION.autoScan,
    autoTag: raw?.autoTag !== undefined ? Boolean(raw.autoTag) : DEFAULT_AUTOMATION.autoTag,
    autoDistill: raw?.autoDistill !== undefined ? Boolean(raw.autoDistill) : DEFAULT_AUTOMATION.autoDistill,
    maxTagPerRun: clampInt(raw?.maxTagPerRun ?? DEFAULT_AUTOMATION.maxTagPerRun, 0, 200),
    maxDistillPerRun: clampInt(raw?.maxDistillPerRun ?? DEFAULT_AUTOMATION.maxDistillPerRun, 0, 100),
    redactSecretsForLlm:
      raw?.redactSecretsForLlm !== undefined
        ? Boolean(raw.redactSecretsForLlm)
        : DEFAULT_AUTOMATION.redactSecretsForLlm,
  };
}

const DEFAULT_PROFILE_BASE = {
  presetId: "deepseek",
  provider: "openai-compatible" as LlmProviderType,
  baseUrl: "https://api.deepseek.com/v1",
  apiKey: "",
  fastModel: "deepseek-chat",
  strongModel: "deepseek-reasoner",
};

export function getStudioDataDir(): string {
  const override = process.env.CHRONICLE_STUDIO_DATA_DIR?.trim();
  const dir = override
    ? path.resolve(override)
    : path.join(os.homedir(), ".cursor-chronicle", "studio");
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  return dir;
}

export function getDbPath(): string {
  return path.join(getStudioDataDir(), "chronicle-studio.sqlite");
}

function getConfigPath(): string {
  return path.join(getStudioDataDir(), "config.json");
}

/**
 * Validates user-provided LLM base URLs to prevent SSRF / invalid schemes.
 * Allows http/https only; blocks cloud metadata endpoints and non-web protocols.
 */
export function validateLlmBaseUrl(rawUrl: string): string {
  const trimmed = rawUrl.trim().replace(/\/+$/, "");
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw new Error("无效的 API Base URL 格式。");
  }

  if (parsed.protocol !== "https:" && parsed.protocol !== "http:") {
    throw new Error("API Base URL 仅支持 http:// 或 https:// 协议。");
  }

  const host = parsed.hostname.toLowerCase();
  const blockedHosts = new Set([
    "169.254.169.254",
    "metadata.google.internal",
    "metadata.goog",
    "100.100.100.200",
    "0.0.0.0",
  ]);
  if (blockedHosts.has(host) || host.startsWith("169.254.")) {
    throw new Error("禁止指向云元数据或受限内网地址。");
  }

  if (parsed.username || parsed.password) {
    throw new Error("API Base URL 不允许嵌入用户名或密码。");
  }

  return trimmed;
}

export function maskApiKey(key: string): string {
  const trimmed = key.trim();
  if (!trimmed) return "";
  if (trimmed.length <= 8) return "****";
  return `${trimmed.slice(0, 4)}***${trimmed.slice(-4)}`;
}

function readPersistedState(): {
  activeProfileId: string | null;
  profiles: StoredLlmProfile[];
  options: StoredLlmOptions;
} {
  const configPath = getConfigPath();
  let raw: PersistedStudioConfig = {};
  try {
    if (fs.existsSync(configPath)) {
      raw = JSON.parse(fs.readFileSync(configPath, "utf8")) as PersistedStudioConfig;
    }
  } catch {
    raw = {};
  }

  let profiles: StoredLlmProfile[] = Array.isArray(raw.profiles)
    ? raw.profiles.filter((p) => p && typeof p.id === "string" && typeof p.baseUrl === "string")
    : [];

  // Smoothly migrate legacy single `llm` block into a saved profile
  if (profiles.length === 0 && raw.llm && (raw.llm.baseUrl || raw.llm.apiKey)) {
    const baseUrl = raw.llm.baseUrl || DEFAULT_PROFILE_BASE.baseUrl;
    const presetId = raw.llm.presetId || inferPresetIdFromBaseUrl(baseUrl);
    const preset = findPresetById(presetId);
    const migratedId = "default";
    profiles = [
      {
        id: migratedId,
        name: preset?.shortLabel ? `${preset.shortLabel} (默认)` : "默认凭证",
        presetId,
        provider: raw.llm.provider === "anthropic" ? "anthropic" : "openai-compatible",
        baseUrl,
        apiKey: raw.llm.apiKey || "",
        fastModel: raw.llm.fastModel || DEFAULT_PROFILE_BASE.fastModel,
        strongModel: raw.llm.strongModel || DEFAULT_PROFILE_BASE.strongModel,
        updatedAt: Date.now(),
      },
    ];
  }

  let activeProfileId =
    raw.activeProfileId && profiles.some((p) => p.id === raw.activeProfileId)
      ? raw.activeProfileId
      : profiles[0]?.id ?? null;

  const optSource = raw.options ?? raw.llm ?? {};
  const lastWikiRaw =
    raw.options && typeof raw.options.lastWikiExportDir === "string"
      ? raw.options.lastWikiExportDir.trim() || null
      : null;
  const options: StoredLlmOptions = {
    concurrency: clampInt(optSource.concurrency ?? DEFAULT_OPTIONS.concurrency, 1, 8),
    skipProjects: Array.isArray(optSource.skipProjects)
      ? optSource.skipProjects.map((s) => String(s).trim()).filter(Boolean)
      : [],
    minCharsForAi: clampInt(optSource.minCharsForAi ?? DEFAULT_OPTIONS.minCharsForAi, 0, 10000),
    lastWikiExportDir: lastWikiRaw,
    automation: normalizeAutomation(raw.options?.automation),
  };

  return { activeProfileId, profiles, options };
}

export function getAutomationConfig(): AutomationConfig {
  return normalizeAutomation(readPersistedState().options.automation);
}

export function updateAutomationConfig(patch: Partial<AutomationConfig>): AutomationConfig {
  const state = readPersistedState();
  const merged = normalizeAutomation({
    ...normalizeAutomation(state.options.automation),
    ...patch,
  });
  state.options.automation = merged;
  writePersistedState(state);
  return merged;
}

export function getLastWikiExportDir(): string | null {
  return readPersistedState().options.lastWikiExportDir ?? null;
}

export function setLastWikiExportDir(dirPath: string): void {
  const state = readPersistedState();
  state.options.lastWikiExportDir = dirPath.trim() || null;
  writePersistedState(state);
}

function writePersistedState(state: {
  activeProfileId: string | null;
  profiles: StoredLlmProfile[];
  options: StoredLlmOptions;
}): void {
  const configPath = getConfigPath();
  const payload: PersistedStudioConfig = {
    activeProfileId: state.activeProfileId,
    profiles: state.profiles,
    options: state.options,
  };
  fs.writeFileSync(configPath, JSON.stringify(payload, null, 2), {
    encoding: "utf8",
    mode: 0o600,
  });
  try {
    fs.chmodSync(configPath, 0o600);
  } catch {
    /* ignore chmod failure on non-posix */
  }
}

export function loadStudioConfig(): {
  llm: StoredLlmConfig;
  profiles: StoredLlmProfile[];
  activeProfileId: string | null;
  options: StoredLlmOptions;
} {
  const { activeProfileId, profiles, options } = readPersistedState();
  const active = profiles.find((p) => p.id === activeProfileId) ?? profiles[0] ?? null;

  const envKey = process.env.CHRONICLE_LLM_API_KEY || "";
  const envUrl = process.env.CHRONICLE_LLM_BASE_URL || "";

  const baseUrl = active?.baseUrl || envUrl || DEFAULT_PROFILE_BASE.baseUrl;
  const presetId = active?.presetId || inferPresetIdFromBaseUrl(baseUrl);

  const llm: StoredLlmConfig = {
    activeProfileId: active?.id ?? null,
    presetId,
    provider: active?.provider ?? DEFAULT_PROFILE_BASE.provider,
    baseUrl,
    apiKey: active?.apiKey || envKey || "",
    fastModel: active?.fastModel || DEFAULT_PROFILE_BASE.fastModel,
    strongModel: active?.strongModel || DEFAULT_PROFILE_BASE.strongModel,
    concurrency: options.concurrency,
    skipProjects: options.skipProjects,
    minCharsForAi: options.minCharsForAi,
  };

  return { llm, profiles, activeProfileId: active?.id ?? null, options };
}

export function getStoredProfileById(profileId: string): StoredLlmProfile | undefined {
  const { profiles } = readPersistedState();
  return profiles.find((p) => p.id === profileId);
}

export function toPublicLlmConfig(cfg: StoredLlmConfig): LlmConfigPublic {
  return {
    activeProfileId: cfg.activeProfileId,
    presetId: cfg.presetId || inferPresetIdFromBaseUrl(cfg.baseUrl),
    provider: cfg.provider,
    baseUrl: cfg.baseUrl,
    hasApiKey: cfg.apiKey.trim().length > 0,
    apiKeyMasked: maskApiKey(cfg.apiKey),
    fastModel: cfg.fastModel,
    strongModel: cfg.strongModel,
    concurrency: cfg.concurrency,
    skipProjects: cfg.skipProjects,
    minCharsForAi: cfg.minCharsForAi,
  };
}

export function toPublicProfiles(
  profiles: StoredLlmProfile[],
  activeProfileId: string | null
): LlmProfilePublic[] {
  return profiles.map((p) => ({
    id: p.id,
    name: p.name,
    presetId: p.presetId || inferPresetIdFromBaseUrl(p.baseUrl),
    provider: p.provider,
    baseUrl: p.baseUrl,
    hasApiKey: p.apiKey.trim().length > 0,
    apiKeyMasked: maskApiKey(p.apiKey),
    fastModel: p.fastModel,
    strongModel: p.strongModel,
    isActive: p.id === activeProfileId,
    updatedAt: p.updatedAt,
  }));
}

export function createLlmProfile(input: LlmProfileUpsert): {
  profile: LlmProfilePublic;
  profiles: LlmProfilePublic[];
  llm: LlmConfigPublic;
} {
  const state = readPersistedState();
  const baseUrl = validateLlmBaseUrl(input.baseUrl);
  const presetId = input.presetId?.trim() || inferPresetIdFromBaseUrl(baseUrl);
  const name = input.name.trim() || findPresetById(presetId)?.shortLabel || "未命名凭证";
  const id = `prof_${crypto.randomBytes(6).toString("hex")}`;

  const profile: StoredLlmProfile = {
    id,
    name,
    presetId,
    provider: input.provider === "anthropic" ? "anthropic" : "openai-compatible",
    baseUrl,
    apiKey: (input.apiKey || "").trim(),
    fastModel: input.fastModel.trim(),
    strongModel: input.strongModel.trim(),
    updatedAt: Date.now(),
  };

  state.profiles.push(profile);
  if (input.activate !== false || !state.activeProfileId) {
    state.activeProfileId = id;
  }
  writePersistedState(state);

  const fresh = loadStudioConfig();
  const publicProfiles = toPublicProfiles(fresh.profiles, fresh.activeProfileId);
  return {
    profile: publicProfiles.find((p) => p.id === id)!,
    profiles: publicProfiles,
    llm: toPublicLlmConfig(fresh.llm),
  };
}

export function updateLlmProfile(
  profileId: string,
  input: Partial<LlmProfileUpsert>
): {
  profile: LlmProfilePublic;
  profiles: LlmProfilePublic[];
  llm: LlmConfigPublic;
} {
  const state = readPersistedState();
  const idx = state.profiles.findIndex((p) => p.id === profileId);
  if (idx === -1) {
    throw new Error("指定的凭证不存在。");
  }

  const current = state.profiles[idx];
  const nextBaseUrl =
    input.baseUrl !== undefined ? validateLlmBaseUrl(input.baseUrl) : current.baseUrl;
  const nextPresetId =
    input.presetId?.trim() ||
    (input.baseUrl !== undefined ? inferPresetIdFromBaseUrl(nextBaseUrl) : current.presetId);

  let nextApiKey = current.apiKey;
  if (input.clearApiKey) {
    nextApiKey = "";
  } else if (input.apiKey !== undefined && input.apiKey.trim().length > 0) {
    nextApiKey = input.apiKey.trim();
  }

  state.profiles[idx] = {
    ...current,
    name: input.name !== undefined && input.name.trim() ? input.name.trim() : current.name,
    presetId: nextPresetId,
    provider:
      input.provider !== undefined
        ? input.provider === "anthropic"
          ? "anthropic"
          : "openai-compatible"
        : current.provider,
    baseUrl: nextBaseUrl,
    apiKey: nextApiKey,
    fastModel:
      input.fastModel !== undefined && input.fastModel.trim()
        ? input.fastModel.trim()
        : current.fastModel,
    strongModel:
      input.strongModel !== undefined && input.strongModel.trim()
        ? input.strongModel.trim()
        : current.strongModel,
    updatedAt: Date.now(),
  };

  if (input.activate) {
    state.activeProfileId = profileId;
  }
  writePersistedState(state);

  const fresh = loadStudioConfig();
  const publicProfiles = toPublicProfiles(fresh.profiles, fresh.activeProfileId);
  return {
    profile: publicProfiles.find((p) => p.id === profileId)!,
    profiles: publicProfiles,
    llm: toPublicLlmConfig(fresh.llm),
  };
}

export function activateLlmProfile(profileId: string): {
  profiles: LlmProfilePublic[];
  llm: LlmConfigPublic;
} {
  const state = readPersistedState();
  if (!state.profiles.some((p) => p.id === profileId)) {
    throw new Error("指定的凭证不存在。");
  }
  state.activeProfileId = profileId;
  writePersistedState(state);

  const fresh = loadStudioConfig();
  return {
    profiles: toPublicProfiles(fresh.profiles, fresh.activeProfileId),
    llm: toPublicLlmConfig(fresh.llm),
  };
}

export function deleteLlmProfile(profileId: string): {
  profiles: LlmProfilePublic[];
  llm: LlmConfigPublic;
} {
  const state = readPersistedState();
  const nextProfiles = state.profiles.filter((p) => p.id !== profileId);
  if (nextProfiles.length === state.profiles.length) {
    throw new Error("指定的凭证不存在。");
  }
  state.profiles = nextProfiles;
  if (state.activeProfileId === profileId) {
    state.activeProfileId = nextProfiles[0]?.id ?? null;
  }
  writePersistedState(state);

  const fresh = loadStudioConfig();
  return {
    profiles: toPublicProfiles(fresh.profiles, fresh.activeProfileId),
    llm: toPublicLlmConfig(fresh.llm),
  };
}

export function updateLlmOptions(patch: LlmConfigUpdate): {
  llm: LlmConfigPublic;
  profiles: LlmProfilePublic[];
} {
  const state = readPersistedState();
  if (patch.concurrency !== undefined) {
    state.options.concurrency = clampInt(patch.concurrency, 1, 8);
  }
  if (patch.skipProjects !== undefined) {
    state.options.skipProjects = patch.skipProjects.map((s) => s.trim()).filter(Boolean);
  }
  if (patch.minCharsForAi !== undefined) {
    state.options.minCharsForAi = clampInt(patch.minCharsForAi, 0, 10000);
  }
  writePersistedState(state);

  const fresh = loadStudioConfig();
  return {
    llm: toPublicLlmConfig(fresh.llm),
    profiles: toPublicProfiles(fresh.profiles, fresh.activeProfileId),
  };
}

function clampInt(val: number, min: number, max: number): number {
  const n = Math.floor(Number(val));
  if (Number.isNaN(n)) return min;
  return Math.max(min, Math.min(max, n));
}
