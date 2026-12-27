import Database from "better-sqlite3";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { getDbPath } from "../config.js";

export type StudioDb = Database.Database;

let sharedDb: StudioDb | null = null;

export function openStudioDb(customPath?: string): StudioDb {
  if (!customPath && sharedDb) return sharedDb;
  const dbPath = customPath || getDbPath();
  const db = new Database(dbPath);
  db.pragma("journal_mode = WAL");
  db.pragma("foreign_keys = ON");
  db.pragma("busy_timeout = 5000");
  initSchema(db);
  migrateSchema(db);
  seedDefaultSources(db);
  if (!customPath) sharedDb = db;
  return db;
}

function initSchema(db: StudioDb): void {
  db.exec(`
    CREATE TABLE IF NOT EXISTS data_sources (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      name TEXT NOT NULL,
      kind TEXT NOT NULL,
      root_path TEXT NOT NULL UNIQUE,
      enabled INTEGER NOT NULL DEFAULT 1,
      last_scan_at INTEGER,
      last_file_count INTEGER NOT NULL DEFAULT 0,
      last_error TEXT,
      created_at INTEGER NOT NULL
    );

    CREATE TABLE IF NOT EXISTS projects (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      canonical_key TEXT NOT NULL UNIQUE,
      display_name TEXT NOT NULL,
      git_remote TEXT,
      description TEXT,
      created_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL
    );

    CREATE TABLE IF NOT EXISTS project_aliases (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      alias_key TEXT NOT NULL UNIQUE,
      raw_label TEXT NOT NULL,
      project_id INTEGER NOT NULL,
      is_manual INTEGER NOT NULL DEFAULT 0,
      created_at INTEGER NOT NULL,
      FOREIGN KEY (project_id) REFERENCES projects(id) ON DELETE CASCADE
    );

    CREATE INDEX IF NOT EXISTS idx_project_aliases_project_id
      ON project_aliases(project_id);

    CREATE TABLE IF NOT EXISTS conversations (
      id TEXT PRIMARY KEY,
      external_id TEXT NOT NULL,
      source_tool TEXT NOT NULL,
      project_id INTEGER NOT NULL,
      title TEXT NOT NULL,
      ai_title TEXT,
      canonical_file_path TEXT NOT NULL,
      workspace_path TEXT,
      git_remote TEXT,
      hostname TEXT NOT NULL DEFAULT '',
      machine_id TEXT,
      origin_kind TEXT NOT NULL DEFAULT 'local',
      created_at INTEGER NOT NULL,
      last_updated_at INTEGER NOT NULL,
      turn_count INTEGER NOT NULL DEFAULT 0,
      char_count INTEGER NOT NULL DEFAULT 0,
      tool_use_count INTEGER NOT NULL DEFAULT 0,
      content_hash TEXT NOT NULL,
      searchable_text TEXT NOT NULL DEFAULT '',
      primary_tag TEXT,
      summary TEXT,
      outcome TEXT,
      value_score INTEGER,
      analyzed_at INTEGER,
      analyzed_hash TEXT,
      status TEXT NOT NULL DEFAULT 'active',
      status_updated_at INTEGER,
      merged_into_id TEXT,
      FOREIGN KEY (project_id) REFERENCES projects(id)
    );

    CREATE INDEX IF NOT EXISTS idx_conversations_project_time
      ON conversations(project_id, created_at DESC);
    CREATE INDEX IF NOT EXISTS idx_conversations_created
      ON conversations(created_at DESC);
    CREATE INDEX IF NOT EXISTS idx_conversations_tool
      ON conversations(source_tool);
    CREATE INDEX IF NOT EXISTS idx_conversations_primary_tag
      ON conversations(primary_tag);

    CREATE TABLE IF NOT EXISTS conversation_sources (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      source_key TEXT NOT NULL UNIQUE,
      conversation_id TEXT NOT NULL,
      data_source_id INTEGER NOT NULL,
      source_tool TEXT NOT NULL,
      file_path TEXT NOT NULL,
      raw_project_name TEXT NOT NULL,
      workspace_path TEXT,
      git_remote TEXT,
      hostname TEXT NOT NULL DEFAULT '',
      machine_id TEXT,
      origin_kind TEXT NOT NULL DEFAULT 'local',
      created_at INTEGER NOT NULL,
      last_updated_at INTEGER NOT NULL,
      file_mtime_ms INTEGER NOT NULL,
      file_size INTEGER NOT NULL,
      turn_count INTEGER NOT NULL DEFAULT 0,
      char_count INTEGER NOT NULL DEFAULT 0,
      content_hash TEXT NOT NULL,
      is_canonical INTEGER NOT NULL DEFAULT 0,
      is_segment INTEGER NOT NULL DEFAULT 0,
      FOREIGN KEY (conversation_id) REFERENCES conversations(id) ON DELETE CASCADE,
      FOREIGN KEY (data_source_id) REFERENCES data_sources(id) ON DELETE CASCADE
    );

    CREATE INDEX IF NOT EXISTS idx_conv_sources_conv_id
      ON conversation_sources(conversation_id);
    CREATE INDEX IF NOT EXISTS idx_conv_sources_ds_id
      ON conversation_sources(data_source_id);
    CREATE INDEX IF NOT EXISTS idx_conv_sources_file_path
      ON conversation_sources(file_path);

    CREATE TABLE IF NOT EXISTS conversation_tags (
      conversation_id TEXT NOT NULL,
      tag TEXT NOT NULL,
      source TEXT NOT NULL DEFAULT 'rule',
      PRIMARY KEY (conversation_id, tag),
      FOREIGN KEY (conversation_id) REFERENCES conversations(id) ON DELETE CASCADE
    );

    CREATE INDEX IF NOT EXISTS idx_conv_tags_tag
      ON conversation_tags(tag);

    CREATE VIRTUAL TABLE IF NOT EXISTS conversation_fts USING fts5(
      conversation_id UNINDEXED,
      title,
      project_name,
      summary,
      tags,
      body,
      tokenize = 'unicode61'
    );

    CREATE TABLE IF NOT EXISTS knowledge_cards (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      project_id INTEGER,
      conversation_id TEXT,
      type TEXT NOT NULL,
      title TEXT NOT NULL,
      content TEXT NOT NULL,
      tags_json TEXT NOT NULL DEFAULT '[]',
      status TEXT NOT NULL DEFAULT 'draft',
      confidence REAL,
      created_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL,
      FOREIGN KEY (project_id) REFERENCES projects(id) ON DELETE SET NULL,
      FOREIGN KEY (conversation_id) REFERENCES conversations(id) ON DELETE SET NULL
    );

    CREATE INDEX IF NOT EXISTS idx_knowledge_project_status
      ON knowledge_cards(project_id, status);

    CREATE VIRTUAL TABLE IF NOT EXISTS knowledge_fts USING fts5(
      card_id UNINDEXED,
      title,
      content,
      tags,
      tokenize = 'unicode61'
    );

    CREATE TABLE IF NOT EXISTS personal_profile (
      id INTEGER PRIMARY KEY CHECK (id = 1),
      manual_rules TEXT NOT NULL DEFAULT '',
      ai_compiled_profile TEXT NOT NULL DEFAULT '',
      compiled_at INTEGER,
      compiled_model TEXT,
      updated_at INTEGER NOT NULL
    );

    CREATE TABLE IF NOT EXISTS ai_run_logs (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      mode TEXT NOT NULL,
      trigger TEXT NOT NULL DEFAULT 'manual',
      model TEXT NOT NULL DEFAULT '',
      total_count INTEGER NOT NULL DEFAULT 0,
      completed_count INTEGER NOT NULL DEFAULT 0,
      failed_count INTEGER NOT NULL DEFAULT 0,
      created_cards_count INTEGER NOT NULL DEFAULT 0,
      summary_text TEXT NOT NULL DEFAULT '',
      outputs_json TEXT NOT NULL DEFAULT '[]',
      started_at INTEGER NOT NULL,
      finished_at INTEGER NOT NULL
    );

    CREATE INDEX IF NOT EXISTS idx_ai_run_logs_finished
      ON ai_run_logs(finished_at DESC);
  `);
}

