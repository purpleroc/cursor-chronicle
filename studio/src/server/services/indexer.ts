import crypto from "node:crypto";
import type { ScanReport, SourceKind } from "../../shared/types.js";
import { getSourceAdapter } from "../adapters/registry.js";
import type { NormalizedConversation } from "../adapters/types.js";
import { syncConversationFts, type StudioDb } from "../db/database.js";
import { ProjectUnifier } from "./project-unifier.js";

interface ExistingSourceFileRow {
  source_key: string;
  file_path: string;
  file_mtime_ms: number;
  file_size: number;
  conversation_id: string;
}

function inferRuleTag(title: string, text: string, turnCount: number): string {
  const sample = `${title}\n${text.slice(0, 1200)}`.toLowerCase();
  if (
    /(漏洞|审计|渗透|xss|ssrf|sqli|cve|vuln|security|绕过|攻击面|脱敏|权限绕过|注入|私钥|入侵|蓝军)/i.test(
      sample
    )
  ) {
    return "安全审计";
  }
  if (
    /(报错|错误|error|exception|traceback|bug|fix|debug|排障|排查|修复|失败|conflict|merge conflict|troubleshoot|issue|crash)/i.test(
      sample
    )
  ) {
    return "排障";
  }
  if (/(重构|解耦|架构|migration|迁移|优化|refactor|restructur|schema|拆分)/i.test(sample)) {
    return "架构重构";
  }
  if (/(配置|安装|部署|docker|ssh|nginx|nvm|git|ci|github|workflow|脚本|定时)/i.test(sample)) {
    return "配置运维";
  }
  if (/(调研|对比|原理|怎么|如何|介绍|科普|分析|评估|方案|规划|okr|复盘|持仓|资产)/i.test(sample)) {
    return "技术调研";
  }
  if (turnCount <= 2 && text.length < 300) {
    return "闲聊问答";
  }
  return "需求开发";
}

export class ConversationIndexer {
  private readonly unifier: ProjectUnifier;

  constructor(private readonly db: StudioDb) {
    this.unifier = new ProjectUnifier(db);
  }

