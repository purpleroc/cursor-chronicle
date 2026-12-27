import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import { execFile as execFileCb } from "node:child_process";
import { promisify } from "node:util";

const execFile = promisify(execFileCb);
const require = createRequire(import.meta.url);
const esbuild = require("esbuild");
const rootDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

let harnessDir;
let mod;

async function git(args, cwd) {
  return execFile("git", args, { cwd, encoding: "utf8" });
}

test.before(async () => {
  harnessDir = await fs.mkdtemp(path.join(os.tmpdir(), "chronicle-test-bundle-"));
  const entryFile = path.join(harnessDir, "entry.ts");
  const outFile = path.join(harnessDir, "bundle.cjs");

  await fs.writeFile(
    entryFile,
    `
    export * from ${JSON.stringify(path.join(rootDir, "src/services/frontmatter.ts"))};
    export * from ${JSON.stringify(path.join(rootDir, "src/services/secret-redactor.ts"))};
    export * from ${JSON.stringify(path.join(rootDir, "src/services/git-auth.ts"))};
    export * from ${JSON.stringify(path.join(rootDir, "src/services/skills-store.ts"))};
    export * from ${JSON.stringify(path.join(rootDir, "src/services/conflict-resolver.ts"))};
    export * from ${JSON.stringify(path.join(rootDir, "src/services/git-repo.ts"))};
    export * from ${JSON.stringify(path.join(rootDir, "src/services/local-store.ts"))};
    export * from ${JSON.stringify(path.join(rootDir, "src/services/sync-lock.ts"))};
    export * from ${JSON.stringify(path.join(rootDir, "src/utils/project-name-resolver.ts"))};
    `,
    "utf8"
  );

  // Stub vscode logger dependency so unit/integration tests run purely in Node
  const loggerStubPlugin = {
    name: "stub-vscode",
    setup(build) {
      build.onResolve({ filter: /^vscode$/ }, () => ({ path: "vscode", namespace: "stub" }));
      build.onLoad({ filter: /.*/, namespace: "stub" }, () => ({
        contents: `module.exports = { window: { createOutputChannel: () => ({ appendLine(){}, dispose(){} }) } };`,
        loader: "js",
      }));
    },
  };

  await esbuild.build({
    entryPoints: [entryFile],
    bundle: true,
    platform: "node",
    format: "cjs",
    outfile: outFile,
    plugins: [loggerStubPlugin],
  });

  mod = require(outFile);
});

test.after(async () => {
  if (harnessDir) {
    await fs.rm(harnessDir, { recursive: true, force: true }).catch(() => {});
  }
});

async function setupBareAndTwoClones() {
  const tmp = await fs.mkdtemp(path.join(os.tmpdir(), "chronicle-multi-pc-"));
  const bare = path.join(tmp, "remote.git");
  const pcA = path.join(tmp, "pc-a");
  const pcB = path.join(tmp, "pc-b");

  await fs.mkdir(bare, { recursive: true });
  await git(["init", "--bare", "-b", "master"], bare);

  await git(["clone", bare, pcA], tmp);
  await git(["config", "user.email", "a@test.local"], pcA);
  await git(["config", "user.name", "PC-A"], pcA);
  await fs.writeFile(path.join(pcA, ".gitignore"), ".chronicle/\nchronicle-index.json\n", "utf8");
  await git(["add", ".gitignore"], pcA);
  await git(["commit", "-m", "init"], pcA);
  await git(["push", "-u", "origin", "master"], pcA);

  await git(["clone", bare, pcB], tmp);
  await git(["config", "user.email", "b@test.local"], pcB);
  await git(["config", "user.name", "PC-B"], pcB);

  return { tmp, bare, pcA, pcB };
}

function makeConversationMd({
  id,
  updatedAt,
  host,
  remoteHost = "ssh-remote+prod-server",
  origin = "sqlite",
  body,
}) {
  const fm = mod.serializeFrontmatter({
    version: 3,
    composerId: id,
    lastUpdatedAt: updatedAt,
    source: "remote",
    hostname: host,
    remoteHost,
    origin,
  });
  return `${fm}\n\n${body}\n`;
}

