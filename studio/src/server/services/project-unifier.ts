import path from "node:path";
import type {
  DuplicateProjectSuggestion,
  ProjectDeleteMode,
  ProjectSummary,
  SourceTool,
} from "../../shared/types.js";
import { syncConversationFts, type StudioDb } from "../db/database.js";

const COMMON_PARENT_PREFIXES = new Set([
  "ai",
  "code",
  "work",
  "documents",
  "downloads",
  "miniproc",
  "pylang",
  "data",
  "home",
  "tmp",
  "src",
  "projects",
  "nodecode",
  "workspace",
  "plugin",
  "sec",
]);

export function normalizeGitRemote(remote: string | null | undefined): string | null {
  if (!remote) return null;
  let s = remote.trim();
  if (!s) return null;
  // Strip credentials if embedded
  s = s.replace(/^(https?:\/\/)[^@/]+@/i, "$1");
  // Convert git@host:owner/repo.git -> host/owner/repo
  const sshMatch = s.match(/^git@([^:]+):(.+)$/i);
  if (sshMatch) {
    s = `${sshMatch[1]}/${sshMatch[2]}`;
  } else {
    s = s.replace(/^https?:\/\//i, "").replace(/^ssh:\/\/git@/i, "");
  }
  s = s.replace(/\.git$/i, "").replace(/\/+$/, "").toLowerCase();
  return s || null;
}

export function normalizeProjectToken(name: string): string {
  return name
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9\u4e00-\u9fa5]/g, "");
}

function stripKnownParentPrefix(rawName: string): string | null {
  const lower = rawName.trim().toLowerCase();
  const idx = lower.indexOf("-");
  if (idx <= 0 || idx === lower.length - 1) return null;
  const prefix = lower.slice(0, idx);
  const rest = lower.slice(idx + 1);
  if (COMMON_PARENT_PREFIXES.has(prefix) && rest.length >= 2) {
    return rest;
  }
  return null;
}

function pickCleanDisplayName(
  rawProjectName: string,
  workspacePath: string | null,
  gitRemote: string | null
): string {
  if (gitRemote) {
    const seg = gitRemote.split("/").filter(Boolean).pop();
    if (seg) return seg;
  }
  if (workspacePath) {
    const base = path.basename(workspacePath.replace(/[/\\]+$/, ""));
    if (base && base !== "/" && base !== ".") return base;
  }
  return rawProjectName.trim() || "general";
}

export class ProjectUnifier {
  constructor(private readonly db: StudioDb) {}

  resolveProjectId(input: {
    rawProjectName: string;
    workspacePath: string | null;
    gitRemote: string | null;
  }): number {
    const normRemote = normalizeGitRemote(input.gitRemote);
    const normWsPath = input.workspacePath
      ? input.workspacePath.trim().replace(/[/\\]+$/, "").toLowerCase()
      : null;
    const rawTrimmed = input.rawProjectName.trim() || "general";
    const normRaw = normalizeProjectToken(rawTrimmed) || "general";

    const candidateAliasKeys: Array<{ key: string; label: string }> = [];
    if (normRemote) {
      candidateAliasKeys.push({ key: `remote:${normRemote}`, label: normRemote });
    }
    if (normWsPath) {
      candidateAliasKeys.push({ key: `path:${normWsPath}`, label: input.workspacePath! });
      const wsBaseNorm = normalizeProjectToken(path.basename(normWsPath));
      if (wsBaseNorm) {
        candidateAliasKeys.push({ key: `norm:${wsBaseNorm}`, label: path.basename(input.workspacePath!) });
      }
    }
    candidateAliasKeys.push({ key: `raw:${rawTrimmed.toLowerCase()}`, label: rawTrimmed });
    candidateAliasKeys.push({ key: `norm:${normRaw}`, label: rawTrimmed });

    // Check existing aliases in priority order (manual aliases included automatically)
    const findAlias = this.db.prepare(
      "SELECT project_id FROM project_aliases WHERE alias_key = ?"
    );
    for (const c of candidateAliasKeys) {
      const hit = findAlias.get(c.key) as { project_id: number } | undefined;
      if (hit) {
        this.registerAliases(hit.project_id, candidateAliasKeys, normRemote);
        return hit.project_id;
      }
    }

    // Check if stripping a known parent prefix matches an existing project (e.g. ai-vulngym -> VulnGym)
    const stripped = stripKnownParentPrefix(rawTrimmed);
    if (stripped) {
      const strippedKey = `norm:${normalizeProjectToken(stripped)}`;
      const hit = findAlias.get(strippedKey) as { project_id: number } | undefined;
      if (hit) {
        this.registerAliases(hit.project_id, candidateAliasKeys, normRemote);
        return hit.project_id;
      }
    }

    // Otherwise create a new project
    const canonicalKey = normRemote
      ? `remote:${normRemote}`
      : `norm:${
          normWsPath
            ? normalizeProjectToken(path.basename(normWsPath)) || normRaw
            : normRaw
        }`;

    const existingByCanonical = this.db
      .prepare("SELECT id FROM projects WHERE canonical_key = ?")
      .get(canonicalKey) as { id: number } | undefined;

    let projectId: number;
    if (existingByCanonical) {
      projectId = existingByCanonical.id;
    } else {
      const now = Date.now();
      const displayName = pickCleanDisplayName(rawTrimmed, input.workspacePath, normRemote);
      const res = this.db
        .prepare(
          `INSERT INTO projects (canonical_key, display_name, git_remote, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?)`
        )
        .run(canonicalKey, displayName, normRemote, now, now);
      projectId = Number(res.lastInsertRowid);
    }

    this.registerAliases(projectId, candidateAliasKeys, normRemote);
    return projectId;
  }

