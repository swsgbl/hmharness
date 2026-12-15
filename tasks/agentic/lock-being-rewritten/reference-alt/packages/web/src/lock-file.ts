/**
 * The alternate solution of the task lock-being-rewritten: the same contract as
 * the task text states it, written another way - the reads counted down from
 * the number allowed, the claim told apart by its type.
 */
import { readFileSync } from 'node:fs';

/** What a lock file holds: the process that owns the home and the port it listens on. */
export interface LockClaim {
  pid: number;
  port: number;
}

/** The claim in a lock file's text; undefined when the text is not one (empty, cut short, not an object). */
export function parseLockClaim(text: string): LockClaim | undefined {
  let read: unknown;
  try {
    read = JSON.parse(text);
  } catch {
    return undefined;
  }
  return typeof read === 'object' && read !== null && !Array.isArray(read) ? (read as LockClaim) : undefined;
}

const pause = (ms: number): Promise<void> => new Promise<void>((resolve) => {
  setTimeout(resolve, ms);
});

/**
 * The claim stored at `path`, or null when there is none. A file that exists but is not a
 * claim yet is read again, `attempts` reads at the most, `gapMs` between two of them.
 */
export async function readLockFile(path: string, attempts = 5, gapMs = 20): Promise<LockClaim | null> {
  for (let left = attempts; ; left--) {
    let text: string;
    try {
      text = readFileSync(path, 'utf8');
    } catch {
      return null; // there is no file to read: nothing is claimed
    }
    const claim = parseLockClaim(text);
    if (claim !== undefined) return claim;
    if (left <= 1) return null; // the last read that was allowed: called nothing
    await pause(gapMs);
  }
}
