import { readFileSync } from 'node:fs';

export interface LockClaim { pid: number; port: number }

/** The claim in a lock file's text, or `undefined` when the text is not one:
 *  empty, or cut short. A claim is rewritten in place (truncated, then
 *  written), so for an instant the file is exactly that - and an empty lock
 *  read as "no claim" lets a second host start on the same home (CI run
 *  49049776069 caught the instant). */
export function parseLockClaim(text: string): LockClaim | undefined {
  try {
    const claim = JSON.parse(text) as unknown;
    return claim !== null && typeof claim === 'object' && !Array.isArray(claim) ? (claim as LockClaim) : undefined;
  } catch {
    return undefined;
  }
}

/** The claim stored at `path`, or null when there is none. A file that exists
 *  but is not a claim yet is read again for a short while before it is called
 *  nothing. (Replacing the file whole - write a temporary name, rename it over
 *  - was tried first: on Windows the rename is refused while any reader holds
 *  the file open, which is the very instant that matters.) */
export async function readLockFile(path: string, attempts = 5, gapMs = 20): Promise<LockClaim | null> {
  for (let attempt = 1; ; attempt++) {
    let text: string;
    try { text = readFileSync(path, 'utf8'); } catch { return null; } // no file (or unreadable): no claim, as before
    const claim = parseLockClaim(text);
    if (claim !== undefined) return claim;
    if (attempt >= attempts) return null; // still not a claim after the wait: called nothing, as before, a little later
    await new Promise((resolve) => setTimeout(resolve, gapMs));
  }
}
