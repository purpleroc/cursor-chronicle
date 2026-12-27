import contract from "../../shared/chronicle-contract.json" with { type: "json" };
import { syncConversationFts, type StudioDb } from "../db/database.js";
import type { SanitizeIndexResult } from "../../shared/types.js";

const STRIP_WRAPPER_TAGS = contract.stripWrapperTags;

const STRIP_WRAPPER_RE = new RegExp(
  `<(${STRIP_WRAPPER_TAGS.join("|")})(?:\\s[^>]*)?>[\\s\\S]*?<\\/\\1>`,
  "gi"
);

const UNWRAP_USER_QUERY_RE = /<user_query[^>]*>([\s\S]*?)<\/user_query>/gi;
const HEARTBEAT_RE = /<heartbeat>[\s\S]*?<\/heartbeat>/gi;
const UNCLOSED_NOISE_RE = /<(recommended_plugins|environment_context|dynamic_tool_catalog|available_skills)[^>]*>[\s\S]*$/i;

/**
 * Strips IDE/agent prompt-injection boilerplate (e.g. `<recommended_plugins>`,
 * `<environment_context>`, `<system_reminder>`, `<user_info>`) without touching
 * original files on disk.
 */
export function stripInjectionNoise(raw: string): string {
  if (!raw) return "";
  return raw
    .replace(STRIP_WRAPPER_RE, "")
    .replace(HEARTBEAT_RE, (m) => {
      const inst = m.match(/<instructions>([\s\S]*?)<\/instructions>/i)?.[1]?.trim();
      return inst ? `[Automation] ${inst}` : "";
    })
    .replace(UNWRAP_USER_QUERY_RE, "$1")
    .replace(UNCLOSED_NOISE_RE, "")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

export interface RedactionResult {
  text: string;
  redactionCount: number;
  matchedTypes: string[];
}

const PLACEHOLDER_VALUE_RE =
  /^(?:your[_-]?|my[_-]?|test[_-]?|dummy|example|sample|placeholder|changeme|replace[_-]?me|redacted|none|null|undefined|true|false|x{4,}|\*{4,}|<[^>]+>|\$\{[^}]+\}|%[A-Z0-9_]+%)$/i;