  private registerAliases(
    projectId: number,
    aliases: Array<{ key: string; label: string }>,
    normRemote: string | null
  ): void {
    const now = Date.now();
    const insertAlias = this.db.prepare(
      `INSERT OR IGNORE INTO project_aliases (alias_key, raw_label, project_id, is_manual, created_at)
       VALUES (?, ?, ?, 0, ?)`
    );
    for (const a of aliases) {
      insertAlias.run(a.key, a.label, projectId, now);
    }
    if (normRemote) {
      this.db
        .prepare(
          `UPDATE projects SET git_remote = COALESCE(git_remote, ?), updated_at = ?
           WHERE id = ?`
        )
        .run(normRemote, now, projectId);
    }
  }

  listProjects(): ProjectSummary[] {
    const rows = this.db
      .prepare(
        `SELECT
           p.id,
           p.canonical_key,
           p.display_name,
           p.git_remote,
           p.description,
           COUNT(DISTINCT c.id) AS conv_count,
           MIN(c.created_at) AS first_at,
           MAX(c.last_updated_at) AS last_at,
           (SELECT COUNT(*) FROM knowledge_cards k WHERE k.project_id = p.id AND k.status = 'approved') AS approved_knowledge
         FROM projects p
         LEFT JOIN conversations c ON c.project_id = p.id AND c.status = 'active'
         GROUP BY p.id
         ORDER BY last_at DESC, conv_count DESC, p.display_name ASC`
      )
      .all() as Array<{
      id: number;
      canonical_key: string;
      display_name: string;
      git_remote: string | null;
      description: string | null;
      conv_count: number;
      first_at: number | null;
      last_at: number | null;
      approved_knowledge: number;
    }>;

    const aliasRows = this.db
      .prepare("SELECT project_id, alias_key, raw_label FROM project_aliases")
      .all() as Array<{ project_id: number; alias_key: string; raw_label: string }>;

    const metaRows = this.db
      .prepare(
        `SELECT DISTINCT project_id, source_tool, hostname, workspace_path
         FROM conversations
         WHERE status = 'active'`
      )
      .all() as Array<{
      project_id: number;
      source_tool: SourceTool;
      hostname: string;
      workspace_path: string | null;
    }>;

    const aliasesByProj = new Map<number, Set<string>>();
    const wsByProj = new Map<number, Set<string>>();
    for (const a of aliasRows) {
      if (a.alias_key.startsWith("raw:")) {
        const set = aliasesByProj.get(a.project_id) ?? new Set<string>();
        set.add(a.raw_label);
        aliasesByProj.set(a.project_id, set);
      } else if (a.alias_key.startsWith("path:")) {
        const set = wsByProj.get(a.project_id) ?? new Set<string>();
        set.add(a.raw_label);
        wsByProj.set(a.project_id, set);
      }
    }

    const toolsByProj = new Map<number, Set<SourceTool>>();
    const hostsByProj = new Map<number, Set<string>>();
    for (const m of metaRows) {
      const t = toolsByProj.get(m.project_id) ?? new Set<SourceTool>();
      t.add(m.source_tool);
      toolsByProj.set(m.project_id, t);

      if (m.hostname && m.hostname !== "unknown") {
        const h = hostsByProj.get(m.project_id) ?? new Set<string>();
        h.add(m.hostname);
        hostsByProj.set(m.project_id, h);
      }
      if (m.workspace_path) {
        const w = wsByProj.get(m.project_id) ?? new Set<string>();
        w.add(m.workspace_path);
        wsByProj.set(m.project_id, w);
      }
    }

    return rows.map((r) => ({
      id: r.id,
      canonicalKey: r.canonical_key,
      displayName: r.display_name,
      gitRemote: r.git_remote,
      workspacePaths: Array.from(wsByProj.get(r.id) ?? []).slice(0, 8),
      aliases: Array.from(aliasesByProj.get(r.id) ?? []).sort(),
      description: r.description,
      conversationCount: r.conv_count,
      sourceTools: Array.from(toolsByProj.get(r.id) ?? []),
      hostnames: Array.from(hostsByProj.get(r.id) ?? []),
      firstActivityAt: r.first_at,
      lastActivityAt: r.last_at,
      approvedKnowledgeCount: r.approved_knowledge,
    }));
  }

