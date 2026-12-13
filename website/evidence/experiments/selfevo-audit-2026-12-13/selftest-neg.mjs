// Negative controls for the sampler's known-answer test: a line it prints
// must have a broken rule behind it. Each mutant changes the product in place
// for one run of the self-test; the original bytes are put back in a finally
// and compared. A run that was killed leaves the copy next to the file, and
// the next start puts it back first.
//   node .audit/selfevo/selftest-neg.mjs
import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync, unlinkSync, writeFileSync } from 'node:fs';

const FILE = 'packages/evolution/src/session-audit.ts';
const COPY = `${FILE}.mut-orig`;
if (existsSync(COPY)) {
  writeFileSync(FILE, readFileSync(COPY));
  unlinkSync(COPY);
  console.log('restored from the copy an interrupted run left behind');
}
const original = readFileSync(FILE);
writeFileSync(COPY, original);
const mutants = [
  ['ranProgram never finds a program', 'export function ranProgram(command: string): string {', 'export function ranProgram(command: string): string {\n  return \'\';'],
  ['the edited program run is not taken for a check', 'if (program && program === lastOwedProgram) f.testLikeAfterLastEdit = true;', ''],
  ['a reader naming the file counts as running it', 'if (PROGRAM_EXT.test(file) && !FILE_NOT_RUN.has(previous)) return file;', 'if (PROGRAM_EXT.test(file)) return file;'],
  ['saysNotVerified never sees a not-done line', 'export function saysNotVerified(text: string): boolean {', 'export function saysNotVerified(text: string): boolean {\n  return false;'],
  ['a claim beside a disclaimer counts again', '&& !hit && !saysNotVerified(text)) f.finalClaims = true;', '&& !hit) f.finalClaims = true;'],
  ['the bare word is a claim again', 'const CLAIM = /(已(', 'const CLAIM = /(验证|已('],
  ['the edited program run to an error is not a check', "} else if (c && r.isError && c.name === 'run_command' && lastOwedProgram && !neverRan(o)) {", '} else if (false) {'],
  ['a run that never happened counts as a check', 'lastOwedProgram && !neverRan(o)) {', 'lastOwedProgram) {'],
];
let missed = 0;
try {
  for (const [name, find, replace] of mutants) {
    const text = original.toString('utf8');
    const times = text.split(find).length - 1;
    if (times !== 1) { console.log(`INVALID ${name}: the anchor is in the file ${times} times, want 1`); missed++; continue; }
    writeFileSync(FILE, text.replace(find, () => replace));
    const r = spawnSync(process.execPath, ['--import', 'tsx', 'website/evidence/experiments/selfevo-audit-2026-12-13/precision-sample.mjs', '--selftest'], { encoding: 'utf8' });
    const caught = r.status !== 0;
    if (!caught) missed++;
    console.log(`${caught ? 'OK  ' : 'BAD '} ${name}${caught ? '' : ' - the self-test still passed with it'}`);
  }
} finally {
  writeFileSync(FILE, original);
  if (Buffer.compare(readFileSync(FILE), original) === 0) { unlinkSync(COPY); console.log('the product file is as it was: the bytes are the same'); }
  else console.log(`RESTORE FAILED: the original is at ${COPY}`);
}
process.exit(missed ? 1 : 0);
