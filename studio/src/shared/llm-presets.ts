import type { LlmProviderType } from "./types.js";

export interface LlmVendorPreset {
  id: string;
  name: string;
  shortLabel: string;
  provider: LlmProviderType;
  baseUrl: string;
  requiresApiKey: boolean;
  keyPlaceholder: string;
  defaultFastModel: string;
  defaultStrongModel: string;
  fastModels: string[];
  strongModels: string[];
  note?: string;
}

export const LLM_VENDOR_PRESETS: LlmVendorPreset[] = [
  {
    id: "deepseek",
    name: "DeepSeek",
    shortLabel: "DeepSeek",
    provider: "openai-compatible",
    baseUrl: "https://api.deepseek.com/v1",
    requiresApiKey: true,
    keyPlaceholder: "sk-...",
    defaultFastModel: "deepseek-chat",
    defaultStrongModel: "deepseek-reasoner",
    fastModels: ["deepseek-chat"],
    strongModels: ["deepseek-reasoner", "deepseek-chat"],
    note: "性价比高，适合大批量打标与中文总结",
  },
  {
    id: "openai",
    name: "OpenAI",
    shortLabel: "OpenAI",
    provider: "openai-compatible",
    baseUrl: "https://api.openai.com/v1",
    requiresApiKey: true,
    keyPlaceholder: "sk-proj-...",
    defaultFastModel: "gpt-4.1-mini",
    defaultStrongModel: "gpt-4.1",
    fastModels: ["gpt-4.1-mini", "gpt-4o-mini", "gpt-4.1-nano"],
    strongModels: ["gpt-4.1", "gpt-4o", "o3-mini"],
  },
  {
    id: "anthropic",
    name: "Anthropic (Claude)",
    shortLabel: "Claude",
    provider: "anthropic",
    baseUrl: "https://api.anthropic.com/v1",
    requiresApiKey: true,
    keyPlaceholder: "sk-ant-...",
    defaultFastModel: "claude-haiku-4-5",
    defaultStrongModel: "claude-sonnet-4-5",
    fastModels: ["claude-haiku-4-5", "claude-3-5-haiku-latest"],
    strongModels: ["claude-sonnet-4-5", "claude-opus-4-1", "claude-3-7-sonnet-latest"],
  },
  {
    id: "gemini",
    name: "Google Gemini",
    shortLabel: "Gemini",
    provider: "openai-compatible",
    baseUrl: "https://generativelanguage.googleapis.com/v1beta/openai",
    requiresApiKey: true,
    keyPlaceholder: "AIza...",
    defaultFastModel: "gemini-2.5-flash",
    defaultStrongModel: "gemini-2.5-pro",
    fastModels: ["gemini-2.5-flash", "gemini-2.0-flash", "gemini-2.5-flash-lite"],
    strongModels: ["gemini-2.5-pro", "gemini-2.5-flash"],
  },
  {
    id: "qwen",
    name: "通义千问 (阿里云百炼)",
    shortLabel: "通义千问",
    provider: "openai-compatible",
    baseUrl: "https://dashscope.aliyuncs.com/compatible-mode/v1",
    requiresApiKey: true,
    keyPlaceholder: "sk-...",
    defaultFastModel: "qwen-turbo-latest",
    defaultStrongModel: "qwen-max-latest",
    fastModels: ["qwen-turbo-latest", "qwen-plus-latest", "qwen3-32b"],
    strongModels: ["qwen-max-latest", "qwen-plus-latest", "qwen3-235b-a22b"],
  },
  {
    id: "zhipu",
    name: "智谱 GLM (BigModel)",
    shortLabel: "智谱 GLM",
    provider: "openai-compatible",
    baseUrl: "https://open.bigmodel.cn/api/paas/v4",
    requiresApiKey: true,
    keyPlaceholder: "输入智谱 API Key",
    defaultFastModel: "glm-4-flash",
    defaultStrongModel: "glm-4.5",
    fastModels: ["glm-4-flash", "glm-4.5-air", "glm-4-air"],
    strongModels: ["glm-4.5", "glm-4-plus", "glm-4.5-air"],
  },
  {
    id: "kimi",
    name: "月之暗面 Kimi",
    shortLabel: "Kimi",
    provider: "openai-compatible",
    baseUrl: "https://api.moonshot.cn/v1",
    requiresApiKey: true,
    keyPlaceholder: "sk-...",
    defaultFastModel: "kimi-k2-turbo-preview",
    defaultStrongModel: "kimi-k2-0905-preview",
    fastModels: ["kimi-k2-turbo-preview", "moonshot-v1-8k", "moonshot-v1-32k"],
    strongModels: ["kimi-k2-0905-preview", "moonshot-v1-32k", "moonshot-v1-128k"],
  },
  {
    id: "doubao",
    name: "火山引擎 豆包 (Ark)",
    shortLabel: "豆包 Ark",
    provider: "openai-compatible",
    baseUrl: "https://ark.cn-beijing.volces.com/api/v3",
    requiresApiKey: true,
    keyPlaceholder: "输入 Ark API Key",
    defaultFastModel: "doubao-seed-1-6-flash-250615",
    defaultStrongModel: "doubao-seed-1-6-250615",
    fastModels: ["doubao-seed-1-6-flash-250615", "doubao-1-5-lite-32k-250115"],
    strongModels: ["doubao-seed-1-6-250615", "doubao-1-5-pro-32k-250115"],
    note: "若使用自定义推理接入点，可直接填入 ep-xxxx",
  },
  {
    id: "minimax",
    name: "MiniMax",
    shortLabel: "MiniMax",
    provider: "openai-compatible",
    baseUrl: "https://api.minimaxi.com/v1",
    requiresApiKey: true,
    keyPlaceholder: "输入 MiniMax API Key",
    defaultFastModel: "MiniMax-Text-01",
    defaultStrongModel: "MiniMax-M1",
    fastModels: ["MiniMax-Text-01", "MiniMax-M1"],
    strongModels: ["MiniMax-M1", "MiniMax-Text-01"],
  },
  {
    id: "siliconflow",
    name: "硅基流动 (SiliconFlow)",
    shortLabel: "硅基流动",
    provider: "openai-compatible",
    baseUrl: "https://api.siliconflow.cn/v1",
    requiresApiKey: true,
    keyPlaceholder: "sk-...",
    defaultFastModel: "Qwen/Qwen2.5-7B-Instruct",
    defaultStrongModel: "deepseek-ai/DeepSeek-V3",
    fastModels: [
      "Qwen/Qwen2.5-7B-Instruct",
      "Qwen/Qwen3-8B",
      "deepseek-ai/DeepSeek-V3",
    ],
    strongModels: [
      "deepseek-ai/DeepSeek-V3",
      "deepseek-ai/DeepSeek-R1",
      "Qwen/Qwen2.5-72B-Instruct",
    ],
  },
  {
    id: "openrouter",
    name: "OpenRouter",
    shortLabel: "OpenRouter",
    provider: "openai-compatible",
    baseUrl: "https://openrouter.ai/api/v1",
    requiresApiKey: true,
    keyPlaceholder: "sk-or-...",
    defaultFastModel: "openai/gpt-4o-mini",
    defaultStrongModel: "anthropic/claude-sonnet-4",
    fastModels: [
      "openai/gpt-4o-mini",
      "google/gemini-2.5-flash",
      "deepseek/deepseek-chat",
    ],
    strongModels: [
      "anthropic/claude-sonnet-4",
      "openai/gpt-4.1",
      "google/gemini-2.5-pro",
    ],
  },
  {
    id: "ollama",
    name: "本地 Ollama（免 Key / 隐私）",
    shortLabel: "本地 Ollama",
    provider: "openai-compatible",
    baseUrl: "http://127.0.0.1:11434/v1",
    requiresApiKey: false,
    keyPlaceholder: "本地 Ollama 无需填写",
    defaultFastModel: "qwen2.5:7b",
    defaultStrongModel: "qwen2.5:14b",
    fastModels: ["qwen2.5:7b", "llama3.2:latest", "gemma3:4b"],
    strongModels: ["qwen2.5:14b", "deepseek-r1:14b", "qwen2.5:32b"],
    note: "完全离线运行，点击「拉取模型列表」可自动读取本机已安装模型",
  },
  {
    id: "custom",
    name: "自定义中转 / 私有部署",
    shortLabel: "自定义",
    provider: "openai-compatible",
    baseUrl: "",
    requiresApiKey: true,
    keyPlaceholder: "输入 API Key",
    defaultFastModel: "",
    defaultStrongModel: "",
    fastModels: [],
    strongModels: [],
    note: "手动填写 Base URL、协议与模型 ID",
  },
];

export function findPresetById(id: string | undefined): LlmVendorPreset | undefined {
  if (!id) return undefined;
  return LLM_VENDOR_PRESETS.find((p) => p.id === id);
}

export function inferPresetIdFromBaseUrl(baseUrl: string): string {
  const norm = baseUrl.trim().replace(/\/+$/, "").toLowerCase();
  const match = LLM_VENDOR_PRESETS.find(
    (p) => p.id !== "custom" && p.baseUrl.toLowerCase() === norm
  );
  return match?.id ?? "custom";
}