function migrateSchema(db: StudioDb): void {
  const cols = db
    .prepare("PRAGMA table_info(conversation_sources)")
    .all() as Array<{ name: string }>;
  const hasSourceKey = cols.some((c) => c.name === "source_key");
  if (!hasSourceKey) {
    db.exec(`
      BEGIN TRANSACTION;
      CREATE TABLE conversation_sources_v2 (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        source_key TEXT NOT NULL UNIQUE,
        conversation_id TEXT NOT NULL,
        data_source_id INTEGER NOT NULL,
        source_tool TEXT NOT NULL,
        file_path TEXT NOT NULL,
        raw_project_name TEXT NOT NULL,
        workspace_path TEXT,
        git_remote TEXT,
        hostname TEXT NOT NULL DEFAULT '',
        machine_id TEXT,
        origin_kind TEXT NOT NULL DEFAULT 'local',
        created_at INTEGER NOT NULL,
        last_updated_at INTEGER NOT NULL,
        file_mtime_ms INTEGER NOT NULL,
        file_size INTEGER NOT NULL,
        turn_count INTEGER NOT NULL DEFAULT 0,
        char_count INTEGER NOT NULL DEFAULT 0,
        content_hash TEXT NOT NULL,
        is_canonical INTEGER NOT NULL DEFAULT 0,
        is_segment INTEGER NOT NULL DEFAULT 0,
        FOREIGN KEY (conversation_id) REFERENCES conversations(id) ON DELETE CASCADE,
        FOREIGN KEY (data_source_id) REFERENCES data_sources(id) ON DELETE CASCADE
      );
      INSERT INTO conversation_sources_v2 (
        id, source_key, conversation_id, data_source_id, source_tool, file_path,
        raw_project_name, workspace_path, git_remote, hostname, machine_id,
        origin_kind, created_at, last_updated_at, file_mtime_ms, file_size,
        turn_count, char_count, content_hash, is_canonical, is_segment
      )
      SELECT
        id, file_path, conversation_id, data_source_id, source_tool, file_path,
        raw_project_name, workspace_path, git_remote, hostname, machine_id,
        origin_kind, created_at, last_updated_at, file_mtime_ms, file_size,
        turn_count, char_count, content_hash, is_canonical, 0
      FROM conversation_sources;
      DROP TABLE conversation_sources;
      ALTER TABLE conversation_sources_v2 RENAME TO conversation_sources;
      CREATE INDEX IF NOT EXISTS idx_conv_sources_conv_id ON conversation_sources(conversation_id);
      CREATE INDEX IF NOT EXISTS idx_conv_sources_ds_id ON conversation_sources(data_source_id);
      CREATE INDEX IF NOT EXISTS idx_conv_sources_file_path ON conversation_sources(file_path);
      COMMIT;
    `);
  }

  const convCols = db
    .prepare("PRAGMA table_info(conversations)")
    .all() as Array<{ name: string }>;
  if (!convCols.some((c) => c.name === "ai_title")) {
    db.exec("ALTER TABLE conversations ADD COLUMN ai_title TEXT;");
  }
  if (!convCols.some((c) => c.name === "status")) {
    db.exec("ALTER TABLE conversations ADD COLUMN status TEXT NOT NULL DEFAULT 'active';");
  }
  if (!convCols.some((c) => c.name === "status_updated_at")) {
    db.exec("ALTER TABLE conversations ADD COLUMN status_updated_at INTEGER;");
  }
  if (!convCols.some((c) => c.name === "merged_into_id")) {
    db.exec("ALTER TABLE conversations ADD COLUMN merged_into_id TEXT;");
  }
  db.exec("CREATE INDEX IF NOT EXISTS idx_conversations_status ON conversations(status);");
}

