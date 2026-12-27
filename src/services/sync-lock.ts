import { promises as fs } from "node:fs";
import path from "node:path";
import os from "node:os";

interface LockPayload {
  pid: number;
  hostname: string;
  startedAt: number;
  updatedAt: number;
}

const STALE_MS = 5 * 60 * 1000;
const HEARTBEAT_MS = 60 * 1000;

function isProcessAlive(pid: number): boolean {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (err: unknown) {
    const code = (err as { code?: string }).code;
    // EPERM means process exists but belongs to another user
    return code === "EPERM";
  }
}

export interface SyncLockHandle {
  lockPath: string;
  release: () => Promise<void>;
}

/**
 * Acquires a per-repository atomic sync lock inside `<syncDir>/.chronicle/sync.lock`
 * with PID liveness probing (instant recovery after a crash on the same host)
 * and background heartbeat renewal (prevents expiry during large multi-GB syncs).
 */
export async function acquireSyncLock(syncDir: string): Promise<SyncLockHandle | null> {
  const lockDir = path.join(syncDir, ".chronicle");
  const lockPath = path.join(lockDir, "sync.lock");
  const myHost = os.hostname() || "unknown";

  const makePayload = (): string => {
    const now = Date.now();
    const payload: LockPayload = {
      pid: process.pid,
      hostname: myHost,
      startedAt: now,
      updatedAt: now,
    };
    return JSON.stringify(payload);
  };

  const tryCreate = async (): Promise<boolean> => {
    try {
      await fs.writeFile(lockPath, makePayload(), { flag: "wx" });
      return true;
    } catch {
      return false;
    }
  };

  try {
    await fs.mkdir(lockDir, { recursive: true });
    let acquired = await tryCreate();

    if (!acquired) {
      let isStale = false;
      try {
        const raw = await fs.readFile(lockPath, "utf8");
        const parsed = JSON.parse(raw) as Partial<LockPayload>;
        const ts = parsed.updatedAt ?? parsed.startedAt ?? 0;
        if (Date.now() - ts >= STALE_MS) {
          isStale = true;
        } else if (parsed.hostname === myHost && typeof parsed.pid === "number" && !isProcessAlive(parsed.pid)) {
          isStale = true;
        }
      } catch {
        // Legacy numeric timestamp or corrupt lock file
        try {
          const stat = await fs.stat(lockPath);
          if (Date.now() - stat.mtimeMs >= STALE_MS) {
            isStale = true;
          }
        } catch {
          isStale = true;
        }
      }

      if (isStale) {
        await fs.unlink(lockPath).catch(() => {});
        acquired = await tryCreate();
      }
    }

    if (!acquired) return null;

    let released = false;
    const timer = setInterval(() => {
      if (released) return;
      void fs.writeFile(lockPath, makePayload(), "utf8").catch(() => {});
    }, HEARTBEAT_MS);
    timer.unref?.();

    return {
      lockPath,
      release: async () => {
        if (released) return;
        released = true;
        clearInterval(timer);
        await fs.unlink(lockPath).catch(() => {});
      },
    };
  } catch {
    return null;
  }
}