test("1. Git auth keeps token out of URLs & sanitizes error text", () => {
  const url = mod.buildCleanGithubUrl("octocat", "chronicle");
  assert.equal(url, "https://github.com/octocat/chronicle.git");
  assert.ok(!url.includes("x-access-token"));

  const prevCount = Number(process.env.GIT_CONFIG_COUNT || "0") || 0;
  const fakeToken = "ghp_SuperSecretToken1234567890ABCDEF";
  const env = mod.buildGitAuthEnv({ token: fakeToken });
  assert.equal(env.GIT_TERMINAL_PROMPT, "0");
  assert.equal(env.GIT_CONFIG_COUNT, String(prevCount + 1));
  assert.equal(env[`GIT_CONFIG_KEY_${prevCount}`], "http.https://github.com/.extraHeader");
  assert.ok(env[`GIT_CONFIG_VALUE_${prevCount}`].startsWith("Authorization: Basic "));

  const cleaned = mod.sanitizeGitText(
    `fatal: unable to access 'https://x-access-token:${fakeToken}@github.com/a/b.git' token=${fakeToken}`,
    fakeToken
  );
  assert.ok(!cleaned.includes(fakeToken));
  assert.ok(cleaned.includes("[REDACTED]@"));
});

test("2. Shared Remote-SSH concurrent conversation push converges losslessly (no force push)", async () => {
  const { tmp, pcA, pcB } = await setupBareAndTwoClones();
  try {
    const sharedId = "11111111-1111-4111-8111-111111111111";
    const relShared = `conversations/my-app/2026-12-27_10-00-00Z-debug-${sharedId.slice(0, 8)}.md`;

    // PC-A writes rich SQLite transcript (12 turns) + its own unique conversation, commits & pushes
    const richBody = Array.from({ length: 12 }, (_, i) => `---\n\n**User**\nTurn ${i + 1}\n\n---\n\n**Assistant**\nDetailed answer ${i + 1} with code and thinking.`).join("\n\n");
    await fs.mkdir(path.join(pcA, "conversations", "my-app"), { recursive: true });
    await fs.writeFile(
      path.join(pcA, relShared),
      makeConversationMd({ id: sharedId, updatedAt: 2_000_000, host: "PC-A", origin: "sqlite", body: richBody }),
      "utf8"
    );
    await fs.writeFile(
      path.join(pcA, "conversations", "my-app", "2026-12-27_10-05-00Z-only-a-aaaaaaaa.md"),
      makeConversationMd({
        id: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
        updatedAt: 2_000_100,
        host: "PC-A",
        origin: "sqlite",
        body: "**User**\nPC-A exclusive session",
      }),
      "utf8"
    );
    const repoA = new mod.GitRepoService(() => pcA, new mod.SkillsStore(() => pcA));
    await repoA.stageAndCommitByScope("sync A", { conversations: true, skills: true });
    const pushA = await repoA.pushWithRetry("master");
    assert.equal(pushA.status, "pushed");

    // PC-B (still on stale HEAD!) concurrently scans the SAME Remote-SSH session via JSONL (only 4 turns)
    // PLUS has its own exclusive conversation
    const shortBody = Array.from({ length: 4 }, (_, i) => `---\n\n**User**\nTurn ${i + 1}\n\n---\n\n**Assistant**\nDetailed answer ${i + 1} with code and thinking.`).join("\n\n");
    await fs.mkdir(path.join(pcB, "conversations", "my-app"), { recursive: true });
    await fs.writeFile(
      path.join(pcB, relShared),
      makeConversationMd({ id: sharedId, updatedAt: 2_050_000, host: "PC-B", origin: "jsonl", body: shortBody }),
      "utf8"
    );
    await fs.writeFile(
      path.join(pcB, "conversations", "my-app", "2026-12-27_10-06-00Z-only-b-bbbbbbbb.md"),
      makeConversationMd({
        id: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb",
        updatedAt: 2_050_200,
        host: "PC-B",
        origin: "sqlite",
        body: "**User**\nPC-B exclusive session",
      }),
      "utf8"
    );

    const repoB = new mod.GitRepoService(() => pcB, new mod.SkillsStore(() => pcB));
    await repoB.stageAndCommitByScope("sync B", { conversations: true, skills: true });
    const pushB = await repoB.pushWithRetry("master");
    assert.equal(pushB.status, "pushed");
    assert.equal(pushB.autoResolvedConversations, 1);

    // Pull on PC-A and verify: rich 12-turn copy won AND both exclusive conversations survived!
    await repoA.pull("master");
    const finalShared = await fs.readFile(path.join(pcA, relShared), "utf8");
    assert.ok(finalShared.includes("Turn 12"), "Rich 12-turn copy must win over truncated JSONL copy");
    assert.ok(!finalShared.includes("<<<<<<<"), "Must contain zero conflict markers");

    const onlyAExists = await fs.access(path.join(pcA, "conversations/my-app/2026-12-27_10-05-00Z-only-a-aaaaaaaa.md")).then(() => true, () => false);
    const onlyBExists = await fs.access(path.join(pcA, "conversations/my-app/2026-12-27_10-06-00Z-only-b-bbbbbbbb.md")).then(() => true, () => false);
    assert.equal(onlyAExists, true, "PC-A conversation must survive");
    assert.equal(onlyBExists, true, "PC-B conversation must survive");
  } finally {
    await fs.rm(tmp, { recursive: true, force: true });
  }
});