  suggestDuplicateProjects(): DuplicateProjectSuggestion[] {
    const projects = this.listProjects().filter((p) => p.conversationCount > 0);
    const byId = new Map(projects.map((p) => [p.id, p]));
    const suggestions: DuplicateProjectSuggestion[] = [];
    const seenPairs = new Set<string>();

    // Signal 1: Raw sources of the SAME conversation_id appeared under different projects
    const sharedRows = this.db
      .prepare(
        `SELECT cs1.raw_project_name AS raw1, cs2.raw_project_name AS raw2, COUNT(DISTINCT cs1.conversation_id) AS shared_cnt
         FROM conversation_sources cs1
         JOIN conversation_sources cs2
           ON cs1.conversation_id = cs2.conversation_id
          AND cs1.raw_project_name < cs2.raw_project_name
         GROUP BY cs1.raw_project_name, cs2.raw_project_name
         HAVING shared_cnt >= 1`
      )
      .all() as Array<{ raw1: string; raw2: string; shared_cnt: number }>;

    const findByRaw = this.db.prepare(
      "SELECT project_id FROM project_aliases WHERE alias_key = ?"
    );

    for (const row of sharedRows) {
      const p1 = findByRaw.get(`raw:${row.raw1.toLowerCase()}`) as { project_id: number } | undefined;
      const p2 = findByRaw.get(`raw:${row.raw2.toLowerCase()}`) as { project_id: number } | undefined;
      if (!p1 || !p2 || p1.project_id === p2.project_id) continue;
      const pairKey = [p1.project_id, p2.project_id].sort((a, b) => a - b).join(":");
      if (seenPairs.has(pairKey)) continue;
      seenPairs.add(pairKey);

      const projA = byId.get(p1.project_id);
      const projB = byId.get(p2.project_id);
      if (!projA || !projB) continue;

      const target = projA.conversationCount >= projB.conversationCount ? projA : projB;
      suggestions.push({
        reason: `共享 ${row.shared_cnt} 条相同会话 ID`,
        suggestedTargetId: target.id,
        suggestedTargetName: target.displayName,
        projects: [projA, projB].map((p) => ({
          id: p.id,
          displayName: p.displayName,
          conversationCount: p.conversationCount,
          sourceTools: p.sourceTools,
        })),
      });
    }

    // Signal 2: Suffix / prefix name similarity (e.g. "wx-bridge" vs "cursor-wxbridge", "ai-argus" vs "argus")
    const normMap = projects.map((p) => ({
      project: p,
      norm: normalizeProjectToken(p.displayName),
      tail: normalizeProjectToken(p.displayName.split(/[-_]/).pop() || p.displayName),
    }));

    for (let i = 0; i < normMap.length; i++) {
      for (let j = i + 1; j < normMap.length; j++) {
        const a = normMap[i];
        const b = normMap[j];
        const pairKey = [a.project.id, b.project.id].sort((x, y) => x - y).join(":");
        if (seenPairs.has(pairKey)) continue;

        const shorter = a.norm.length <= b.norm.length ? a : b;
        const longer = a.norm.length <= b.norm.length ? b : a;

        if (
          shorter.norm.length >= 3 &&
          longer.norm !== shorter.norm &&
          (longer.norm.endsWith(shorter.norm) || longer.tail === shorter.norm)
        ) {
          seenPairs.add(pairKey);
          const target =
            a.project.conversationCount >= b.project.conversationCount ? a.project : b.project;
          suggestions.push({
            reason: `工程名后缀匹配 (${shorter.project.displayName} ⊂ ${longer.project.displayName})`,
            suggestedTargetId: target.id,
            suggestedTargetName: target.displayName,
            projects: [a.project, b.project].map((p) => ({
              id: p.id,
              displayName: p.displayName,
              conversationCount: p.conversationCount,
              sourceTools: p.sourceTools,
            })),
          });
        }
      }
    }

    return suggestions.slice(0, 30);
  }

