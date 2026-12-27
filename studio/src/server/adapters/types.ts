import type { ConversationTurn, SourceKind, SourceTool } from "../../shared/types.js";

export interface ScannedFileDescriptor {
  filePath: string;
  mtimeMs: number;
  size: number;
}

export interface NormalizedConversation {
  externalId: string;
  sourceTool: SourceTool;
  rawProjectName: string;
  workspacePath: string | null;
  gitRemote: string | null;
  hostname: string;
  machineId: string | null;
  originKind: string;
  title: string;
  createdAt: number;
  lastUpdatedAt: number;
  turns: ConversationTurn[];
  toolUseCount: number;
  charCount: number;
  contentHash: string;
  searchableText: string;
  rawMarkdown: string;
  /** True when a single conversation is split across multiple daily archive files (needs chronological stitching). */
  isSegment?: boolean;
}

export interface SourceAdapter {
  readonly kind: SourceKind;
  readonly tool: SourceTool;
  listFiles(rootPath: string): ScannedFileDescriptor[];
  parseFile(filePath: string, rootPath: string): NormalizedConversation[];
}
