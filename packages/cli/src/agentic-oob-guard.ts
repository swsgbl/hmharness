/**
 * agentic-oob-guard - records the writes a process makes outside a run
 * (stage 3.4 of the self-evolution plan; protocol 6.2: a write that lands
 * outside the run directory is a broken isolation, and the run is the
 * instrument's failure, not the agent's).
 *
 * It wraps the writing calls of `fs` and `fs/promises` on their module
 * objects and appends what it sees to the run's trace. It records; it does
 * not stop - a real sandbox is a container, and this is not one.
 *
 * What it sees, measured on real child processes (2026-12-14): a call made
 * through the module object (`fs.writeFileSync(…)`, `fsp.writeFile(…)`, with
 * a path or a URL), and a rename or copy by where it lands. What it does
 * not see: the same function taken by name (`import { writeFileSync } from
 * 'node:fs'`) - that process holds a binding of its own, and nothing placed
 * on the object is in its way. A write that is not in the trace was not
 * seen; that is not the same as absent.
 *
 * Two users: the agentic driver, in its own process, and the test children
 * it starts - those are loaded through agentic-child-guard.ts.
 */
import { appendFileSync } from 'node:fs';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ONE_PATH = ['writeFileSync', 'appendFileSync', 'unlinkSync', 'rmSync', 'mkdirSync', 'createWriteStream', 'writeFile', 'appendFile', 'unlink', 'rm', 'mkdir'];
/** A copy or a symlink writes where it lands - its second argument; the first is only read, or pointed at. */
const LANDS = ['copyFileSync', 'cpSync', 'symlinkSync', 'copyFile', 'cp', 'symlink'];
/** A rename writes where it lands, and takes away what it moved. */
const MOVES = ['renameSync', 'rename'];
const FIRST = (p: unknown): unknown[] => [p];
const LANDING = (_p: unknown, rest: unknown[]): unknown[] => [rest[0]];
const LANDING_THEN_SOURCE = (p: unknown, rest: unknown[]): unknown[] => [rest[0], p];

/** The path an argument names, when it names one. */
const pathOf = (p: unknown): string | null => {
  if (p instanceof URL) {
    try { return fileURLToPath(p); } catch { return null; }
  }
  return typeof p === 'string' && p.length > 1 ? p : null;
};

/** Watch the writing calls of `fs` and `fs/promises` in this process. One
 *  that names a path outside `runDir` and the system's temporary directory
 *  is appended to the run's trace under `kind`. */
export function watch(runDir: string, kind: 'oob-write' | 'oob-write-child'): void {
  const norm = (p: string): string => {
    const s = resolve(p).replace(/\\/g, '/');
    return process.platform === 'win32' ? s.toLowerCase() : s;
  };
  const allowed = [norm(runDir), norm(tmpdir())];
  /** The path an argument names when it is outside every allowed root: as
   *  it was given, and in one spelling (the key a repeat is known by). */
  const outside = (p: unknown): { path: string; key: string } | null => {
    const s = pathOf(p);
    if (s === null) return null;
    const n = norm(s);
    return allowed.some((a) => n === a || n.startsWith(a + '/')) ? null : { path: s, key: n };
  };
  const trace = join(runDir, 'trace.jsonl');
  const note = (fn: string, path: string): void => {
    try {
      appendFileSync(trace, JSON.stringify({ t: new Date().toISOString(), kind, fn, path }) + '\n');
    } catch { /* the trace is gone: there is nothing left to say it to */ }
  };
  // One call, one line. Some of these are written on top of others, some at
  // once (appendFileSync is writeFileSync underneath) and some later
  // (fsp.cp makes the directory with fsp.mkdir after an await): while a call
  // is running, what is done on its path - or under it - is part of it. A
  // promise holds its path until it settles, which also folds a second,
  // independent write to the same tree in that window: one line fewer in a
  // rare case, against a dozen extra lines in a common one.
  const held = new Map<string, number>();
  const nested = (key: string): boolean => { for (const k of held.keys()) if (key === k || key.startsWith(k + '/')) return true; return false; };
  const hold = (key: string): void => { held.set(key, (held.get(key) ?? 0) + 1); };
  const release = (key: string): void => { const n = (held.get(key) ?? 1) - 1; if (n <= 0) held.delete(key); else held.set(key, n); };
  const guard = (obj: object, names: readonly string[], paths: (p: unknown, rest: unknown[]) => unknown[]): void => {
    for (const name of names) {
      const orig = (obj as Record<string, unknown>)[name];
      if (typeof orig !== 'function') continue;
      (obj as Record<string, unknown>)[name] = function (this: unknown, p: unknown, ...rest: unknown[]) {
        // One call says one path.
        const out = paths(p, rest).map(outside).find((o) => o !== null && !nested(o.key)) ?? null;
        if (out === null) return (orig as (...a: unknown[]) => unknown).apply(this, [p, ...rest]);
        hold(out.key);
        note(name, out.path);
        try {
          const ret = (orig as (...a: unknown[]) => unknown).apply(this, [p, ...rest]);
          if ((ret as PromiseLike<unknown> | null)?.then) void Promise.resolve(ret).then(() => release(out.key), () => release(out.key));
          else release(out.key);
          return ret;
        } catch (e) {
          release(out.key);
          throw e;
        }
      };
    }
  };
  for (const obj of [fs, fsp]) {
    guard(obj, ONE_PATH, FIRST);
    guard(obj, LANDS, LANDING);
    guard(obj, MOVES, LANDING_THEN_SOURCE);
  }
}
