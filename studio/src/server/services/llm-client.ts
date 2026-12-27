import {
  getStoredProfileById,
  loadStudioConfig,
  validateLlmBaseUrl,
  type StoredLlmConfig,
} from "../config.js";

export interface LlmMessage {
  role: "system" | "user" | "assistant";
  content: string;
}

export interface LlmCallResult {
  text: string;
  model: string;
  usage?: { promptTokens?: number; completionTokens?: number };
}

export class LlmClient {
  async chat(
    messages: LlmMessage[],
    options: { tier: "fast" | "strong"; maxTokens?: number; temperature?: number }
  ): Promise<LlmCallResult> {
    const { llm } = loadStudioConfig();
    return this.chatWithConfig(llm, messages, options);
  }

  async testConnection(
    override?: Partial<StoredLlmConfig> & { profileId?: string }
  ): Promise<{ ok: boolean; model: string; reply: string }> {
    const { llm } = loadStudioConfig();
    const baseProfile = override?.profileId ? getStoredProfileById(override.profileId) : undefined;
    const merged: StoredLlmConfig = {
      ...llm,
      ...(baseProfile
        ? {
            presetId: baseProfile.presetId,
            provider: baseProfile.provider,
            baseUrl: baseProfile.baseUrl,
            apiKey: baseProfile.apiKey,
            fastModel: baseProfile.fastModel,
            strongModel: baseProfile.strongModel,
          }
        : {}),
      ...override,
      apiKey: override?.apiKey?.trim()
        ? override.apiKey.trim()
        : baseProfile?.apiKey ?? llm.apiKey,
    };
    const res = await this.chatWithConfig(
      merged,
      [
        { role: "system", content: "You are a connectivity test assistant. Reply briefly with OK." },
        { role: "user", content: "Reply OK." },
      ],
      { tier: "fast", maxTokens: 32, temperature: 0 }
    );
    return { ok: true, model: res.model, reply: res.text.trim().slice(0, 120) };
  }