test("3. Anti-downgrade guard prevents inferior JSONL from overwriting superior SQLite copy", async () => {
  const tmp = await fs.mkdtemp(path.join(os.tmpdir(), "chronicle-antidowngrade-"));
  try {
    const store = new mod.LocalStore(() => tmp);
    store.setSyncSubdir("repo");
    const cid = "22222222-2222-4222-8222-222222222222";
    const fullBody = "A".repeat(2000);

    const written1 = await store.writeConversation(
      "demo",
      new Date("2026-12-27T10:00:00Z"),
      "Shared SSH Session",
      {
        composerId: cid,
        name: "Shared SSH Session",
        createdAt: 1_700_000_000_000,
        lastUpdatedAt: 1_700_000_100_000,
        mode: "agent",
        workspaceUri: "vscode-remote://ssh-remote+gpu-box/home/dev/demo",
        workspacePath: "/home/dev/demo",
      },
      fullBody,
      "remote",
      false,
      "sqlite"
    );
    assert.ok(written1);

    // Secondary laptop scans truncated JSONL of same session with slightly newer mtime
    const written2 = await store.writeConversationFromJsonl(
      "demo",
      new Date("2026-12-27T10:00:00Z"),
      "Shared SSH Session",
      cid,
      1_700_000_200_000,
      "vscode-remote://ssh-remote+gpu-box/home/dev/demo",
      "/home/dev/demo",
      "A".repeat(500),
      "remote",
      false,
      "ssh-remote+gpu-box"
    );
    assert.equal(written2, null, "Must refuse to downgrade a 2000-char SQLite copy to a 500-char JSONL copy");

    const diskContent = await fs.readFile(written1, "utf8");
    assert.ok(diskContent.includes("A".repeat(2000)));
    assert.ok(diskContent.includes('chronicleRemoteHost: "ssh-remote+gpu-box"'));
  } finally {
    await fs.rm(tmp, { recursive: true, force: true });
  }
});

