import { resolveGlobalStateDbPath } from "../utils/workspace-resolver";
import { SqliteReader, isSqliteEngineAvailable } from "./sqlite-reader";

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const titleCache = new Map<string, string | null>();
let sharedReader: SqliteReader | null = null;

/** Opens a single shared SQLite handle for batch title lookups. */
export async function withTitleResolverSession<T>(fn: () => Promise<T>): Promise<T> {
  if (sharedReader || !isSqliteEngineAvailable()) return fn();
  const dbPath = resolveGlobalStateDbPath();
  if (!dbPath) return fn();
  sharedReader = new SqliteReader(dbPath);
  try {
    return await fn();
  } finally {
    sharedReader.close();
    sharedReader = null;
  }
}

/**
 * Reads the AI-generated conversation title from Cursor's internal SQLite DB
 * using all 3 read-only SQLite backends (`node:sqlite` -> `sqlite3` CLI -> `sql.js`).
 */
export async function getCursorTitle(sessionId: string): Promise<string | null> {
  const cached = titleCache.get(sessionId);
  if (cached !== undefined) return cached;

  if (!UUID_RE.test(sessionId) || !isSqliteEngineAvailable()) {
    titleCache.set(sessionId, null);
    return null;
  }

  const dbPath = resolveGlobalStateDbPath();
  if (!dbPath) {
    titleCache.set(sessionId, null);
    return null;
  }

  const ownReader = !sharedReader;
  const reader = sharedReader ?? new SqliteReader(dbPath);
  try {
    const raw = await reader.querySingle(
      "SELECT value FROM cursorDiskKV WHERE key=?",
      [`composerData:${sessionId}`]
    );
    if (!raw) {
      titleCache.set(sessionId, null);
      return null;
    }

    const obj = JSON.parse(raw.trim());
    const name = typeof obj.name === "string" && obj.name.trim() ? obj.name.trim() : null;
    titleCache.set(sessionId, name);
    return name;
  } catch {
    titleCache.set(sessionId, null);
    return null;
  } finally {
    if (ownReader) reader.close();
  }
}
