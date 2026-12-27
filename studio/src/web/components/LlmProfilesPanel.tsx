import {
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  Pencil,
  Plus,
  RefreshCw,
  Save,
  ShieldCheck,
  Trash2,
  Zap,
} from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import {
  findPresetById,
  inferPresetIdFromBaseUrl,
  LLM_VENDOR_PRESETS,
  type LlmVendorPreset,
} from "../../shared/llm-presets";
import type { LlmConfigPublic, LlmProfilePublic, LlmProviderType } from "../../shared/types";
import { api } from "../api";

const CUSTOM_MODEL_SENTINEL = "__custom__";

interface Props {
  profiles: LlmProfilePublic[];
  onUpdated: (profiles: LlmProfilePublic[], llm: LlmConfigPublic) => void;
  onFeedback: (msg: string | null, err: string | null) => void;
}

export function LlmProfilesPanel({ profiles, onUpdated, onFeedback }: Props) {
  const [editingId, setEditingId] = useState<string | null>(null);
  const [name, setName] = useState("DeepSeek");
  const [nameTouched, setNameTouched] = useState(false);
  const [presetId, setPresetId] = useState("deepseek");
  const [provider, setProvider] = useState<LlmProviderType>("openai-compatible");
  const [baseUrl, setBaseUrl] = useState("https://api.deepseek.com/v1");
  const [apiKeyInput, setApiKeyInput] = useState("");
  const [fastModel, setFastModel] = useState("deepseek-chat");
  const [strongModel, setStrongModel] = useState("deepseek-reasoner");
  const [customFastMode, setCustomFastMode] = useState(false);
  const [customStrongMode, setCustomStrongMode] = useState(false);
  const [remoteModels, setRemoteModels] = useState<string[]>([]);
  const [showAdvanced, setShowAdvanced] = useState(false);

  const [saving, setSaving] = useState(false);
  const [testing, setTesting] = useState(false);
  const [fetchingModels, setFetchingModels] = useState(false);
  const [switchingId, setSwitchingId] = useState<string | null>(null);

  const editingProfile = useMemo(
    () => (editingId ? profiles.find((p) => p.id === editingId) ?? null : null),
    [editingId, profiles]
  );

  // On initial load, select active profile for editing if profiles exist
  useEffect(() => {
    if (profiles.length === 0) return;
    if (editingId && profiles.some((p) => p.id === editingId)) return;
    const active = profiles.find((p) => p.isActive) ?? profiles[0];
    if (active && editingId === null) {
      loadProfileIntoForm(active);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [profiles.length]);

  const activePreset = useMemo(
    () => findPresetById(presetId) ?? LLM_VENDOR_PRESETS[LLM_VENDOR_PRESETS.length - 1],
    [presetId]
  );

  const fastModelOptions = useMemo(
    () =>
      Array.from(
        new Set([...activePreset.fastModels, ...remoteModels, ...(fastModel ? [fastModel] : [])])
      ),
    [activePreset, remoteModels, fastModel]
  );

  const strongModelOptions = useMemo(
    () =>
      Array.from(
        new Set([
          ...activePreset.strongModels,
          ...remoteModels,
          ...(strongModel ? [strongModel] : []),
        ])
      ),
    [activePreset, remoteModels, strongModel]
  );

  function loadProfileIntoForm(profile: LlmProfilePublic) {
    const detectedPreset = profile.presetId || inferPresetIdFromBaseUrl(profile.baseUrl);
    setEditingId(profile.id);
    setName(profile.name);
    setNameTouched(true);
    setPresetId(detectedPreset);
    setProvider(profile.provider);
    setBaseUrl(profile.baseUrl);
    setApiKeyInput("");
    setFastModel(profile.fastModel);
    setStrongModel(profile.strongModel);
    setRemoteModels([]);
    setShowAdvanced(detectedPreset === "custom");
    setCustomFastMode(detectedPreset === "custom");
    setCustomStrongMode(detectedPreset === "custom");
  }

  function startNewProfile() {
    const defaultPreset = LLM_VENDOR_PRESETS[0];
    setEditingId(null);
    setName(defaultPreset.shortLabel);
    setNameTouched(false);
    setPresetId(defaultPreset.id);
    setProvider(defaultPreset.provider);
    setBaseUrl(defaultPreset.baseUrl);
    setApiKeyInput("");
    setFastModel(defaultPreset.defaultFastModel);
    setStrongModel(defaultPreset.defaultStrongModel);
    setRemoteModels([]);
    setShowAdvanced(false);
    setCustomFastMode(false);
    setCustomStrongMode(false);
    onFeedback(null, null);
  }

  const handleSelectPreset = (preset: LlmVendorPreset) => {
    setPresetId(preset.id);
    setRemoteModels([]);
    onFeedback(null, null);

    if (!editingId && !nameTouched) {
      setName(preset.shortLabel);
    }

    if (preset.id === "custom") {
      setShowAdvanced(true);
      setCustomFastMode(true);
      setCustomStrongMode(true);
      return;
    }

    setProvider(preset.provider);
    setBaseUrl(preset.baseUrl);
    setFastModel(preset.defaultFastModel);
    setStrongModel(preset.defaultStrongModel);
    setCustomFastMode(false);
    setCustomStrongMode(false);
    setShowAdvanced(false);
  };

  const handleActivate = async (profile: LlmProfilePublic) => {
    if (profile.isActive) return;
    setSwitchingId(profile.id);
    onFeedback(null, null);
    try {
      const res = await api.activateLlmProfile(profile.id);
      onUpdated(res.profiles, res.llm);
      onFeedback(`已切换当前生效凭证为「${profile.name}」(${profile.fastModel} / ${profile.strongModel})。`, null);
    } catch (err) {
      onFeedback(null, err instanceof Error ? err.message : String(err));
    } finally {
      setSwitchingId(null);
    }
  };

  const handleDelete = async (profile: LlmProfilePublic) => {
    if (!window.confirm(`确定删除凭证「${profile.name}」？`)) return;
    onFeedback(null, null);
    try {
      const res = await api.deleteLlmProfile(profile.id);
      onUpdated(res.profiles, res.llm);
      if (editingId === profile.id) {
        const next = res.profiles.find((p) => p.isActive) ?? res.profiles[0];
        if (next) {
          loadProfileIntoForm(next);
        } else {
          startNewProfile();
        }
      }
      onFeedback(`已删除凭证「${profile.name}」。`, null);
    } catch (err) {
      onFeedback(null, err instanceof Error ? err.message : String(err));
    }
  };

  const handleFetchModels = async () => {
    setFetchingModels(true);
    onFeedback(null, null);
    try {
      const res = await api.fetchLlmModels({
        profileId: editingId ?? undefined,
        provider,
        baseUrl,
        apiKey: apiKeyInput.trim() || undefined,
      });
      setRemoteModels(res.models);
      onFeedback(`已拉取 ${res.models.length} 个可用模型，可在下方直接选择。`, null);
    } catch (err) {
      onFeedback(null, err instanceof Error ? err.message : String(err));
    } finally {
      setFetchingModels(false);
    }
  };

  const handleTest = async () => {
    setTesting(true);
    onFeedback(null, null);
    try {
      const res = await api.testLlmSettings({
        profileId: editingId ?? undefined,
        provider,
        baseUrl,
        apiKey: apiKeyInput.trim() || undefined,
        fastModel,
      });
      onFeedback(`连接成功！模型 ${res.model} 回复：${res.reply}`, null);
    } catch (err) {
      onFeedback(null, err instanceof Error ? err.message : String(err));
    } finally {
      setTesting(false);
    }
  };

  const handleSubmit = async (e: React.FormEvent, activateAfterSave: boolean) => {
    e.preventDefault();
    if (!baseUrl.trim() || !fastModel.trim() || !strongModel.trim()) {
      onFeedback(null, "请完整填写接口地址、快模型与强模型。");
      return;
    }

    setSaving(true);
    onFeedback(null, null);
    try {
      const trimmedName = name.trim() || activePreset.shortLabel;
      if (editingId) {
        const res = await api.updateLlmProfile(editingId, {
          name: trimmedName,
          presetId,
          provider,
          baseUrl,
          apiKey: apiKeyInput.trim() || undefined,
          fastModel,
          strongModel,
          activate: activateAfterSave,
        });
        onUpdated(res.profiles, res.llm);
        setApiKeyInput("");
        onFeedback(
          activateAfterSave
            ? `已更新并启用凭证「${res.profile.name}」。`
            : `已保存凭证「${res.profile.name}」的修改。`,
          null
        );
      } else {
        const res = await api.createLlmProfile({
          name: trimmedName,
          presetId,
          provider,
          baseUrl,
          apiKey: apiKeyInput.trim(),
          fastModel,
          strongModel,
          activate: activateAfterSave,
        });
        onUpdated(res.profiles, res.llm);
        loadProfileIntoForm(res.profile);
        onFeedback(
          activateAfterSave
            ? `已新增并启用凭证「${res.profile.name}」（密钥已 0600 存本机）。`
            : `已新增凭证「${res.profile.name}」。`,
          null
        );
      }
    } catch (err) {
      onFeedback(null, err instanceof Error ? err.message : String(err));
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="space-y-5 rounded-xl border border-slate-800 bg-slate-900/70 p-5">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h2 className="text-base font-semibold text-white">LLM 多凭证管理与快速切换</h2>
          <p className="mt-0.5 text-xs text-slate-400">
            可保存多个厂商/中转/本地凭证（如个人 DeepSeek、公司 Claude 中转、本地 Ollama），一键切换当前生效模型。
          </p>
        </div>
        <div className="flex items-center gap-2">
          <span className="inline-flex items-center gap-1 rounded-md border border-emerald-500/30 bg-emerald-500/10 px-2.5 py-1 text-[11px] text-emerald-300">
            <ShieldCheck className="h-3.5 w-3.5" />
            密钥仅存本机 0600
          </span>
          <button
            type="button"
            onClick={startNewProfile}
            className="inline-flex items-center gap-1 rounded-lg bg-indigo-600 px-3 py-1.5 text-xs font-medium text-white hover:bg-indigo-500"
          >
            <Plus className="h-3.5 w-3.5" />
            新增凭证
          </button>
        </div>
      </div>

      {/* Saved Profiles Grid */}
      {profiles.length > 0 && (
        <div className="grid grid-cols-1 gap-2.5 md:grid-cols-2 lg:grid-cols-3">
          {profiles.map((p) => {
            const preset = findPresetById(p.presetId);
            const isEditing = editingId === p.id;
            return (
              <div
                key={p.id}
                onClick={() => void handleActivate(p)}
                className={`group cursor-pointer rounded-xl border p-3.5 transition ${
                  p.isActive
                    ? "border-emerald-500/60 bg-emerald-500/10"
                    : isEditing
                      ? "border-indigo-500/60 bg-indigo-500/10"
                      : "border-slate-800 bg-slate-950/70 hover:border-slate-600"
                }`}
              >
                <div className="flex items-start justify-between gap-2">
                  <div className="min-w-0">
                    <div className="flex items-center gap-1.5">
                      <span className="truncate text-sm font-semibold text-white">{p.name}</span>
                      {p.isActive && (
                        <span className="inline-flex shrink-0 items-center gap-0.5 rounded-full bg-emerald-500/20 px-2 py-0.5 text-[10px] font-medium text-emerald-300">
                          <CheckCircle2 className="h-3 w-3" />
                          当前使用
                        </span>
                      )}
                    </div>
                    <div className="mt-1 flex flex-wrap items-center gap-1.5 text-[11px] text-slate-400">
                      <span className="rounded bg-slate-800 px-1.5 py-0.5 text-slate-300">
                        {preset?.shortLabel || p.presetId}
                      </span>
                      <span className="font-mono text-slate-500">
                        {p.hasApiKey ? p.apiKeyMasked : "无 Key"}
                      </span>
                    </div>
                  </div>
                </div>

                <div className="mt-2 truncate font-mono text-[11px] text-slate-400">
                  快: <span className="text-slate-200">{p.fastModel}</span> · 强:{" "}
                  <span className="text-slate-200">{p.strongModel}</span>
                </div>

                <div
                  className="mt-2.5 flex items-center justify-end gap-1.5 border-t border-slate-800/70 pt-2"
                  onClick={(e) => e.stopPropagation()}
                >
                  {!p.isActive && (
                    <button
                      type="button"
                      disabled={switchingId === p.id}
                      onClick={() => void handleActivate(p)}
                      className="rounded bg-emerald-600/20 px-2 py-1 text-[11px] font-medium text-emerald-300 hover:bg-emerald-600/30 disabled:opacity-50"
                    >
                      {switchingId === p.id ? "切换中..." : "切换使用"}
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={() => loadProfileIntoForm(p)}
                    className={`inline-flex items-center gap-1 rounded px-2 py-1 text-[11px] ${
                      isEditing
                        ? "bg-indigo-500/25 text-indigo-200"
                        : "bg-slate-800 text-slate-300 hover:bg-slate-700"
                    }`}
                  >
                    <Pencil className="h-3 w-3" />
                    {isEditing ? "编辑中" : "编辑"}
                  </button>
                  <button
                    type="button"
                    onClick={() => void handleDelete(p)}
                    className="rounded p-1 text-slate-500 hover:bg-slate-800 hover:text-rose-400"
                    title="删除凭证"
                  >
                    <Trash2 className="h-3.5 w-3.5" />
                  </button>
                </div>
              </div>
            );
          })}
        </div>
      )}

      {/* Profile Editor Form */}
      <form
        onSubmit={(e) => void handleSubmit(e, true)}
        className="space-y-4 rounded-xl border border-slate-800 bg-slate-950/50 p-4"
      >
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-800/80 pb-3">
          <div className="flex items-center gap-2 text-xs font-medium text-slate-200">
            <span
              className={`rounded px-2 py-0.5 text-[11px] ${
                editingId
                  ? "bg-indigo-500/20 text-indigo-300"
                  : "bg-emerald-500/20 text-emerald-300"
              }`}
            >
              {editingId ? "编辑凭证" : "新建凭证"}
            </span>
            {editingProfile ? `正在编辑「${editingProfile.name}」` : "填写以下信息并保存为新凭证"}
          </div>
          {editingId && (
            <button
              type="button"
              onClick={startNewProfile}
              className="text-[11px] text-indigo-400 hover:text-indigo-300"
            >
              改为新增一个新凭证 →
            </button>
          )}
        </div>

        {/* Name + Vendor Presets */}
        <div className="grid grid-cols-1 gap-4 md:grid-cols-12">
          <div className="md:col-span-4">
            <label className="mb-1 block text-xs font-medium text-slate-300">凭证名称</label>
            <input
              type="text"
              value={name}
              onChange={(e) => {
                setName(e.target.value);
                setNameTouched(true);
              }}
              placeholder="例如：DeepSeek 个人 / 公司 Claude 中转"
              className="w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-xs text-slate-100 focus:border-indigo-500 focus:outline-none"
            />
          </div>

          <div className="md:col-span-8">
            <label className="mb-1 block text-xs font-medium text-slate-300">
              API Key{" "}
              {editingProfile?.hasApiKey && (
                <span className="font-mono font-normal text-emerald-400">
                  （当前已存：{editingProfile.apiKeyMasked}）
                </span>
              )}
            </label>
            <div className="flex gap-2">
              <input
                type="password"
                value={apiKeyInput}
                onChange={(e) => setApiKeyInput(e.target.value)}
                placeholder={
                  editingProfile?.hasApiKey
                    ? "留空保持原 Key，或粘贴新 Key 替换"
                    : activePreset.keyPlaceholder
                }
                className="flex-1 rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 font-mono text-xs text-slate-100 focus:border-indigo-500 focus:outline-none"
              />
              <button
                type="button"
                disabled={fetchingModels || !baseUrl.trim()}
                onClick={() => void handleFetchModels()}
                className="inline-flex shrink-0 items-center gap-1.5 rounded-lg border border-slate-700 bg-slate-800 px-3 py-2 text-xs text-slate-200 hover:bg-slate-700 disabled:opacity-40"
              >
                <RefreshCw className={`h-3.5 w-3.5 ${fetchingModels ? "animate-spin" : ""}`} />
                拉取模型
              </button>
            </div>
          </div>
        </div>

        {/* Vendor Presets */}
        <div>
          <label className="mb-2 block text-xs font-medium text-slate-300">选择模型厂商</label>
          <div className="grid grid-cols-2 gap-1.5 sm:grid-cols-3 md:grid-cols-5 lg:grid-cols-7">
            {LLM_VENDOR_PRESETS.map((preset) => {
              const active = preset.id === presetId;
              return (
                <button
                  key={preset.id}
                  type="button"
                  onClick={() => handleSelectPreset(preset)}
                  className={`rounded-lg border px-2.5 py-1.5 text-left text-xs transition ${
                    active
                      ? "border-indigo-500 bg-indigo-500/20 font-semibold text-white"
                      : "border-slate-800 bg-slate-950 text-slate-300 hover:border-slate-600 hover:text-white"
                  }`}
                >
                  <div className="truncate">{preset.shortLabel}</div>
                </button>
              );
            })}
          </div>
          <p className="mt-1.5 text-[11px] text-slate-500">
            接口地址：<span className="font-mono text-slate-300">{baseUrl || "未设置"}</span>
            {activePreset.note ? ` · ${activePreset.note}` : ""}
          </p>
        </div>

        {/* Fast / Strong Models */}
        <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
          <div>
            <div className="mb-1 flex items-center justify-between">
              <label className="text-xs font-medium text-slate-300">
                快模型（批量打标 & 一句话摘要）
              </label>
              {fastModelOptions.length > 0 && (
                <button
                  type="button"
                  onClick={() => setCustomFastMode((v) => !v)}
                  className="text-[11px] text-indigo-400 hover:text-indigo-300"
                >
                  {customFastMode ? "下拉选择" : "手动输入"}
                </button>
              )}
            </div>
            {!customFastMode && fastModelOptions.length > 0 ? (
              <select
                value={fastModelOptions.includes(fastModel) ? fastModel : CUSTOM_MODEL_SENTINEL}
                onChange={(e) => {
                  if (e.target.value === CUSTOM_MODEL_SENTINEL) {
                    setCustomFastMode(true);
                  } else {
                    setFastModel(e.target.value);
                  }
                }}
                className="w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 font-mono text-xs text-slate-100 focus:border-indigo-500 focus:outline-none"
              >
                {fastModelOptions.map((m) => (
                  <option key={m} value={m}>
                    {m}
                  </option>
                ))}
                <option value={CUSTOM_MODEL_SENTINEL}>+ 自定义其他模型 ID...</option>
              </select>
            ) : (
              <input
                type="text"
                value={fastModel}
                onChange={(e) => setFastModel(e.target.value)}
                placeholder="例如 deepseek-chat / ep-xxxx"
                className="w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 font-mono text-xs text-slate-100"
              />
            )}
          </div>

          <div>
            <div className="mb-1 flex items-center justify-between">
              <label className="text-xs font-medium text-slate-300">
                强模型（知识提炼 & 工程分析）
              </label>
              {strongModelOptions.length > 0 && (
                <button
                  type="button"
                  onClick={() => setCustomStrongMode((v) => !v)}
                  className="text-[11px] text-indigo-400 hover:text-indigo-300"
                >
                  {customStrongMode ? "下拉选择" : "手动输入"}
                </button>
              )}
            </div>
            {!customStrongMode && strongModelOptions.length > 0 ? (
              <select
                value={
                  strongModelOptions.includes(strongModel) ? strongModel : CUSTOM_MODEL_SENTINEL
                }
                onChange={(e) => {
                  if (e.target.value === CUSTOM_MODEL_SENTINEL) {
                    setCustomStrongMode(true);
                  } else {
                    setStrongModel(e.target.value);
                  }
                }}
                className="w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 font-mono text-xs text-slate-100 focus:border-indigo-500 focus:outline-none"
              >
                {strongModelOptions.map((m) => (
                  <option key={m} value={m}>
                    {m}
                  </option>
                ))}
                <option value={CUSTOM_MODEL_SENTINEL}>+ 自定义其他模型 ID...</option>
              </select>
            ) : (
              <input
                type="text"
                value={strongModel}
                onChange={(e) => setStrongModel(e.target.value)}
                placeholder="例如 deepseek-reasoner / claude-sonnet-4-5"
                className="w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 font-mono text-xs text-slate-100"
              />
            )}
          </div>
        </div>

        {/* Collapsible Relay / Protocol Override */}
        <div>
          <button
            type="button"
            onClick={() => setShowAdvanced((v) => !v)}
            className="inline-flex items-center gap-1 text-xs text-slate-400 hover:text-slate-200"
          >
            {showAdvanced ? (
              <ChevronDown className="h-3.5 w-3.5" />
            ) : (
              <ChevronRight className="h-3.5 w-3.5" />
            )}
            自定义 Base URL 与协议（使用公司中转 / OneAPI / 代理时展开）
          </button>

          {showAdvanced && (
            <div className="mt-2.5 grid grid-cols-1 gap-3 rounded-lg border border-slate-800 bg-slate-900/60 p-3 md:grid-cols-2">
              <div>
                <label className="mb-1 block text-xs text-slate-300">协议类型</label>
                <select
                  value={provider}
                  onChange={(e) => setProvider(e.target.value as LlmProviderType)}
                  className="w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-xs text-slate-100"
                >
                  <option value="openai-compatible">OpenAI 兼容 (/chat/completions)</option>
                  <option value="anthropic">Anthropic (/messages)</option>
                </select>
              </div>
              <div>
                <label className="mb-1 block text-xs text-slate-300">API Base URL</label>
                <input
                  type="text"
                  value={baseUrl}
                  onChange={(e) => setBaseUrl(e.target.value)}
                  placeholder="https://your-relay.example.com/v1"
                  className="w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 font-mono text-xs text-slate-100"
                />
              </div>
            </div>
          )}
        </div>

        <div className="flex flex-wrap justify-end gap-2 pt-1">
          <button
            type="button"
            disabled={testing}
            onClick={() => void handleTest()}
            className="inline-flex items-center gap-1.5 rounded-lg border border-slate-700 bg-slate-800 px-3 py-2 text-xs font-medium text-slate-200 hover:bg-slate-700 disabled:opacity-50"
          >
            <Zap className="h-3.5 w-3.5 text-amber-400" />
            {testing ? "测试中..." : "测试连接"}
          </button>
          {editingId && !editingProfile?.isActive && (
            <button
              type="button"
              disabled={saving}
              onClick={(e) => void handleSubmit(e, false)}
              className="inline-flex items-center gap-1.5 rounded-lg border border-slate-700 bg-slate-800 px-3 py-2 text-xs font-medium text-slate-200 hover:bg-slate-700 disabled:opacity-50"
            >
              仅保存修改
            </button>
          )}
          <button
            type="submit"
            disabled={saving}
            className="inline-flex items-center gap-1.5 rounded-lg bg-indigo-600 px-4 py-2 text-xs font-medium text-white hover:bg-indigo-500 disabled:opacity-50"
          >
            <Save className="h-3.5 w-3.5" />
            {saving
              ? "保存中..."
              : editingId
                ? editingProfile?.isActive
                  ? "保存修改"
                  : "保存并启用"
                : "保存并启用新凭证"}
          </button>
        </div>
      </form>
    </div>
  );
}