  scanDataSource(dataSourceId: number, forceRescan = false): ScanReport {
    const start = Date.now();
    const ds = this.db
      .prepare("SELECT id, name, kind, root_path, enabled FROM data_sources WHERE id = ?")
      .get(dataSourceId) as
      | { id: number; name: string; kind: SourceKind; root_path: string; enabled: number }
      | undefined;

    if (!ds) {
      throw new Error(`数据源不存在: ${dataSourceId}`);
    }

    const adapter = getSourceAdapter(ds.kind);
    let filesScanned = 0;
    let filesUnchanged = 0;
    let conversationsUpserted = 0;
    let duplicatesLinked = 0;
    let errors = 0;

    try {
      const files = adapter.listFiles(ds.root_path);
      const existingRows = this.db
        .prepare(
          `SELECT source_key, file_path, file_mtime_ms, file_size, conversation_id
           FROM conversation_sources
           WHERE data_source_id = ?`
        )
        .all(ds.id) as ExistingSourceFileRow[];

      const existingByFile = new Map<string, ExistingSourceFileRow[]>();
      for (const r of existingRows) {
        const list = existingByFile.get(r.file_path) ?? [];
        list.push(r);
        existingByFile.set(r.file_path, list);
      }

      const seenFiles = new Set<string>();
      const touchedConvIds = new Set<string>();
      // Buffer multi-day segment texts per conversation within this scan
      const segmentAccum = new Map<
        string,
        { parts: Array<{ createdAt: number; text: string; turns: number }> }
      >();

      for (const f of files) {
        seenFiles.add(f.filePath);
        const prevList = existingByFile.get(f.filePath);
        if (
          !forceRescan &&
          prevList &&
          prevList.length > 0 &&
          prevList[0].file_mtime_ms === f.mtimeMs &&
          prevList[0].file_size === f.size
        ) {
          filesUnchanged += 1;
          continue;
        }

        filesScanned += 1;
        let parsedList: NormalizedConversation[];
        try {
          parsedList = adapter.parseFile(f.filePath, ds.root_path);
        } catch {
          errors += 1;
          continue;
        }
        if (parsedList.length === 0) continue;

        for (const parsed of parsedList) {
          const rawConvId = `${parsed.sourceTool}:${parsed.externalId}`;
          const convId = this.resolveMergedTargetId(rawConvId);
          const sourceKey =
            parsedList.length > 1 || parsed.isSegment
              ? `${f.filePath}#${parsed.externalId}`
              : f.filePath;

          if (parsed.isSegment) {
            const acc = segmentAccum.get(convId) ?? { parts: [] };
            acc.parts.push({
              createdAt: parsed.createdAt,
              text: parsed.searchableText,
              turns: parsed.turns.length,
            });
            segmentAccum.set(convId, acc);
          }

          const existingConv = this.db
            .prepare(
              `SELECT id, project_id, workspace_path, last_updated_at, char_count, turn_count
               FROM conversations WHERE id = ?`
            )
            .get(convId) as
            | {
                id: string;
                project_id: number;
                workspace_path: string | null;
                last_updated_at: number;
                char_count: number;
                turn_count: number;
              }
            | undefined;

          const resolvedProjectId = this.unifier.resolveProjectId({
            rawProjectName: parsed.rawProjectName,
            workspacePath: parsed.workspacePath,
            gitRemote: parsed.gitRemote,
          });

          const shouldBecomeCanonical =
            !existingConv || (!parsed.isSegment && this.isBetterCanonical(parsed, existingConv));

          const upsertTx = this.db.transaction(() => {
            if (!existingConv) {
              const ruleTag = inferRuleTag(
                parsed.title,
                parsed.searchableText,
                parsed.turns.length
              );
              this.db
                .prepare(
                  `INSERT INTO conversations (
                     id, external_id, source_tool, project_id, title, canonical_file_path,
                     workspace_path, git_remote, hostname, machine_id, origin_kind,
                     created_at, last_updated_at, turn_count, char_count, tool_use_count,
                     content_hash, searchable_text, primary_tag
                   ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
                )
                .run(
                  convId,
                  parsed.externalId,
                  parsed.sourceTool,
                  resolvedProjectId,
                  parsed.title,
                  f.filePath,
                  parsed.workspacePath,
                  parsed.gitRemote,
                  parsed.hostname,
                  parsed.machineId,
                  parsed.originKind,
                  parsed.createdAt,
                  parsed.lastUpdatedAt,
                  parsed.turns.length,
                  parsed.charCount,
                  parsed.toolUseCount,
                  parsed.contentHash,
                  parsed.searchableText.slice(0, 180_000),
                  ruleTag
                );

              this.db
                .prepare(
                  `INSERT OR IGNORE INTO conversation_tags (conversation_id, tag, source)
                   VALUES (?, ?, 'rule')`
                )
                .run(convId, ruleTag);
              conversationsUpserted += 1;
            } else {
              duplicatesLinked += 1;
              this.db
                .prepare(
                  `UPDATE conversations
                   SET created_at = MIN(created_at, ?),
                       last_updated_at = MAX(last_updated_at, ?)
                   WHERE id = ?`
                )
                .run(parsed.createdAt, parsed.lastUpdatedAt, convId);

              if (shouldBecomeCanonical) {
                // Keep existing project_id if it already has a real workspacePath and candidate does not
                const nextProjectId =
                  parsed.workspacePath || !existingConv.workspace_path
                    ? resolvedProjectId
                    : existingConv.project_id;
                this.db
                  .prepare(
                    `UPDATE conversations
                     SET title = ?,
                         canonical_file_path = ?,
                         project_id = ?,
                         workspace_path = COALESCE(?, workspace_path),
                         git_remote = COALESCE(?, git_remote),
                         hostname = CASE WHEN ? != '' AND ? != 'unknown' THEN ? ELSE hostname END,
                         machine_id = COALESCE(?, machine_id),
                         origin_kind = ?,
                         turn_count = ?,
                         char_count = ?,
                         tool_use_count = ?,
                         content_hash = ?,
                         searchable_text = ?
                     WHERE id = ?`
                  )
                  .run(
                    parsed.title,
                    f.filePath,
                    nextProjectId,
                    parsed.workspacePath,
                    parsed.gitRemote,
                    parsed.hostname,
                    parsed.hostname,
                    parsed.hostname,
                    parsed.machineId,
                    parsed.originKind,
                    parsed.turns.length,
                    parsed.charCount,
                    parsed.toolUseCount,
                    parsed.contentHash,
                    parsed.searchableText.slice(0, 180_000),
                    convId
                  );
                this.db
                  .prepare(
                    "UPDATE conversation_sources SET is_canonical = 0 WHERE conversation_id = ?"
                  )
                  .run(convId);
                conversationsUpserted += 1;
              }
            }

            this.db
              .prepare(
                `INSERT INTO conversation_sources (
                   source_key, conversation_id, data_source_id, source_tool, file_path, raw_project_name,
                   workspace_path, git_remote, hostname, machine_id, origin_kind,
                   created_at, last_updated_at, file_mtime_ms, file_size,
                   turn_count, char_count, content_hash, is_canonical, is_segment
                 ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                 ON CONFLICT(source_key) DO UPDATE SET
                   conversation_id = excluded.conversation_id,
                   raw_project_name = excluded.raw_project_name,
                   workspace_path = excluded.workspace_path,
                   git_remote = excluded.git_remote,
                   hostname = excluded.hostname,
                   machine_id = excluded.machine_id,
                   origin_kind = excluded.origin_kind,
                   created_at = excluded.created_at,
                   last_updated_at = excluded.last_updated_at,
                   file_mtime_ms = excluded.file_mtime_ms,
                   file_size = excluded.file_size,
                   turn_count = excluded.turn_count,
                   char_count = excluded.char_count,
                   content_hash = excluded.content_hash,
                   is_canonical = excluded.is_canonical,
                   is_segment = excluded.is_segment`
              )
              .run(
                sourceKey,
                convId,
                ds.id,
                parsed.sourceTool,
                f.filePath,
                parsed.rawProjectName,
                parsed.workspacePath,
                parsed.gitRemote,
                parsed.hostname,
                parsed.machineId,
                parsed.originKind,
                parsed.createdAt,
                parsed.lastUpdatedAt,
                f.mtimeMs,
                f.size,
                parsed.turns.length,
                parsed.charCount,
                parsed.contentHash,
                shouldBecomeCanonical ? 1 : 0,
                parsed.isSegment ? 1 : 0
              );
          });

          upsertTx();
          touchedConvIds.add(convId);
        }
      }

      // Stitch multi-day segments if a conversation only has segment sources (no full non-segment copy)
      for (const [convId, acc] of segmentAccum) {
        if (acc.parts.length <= 1) continue;
        const hasFullCopy = this.db
          .prepare(
            "SELECT 1 FROM conversation_sources WHERE conversation_id = ? AND is_segment = 0 LIMIT 1"
          )
          .get(convId);
        if (hasFullCopy) continue;

        acc.parts.sort((a, b) => a.createdAt - b.createdAt);
        const mergedText = acc.parts.map((p) => p.text).join("\n\n");
        const mergedTurns = acc.parts.reduce((sum, p) => sum + p.turns, 0);
        const mergedHash = crypto
          .createHash("sha256")
          .update(mergedText)
          .digest("hex")
          .slice(0, 32);

        this.db
          .prepare(
            `UPDATE conversations
             SET turn_count = ?, char_count = ?, content_hash = ?, searchable_text = ?
             WHERE id = ?`
          )
          .run(mergedTurns, mergedText.length, mergedHash, mergedText.slice(0, 180_000), convId);
      }

      // Clean up sources whose files no longer exist on disk
      for (const prev of existingRows) {
        if (!seenFiles.has(prev.file_path)) {
          this.db
            .prepare("DELETE FROM conversation_sources WHERE source_key = ?")
            .run(prev.source_key);
          const remaining = this.db
            .prepare("SELECT COUNT(*) AS cnt FROM conversation_sources WHERE conversation_id = ?")
            .get(prev.conversation_id) as { cnt: number };
          if (remaining.cnt === 0) {
            this.db.prepare("DELETE FROM conversations WHERE id = ?").run(prev.conversation_id);
            this.db
              .prepare("DELETE FROM conversation_fts WHERE conversation_id = ?")
              .run(prev.conversation_id);
          }
        }
      }

      for (const cid of touchedConvIds) {
        syncConversationFts(this.db, cid);
      }

      const now = Date.now();
      this.db
        .prepare(
          `UPDATE data_sources
           SET last_scan_at = ?, last_file_count = ?, last_error = NULL
           WHERE id = ?`
        )
        .run(now, files.length, ds.id);

      return {
        dataSourceId: ds.id,
        filesScanned,
        filesUnchanged,
        conversationsUpserted,
        duplicatesLinked,
        errors,
        durationMs: Date.now() - start,
      };
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      this.db
        .prepare("UPDATE data_sources SET last_error = ? WHERE id = ?")
        .run(msg, ds.id);
      throw err;
    }
  }

  scanAllEnabled(forceRescan = false): ScanReport[] {
    const sources = this.db
      .prepare("SELECT id FROM data_sources WHERE enabled = 1 ORDER BY id ASC")
      .all() as Array<{ id: number }>;
    return sources.map((s) => this.scanDataSource(s.id, forceRescan));
  }

  private resolveMergedTargetId(rawConvId: string): string {
    let current = rawConvId;
    const visited = new Set<string>([current]);
    for (let depth = 0; depth < 8; depth += 1) {
      const row = this.db
        .prepare("SELECT merged_into_id FROM conversations WHERE id = ?")
        .get(current) as { merged_into_id: string | null } | undefined;
      if (!row?.merged_into_id || visited.has(row.merged_into_id)) {
        break;
      }
      visited.add(row.merged_into_id);
      current = row.merged_into_id;
    }
    return current;
  }

  private isBetterCanonical(
    candidate: NormalizedConversation,
    current: { last_updated_at: number; char_count: number; turn_count: number }
  ): boolean {
    const FIVE_MIN_MS = 5 * 60 * 1000;
    if (candidate.lastUpdatedAt > current.last_updated_at + FIVE_MIN_MS) {
      return true;
    }
    if (current.last_updated_at > candidate.lastUpdatedAt + FIVE_MIN_MS) {
      return false;
    }
    if (candidate.charCount > current.char_count * 1.05) {
      return true;
    }
    if (
      candidate.charCount >= current.char_count &&
      candidate.turns.length > current.turn_count
    ) {
      return true;
    }
    return false;
  }
}
