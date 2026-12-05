// Preloaded by `npm run hmh`: a CLI run from the SOURCE works in an HMH_HOME
// of its own (`.hmh-dev/` in the repository, ignored by git).
//
// Why (2026-12-05): the repository is for developing the code; the installed
// program has the real ~/.hmharness. A source run that defaulted to the real
// home wrote its task text into the real insight archive - the archive the
// evidence exporters copy into this repository and onto the public site. Keys
// pasted into a task reached the public repository exactly that way.
//
// A run that names its home is respected: HMH_HOME set, or HMH_REAL_HOME=1 to
// use the real one. This only supplies a home when there is none. `npm test`
// has its own isolation (scripts/test-home.mjs).
import { mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

if (!process.env.HMH_HOME && !process.env.HMH_REAL_HOME) {
  const home = join(dirname(fileURLToPath(import.meta.url)), '..', '.hmh-dev');
  mkdirSync(home, { recursive: true });
  process.env.HMH_HOME = home;
  // said once, to a person at a terminal; a pipe gets clean output
  if (process.stderr.isTTY) {
    process.stderr.write(`[dev] HMH_HOME is not set: using the isolated dev home ${home} (set HMH_HOME, or HMH_REAL_HOME=1 for the real one)\n`);
  }
}
