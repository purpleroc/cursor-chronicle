import { promises as fs, existsSync } from "node:fs";
import { execFile as execFileCb, execFileSync } from "node:child_process";
import { promisify } from "node:util";
import path from "node:path";
import { logDebug, logWarn } from "../utils/logger";

/* eslint-disable @typescript-eslint/no-explicit-any */

const execFileAsync = promisify(execFileCb);

/** sql.js reads the whole DB into a Node Buffer (2 GiB hard limit) + WASM heap. */
const SQL_JS_MAX_BYTES = 500 * 1024 * 1024;
const CLI_MAX_BUFFER = 64 * 1024 * 1024;
const CLI_TIMEOUT_MS = 60_000;

export type SqlParam = string | number | null;
type SqliteBackend = "node-sqlite" | "sqlite3-cli" | "sql-js" | "none";

interface SqlJsDatabase {
  prepare(sql: string): SqlJsStatement;
  close(): void;
}

interface SqlJsStatement {
  bind(params?: any[]): boolean;
  step(): boolean;
  get(): any[];
  getAsObject(): Record<string, unknown>;
  free(): void;
}

interface NodeSqliteDatabase {
  prepare(sql: string): {
    all(...params: any[]): Record<string, unknown>[];
    get(...params: any[]): Record<string, unknown> | undefined;
  };
  close(): void;
}

let sqlJsPromise: Promise<any> | null = null;
let cachedNodeSqlite: { DatabaseSync: new (path: string, opts?: { readOnly?: boolean }) => NodeSqliteDatabase } | null | undefined;
let cachedSqlite3Cli: boolean | undefined;

function getNodeSqlite(): typeof cachedNodeSqlite {
  if (cachedNodeSqlite !== undefined) return cachedNodeSqlite;
  try {
    // Dynamic load so Node < 22.5 degrades gracefully.
    const mod = require("node:sqlite");
    if (mod && typeof mod.DatabaseSync === "function") {
      cachedNodeSqlite = mod;
      return cachedNodeSqlite;
    }
  } catch {
    /* node:sqlite unavailable on this runtime */
  }
  cachedNodeSqlite = null;
  return null;
}

function isSqlite3CliAvailable(): boolean {
  if (cachedSqlite3Cli !== undefined) return cachedSqlite3Cli;
  try {
    execFileSync("sqlite3", ["--version"], { stdio: "ignore", timeout: 3_000 });
    cachedSqlite3Cli = true;
  } catch {
    cachedSqlite3Cli = false;
  }
  return cachedSqlite3Cli;
}

/** Returns true if sql.js WASM binary is present in the dist directory. */
export function isSqlJsAvailable(): boolean {
  try {
    return existsSync(path.join(__dirname, "sql-wasm.wasm"));
  } catch {
    return false;
  }
}

/** Returns true if any read-only SQLite engine is available on this machine. */
export function isSqliteEngineAvailable(): boolean {
  return Boolean(getNodeSqlite()) || isSqlite3CliAvailable() || isSqlJsAvailable();
}

async function getSqlJs(): Promise<any> {
  if (!sqlJsPromise) {
    sqlJsPromise = (async () => {
      const initSqlJs = require("sql.js");
      const wasmPath = path.join(__dirname, "sql-wasm.wasm");
      const wasmBinary = await fs.readFile(wasmPath);
      logDebug(`SqliteReader: initialising sql.js from ${wasmPath}`);
      return initSqlJs({ wasmBinary });
    })();
  }
  return sqlJsPromise;
}

/**
 * Encodes a SQL parameter into a safe, constant SQLite literal for sqlite3 CLI.
 * Strings use UTF-8 hex blobs (`CAST(X'...' AS TEXT)`), eliminating all quote/escape
 * edge cases and injection surface while preserving B-Tree index scans.
 */
function encodeCliLiteral(param: SqlParam): string {
  if (param === null || param === undefined) return "NULL";
  if (typeof param === "number") {
    if (!Number.isFinite(param)) return "NULL";
    return String(param);
  }
  const hex = Buffer.from(String(param), "utf8").toString("hex");
  return `CAST(X'${hex}' AS TEXT)`;
}

/**
 * Replaces `?` positional placeholders outside quoted literals with safe SQLite literals
 * for the `sqlite3` CLI backend.
 */
function bindSqlForCli(sql: string, params?: SqlParam[]): string {
  if (!params || params.length === 0) return sql;
  let paramIdx = 0;
  let out = "";
  let inSingle = false;
  let inDouble = false;

  for (let i = 0; i < sql.length; i++) {
    const ch = sql[i];
    if (ch === "'" && !inDouble) {
      inSingle = !inSingle;
      out += ch;
      continue;
    }
    if (ch === '"' && !inSingle) {
      inDouble = !inDouble;
      out += ch;
      continue;
    }
    if (ch === "?" && !inSingle && !inDouble) {
      if (paramIdx >= params.length) {
        throw new Error("SqliteReader: more SQL placeholders than bound parameters");
      }
      out += encodeCliLiteral(params[paramIdx++]);
      continue;
    }
    out += ch;
  }

  if (paramIdx !== params.length) {
    throw new Error("SqliteReader: unused SQL parameters");
  }
  return out;
}

function normalizeRow(obj: Record<string, unknown>): Record<string, string> {
  const row: Record<string, string> = {};
  for (const [k, v] of Object.entries(obj)) {
    row[k] = v != null ? String(v) : "";
  }
  return row;
}

/**
 * Read-only SQLite reader supporting arbitrarily large databases (including 10+ GB state.vscdb).
 * Engine priority:
 *   1. Node built-in `node:sqlite` (zero deps, native speed, arbitrary size)
 *   2. System `sqlite3` CLI (`-readonly -json`, arbitrary size, zero RAM spike)
 *   3. `sql.js` WASM (only when file < 500 MB)
 */
