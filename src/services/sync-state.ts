import { promises as fs } from "node:fs";
import path from "node:path";
import { SyncState } from "../models";
import { getUserHome } from "../utils/local-path";

const LEGACY_STATE_PATH = path.join(getUserHome(), ".cursor", "cursor-chronicle", "sync-state.json");

export class SyncStateService {
  private cached: SyncState | null = null;
  private cachedPath: string | null = null;

  constructor(private readonly getSyncDir: () => string) {}

  private statePath(): string {
    return path.join(this.getSyncDir(), ".chronicle", "sync-state.json");
  }

  async load(): Promise<SyncState> {
    const target = this.statePath();
    if (this.cached && this.cachedPath === target) {
      return this.cached;
    }

    let raw = await fs.readFile(target, "utf8").catch(() => null);

    // One-time transparent migration from legacy ~/.cursor/cursor-chronicle/sync-state.json
    if (raw === null) {
      const legacy = await fs.readFile(LEGACY_STATE_PATH, "utf8").catch(() => null);
      if (legacy !== null) {
        raw = legacy;
        await fs.mkdir(path.dirname(target), { recursive: true }).catch(() => {});
        await fs.writeFile(target, legacy, "utf8").catch(() => {});
      }
    }

    if (raw !== null) {
      try {
        const parsed = JSON.parse(raw) as SyncState;
        this.cached = {
          lastSyncTime: parsed.lastSyncTime,
          files: parsed.files ?? {},
          conversations: parsed.conversations ?? {},
        };
        this.cachedPath = target;
        return this.cached;
      } catch {
        /* corrupt state, reset */
      }
    }

    this.cached = { files: {}, conversations: {} };
    this.cachedPath = target;
    return this.cached;
  }

  async save(state: SyncState): Promise<void> {
    const target = this.statePath();
    await fs.mkdir(path.dirname(target), { recursive: true });
    await fs.writeFile(target, JSON.stringify(state, null, 2), "utf8");
    this.cached = state;
    this.cachedPath = target;
  }

  invalidateCache(): void {
    this.cached = null;
    this.cachedPath = null;
  }

  isConversationSynced(sessionId: string): boolean {
    return Boolean(this.cached?.conversations?.[sessionId]);
  }

  isSkillSynced(skillKey: string): boolean {
    return Boolean(this.cached?.files?.[`skills/${skillKey}/SKILL.md`]);
  }
}