function isLikelyPlaceholder(val: string): boolean {
  const clean = val.trim().replace(/^["']|["']$/g, "");
  if (clean.length < 8) return true;
  if (PLACEHOLDER_VALUE_RE.test(clean)) return true;
  // Pure repeated single char (e.g. 0000000000 or aaaaaaaaaa)
  if (/^(.)\1{7,}$/.test(clean)) return true;
  return false;
}

interface SecretRule {
  type: string;
  regex: RegExp;
  replace: (match: string, ...groups: string[]) => string | null;
}

const SECRET_RULES: SecretRule[] = [
  {
    type: "PRIVATE_KEY",
    regex: /-----BEGIN (?:[A-Z0-9 ]+ )?PRIVATE KEY-----[\s\S]*?-----END (?:[A-Z0-9 ]+ )?PRIVATE KEY-----/g,
    replace: () => "[REDACTED:PRIVATE_KEY]",
  },
  {
    type: "API_KEY",
    regex: /\b(sk-(?:ant-[A-Za-z0-9_-]{16,}|proj-[A-Za-z0-9_-]{16,}|[A-Za-z0-9_-]{20,}))\b/g,
    replace: (m) => (isLikelyPlaceholder(m) ? null : "[REDACTED:API_KEY]"),
  },
  {
    type: "GITHUB_TOKEN",
    regex: /\b(gh[pousr]_[A-Za-z0-9_]{20,}|github_pat_[A-Za-z0-9_]{20,})\b/g,
    replace: (m) => (isLikelyPlaceholder(m) ? null : "[REDACTED:GITHUB_TOKEN]"),
  },
  {
    type: "AWS_KEY",
    regex: /\b((?:AKIA|ASIA)[0-9A-Z]{16})\b/g,
    replace: () => "[REDACTED:AWS_KEY]",
  },
  {
    type: "SERVICE_TOKEN",
    regex: /\b(xox[baprs]-[A-Za-z0-9-]{16,}|glpat-[A-Za-z0-9_-]{16,}|AIza[0-9A-Za-z_-]{35}|hf_[A-Za-z0-9]{24,})\b/g,
    replace: (m) => (isLikelyPlaceholder(m) ? null : "[REDACTED:SERVICE_TOKEN]"),
  },
  {
    type: "JWT",
    regex: /\b(eyJ[A-Za-z0-9_-]{10,}\.eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,})\b/g,
    replace: () => "[REDACTED:JWT]",
  },
  {
    type: "AUTH_HEADER",
    regex: /\b(Authorization\s*:\s*(?:Bearer|Basic|Token)\s+)([A-Za-z0-9._+/=-]{12,})/gi,
    replace: (_m, prefix, secret) =>
      isLikelyPlaceholder(secret) ? null : `${prefix}[REDACTED:TOKEN]`,
  },
  {
    type: "URL_CREDENTIAL",
    regex: /\b((?:https?|postgres(?:ql)?|mysql|mariadb|mongodb(?:\+srv)?|redis|amqp):\/\/[^/\s:@]{1,64}:)([^/\s@]{4,128})(@)/gi,
    replace: (_m, prefix, secret, at) =>
      isLikelyPlaceholder(secret) ? null : `${prefix}[REDACTED:PASSWORD]${at}`,
  },
  {
    type: "ENV_SECRET",
    regex: /\b((?:[A-Z0-9_]*_)?(?:API_KEY|SECRET_KEY|ACCESS_KEY|AUTH_TOKEN|PRIVATE_KEY|CLIENT_SECRET|DB_PASSWORD|REDIS_PASSWORD|ACCESS_TOKEN)\s*[:=]\s*["']?)([A-Za-z0-9+/=._-]{12,128})(["']?)/g,
    replace: (_m, prefix, secret, suffix) =>
      isLikelyPlaceholder(secret) ? null : `${prefix}[REDACTED:SECRET]${suffix}`,
  },
];

/**
 * Redacts high-confidence secrets (private keys, API keys, GitHub/AWS/JWT tokens,
 * embedded URL passwords, env secret assignments) before sending text to external LLMs.
 */
export function redactSecrets(raw: string): RedactionResult {
  if (!raw) return { text: "", redactionCount: 0, matchedTypes: [] };

  let text = raw;
  let redactionCount = 0;
  const types = new Set<string>();

  for (const rule of SECRET_RULES) {
    text = text.replace(rule.regex, (full, ...args) => {
      const groups = args.slice(0, -2) as string[];
      const replacement = rule.replace(full, ...groups);
      if (replacement === null || replacement === full) return full;
      redactionCount += 1;
      types.add(rule.type);
      return replacement;
    });
  }

  return {
    text,
    redactionCount,
    matchedTypes: [...types],
  };
}

/**
 * Prepares conversation text before transmitting to an external LLM API:
 * strips injection boilerplate and (when enabled) redacts sensitive credentials.
 */
export function sanitizeForExternalLlm(
  raw: string,
  enableSecretRedaction = true
): RedactionResult {
  const cleaned = stripInjectionNoise(raw);
  if (!enableSecretRedaction) {
    return { text: cleaned, redactionCount: 0, matchedTypes: [] };
  }
  return redactSecrets(cleaned);
}

/**
 * Lightweight DB-only maintenance pass that strips residual injection noise from
 * already-indexed `conversations.searchable_text` and refreshes FTS5 entries.
 * Never modifies original files on disk.
 */
export function sanitizeExistingConversationIndex(db: StudioDb): SanitizeIndexResult {
  const start = Date.now();
  const rows = db
    .prepare("SELECT id, searchable_text FROM conversations WHERE searchable_text IS NOT NULL")
    .all() as Array<{ id: string; searchable_text: string }>;

  let cleaned = 0;
  let charsRemoved = 0;
  const touchedIds: string[] = [];

  const updateStmt = db.prepare(
    "UPDATE conversations SET searchable_text = ?, char_count = ? WHERE id = ?"
  );

  const tx = db.transaction(() => {
    for (const row of rows) {
      const next = stripInjectionNoise(row.searchable_text);
      if (next.length < row.searchable_text.length && next.length > 0) {
        const diff = row.searchable_text.length - next.length;
        updateStmt.run(next, next.length, row.id);
        cleaned += 1;
        charsRemoved += diff;
        touchedIds.push(row.id);
      }
    }
  });
  tx();

  for (const id of touchedIds) {
    syncConversationFts(db, id);
  }

  return {
    scanned: rows.length,
    cleaned,
    charsRemoved,
    durationMs: Date.now() - start,
  };
}