  mergeProjects(sourceProjectIds: number[], targetProjectId: number, newDisplayName?: string): {
    targetProjectId: number;
    movedConversations: number;
  } {
    const cleanSources = Array.from(new Set(sourceProjectIds)).filter(
      (id) => id !== targetProjectId
    );
    if (cleanSources.length === 0) {
      throw new Error("请至少选择一个不同于目标项目的源项目。");
    }

    const target = this.db
      .prepare("SELECT id, display_name FROM projects WHERE id = ?")
      .get(targetProjectId) as { id: number; display_name: string } | undefined;
    if (!target) {
      throw new Error("目标项目不存在。");
    }

    let movedConversations = 0;
    const affectedConvIds: string[] = [];

    const tx = this.db.transaction(() => {
      const now = Date.now();
      for (const srcId of cleanSources) {
        const convRows = this.db
          .prepare("SELECT id FROM conversations WHERE project_id = ?")
          .all(srcId) as Array<{ id: string }>;
        for (const r of convRows) affectedConvIds.push(r.id);

        const moveRes = this.db
          .prepare("UPDATE conversations SET project_id = ? WHERE project_id = ?")
          .run(targetProjectId, srcId);
        movedConversations += moveRes.changes;

        this.db
          .prepare("UPDATE knowledge_cards SET project_id = ? WHERE project_id = ?")
          .run(targetProjectId, srcId);

        this.db
          .prepare(
            "UPDATE project_aliases SET project_id = ?, is_manual = 1 WHERE project_id = ?"
          )
          .run(targetProjectId, srcId);

        this.db
          .prepare(
            `UPDATE projects
             SET git_remote = COALESCE(git_remote, (SELECT git_remote FROM projects WHERE id = ?)),
                 updated_at = ?
             WHERE id = ?`
          )
          .run(srcId, now, targetProjectId);

        this.db.prepare("DELETE FROM projects WHERE id = ?").run(srcId);
      }

      if (newDisplayName && newDisplayName.trim()) {
        this.db
          .prepare("UPDATE projects SET display_name = ?, updated_at = ? WHERE id = ?")
          .run(newDisplayName.trim(), now, targetProjectId);
      }
    });

    tx();

    // Update FTS index for moved conversations so project_name search stays accurate
    for (const cid of affectedConvIds) {
      syncConversationFts(this.db, cid);
    }

    return { targetProjectId, movedConversations };
  }

  renameProject(projectId: number, displayName: string, description?: string): void {
    const trimmed = displayName.trim();
    if (!trimmed) throw new Error("项目名称不能为空。");
    const res = this.db
      .prepare(
        "UPDATE projects SET display_name = ?, description = COALESCE(?, description), updated_at = ? WHERE id = ?"
      )
      .run(trimmed, description ?? null, Date.now(), projectId);
    if (res.changes === 0) throw new Error("项目不存在。");

    const convRows = this.db
      .prepare("SELECT id FROM conversations WHERE project_id = ?")
      .all(projectId) as Array<{ id: string }>;
    for (const r of convRows) {
      syncConversationFts(this.db, r.id);
    }
  }

  reassignConversations(
    moves: Array<{ conversationId: string; targetProjectId: number }>
  ): { moved: number } {
    if (moves.length === 0) return { moved: 0 };

    const checkProj = this.db.prepare("SELECT id FROM projects WHERE id = ?");
    const updateConv = this.db.prepare("UPDATE conversations SET project_id = ? WHERE id = ?");
    const movedIds: string[] = [];

    const tx = this.db.transaction(() => {
      for (const m of moves) {
        if (!checkProj.get(m.targetProjectId)) {
          throw new Error(`目标工程不存在 (id=${m.targetProjectId})`);
        }
        const res = updateConv.run(m.targetProjectId, m.conversationId);
        if (res.changes > 0) {
          movedIds.push(m.conversationId);
        }
      }
    });
    tx();

    for (const cid of movedIds) {
      syncConversationFts(this.db, cid);
    }
    return { moved: movedIds.length };
  }