function seedDefaultSources(db: StudioDb): void {
  const existing = db.prepare("SELECT COUNT(*) as cnt FROM data_sources").get() as { cnt: number };
  if (existing.cnt > 0) return;

  const home = os.homedir();
  const candidates: Array<{ name: string; kind: string; rootPath: string }> = [];

  const chronicleRoot = path.join(home, ".cursor-chronicle");
  if (fs.existsSync(chronicleRoot)) {
    try {
      const entries = fs.readdirSync(chronicleRoot, { withFileTypes: true });
      const validDirs = entries.filter(
        (e) =>
          e.isDirectory() &&
          !e.name.startsWith(".") &&
          e.name !== "studio" &&
          fs.existsSync(path.join(chronicleRoot, e.name, "conversations"))
      );
      const hasNamedRepo = validDirs.some((e) => e.name !== "local");
      for (const e of validDirs) {
        // Avoid double-indexing orphan `local/` when a named Git sync repo already exists
        if (hasNamedRepo && e.name === "local") continue;
        const sub = path.join(chronicleRoot, e.name);
        candidates.push({
          name: `Cursor Chronicle (${e.name})`,
          kind: "cursor-chronicle",
          rootPath: sub,
        });
      }
    } catch {
      /* ignore */
    }
  }

  const codexHome = path.join(home, ".codex");
  if (fs.existsSync(path.join(codexHome, "sessions"))) {
    candidates.push({
      name: "Codex 本地会话",
      kind: "codex-home",
      rootPath: codexHome,
    });
  }

  const now = Date.now();
  const insert = db.prepare(
    `INSERT OR IGNORE INTO data_sources (name, kind, root_path, enabled, created_at)
     VALUES (?, ?, ?, 1, ?)`
  );
  for (const c of candidates) {
    insert.run(c.name, c.kind, c.rootPath, now);
  }
}

