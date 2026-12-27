import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";

const STATE_CHANGING_METHODS = new Set(["POST", "PUT", "PATCH", "DELETE"]);
const ALLOWED_ORIGIN_RE = /^https?:\/\/(127\.0\.0\.1|localhost)(:\d+)?$/i;

export class CsrfManager {
  private readonly token = crypto.randomBytes(24).toString("hex");

  getToken(): string {
    return this.token;
  }

  verify(candidate: string | undefined): boolean {
    if (!candidate || candidate.length !== this.token.length) return false;
    return crypto.timingSafeEqual(Buffer.from(candidate), Buffer.from(this.token));
  }
}

export function registerSecurityHooks(app: FastifyInstance, csrf: CsrfManager): void {
  app.addHook("onSend", async (_req, reply, payload) => {
    reply.header(
      "Content-Security-Policy",
      [
        "default-src 'self'",
        "script-src 'self'",
        "style-src 'self' 'unsafe-inline'",
        "img-src 'self' data:",
        "font-src 'self' data:",
        "connect-src 'self'",
        "frame-ancestors 'none'",
        "base-uri 'self'",
      ].join("; ")
    );
    reply.header("X-Content-Type-Options", "nosniff");
    reply.header("X-Frame-Options", "DENY");
    reply.header("Referrer-Policy", "no-referrer");
    return payload;
  });

  app.addHook("preHandler", async (req: FastifyRequest, reply: FastifyReply) => {
    if (!req.url.startsWith("/api/")) return;
    if (!STATE_CHANGING_METHODS.has(req.method)) return;

    const origin = req.headers.origin;
    if (origin && !ALLOWED_ORIGIN_RE.test(origin)) {
      return reply.code(403).send({ error: "非法的请求来源 (Origin)。" });
    }

    const headerToken = req.headers["x-chronicle-csrf"];
    const tokenValue = Array.isArray(headerToken) ? headerToken[0] : headerToken;
    if (!csrf.verify(tokenValue)) {
      return reply.code(403).send({ error: "CSRF 校验失败，请刷新页面后重试。" });
    }
  });
}

/**
 * Resolves and validates a user-chosen local directory path.
 * Expands leading "~" and prevents null-byte / non-directory traversal issues.
 */
export function resolveSafeDirectoryPath(rawPath: string): string {
  const trimmed = rawPath.trim();
  if (!trimmed || trimmed.includes("\0")) {
    throw new Error("目录路径无效。");
  }
  const expanded =
    trimmed === "~"
      ? os.homedir()
      : trimmed.startsWith("~/") || trimmed.startsWith("~\\")
        ? path.join(os.homedir(), trimmed.slice(2))
        : trimmed;
  const resolved = path.resolve(expanded);
  if (!fs.existsSync(resolved)) {
    throw new Error(`目录不存在: ${resolved}`);
  }
  const stat = fs.statSync(resolved);
  if (!stat.isDirectory()) {
    throw new Error(`目标不是目录: ${resolved}`);
  }
  return resolved;
}
