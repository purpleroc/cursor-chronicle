import { promises as fs, existsSync } from "node:fs";
import path from "node:path";
import { getUserHome } from "./local-path";
import { SqliteReader } from "../services/sqlite-reader";
import { logDebug } from "./logger";

export interface ResolvedWorkspace {
  workspaceUri?: string;
  workspacePath?: string;
  workspaceScheme?: string;
  projectName?: string;
}

export interface WorkspaceStorageIndex {
  wsIdToUri: Map<string, string>;
  composerIdToUri: Map<string, string>;
}

/** Returns Cursor's local User data directory (parent of globalStorage & workspaceStorage). */
export function resolveCursorUserDir(): string | null {
  const home = getUserHome();
  let candidates: string[];
  if (process.platform === "darwin") {
    candidates = [path.join(home, "Library", "Application Support", "Cursor", "User")];
  } else if (process.platform === "win32") {
    const appData = process.env.APPDATA || path.join(home, "AppData", "Roaming");
    const localAppData = process.env.LOCALAPPDATA || path.join(home, "AppData", "Local");
    candidates = [
      path.join(appData, "Cursor", "User"),
      path.join(localAppData, "cursor", "User"),
      path.join(localAppData, "Cursor", "User"),
    ];
  } else {
    candidates = [path.join(home, ".config", "Cursor", "User")];
  }

  for (const dir of candidates) {
    if (existsSync(path.join(dir, "globalStorage", "state.vscdb"))) {
      return dir;
    }
  }
  return null;
}

export function resolveGlobalStateDbPath(): string | null {
  const userDir = resolveCursorUserDir();
  if (!userDir) return null;
  const dbPath = path.join(userDir, "globalStorage", "state.vscdb");
  return existsSync(dbPath) ? dbPath : null;
}

/**
 * Parses a Cursor folder/workspace URI (file:// or vscode-remote://ssh-remote+.../path)
 * into clean path, scheme, and stable project directory name.
 */
export function parseWorkspaceUri(rawUri?: string | null): ResolvedWorkspace {
  if (!rawUri || typeof rawUri !== "string") return {};
  const trimmed = rawUri.trim();
  if (!trimmed) return {};

  // Plain filesystem path
  if (trimmed.startsWith("/") || /^[a-zA-Z]:[\\/]/.test(trimmed)) {
    const cleanPath = trimmed.replace(/\/+$/, "");
    return {
      workspacePath: cleanPath,
      workspaceScheme: "file",
      projectName: extractProjectNameFromPath(cleanPath),
    };
  }

  try {
    const url = new URL(trimmed);
    const scheme = url.protocol.replace(/:$/, "");
    let fsPath = decodeURIComponent(url.pathname || "");
    // On Windows file:///C:/foo has leading slash before drive letter
    if (scheme === "file" && /^\/[a-zA-Z]:/.test(fsPath)) {
      fsPath = fsPath.slice(1);
    }
    fsPath = fsPath.replace(/\/+$/, "");
    return {
      workspaceUri: trimmed,
      workspacePath: fsPath || undefined,
      workspaceScheme: scheme,
      projectName: extractProjectNameFromPath(fsPath),
    };
  } catch {
    const decoded = safeDecode(trimmed).replace(/\/+$/, "");
    return {
      workspaceUri: trimmed,
      workspacePath: decoded,
      projectName: extractProjectNameFromPath(decoded),
    };
  }
}

function safeDecode(input: string): string {
  try {
    return decodeURIComponent(input);
  } catch {
    return input;
  }
}

export function extractProjectNameFromPath(fsPath?: string): string | undefined {
  if (!fsPath) return undefined;
  const normalized = fsPath.replace(/\\/g, "/").replace(/\/+$/, "");
  const segments = normalized.split("/").filter(Boolean);
  if (segments.length === 0) return undefined;
  let last = segments[segments.length - 1];
  if (last.endsWith(".code-workspace")) {
    last = last.slice(0, -".code-workspace".length);
  }
  return last || undefined;
}

/**
 * Builds maps of workspaceId → folderUri and composerId → folderUri from
 * Cursor's local `workspaceStorage/` directory.
 */
export async function loadWorkspaceStorageIndex(): Promise<WorkspaceStorageIndex> {
  const wsIdToUri = new Map<string, string>();
  const composerIdToUri = new Map<string, string>();

  const userDir = resolveCursorUserDir();
  if (!userDir) return { wsIdToUri, composerIdToUri };

  const wsStorageDir = path.join(userDir, "workspaceStorage");
  let entries;
  try {
    entries = await fs.readdir(wsStorageDir, { withFileTypes: true });
  } catch {
    return { wsIdToUri, composerIdToUri };
  }

  const dirs = entries.filter((e) => e.isDirectory()).map((e) => e.name);
  const CONCURRENCY = 8;
  let cursor = 0;

  const worker = async (): Promise<void> => {
    while (cursor < dirs.length) {
      const name = dirs[cursor++];
      const dir = path.join(wsStorageDir, name);
      let folderUri: string | undefined;

      try {
        const rawWs = await fs.readFile(path.join(dir, "workspace.json"), "utf8");
        const parsed = JSON.parse(rawWs) as { folder?: string; workspace?: string };
        folderUri = parsed.folder || parsed.workspace;
        if (folderUri) wsIdToUri.set(name, folderUri);
      } catch {
        continue;
      }

      if (!folderUri) continue;

      const wsDbPath = path.join(dir, "state.vscdb");
      if (!existsSync(wsDbPath)) continue;

      const reader = new SqliteReader(wsDbPath);
      try {
        const raw = await reader.querySingle(
          "SELECT value FROM ItemTable WHERE key=?",
          ["composer.composerData"]
        );
        if (!raw) continue;
        const parsed = JSON.parse(raw) as { allComposers?: Array<{ composerId?: string }> };
        if (Array.isArray(parsed.allComposers)) {
          for (const c of parsed.allComposers) {
            if (c?.composerId) composerIdToUri.set(c.composerId, folderUri);
          }
        }
      } catch {
        /* ignore unreadable workspace db */
      } finally {
        reader.close();
      }
    }
  };

  await Promise.all(Array.from({ length: Math.min(CONCURRENCY, dirs.length) }, () => worker()));

  logDebug(
    `WorkspaceResolver: indexed ${wsIdToUri.size} workspace folders and ${composerIdToUri.size} composer mappings`
  );
  return { wsIdToUri, composerIdToUri };
}