export class SqliteReader {
  private backend: SqliteBackend | null = null;
  private nodeDb: NodeSqliteDatabase | null = null;
  private sqlJsDb: SqlJsDatabase | null = null;
  private initPromise: Promise<SqliteBackend> | null = null;

  constructor(private readonly dbPath: string) {}

  private ensureInit(): Promise<SqliteBackend> {
    if (this.initPromise) return this.initPromise;
    this.initPromise = this.selectBackend();
    return this.initPromise;
  }

  private async selectBackend(): Promise<SqliteBackend> {
    let sizeBytes = 0;
    try {
      const stat = await fs.stat(this.dbPath);
      sizeBytes = stat.size;
    } catch (e) {
      logWarn(`SqliteReader: cannot stat ${this.dbPath}: ${e instanceof Error ? e.message : e}`);
      this.backend = "none";
      return "none";
    }

    // Tier 1: Node built-in node:sqlite
    const nodeSqlite = getNodeSqlite();
    if (nodeSqlite) {
      try {
        this.nodeDb = new nodeSqlite.DatabaseSync(this.dbPath, { readOnly: true });
        this.backend = "node-sqlite";
        logDebug(`SqliteReader: opened ${path.basename(this.dbPath)} via node:sqlite (${(sizeBytes / 1024 / 1024).toFixed(1)} MB)`);
        return "node-sqlite";
      } catch (e) {
        logWarn(`SqliteReader: node:sqlite open failed, trying fallback: ${e instanceof Error ? e.message : e}`);
      }
    }

    // Tier 2: System sqlite3 CLI (safe for multi-GB databases)
    if (isSqlite3CliAvailable()) {
      this.backend = "sqlite3-cli";
      logDebug(`SqliteReader: using sqlite3 CLI for ${path.basename(this.dbPath)} (${(sizeBytes / 1024 / 1024).toFixed(1)} MB)`);
      return "sqlite3-cli";
    }

    // Tier 3: sql.js WASM (guarded against 2 GiB Buffer / WASM OOM)
    if (isSqlJsAvailable()) {
      if (sizeBytes > SQL_JS_MAX_BYTES) {
        logWarn(
          `SqliteReader: ${path.basename(this.dbPath)} is ${(sizeBytes / 1024 / 1024).toFixed(0)} MB (> 500 MB limit for sql.js) and neither node:sqlite nor sqlite3 CLI is available. Please install sqlite3 CLI to read large Cursor databases.`
        );
        this.backend = "none";
        return "none";
      }
      try {
        const SQL = await getSqlJs();
        const buffer = await fs.readFile(this.dbPath);
        this.sqlJsDb = new SQL.Database(buffer) as SqlJsDatabase;
        this.backend = "sql-js";
        logDebug(`SqliteReader: opened ${path.basename(this.dbPath)} via sql.js (${(buffer.length / 1024 / 1024).toFixed(1)} MB)`);
        return "sql-js";
      } catch (e) {
        logWarn(`SqliteReader: sql.js failed to open ${this.dbPath}: ${e instanceof Error ? e.message : e}`);
      }
    }

    this.backend = "none";
    return "none";
  }

  /** Returns the first column of the first row, or null if no rows / error. */
  async querySingle(sql: string, params?: SqlParam[]): Promise<string | null> {
    const rows = await this.queryRows(sql, params);
    if (rows.length === 0) return null;
    const firstKey = Object.keys(rows[0])[0];
    if (!firstKey) return null;
    const val = rows[0][firstKey];
    return val === "" ? null : val;
  }

  /** Returns all rows as column→string objects. */
  async queryRows(sql: string, params?: SqlParam[]): Promise<Record<string, string>[]> {
    const backend = await this.ensureInit();
    if (backend === "none") return [];

    try {
      if (backend === "node-sqlite" && this.nodeDb) {
        const stmt = this.nodeDb.prepare(sql);
        const rawRows = stmt.all(...(params ?? []));
        return rawRows.map((r) => normalizeRow(r));
      }

      if (backend === "sqlite3-cli") {
        const boundSql = bindSqlForCli(sql, params);
        const { stdout } = await execFileAsync(
          "sqlite3",
          ["-readonly", "-json", this.dbPath, boundSql],
          { encoding: "utf8", maxBuffer: CLI_MAX_BUFFER, timeout: CLI_TIMEOUT_MS }
        );
        const trimmed = (stdout || "").trim();
        if (!trimmed) return [];
        const parsed = JSON.parse(trimmed) as Record<string, unknown>[];
        if (!Array.isArray(parsed)) return [];
        return parsed.map((r) => normalizeRow(r));
      }

      if (backend === "sql-js" && this.sqlJsDb) {
        const stmt = this.sqlJsDb.prepare(sql);
        if (params && params.length > 0) stmt.bind(params);
        const rows: Record<string, string>[] = [];
        while (stmt.step()) {
          rows.push(normalizeRow(stmt.getAsObject()));
        }
        stmt.free();
        return rows;
      }
    } catch (e) {
      logWarn(`SqliteReader.queryRows (${backend}) failed: ${e instanceof Error ? e.message : e}`);
    }
    return [];
  }

  /** Releases any open database handle. */
  close(): void {
    try {
      this.nodeDb?.close();
    } catch { /* ignore */ }
    try {
      this.sqlJsDb?.close();
    } catch { /* ignore */ }
    this.nodeDb = null;
    this.sqlJsDb = null;
    this.backend = null;
    this.initPromise = null;
  }
}
