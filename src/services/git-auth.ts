import { execFile as execFileCb } from "node:child_process";
import { promisify } from "node:util";

const execFileAsync = promisify(execFileCb);

export interface GitAuthConfig {
  token?: string;
  host?: string;
}

export interface GitExecOptions {
  cwd?: string;
  timeout?: number;
  auth?: GitAuthConfig;
}

/**
 * Builds a clean HTTPS GitHub repository URL with NO embedded credentials.
 * Credentials are NEVER written to `.git/config` or passed on the command line.
 */
export function buildCleanGithubUrl(owner: string, repo: string): string {
  return `https://github.com/${owner}/${repo}.git`;
}

/**
 * Strips any legacy embedded credentials (`https://x-access-token:xxx@github.com/...`)
 * from a Git URL or error message so tokens never leak into logs or disk.
 */
export function sanitizeGitText(text: string, token?: string): string {
  let out = text.replace(
    /(https?:\/\/)[^@\s/]+@/gi,
    "$1[REDACTED]@"
  );
  if (token && token.length >= 6) {
    out = out.split(token).join("[REDACTED_TOKEN]");
  }
  return out;
}

/**
 * Builds process env injecting HTTP Basic Auth via `GIT_CONFIG_COUNT` (Git >= 2.31),
 * keeping the token completely out of `.git/config` and `argv` (`ps`).
 */
export function buildGitAuthEnv(auth?: GitAuthConfig): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {
    ...process.env,
    GIT_TERMINAL_PROMPT: "0",
  };

  if (auth?.token) {
    const host = auth.host || "https://github.com/";
    const basic = Buffer.from(`x-access-token:${auth.token}`, "utf8").toString("base64");
    const existingCount = Number(env.GIT_CONFIG_COUNT || "0") || 0;
    env.GIT_CONFIG_COUNT = String(existingCount + 1);
    env[`GIT_CONFIG_KEY_${existingCount}`] = `http.${host}.extraHeader`;
    env[`GIT_CONFIG_VALUE_${existingCount}`] = `Authorization: Basic ${basic}`;
  }

  return env;
}

export async function runGit(
  args: string[],
  opts: GitExecOptions = {}
): Promise<{ stdout: string; stderr: string }> {
  const env = buildGitAuthEnv(opts.auth);
  try {
    const res = await execFileAsync("git", args, {
      cwd: opts.cwd,
      timeout: opts.timeout ?? 30_000,
      encoding: "utf8",
      maxBuffer: 32 * 1024 * 1024,
      env,
    });
    return {
      stdout: typeof res.stdout === "string" ? res.stdout : String(res.stdout ?? ""),
      stderr: typeof res.stderr === "string" ? res.stderr : String(res.stderr ?? ""),
    };
  } catch (err: unknown) {
    const rawMsg = err instanceof Error ? err.message : String(err);
    const stderr = (err as { stderr?: string }).stderr ?? "";
    const combined = stderr && !rawMsg.includes(stderr) ? `${rawMsg}\n${stderr}` : rawMsg;
    throw new Error(sanitizeGitText(combined, opts.auth?.token));
  }
}
