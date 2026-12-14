/**
 * @hmharness/evaluation - agentic task set
 *
 * Is a task set what it says it is? The protocol (docs/research/
 * prereg-eval-protocol-2026-12-14.md, section 3) asks for tasks that each come
 * from a real repository's real fix. Two readings need no model:
 *
 * - the shape: enough tasks, every one whole (a starting workspace, visible
 *   tests that are in it, held-out truth on disk, the reference and the
 *   alternate), an id that names its directory, no id twice;
 * - the provenance: every file under ws/ is byte for byte the file the fix
 *   commit's parent holds on the same path, and every file under reference/
 *   the file the fix commit holds. The truth, the alternate and the task text
 *   are the task's own - those are what a review reads.
 *
 * A file that came from somewhere else says so in task.json: `provenance`
 * maps a path under ws/ - or a folder, ending in "/" - to "<rev>:<path>" in
 * the repository ("<rev>:<folder>/" for a folder).
 *
 * 2026-12-14, why this exists: a workspace file edited by accident (by a
 * tool, by an agent at work in the repository) is still a valid task by every
 * control - it is simply a different task from the one that was frozen.
 */
import { readdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { listAgenticTasks } from './agentic-task.ts';

/** The bytes of one object in the repository's history ("<rev>:<path>"), or null
 *  when the revision or the path is not there. Injected, so the reading is
 *  tested on a repository made for the test. */
export type GitBlob = (spec: string) => Buffer | null;

/** The commit a task's `source` names ("... fixed by commit 8677927 ..."), or null. */
export function fixCommitOf(source: string | undefined): string | null {
  const m = /fixed by commit ([0-9a-f]{7,40})/.exec(source ?? '');
  return m ? m[1]! : null;
}

/** Every file under `dir`, by its path relative to it, forward slashes, sorted.
 *  Nothing for a directory that is not there. */
async function filesUnder(dir: string): Promise<string[]> {
  const out: string[] = [];
  const walk = async (rel: string): Promise<void> => {
    let entries;
    try {
      entries = await readdir(rel ? join(dir, rel) : dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const e of entries) {
      const r = rel ? `${rel}/${e.name}` : e.name;
      if (e.isDirectory()) await walk(r);
      else out.push(r);
    }
  };
  await walk('');
  return out.sort();
}

/** Where a workspace file came from, as "<rev>:<path>": what task.json's
 *  `provenance` says for its path, else for the longest folder it names, else
 *  the fix commit's parent on the same path. */
function originOf(path: string, fix: string, provenance: Record<string, string> | undefined): string {
  if (provenance?.[path]) return provenance[path]!;
  const folders = Object.keys(provenance ?? {})
    .filter((k) => k.endsWith('/') && path.startsWith(k))
    .sort((a, b) => b.length - a.length);
  if (folders.length) return provenance![folders[0]!]! + path.slice(folders[0]!.length);
  return `${fix}^:${path}`;
}

/** Every problem of a task set's shape, a line each; empty when there is none.
 *  `minTasks` is the fewest tasks a set may hold (the protocol asks for 15). */
export async function checkSetShape(setDir: string, minTasks = 15): Promise<string[]> {
  const entries = await listAgenticTasks(setDir);
  const problems: string[] = [];
  if (entries.length < minTasks) problems.push(`the set holds ${entries.length} task(s); at least ${minTasks} are asked for`);
  const ids = new Set<string>();
  for (const e of entries) {
    if (e.problem) {
      problems.push(e.problem);
      continue;
    }
    const { dir, meta, text } = e.task!;
    const name = dir.split(/[\\/]/).pop()!;
    if (meta.id !== name) problems.push(`${dir}: its id "${meta.id}" is not its directory name "${name}"`);
    if (ids.has(meta.id)) problems.push(`${dir}: the id "${meta.id}" is already used by another task`);
    ids.add(meta.id);
    if (!fixCommitOf(meta.source)) problems.push(`${dir}: its source does not name the fix commit ("... fixed by commit <sha> ...")`);
    if (!text.trim()) problems.push(`${dir}: task.md says nothing`);
    if ((await filesUnder(join(dir, 'ws'))).length === 0) problems.push(`${dir}: ws/ holds no file`);
    if ((await filesUnder(join(dir, 'reference'))).length === 0) problems.push(`${dir}: reference/ holds no file: the reference solution is missing`);
    if ((await filesUnder(join(dir, 'reference-alt'))).length === 0) problems.push(`${dir}: reference-alt/ holds no file: the alternate solution is missing (the protocol's fourth control)`);
  }
  return problems;
}

/** Every file of a task set that is not what its history says it is, a line
 *  each; empty when every one is. A task that does not load is named and
 *  skipped; a task whose source names no commit is left to the shape reading. */
export async function checkProvenance(setDir: string, blob: GitBlob): Promise<string[]> {
  const entries = await listAgenticTasks(setDir);
  const problems: string[] = [];
  for (const { dir, task, problem } of entries) {
    if (!task) {
      problems.push(problem!);
      continue;
    }
    const fix = fixCommitOf(task.meta.source);
    if (!fix) continue;
    for (const side of ['ws', 'reference'] as const) {
      for (const rel of await filesUnder(join(dir, side))) {
        const origin = side === 'ws' ? originOf(rel, fix, task.meta.provenance) : `${fix}:${rel}`;
        const want = blob(origin);
        const got = await readFile(join(dir, side, rel)).catch(() => null);
        if (want === null || got === null) problems.push(`${dir}: ${side}/${rel} has no counterpart at ${origin} in the repository's history`);
        else if (!want.equals(got)) problems.push(`${dir}: ${side}/${rel} is not the file at ${origin}`);
      }
    }
  }
  return problems;
}