test("4. Concurrent skills-index.json conflict auto-rebuilds full index without losing either machine's skill", async () => {
  const { tmp, pcA, pcB } = await setupBareAndTwoClones();
  try {
    const skillsA = new mod.SkillsStore(() => pcA);
    const repoA = new mod.GitRepoService(() => pcA, skillsA);
    await skillsA.writePublishSkill("skill-alpha", "SKILL.md", "---\ndescription: Alpha skill\n---\n# Alpha\n");
    await skillsA.rebuildSkillsIndexFromDisk();
    await repoA.stageAndCommitByScope("add alpha", { conversations: true, skills: true });
    assert.equal((await repoA.pushWithRetry("master")).status, "pushed");

    // PC-B hasn't pulled yet, adds skill-beta & builds its own skills-index.json (guaranteed conflict!)
    const skillsB = new mod.SkillsStore(() => pcB);
    const repoB = new mod.GitRepoService(() => pcB, skillsB);
    await skillsB.writePublishSkill("skill-beta", "SKILL.md", "---\ndescription: Beta skill\n---\n# Beta\n");
    await skillsB.rebuildSkillsIndexFromDisk();
    await repoB.stageAndCommitByScope("add beta", { conversations: true, skills: true });

    const pushB = await repoB.pushWithRetry("master");
    assert.equal(pushB.status, "pushed");

    const idxRaw = await fs.readFile(path.join(pcB, "skills", "skills-index.json"), "utf8");
    const idx = JSON.parse(idxRaw);
    const names = idx.skills.map((s) => s.name).sort();
    assert.deepEqual(names, ["skill-alpha", "skill-beta"]);
  } finally {
    await fs.rm(tmp, { recursive: true, force: true });
  }
});

test("5. Policy B: concurrent edit to same Skill file aborts main merge & pushes safe backup/* branch", async () => {
  const { tmp, bare, pcA, pcB } = await setupBareAndTwoClones();
  try {
    // Seed shared skill on both machines
    const skillsA = new mod.SkillsStore(() => pcA);
    const repoA = new mod.GitRepoService(() => pcA, skillsA);
    await skillsA.writePublishSkill("shared-skill", "SKILL.md", "# Shared Skill v1\n");
    await skillsA.rebuildSkillsIndexFromDisk();
    await repoA.stageAndCommitByScope("seed shared skill", { conversations: true, skills: true });
    await repoA.pushWithRetry("master");

    const skillsB = new mod.SkillsStore(() => pcB);
    const repoB = new mod.GitRepoService(() => pcB, skillsB);
    await repoB.pull("master");

    // Both PC-A and PC-B edit shared-skill/SKILL.md differently
    await skillsA.writePublishSkill("shared-skill", "SKILL.md", "# Shared Skill — edited on PC-A\n");
    await skillsA.rebuildSkillsIndexFromDisk();
    await repoA.stageAndCommitByScope("edit A", { conversations: true, skills: true });
    assert.equal((await repoA.pushWithRetry("master")).status, "pushed");

    await skillsB.writePublishSkill("shared-skill", "SKILL.md", "# Shared Skill — edited on PC-B\n");
    await skillsB.rebuildSkillsIndexFromDisk();
    await repoB.stageAndCommitByScope("edit B", { conversations: true, skills: true });

    const pushB = await repoB.pushWithRetry("master");
    assert.equal(pushB.status, "skill_conflict_backed_up");
    assert.ok(pushB.backupBranch && pushB.backupBranch.startsWith("backup/"));
    assert.deepEqual(pushB.skillConflicts, ["skills/shared-skill/SKILL.md"]);

    // Verify master still has PC-A's version untouched, AND backup branch exists on remote with PC-B's version!
    const { stdout: masterContent } = await git(["show", "master:skills/shared-skill/SKILL.md"], bare);
    assert.ok(masterContent.includes("edited on PC-A"));

    const { stdout: backupContent } = await git(["show", `${pushB.backupBranch}:skills/shared-skill/SKILL.md`], bare);
    assert.ok(backupContent.includes("edited on PC-B"));
  } finally {
    await fs.rm(tmp, { recursive: true, force: true });
  }
});

