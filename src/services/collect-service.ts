import { promises as fs } from "node:fs";
import * as vscode from "vscode";
import { ComposerDbReader } from "./composer-db-reader";
import { TranscriptParser } from "./transcript-parser";
import { TranscriptScanner } from "./transcript-scanner";
import { MarkdownGenerator } from "./markdown-generator";
import { LocalStore } from "./local-store";
import { scanRemoteAgentTranscripts } from "./remote-transcript-scanner";
import { metaToConversation } from "./conversation-builder";
import { SkillsCollector } from "./skills-collector";
import { withTitleResolverSession } from "./title-resolver";
import { detectRemoteHome, getRemoteHost } from "../utils/remote-home";
import { logInfo, logDebug } from "../utils/logger";
import type { TranscriptScanResult } from "../models";

function encodeCursorProjectDirName(fsPath: string): string {
  return fsPath.replace(/^[\\/]+/, "").replace(/[\\/:\s]/g, "-");
}

async function getTranscriptMtimeMs(scan: TranscriptScanResult): Promise<number> {
  try {
    if (scan.mainTranscriptUri) {
      const st = await vscode.workspace.fs.stat(vscode.Uri.parse(scan.mainTranscriptUri));
      return st.mtime || st.ctime || Date.now();
    }
    const st = await fs.stat(scan.mainTranscriptPath);
    return Math.floor(st.mtimeMs || st.birthtimeMs || Date.now());
  } catch {
    return Date.now();
  }
}

export interface CollectOptions {
  includeConversations?: boolean;
  includeSkills?: boolean;
  redactSecrets?: boolean;
}

export class CollectService {
  constructor(
    private readonly dbReader: ComposerDbReader,
    private readonly parser: TranscriptParser,
    private readonly mdGen: MarkdownGenerator,
    private readonly localStore: LocalStore,
    private readonly scanner: TranscriptScanner,
    private readonly skillsCollector: SkillsCollector
  ) {}