  async listAvailableModels(
    override?: Partial<StoredLlmConfig> & { profileId?: string }
  ): Promise<string[]> {
    const { llm } = loadStudioConfig();
    const baseProfile = override?.profileId ? getStoredProfileById(override.profileId) : undefined;
    const provider = override?.provider ?? baseProfile?.provider ?? llm.provider;
    const baseUrl = validateLlmBaseUrl(override?.baseUrl || baseProfile?.baseUrl || llm.baseUrl);
    const apiKey = override?.apiKey?.trim()
      ? override.apiKey.trim()
      : baseProfile?.apiKey ?? llm.apiKey;

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 15_000);
    try {
      const endpoint = baseUrl.endsWith("/models") ? baseUrl : `${baseUrl}/models`;
      const headers: Record<string, string> = {};
      if (provider === "anthropic") {
        headers["anthropic-version"] = "2023-06-01";
        if (apiKey.trim()) headers["x-api-key"] = apiKey.trim();
      } else if (apiKey.trim()) {
        headers.Authorization = `Bearer ${apiKey.trim()}`;
      }

      const res = await fetch(endpoint, { method: "GET", headers, signal: controller.signal });
      if (!res.ok) {
        const errText = await res.text().catch(() => "");
        throw new Error(`拉取模型列表失败 (${res.status}): ${errText.slice(0, 200)}`);
      }
      const payload = (await res.json()) as {
        data?: Array<{ id?: string }>;
        models?: Array<{ id?: string; name?: string }>;
      };
      const rawIds = [
        ...(payload.data ?? []).map((m) => m.id),
        ...(payload.models ?? []).map((m) => m.id || m.name),
      ]
        .filter((id): id is string => typeof id === "string" && id.trim().length > 0)
        .map((id) => id.trim());

      return Array.from(new Set(rawIds)).sort().slice(0, 200);
    } finally {
      clearTimeout(timer);
    }
  }

  private async chatWithConfig(
    cfg: StoredLlmConfig,
    messages: LlmMessage[],
    options: { tier: "fast" | "strong"; maxTokens?: number; temperature?: number }
  ): Promise<LlmCallResult> {
    const baseUrl = validateLlmBaseUrl(cfg.baseUrl);
    const model = options.tier === "strong" ? cfg.strongModel : cfg.fastModel;
    if (!model) {
      throw new Error("未配置模型名称，请先在「系统设置」中配置。");
    }

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 90_000);

    try {
      if (cfg.provider === "anthropic") {
        return await this.callAnthropic(baseUrl, cfg.apiKey, model, messages, options, controller.signal);
      }
      return await this.callOpenAiCompatible(
        baseUrl,
        cfg.apiKey,
        model,
        messages,
        options,
        controller.signal
      );
    } finally {
      clearTimeout(timer);
    }
  }

  private async callOpenAiCompatible(
    baseUrl: string,
    apiKey: string,
    model: string,
    messages: LlmMessage[],
    options: { maxTokens?: number; temperature?: number },
    signal: AbortSignal
  ): Promise<LlmCallResult> {
    const endpoint = baseUrl.endsWith("/chat/completions")
      ? baseUrl
      : `${baseUrl}/chat/completions`;

    const headers: Record<string, string> = {
      "Content-Type": "application/json",
    };
    if (apiKey.trim()) {
      headers.Authorization = `Bearer ${apiKey.trim()}`;
    }

    const res = await fetch(endpoint, {
      method: "POST",
      headers,
      signal,
      body: JSON.stringify({
        model,
        messages,
        max_tokens: options.maxTokens ?? 1600,
        temperature: options.temperature ?? 0.2,
      }),
    });

    if (!res.ok) {
      const errText = await res.text().catch(() => "");
      throw new Error(`LLM 接口请求失败 (${res.status}): ${errText.slice(0, 300)}`);
    }

    const data = (await res.json()) as {
      choices?: Array<{ message?: { content?: string } }>;
      usage?: { prompt_tokens?: number; completion_tokens?: number };
    };
    const text = data.choices?.[0]?.message?.content ?? "";
    if (!text) {
      throw new Error("LLM 返回内容为空。");
    }
    return {
      text,
      model,
      usage: {
        promptTokens: data.usage?.prompt_tokens,
        completionTokens: data.usage?.completion_tokens,
      },
    };
  }

  private async callAnthropic(
    baseUrl: string,
    apiKey: string,
    model: string,
    messages: LlmMessage[],
    options: { maxTokens?: number; temperature?: number },
    signal: AbortSignal
  ): Promise<LlmCallResult> {
    const endpoint = baseUrl.endsWith("/messages") ? baseUrl : `${baseUrl}/messages`;
    const systemText = messages
      .filter((m) => m.role === "system")
      .map((m) => m.content)
      .join("\n\n");
    const nonSystem = messages
      .filter((m) => m.role !== "system")
      .map((m) => ({ role: m.role, content: m.content }));

    const headers: Record<string, string> = {
      "Content-Type": "application/json",
      "anthropic-version": "2023-06-01",
    };
    if (apiKey.trim()) {
      headers["x-api-key"] = apiKey.trim();
    }

    const res = await fetch(endpoint, {
      method: "POST",
      headers,
      signal,
      body: JSON.stringify({
        model,
        system: systemText || undefined,
        messages: nonSystem,
        max_tokens: options.maxTokens ?? 1600,
        temperature: options.temperature ?? 0.2,
      }),
    });

    if (!res.ok) {
      const errText = await res.text().catch(() => "");
      throw new Error(`Anthropic 接口请求失败 (${res.status}): ${errText.slice(0, 300)}`);
    }

    const data = (await res.json()) as {
      content?: Array<{ type?: string; text?: string }>;
      usage?: { input_tokens?: number; output_tokens?: number };
    };
    const text = (data.content ?? [])
      .filter((c) => c.type === "text" && c.text)
      .map((c) => c.text)
      .join("\n");
    if (!text) {
      throw new Error("Anthropic 返回内容为空。");
    }
    return {
      text,
      model,
      usage: {
        promptTokens: data.usage?.input_tokens,
        completionTokens: data.usage?.output_tokens,
      },
    };
  }
}

export function extractJsonObject<T>(raw: string): T {
  const cleaned = raw
    .trim()
    .replace(/^```(?:json)?\s*/i, "")
    .replace(/\s*```$/i, "")
    .trim();

  try {
    return JSON.parse(cleaned) as T;
  } catch {
    const start = cleaned.indexOf("{");
    const end = cleaned.lastIndexOf("}");
    if (start !== -1 && end > start) {
      return JSON.parse(cleaned.slice(start, end + 1)) as T;
    }
    throw new Error(`无法解析模型返回的 JSON：${cleaned.slice(0, 200)}`);
  }
}
