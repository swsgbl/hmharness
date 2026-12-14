/**
 * @hmharness/evaluation - is a workspace clear of what is installed above it?
 *
 * A task's workspace is a copy, put wherever the caller keeps its scratch
 * directory. Node resolves a bare package name from the file that asks for it
 * upward, so under a directory that holds a node_modules the tests of a
 * workspace can load what was installed there. The judge needs no such help (it
 * loads tsx by absolute path); a test that starts a child process by a bare
 * name does, and what passes there fails anywhere else. One task of the first
 * set did (stale-dedup): its controls passed under the repository and read
 * 127/131 outside it, found by the dry run before stage 0.
 *
 * Two cases are told apart. Inside a git checkout that holds a node_modules,
 * nothing is run: those are the repository's own installed packages, and the
 * reading would not travel. Under a node_modules with no git checkout around -
 * a profile directory something was installed into, which is where the
 * temporary directory of more than one machine lives - the run goes on, and
 * the place is said and kept with the reading.
 */
import { existsSync, statSync } from 'node:fs';
import { dirname, join, resolve, sep } from 'node:path';

/** What the walk up the ancestors asks of a path; the file system by default. */
export type Probe = (path: string) => boolean;

const isDirectory: Probe = (path) => {
  try { return statSync(path).isDirectory(); } catch { return false; }
};
const isThere: Probe = (path) => existsSync(path);

/** The nearest directory at or above `dir` under which `name` is there (a
 *  directory for `node_modules`; a file or a directory for `.git`); null when
 *  there is none. `dir` itself counts, and it need not exist yet. */
function nearestAbove(dir: string, name: string, probe: Probe): string | null {
  for (let p = resolve(dir); ; p = dirname(p)) {
    if (probe(join(p, name))) return p;
    if (dirname(p) === p) return null;
  }
}

/** The nearest directory at or above `dir` that holds a `node_modules`. */
export const nodeModulesAbove = (dir: string, probe: Probe = isDirectory): string | null => nearestAbove(dir, 'node_modules', probe);

/** The nearest directory at or above `dir` that is a git repository's root - a
 *  `.git` file or directory in it: a checkout, or a work tree of one. */
export const gitRootAbove = (dir: string, probe: Probe = isThere): string | null => nearestAbove(dir, '.git', probe);

/** Is `dir` inside `root`, or `root` itself. Both come from one walk, so they are spelled alike. */
const within = (dir: string, root: string): boolean => {
  const base = root.endsWith(sep) ? root : root + sep;
  return dir === root || dir.startsWith(base);
};

export type Isolation =
  /** nothing installed above it */
  | { clear: true }
  /** inside a git checkout that holds a node_modules: nothing is run there */
  | { clear: false; refused: string }
  /** a node_modules above it and no git checkout around: the run goes on, and the reading keeps the place */
  | { clear: false; caveat: string; above: string };

/** What sits above `scratchRoot`, and what to do about it. */
export function isolationOf(scratchRoot: string, probe: Probe = isDirectory, git: Probe = isThere): Isolation {
  const place = resolve(scratchRoot);
  const above = nodeModulesAbove(place, probe);
  if (above === null) return { clear: true };
  const checkout = gitRootAbove(place, git);
  if (checkout !== null && within(above, checkout)) {
    return { clear: false, refused: `${place} is inside the checkout ${checkout}, and a node_modules sits above it (${above}): the tests of a workspace there can load what that checkout installed, and a task that passes there may fail anywhere else. Give the out directory a place outside every checkout.` };
  }
  return { clear: false, above, caveat: `${place} is under ${above}, which holds a node_modules: a test of a workspace there can load what was installed in it, so what passes here may fail elsewhere. An out directory with no node_modules above it reads it where it counts.` };
}