  batchUpdateProjectProfiles(
    updates: Array<{ projectId: number; displayName?: string; description?: string }>
  ): { updated: number; renamed: number } {
    if (updates.length === 0) return { updated: 0, renamed: 0 };

    const selectProj = this.db.prepare(
      "SELECT id, display_name, description FROM projects WHERE id = ?"
    );
    const updateProj = this.db.prepare(
      "UPDATE projects SET display_name = ?, description = ?, updated_at = ? WHERE id = ?"
    );
    const selectConvIds = this.db.prepare("SELECT id FROM conversations WHERE project_id = ?");

    let updated = 0;
    let renamed = 0;
    const ftsConvIds: string[] = [];

    const tx = this.db.transaction(() => {
      const now = Date.now();
      for (const u of updates) {
        const row = selectProj.get(u.projectId) as
          | { id: number; display_name: string; description: string | null }
          | undefined;
        if (!row) continue;

        const nextName = u.displayName?.trim() || row.display_name;
        const nextDesc =
          u.description !== undefined ? u.description.trim() || null : row.description;
        const nameChanged = nextName !== row.display_name;

        updateProj.run(nextName, nextDesc, now, row.id);
        updated += 1;
        if (nameChanged) {
          renamed += 1;
          const convs = selectConvIds.all(row.id) as Array<{ id: string }>;
          for (const c of convs) ftsConvIds.push(c.id);
        }
      }
    });
    tx();

    for (const cid of ftsConvIds) {
      syncConversationFts(this.db, cid);
    }
    return { updated, renamed };
  }