test("6. Filename collision between two DIFFERENT composerIds preserves BOTH conversations", async () => {
  const { tmp, pcA, pcB } = await setupBareAndTwoClones();
  try {
    const sameRel = "conversations/proj/2026-12-27_12-00-00Z-same-title.md";
    await fs.mkdir(path.join(pcA, "conversations", "proj"), { recursive: true });
    await fs.writeFile(
      path.join(pcA, sameRel),
      makeConversationMd({
        id: "33333333-3333-4333-8333-333333333333",
        updatedAt: 3_000_000,
        host: "PC-A",
        body: "**User**\nConversation from A",
      }),
      "utf8"
    );
    const repoA = new mod.GitRepoService(() => pcA, new mod.SkillsStore(() => pcA));
    await repoA.stageAndCommitByScope("A conv", { conversations: true, skills: true });
    await repoA.pushWithRetry("master");

    await fs.mkdir(path.join(pcB, "conversations", "proj"), { recursive: true });
    await fs.writeFile(
      path.join(pcB, sameRel),
      makeConversationMd({
        id: "44444444-4444-4444-8444-444444444444",
        updatedAt: 3_000_000,
        host: "PC-B",
        body: "**User**\nConversation from B",
      }),
      "utf8"
    );
    const repoB = new mod.GitRepoService(() => pcB, new mod.SkillsStore(() => pcB));
    await repoB.stageAndCommitByScope("B conv", { conversations: true, skills: true });
    const pushB = await repoB.pushWithRetry("master");
    assert.equal(pushB.status, "pushed");

    const files = (await fs.readdir(path.join(pcB, "conversations", "proj"))).sort();
    assert.equal(files.length, 2, "Both colliding conversations must be preserved");
  } finally {
    await fs.rm(tmp, { recursive: true, force: true });
  }
});

test("7. Secret redactor, scoped staging, cross-platform project resolver, and dead-PID lock recovery", async () => {
  const sample = [
    "token: ghp_1234567890abcdefghij1234567890",
    "openai: sk-proj-abcdefghijklmnopqrstuvwxyz1234",
    "Authorization: Bearer eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.abc.def",
    "https://admin:supersecretpw123@internal.example.com/api",
    "-----BEGIN RSA PRIVATE KEY-----\nMIIEowIBAAKCAQEA\n-----END RSA PRIVATE KEY-----",
  ].join("\n");
  const redacted = mod.redactSecrets(sample);
  assert.ok(!redacted.includes("ghp_1234567890"));
  assert.ok(!redacted.includes("sk-proj-abcd"));
  assert.ok(!redacted.includes("eyJhbGciOiJIUzI1Ni"));
  assert.ok(!redacted.includes("supersecretpw123"));
  assert.ok(!redacted.includes("MIIEowIBAAKCAQEA"));

  // Cross-platform project name resolution
  assert.equal(mod.resolveProjectName("Users-alice-code-nodeCode-cursor-chronicle"), "cursor-chronicle");
  assert.equal(mod.resolveProjectName("home-ubuntu-projects-my-service"), "my-service");
  assert.equal(mod.resolveProjectName("C-Users-bob-workspace-billing-api"), "billing-api");

  // Dead-PID lock auto-recovery
  const lockTmp = await fs.mkdtemp(path.join(os.tmpdir(), "chronicle-lock-"));
  try {
    await fs.mkdir(path.join(lockTmp, ".chronicle"), { recursive: true });
    await fs.writeFile(
      path.join(lockTmp, ".chronicle", "sync.lock"),
      JSON.stringify({
        pid: 99999999,
        hostname: os.hostname(),
        startedAt: Date.now(),
        updatedAt: Date.now(),
      }),
      "utf8"
    );
    const lock = await mod.acquireSyncLock(lockTmp);
    assert.ok(lock, "Must immediately recover stale lock held by dead PID on same host");
    const second = await mod.acquireSyncLock(lockTmp);
    assert.equal(second, null, "Active lock must block concurrent acquisition");
    await lock.release();
  } finally {
    await fs.rm(lockTmp, { recursive: true, force: true });
  }
});
