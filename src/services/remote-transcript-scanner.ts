import * as vscode from "vscode";
import { TranscriptScanResult } from "../models";
import { resolveProjectName } from "../utils/project-name-resolver";
import { detectRemoteHome } from "../utils/remote-home";
import { logDebug } from "../utils/logger";

async function readDir(uri: vscode.Uri): Promise<[string, vscode.FileType][]> {
  try {
    return await vscode.workspace.fs.readDirectory(uri);
  } catch {
    return [];
  }
}

async function exists(uri: vscode.Uri): Promise<boolean> {
  try {
    await vscode.workspace.fs.stat(uri);
    return true;
  } catch {
    return false;
  }
}

/**
 * Scans `agent-transcripts` on the remote host (Remote-SSH) via `vscode.workspace.fs`
 * using `detectRemoteHome()` so arbitrarily nested workspaces still resolve `~/.cursor/projects`.
 */
export async function scanRemoteAgentTranscripts(
  ignoreProjectNames: string[] = []
): Promise<TranscriptScanResult[]> {
  if (!vscode.env.remoteName) return [];

  const remoteHome = await detectRemoteHome();
  if (!remoteHome) {
    logDebug("scanRemoteAgentTranscripts: remote home not detected");
    return [];
  }

  const projectsRoot = vscode.Uri.joinPath(remoteHome, ".cursor", "projects");
  const ignored = new Set(ignoreProjectNames);
  const results: TranscriptScanResult[] = [];

  const projectEntries = await readDir(projectsRoot);
  for (const [name, type] of projectEntries) {
    if (type !== vscode.FileType.Directory || ignored.has(name)) continue;

    const transcriptRoot = vscode.Uri.joinPath(projectsRoot, name, "agent-transcripts");
    const sessionDirs = await readDir(transcriptRoot);
    for (const [sessionId, st] of sessionDirs) {
      if (st !== vscode.FileType.Directory) continue;
      const sessionPath = vscode.Uri.joinPath(transcriptRoot, sessionId);
      const mainUri = vscode.Uri.joinPath(sessionPath, `${sessionId}.jsonl`);
      if (!(await exists(mainUri))) continue;

      const subagentDir = vscode.Uri.joinPath(sessionPath, "subagents");
      const subEntries = await readDir(subagentDir);
      const subagentUris = subEntries
        .filter(([fn, ft]) => ft === vscode.FileType.File && fn.endsWith(".jsonl"))
        .map(([fn]) => vscode.Uri.joinPath(subagentDir, fn).toString());

      results.push({
        projectDirName: name,
        projectName: resolveProjectName(name),
        sessionId,
        mainTranscriptPath: "",
        mainTranscriptUri: mainUri.toString(),
        subagentPaths: [],
        subagentUris,
      });
    }
  }

  return results;
}