export function syncConversationFts(db: StudioDb, conversationId: string): void {
  const row = db
    .prepare(
      `SELECT c.id, c.title, c.ai_title, c.status, p.display_name AS project_name, c.summary, c.searchable_text
       FROM conversations c
       JOIN projects p ON p.id = c.project_id
       WHERE c.id = ?`
    )
    .get(conversationId) as
    | {
        id: string;
        title: string;
        ai_title: string | null;
        status: string;
        project_name: string;
        summary: string | null;
        searchable_text: string;
      }
    | undefined;

  db.prepare("DELETE FROM conversation_fts WHERE conversation_id = ?").run(conversationId);
  if (!row || row.status !== "active") return;

  const tags = db
    .prepare("SELECT tag FROM conversation_tags WHERE conversation_id = ?")
    .all(conversationId) as Array<{ tag: string }>;
  const tagsStr = tags.map((t) => t.tag).join(" ");
  const indexedTitle = row.ai_title ? `${row.ai_title} ${row.title}` : row.title;

  db.prepare(
    `INSERT INTO conversation_fts (conversation_id, title, project_name, summary, tags, body)
     VALUES (?, ?, ?, ?, ?, ?)`
  ).run(
    row.id,
    indexedTitle,
    row.project_name,
    row.summary ?? "",
    tagsStr,
    row.searchable_text.slice(0, 120_000)
  );
}

export function syncKnowledgeFts(db: StudioDb, cardId: number): void {
  const row = db
    .prepare("SELECT id, title, content, tags_json FROM knowledge_cards WHERE id = ?")
    .get(cardId) as
    | { id: number; title: string; content: string; tags_json: string }
    | undefined;

  db.prepare("DELETE FROM knowledge_fts WHERE card_id = ?").run(String(cardId));
  if (!row) return;

  let tagsText = "";
  try {
    const arr = JSON.parse(row.tags_json) as unknown;
    if (Array.isArray(arr)) tagsText = arr.map(String).join(" ");
  } catch {
    tagsText = "";
  }

  db.prepare(
    `INSERT INTO knowledge_fts (card_id, title, content, tags)
     VALUES (?, ?, ?, ?)`
  ).run(String(row.id), row.title, row.content, tagsText);
}

export function buildFtsMatchQuery(rawQuery: string): string {
  const tokens = rawQuery
    .trim()
    .replace(/["'*()^~:-]/g, " ")
    .split(/\s+/)
    .filter((t) => t.length > 0)
    .slice(0, 12);
  if (tokens.length === 0) return "";
  return tokens.map((t) => `"${t}"`).join(" AND ");
}