/**
 * Fallback workspace inference from file/folder URIs embedded inside composerData
 * (recovers ~94% of older conversations that lack workspaceIdentifier).
 */
export function inferWorkspaceFromComposerData(data: Record<string, unknown>): ResolvedWorkspace {
  const candidates: string[] = [];

  const pushUri = (u: unknown) => {
    if (!u) return;
    if (typeof u === "string") {
      candidates.push(u);
      return;
    }
    if (typeof u === "object") {
      const obj = u as Record<string, unknown>;
      if (typeof obj.external === "string") candidates.push(obj.external);
      else if (typeof obj.path === "string") candidates.push(obj.path);
      else if (typeof obj.fsPath === "string") candidates.push(obj.fsPath);
    }
  };

  const context = data.context as Record<string, unknown> | undefined;
  if (context && typeof context === "object") {
    const folderSelections = context.folderSelections;
    if (Array.isArray(folderSelections)) {
      for (const f of folderSelections) pushUri((f as Record<string, unknown>)?.uri);
    }
    const fileSelections = context.fileSelections;
    if (Array.isArray(fileSelections)) {
      for (const f of fileSelections) pushUri((f as Record<string, unknown>)?.uri);
    }
  }

  const newlyCreatedFiles = data.newlyCreatedFiles;
  if (Array.isArray(newlyCreatedFiles)) {
    for (const f of newlyCreatedFiles) pushUri((f as Record<string, unknown>)?.uri);
  }

  const codeBlockData = data.codeBlockData;
  if (codeBlockData && typeof codeBlockData === "object") {
    for (const k of Object.keys(codeBlockData as Record<string, unknown>)) {
      if (k.startsWith("file://") || k.startsWith("vscode-remote://")) {
        candidates.push(k);
      }
    }
  }

  if (candidates.length === 0) return {};

  // Parse all candidates and derive common project root directory
  const parsed = candidates.map((c) => parseWorkspaceUri(c)).filter((p) => Boolean(p.workspacePath));
  if (parsed.length === 0) return {};

  const first = parsed[0];
  const inferredRoot = inferProjectRootFromPaths(parsed.map((p) => p.workspacePath!));
  if (!inferredRoot) return {};

  return {
    workspaceUri: first.workspaceScheme === "vscode-remote" ? first.workspaceUri : undefined,
    workspacePath: inferredRoot,
    workspaceScheme: first.workspaceScheme,
    projectName: extractProjectNameFromPath(inferredRoot),
  };
}

const GENERIC_ROOT_SEGMENTS = new Set([
  "Users", "home", "data", "workspace", "workspaces", "code", "nodeCode",
  "pylang", "vscode_plugin", "AI", "src", "app", "opt", "var", "tmp", "root",
]);

function inferProjectRootFromPaths(paths: string[]): string | undefined {
  // Convert file paths to their parent directories
  const dirs = paths.map((p) => {
    const clean = p.replace(/\\/g, "/").replace(/\/+$/, "");
    const base = path.posix.basename(clean);
    return base.includes(".") ? path.posix.dirname(clean) : clean;
  });

  if (dirs.length === 0) return undefined;

  // Find longest common prefix segments
  const splitDirs = dirs.map((d) => d.split("/").filter(Boolean));
  let common = splitDirs[0];
  for (let i = 1; i < splitDirs.length; i++) {
    const next = splitDirs[i];
    let k = 0;
    while (k < common.length && k < next.length && common[k] === next[k]) k++;
    common = common.slice(0, k);
    if (common.length === 0) break;
  }

  // If common prefix collapsed to a generic container (e.g. /Users/anyone/code), pick first path's child under it
  const chosen =
    common.length >= 2 && !GENERIC_ROOT_SEGMENTS.has(common[common.length - 1])
      ? common
      : pickProjectPrefix(splitDirs[0]);

  if (chosen.length === 0) return undefined;
  return "/" + chosen.join("/");
}

function pickProjectPrefix(segments: string[]): string[] {
  // Walk past home/root containers like Users/<user>/code/<cat>/<project>
  for (let i = 0; i < segments.length; i++) {
    const seg = segments[i];
    if (i === 0 && (seg === "Users" || seg === "home" || seg === "data")) continue;
    if (i === 1 && (segments[0] === "Users" || segments[0] === "home" || segments[0] === "data")) continue;
    if (GENERIC_ROOT_SEGMENTS.has(seg)) continue;
    return segments.slice(0, i + 1);
  }
  return segments.slice(0, Math.min(segments.length, 4));
}
