import { Octokit } from "@octokit/rest";
import { logDebug, logError, logInfo, logWarn } from "../utils/logger";

type TokenType = "classic" | "fine-grained" | "unknown";

export interface TokenValidationRequest {
  token: string;
  repository: string;
  createRepoIfMissing: boolean;
  visibility: "private" | "public";
}

export interface TokenValidationResult {
  ok: boolean;
  msg: string;
  warning?: string;
  branches: string[];
}

function detectTokenType(token: string): TokenType {
  if (token.startsWith("github_pat_")) return "fine-grained";
  if (token.startsWith("ghp_")) return "classic";
  return "unknown";
}

async function withTimeout<T>(p: Promise<T>, timeoutMs: number, message: string): Promise<T> {
  return Promise.race<T>([
    p,
    new Promise<T>((_, reject) => setTimeout(() => reject(new Error(message)), timeoutMs)),
  ]);
}

function formatPermissions(perms?: Record<string, boolean | undefined>): {
  canPush: boolean;
  text: string;
} {
  if (!perms) return { canPush: false, text: "unknown" };
  const canPush = Boolean(perms.push || perms.admin || perms.maintain);
  const text = ["admin", "maintain", "push", "triage", "pull"]
    .filter((k) => Boolean(perms[k]))
    .join(", ");
  return { canPush, text: text || "none" };
}

async function fetchBranches(
  octokit: Octokit,
  owner: string,
  repo: string
): Promise<{ branches: string[]; warning?: string }> {
  try {
    const list = await withTimeout(
      octokit.repos.listBranches({ owner, repo, per_page: 100 }),
      15_000,
      "获取分支列表超时（15s）"
    );
    return { branches: list.data.map((b) => b.name) };
  } catch (err) {
    logWarn(
      `GitHubValidator: listBranches failed, trying git refs fallback: ${err instanceof Error ? err.message : err}`
    );
    try {
      const refs = await withTimeout(
        octokit.git.listMatchingRefs({ owner, repo, ref: "heads/" }),
        15_000,
        "获取分支引用超时（15s）"
      );
      return { branches: refs.data.map((r) => r.ref.replace("refs/heads/", "")) };
    } catch (refErr) {
      logWarn(
        `GitHubValidator: git refs fallback failed: ${refErr instanceof Error ? refErr.message : refErr}`
      );
      return { branches: [], warning: "⚠ 无法获取分支列表，请检查 Token 权限。" };
    }
  }
}

export async function validateGitHubToken(
  req: TokenValidationRequest
): Promise<TokenValidationResult> {
  const start = Date.now();
  const octokit = new Octokit({ auth: req.token });
  const user = await withTimeout(
    octokit.users.getAuthenticated(),
    15_000,
    "验证超时（15s），请检查网络后重试"
  );
  logInfo(`GitHubValidator: authenticated user=${user.data.login}`);

  const tokenType = detectTokenType(req.token);
  const tokenLabel =
    tokenType === "classic"
      ? "Classic Token"
      : tokenType === "fine-grained"
        ? "Fine-grained Token"
        : "Unknown";

  let msg = `✓ ${user.data.login} | ${tokenLabel}`;
  let warning: string | undefined;
  let branches: string[] = [];

  const repository = req.repository.trim();
  if (repository) {
    const [owner, repo] = repository.split("/");
    if (!owner || !repo) {
      return { ok: false, msg: "目标仓库格式必须是 owner/repo", branches: [] };
    }

    try {
      const info = await withTimeout(
        octokit.repos.get({ owner, repo }),
        15_000,
        "仓库权限检查超时（15s）"
      );
      const perm = formatPermissions(info.data.permissions);
      if (!perm.canPush) {
        return {
          ok: false,
          msg: `验证失败: 对目标仓库 ${owner}/${repo} 没有写权限（当前权限: ${perm.text}）`,
          branches: [],
        };
      }
      msg += ` | Repo OK (${owner}/${repo})`;
      const br = await fetchBranches(octokit, owner, repo);
      branches = br.branches;
      warning = br.warning;
    } catch (repoErr: unknown) {
      const status = (repoErr as { status?: number }).status;
      if (status !== 404) {
        logError("GitHubValidator: repo permission check failed", repoErr);
        throw repoErr;
      }

      if (!req.createRepoIfMissing) {
        return {
          ok: false,
          msg: `验证失败: 目标仓库不存在或当前 Token 无访问权限 (${owner}/${repo})`,
          branches: [],
        };
      }
      if (owner !== user.data.login) {
        return {
          ok: false,
          msg: `验证失败: 仅支持自动创建当前登录用户 (${user.data.login}) 名下仓库，当前为 ${owner}/${repo}`,
          branches: [],
        };
      }

      try {
        await withTimeout(
          octokit.repos.createForAuthenticatedUser({
            name: repo,
            private: req.visibility === "private",
            auto_init: false,
          }),
          15_000,
          "创建仓库超时（15s）"
        );
        msg += ` | Repo created: ${owner}/${repo}`;
      } catch (createErr: unknown) {
        const createMsg = createErr instanceof Error ? createErr.message : String(createErr);
        if (!createMsg.includes("name already exists")) {
          return {
            ok: false,
            msg: `验证失败: 自动创建仓库失败 (${owner}/${repo}) - ${createMsg}`,
            branches: [],
          };
        }
        msg += ` | Repo OK (existing): ${owner}/${repo}`;
      }

      const verify = await withTimeout(
        octokit.repos.get({ owner, repo }),
        15_000,
        "新建仓库权限检查超时（15s）"
      );
      const perm = formatPermissions(verify.data.permissions);
      if (!perm.canPush) {
        return {
          ok: false,
          msg: `验证失败: 仓库存在但无写权限 (${owner}/${repo}, 当前权限: ${perm.text})`,
          branches: [],
        };
      }
    }
  }

  if (branches.length > 0) {
    msg += ` | Branches: ${branches.join(", ")}`;
  }
  logDebug(`GitHubValidator: success in ${Date.now() - start}ms`);
  return { ok: true, msg, warning, branches };
}