  async collectAll(
    options: CollectOptions = {}
  ): Promise<{ conversationsWritten: number; skillsMirrored: number }> {
    const config = vscode.workspace.getConfiguration("cursorChronicle");
    const includeConversations =
      options.includeConversations ?? config.get<boolean>("sync.conversations", true);
    const includeSkills =
      options.includeSkills ?? config.get<boolean>("sync.skills", true);
    const redactSecrets =
      options.redactSecrets ?? config.get<boolean>("sync.redactSecrets", true);

    logInfo(
      `CollectService.collectAll: starting (conversations=${includeConversations}, skills=${includeSkills}, redact=${redactSecrets})`
    );
    await this.localStore.hydrateIndex();

    let conversationsWritten = 0;
    const seen = new Set<string>();

    if (includeConversations) {
      try {
        if (this.dbReader.available) {
          await this.dbReader.withSession(async () => {
            const metas = await this.dbReader.listAll();
            logDebug(`CollectService: found ${metas.length} conversations in SQLite`);
            let skippedUp = 0;
            let skippedEmpty = 0;
            let skippedDowngrade = 0;

            for (const meta of metas) {
              seen.add(meta.composerId);
              if (await this.localStore.shouldSkipConversation(meta)) {
                skippedUp++;
                continue;
              }
              const detail = await this.dbReader.readConversationDetail(meta);
              if (detail.bubbles.length === 0) {
                skippedEmpty++;
                continue;
              }
              const conv = metaToConversation(detail.meta, detail.bubbles);
              if (conv.turns.length === 0) {
                skippedEmpty++;
                continue;
              }
              const md = this.mdGen.generate(conv, { redactSecrets });
              const convSource = detail.meta.workspaceScheme === "vscode-remote" ? "remote" : "local";
              const written = await this.localStore.writeConversation(
                conv.projectName,
                conv.createdAt,
                conv.title,
                detail.meta,
                md,
                convSource,
                true,
                "sqlite"
              );
              if (written) conversationsWritten += 1;
              else skippedDowngrade += 1;
            }
            logDebug(
              `CollectService: SQLite — written=${conversationsWritten}, skippedUnchanged=${skippedUp}, skippedEmpty=${skippedEmpty}, skippedDowngrade=${skippedDowngrade}`
            );
          });
        } else {
          logDebug("CollectService: SQLite DB not available, skipping DB scan");
        }

        const ignore = config.get<string[]>("ignore.projects", []);
        const isRemote = !!vscode.env.remoteName;
        const activeRemoteHost = isRemote
          ? (vscode.workspace.workspaceFolders?.[0]?.uri.authority || getRemoteHost() || undefined)
          : undefined;

        logDebug(`CollectService: scanning JSONL transcripts (remote=${isRemote})`);
        const jsonlScans = isRemote
          ? await scanRemoteAgentTranscripts(ignore)
          : await this.scanner.scan(ignore);
        logDebug(`CollectService: found ${jsonlScans.length} JSONL transcripts`);

        const workspaceByEncodedDir = new Map<string, { uri: string; fsPath: string }>();
        for (const wf of vscode.workspace.workspaceFolders ?? []) {
          const encoded = encodeCursorProjectDirName(wf.uri.fsPath);
          workspaceByEncodedDir.set(encoded, { uri: wf.uri.toString(), fsPath: wf.uri.fsPath });
        }

        let jsonlWritten = 0;
        let jsonlSkippedSeen = 0;
        let jsonlSkippedEmpty = 0;
        let jsonlSkippedUp = 0;
        let jsonlSkippedDowngrade = 0;

        await withTitleResolverSession(async () => {
          for (const scan of jsonlScans) {
            if (seen.has(scan.sessionId)) {
              jsonlSkippedSeen++;
              continue;
            }

            // Stat mtime BEFORE parsing so unchanged multi-MB JSONL files are skipped immediately
            // AND follow-up turns appended to an existing JSONL trigger incremental updates.
            const mtimeMs = await getTranscriptMtimeMs(scan);
            if (await this.localStore.shouldSkipJsonl(scan.sessionId, mtimeMs)) {
              jsonlSkippedUp++;
              seen.add(scan.sessionId);
              continue;
            }

            const conv = await this.parser.parse(scan);
            if (!conv || conv.turns.length === 0) {
              jsonlSkippedEmpty++;
              continue;
            }

            const matchedWs = workspaceByEncodedDir.get(scan.projectDirName);
            const md = this.mdGen.generate(conv, { redactSecrets });
            const written = await this.localStore.writeConversationFromJsonl(
              conv.projectName,
              conv.createdAt,
              conv.title,
              scan.sessionId,
              mtimeMs,
              matchedWs?.uri,
              matchedWs?.fsPath,
              md,
              isRemote ? "remote" : "local",
              true,
              activeRemoteHost
            );
            seen.add(scan.sessionId);
            if (written) {
              jsonlWritten += 1;
              conversationsWritten += 1;
            } else {
              jsonlSkippedDowngrade += 1;
            }
          }
        });

        logDebug(
          `CollectService: JSONL — written=${jsonlWritten}, skippedDuplicate=${jsonlSkippedSeen}, skippedEmpty=${jsonlSkippedEmpty}, skippedUnchanged=${jsonlSkippedUp}, skippedDowngrade=${jsonlSkippedDowngrade}`
        );
      } finally {
        await this.localStore.flushIndex();
      }
    }

    let skillsMirrored = 0;
    if (includeSkills) {
      const remoteHome = await detectRemoteHome();
      logDebug(`CollectService: collecting skills (remoteHome=${remoteHome?.toString() ?? "none"})`);
      const skills = await this.skillsCollector.collect(remoteHome);
      skillsMirrored = skills.length;
    }

    logInfo(
      `CollectService.collectAll: done — ${conversationsWritten} conversations, ${skillsMirrored} skills scanned`
    );
    return { conversationsWritten, skillsMirrored };
  }
}