  /**
   * Resolves an AI-suggested target project (by ID or by reusable thematic name),
   * safely deduplicating concurrent creations inside a synchronous SQLite transaction.
   */
  findOrCreateAiProject(input: {
    targetProjectId?: number | null;
    newProjectName?: string | null;
    newProjectDescription?: string | null;
    fallbackProjectId: number;
  }): { projectId: number; created: boolean } {
    if (input.targetProjectId && Number.isInteger(input.targetProjectId)) {
      const hit = this.db
        .prepare("SELECT id FROM projects WHERE id = ?")
        .get(input.targetProjectId) as { id: number } | undefined;
      if (hit) return { projectId: hit.id, created: false };
    }

    const cleanName = (input.newProjectName || "")
      .trim()
      .replace(/^["'《「【]+|["'》」】]+$/g, "")
      .slice(0, 40);
    if (!cleanName || cleanName.length < 2) {
      return { projectId: input.fallbackProjectId, created: false };
    }

    const norm = normalizeProjectToken(cleanName);
    if (!norm) {
      return { projectId: input.fallbackProjectId, created: false };
    }

    const cleanDesc = (input.newProjectDescription || "").trim().slice(0, 200) || null;
    let resolvedId = input.fallbackProjectId;
    let created = false;

    const tx = this.db.transaction(() => {
      const byName = this.db
        .prepare("SELECT id, description FROM projects WHERE LOWER(display_name) = LOWER(?)")
        .get(cleanName) as { id: number; description: string | null } | undefined;
      if (byName) {
        resolvedId = byName.id;
        if (!byName.description && cleanDesc) {
          this.db
            .prepare("UPDATE projects SET description = ?, updated_at = ? WHERE id = ?")
            .run(cleanDesc, Date.now(), byName.id);
        }
        return;
      }

      const byAlias = this.db
        .prepare("SELECT project_id FROM project_aliases WHERE alias_key = ?")
        .get(`norm:${norm}`) as { project_id: number } | undefined;
      if (byAlias) {
        resolvedId = byAlias.project_id;
        return;
      }

      const canonicalKey = `ai:${norm}`;
      const byCanonical = this.db
        .prepare("SELECT id FROM projects WHERE canonical_key = ?")
        .get(canonicalKey) as { id: number } | undefined;
      if (byCanonical) {
        resolvedId = byCanonical.id;
        return;
      }

      const now = Date.now();
      const info = this.db
        .prepare(
          `INSERT INTO projects (canonical_key, display_name, description, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?)`
        )
        .run(canonicalKey, cleanName, cleanDesc, now, now);
      resolvedId = Number(info.lastInsertRowid);
      created = true;

      this.db
        .prepare(
          `INSERT OR IGNORE INTO project_aliases (alias_key, raw_label, project_id, is_manual, created_at)
           VALUES (?, ?, ?, 0, ?)`
        )
        .run(`norm:${norm}`, cleanName, resolvedId, now);
    });
    tx();

    return { projectId: resolvedId, created };
  }

  createProject(displayName: string, description?: string): { id: number; displayName: string } {
    const cleanName = displayName.trim();
    if (!cleanName) throw new Error("工程名称不能为空。");
    const cleanDesc = (description ?? "").trim() || null;

    const existing = this.db
      .prepare("SELECT id FROM projects WHERE LOWER(display_name) = LOWER(?) LIMIT 1")
      .get(cleanName) as { id: number } | undefined;
    if (existing) {
      throw new Error(`已存在同名工程「${cleanName}」。`);
    }

    const norm = normalizeProjectToken(cleanName) || cleanName.toLowerCase();
    const now = Date.now();
    let canonicalKey = `manual:${norm}`;
    const clash = this.db
      .prepare("SELECT id FROM projects WHERE canonical_key = ?")
      .get(canonicalKey) as { id: number } | undefined;
    if (clash) {
      canonicalKey = `manual:${norm}:${now}`;
    }

    let createdId = 0;
    const tx = this.db.transaction(() => {
      const info = this.db
        .prepare(
          `INSERT INTO projects (canonical_key, display_name, description, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?)`
        )
        .run(canonicalKey, cleanName, cleanDesc, now, now);
      createdId = Number(info.lastInsertRowid);
      this.db
        .prepare(
          `INSERT OR IGNORE INTO project_aliases (alias_key, raw_label, project_id, is_manual, created_at)
           VALUES (?, ?, ?, 1, ?)`
        )
        .run(`norm:${norm}`, cleanName, createdId, now);
    });
    tx();
    return { id: createdId, displayName: cleanName };
  }

  deleteProject(
    projectId: number,
    mode: ProjectDeleteMode,
    targetProjectId?: number
  ): { deletedProject: boolean; affectedConversations: number; mode: ProjectDeleteMode } {
    const proj = this.db
      .prepare("SELECT id, display_name FROM projects WHERE id = ?")
      .get(projectId) as { id: number; display_name: string } | undefined;
    if (!proj) throw new Error("目标工程不存在。");

    if (mode === "move_to_project") {
      if (!targetProjectId || targetProjectId === projectId) {
        throw new Error("请选择有效的接收目标工程。");
      }
      const res = this.mergeProjects([projectId], targetProjectId);
      return {
        deletedProject: true,
        affectedConversations: res.movedConversations,
        mode,
      };
    }

    const nextStatus = mode === "archive_conversations" ? "archived" : "deleted";
    const now = Date.now();
    const convRows = this.db
      .prepare("SELECT id FROM conversations WHERE project_id = ? AND status = 'active'")
      .all(projectId) as Array<{ id: string }>;

    let deletedProject = false;
    const tx = this.db.transaction(() => {
      if (convRows.length > 0) {
        this.db
          .prepare(
            "UPDATE conversations SET status = ?, status_updated_at = ? WHERE project_id = ? AND status = 'active'"
          )
          .run(nextStatus, now, projectId);
      }

      const remainingConvs = (
        this.db
          .prepare("SELECT COUNT(*) AS cnt FROM conversations WHERE project_id = ?")
          .get(projectId) as { cnt: number }
      ).cnt;
      const remainingCards = (
        this.db
          .prepare("SELECT COUNT(*) AS cnt FROM knowledge_cards WHERE project_id = ?")
          .get(projectId) as { cnt: number }
      ).cnt;

      if (remainingConvs === 0 && remainingCards === 0) {
        this.db.prepare("DELETE FROM projects WHERE id = ?").run(projectId);
        deletedProject = true;
      }
    });
    tx();

    for (const c of convRows) {
      syncConversationFts(this.db, c.id);
    }

    return {
      deletedProject,
      affectedConversations: convRows.length,
      mode,
    };
  }

  deleteEmptyProjects(): { deleted: number } {
    const info = this.db
      .prepare(
        `DELETE FROM projects
         WHERE id NOT IN (SELECT DISTINCT project_id FROM conversations)
           AND id NOT IN (SELECT DISTINCT project_id FROM knowledge_cards WHERE project_id IS NOT NULL)`
      )
      .run();
    return { deleted: info.changes };
  }
}
