/**
 * `hmh bench --agentic=<dir> --stage0 | --stage1`: the two stages of the
 * pre-registered evaluation as a command (stage 3.4c of the self-evolution
 * plan, second half). The real `main.ts` in a child process, a temporary
 * home, and a scripted model that lives in this process - no real key, no
 * real provider.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { isolationOf } from '@hmharness/evaluation';
import { validTask } from './agentic-fixture.ts';
import { scriptedWorker } from './scripted-worker.ts';

const MAIN = fileURLToPath(new URL('../main.ts', import.meta.url));
const KEY = 'SENTINEL-NOT-A-REAL-KEY-7f3a9c';
/** The output with its colours off. */
const plain = (s: string): string => s.replace(/\x1b\[[0-9;]*m/g, '');
const last = (s: string, n: number): string[] => plain(s).trimEnd().split('\n').slice(-n);

function cli(args: string[], home: string): Promise<{ code: number | null; out: string; err: string }> {
  return new Promise((resolve) => {
    const child = spawn(process.execPath, ['--import', 'tsx', MAIN, ...args], { env: { ...process.env, HMH_HOME: home }, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
    const timer = setTimeout(() => child.kill(), 120_000);
    let out = '', err = '';
    child.stdout!.setEncoding('utf8');
    child.stderr!.setEncoding('utf8');
    child.stdout!.on('data', (d: string) => { out += d; });
    child.stderr!.on('data', (d: string) => { err += d; });
    child.on('exit', (code) => { clearTimeout(timer); resolve({ code, out, err }); });
  });
}

async function withHome(fn: (root: string, home: string) => Promise<void>): Promise<void> {
  const root = mkdtempSync(join(tmpdir(), 'hmh-agentic-stage-cli-'));
  try { await fn(root, join(root, 'home')); } finally { rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 }); }
}

test('hmh bench --agentic with a stage flag: what is refused before a run is started', () => withHome(async (root, home) => {
  const set = join(root, 'set');
  validTask(set, 'real');
  const config = join(root, 'provider.json');
  writeFileSync(config, JSON.stringify({ provider: { baseUrl: 'http://127.0.0.1:1/v1', apiKey: KEY, model: 'm' } }));
  const written = readFileSync(config, 'utf8');
  const stage = (extra: string[]) => cli(['bench', `--agentic=${set}`, ...extra], home);
  const noConfig = await stage(['--stage0']);
  assert.deepEqual([noConfig.code, noConfig.err.trim()], [2, 'hmh: a stage run needs --config=<file> - the one config file the provider is read from'], 'the key is never looked for in the home: the file is named or nothing runs');
  const badSeed = await stage(['--stage0', `--config=${config}`, '--seed=abc', `--out=${join(root, 'a')}`]);
  assert.deepEqual([badSeed.code, badSeed.err.trim()], [2, 'hmh: the seed must be a whole number']);
  const badBudget = await stage(['--stage0', `--config=${config}`, '--seed=11', '--max-tokens=1.5', `--out=${join(root, 'a')}`]);
  assert.deepEqual([badBudget.code, badBudget.err.trim()], [2, 'hmh: the token budget must be a whole number of tokens']);
  const badWait = await stage(['--stage0', `--config=${config}`, '--seed=11', '--provider-wait=abc', `--out=${join(root, 'a')}`]);
  assert.deepEqual([badWait.code, badWait.err.trim()], [2, 'hmh: the wait for the provider must be a whole number of seconds']);
  const noStage0 = await stage(['--stage1', `--config=${config}`, '--seed=11', `--out=${join(root, 'b')}`]);
  assert.deepEqual([noStage0.code, noStage0.err.trim()], [2, 'hmh: stage 0 has not been read on that directory: run --stage0 first']);
  const noModel = join(root, 'no-model.json');
  writeFileSync(noModel, JSON.stringify({ provider: { baseUrl: 'http://127.0.0.1:1/v1', apiKey: KEY } }));
  const noProvider = await stage(['--stage0', `--config=${noModel}`, '--seed=11', `--out=${join(root, 'c')}`]);
  assert.deepEqual([noProvider.code, noProvider.err.trim()], [2, `hmh: ${noModel} names no provider with an address and a model`]);
  const noFile = await stage(['--stage0', `--config=${join(root, 'nowhere.json')}`, '--seed=11', `--out=${join(root, 'c')}`]);
  assert.deepEqual([noFile.code, noFile.err.trim()], [2, `hmh: ${join(root, 'nowhere.json')} is not there`]);
  // and the skills an arm is given are checked before anything runs too
  const noSkills = await stage(['--stage0', `--config=${config}`, '--seed=11', `--skills=${join(root, 'nowhere')}`, `--out=${join(root, 'c')}`]);
  assert.deepEqual([noSkills.code, noSkills.err.trim()], [2, `hmh: ${join(root, 'nowhere')} is not there`], 'the evolved arm\'s skills');
  const noBaseline = await stage(['--stage0', `--config=${config}`, '--seed=11', `--control-skills=${join(root, 'nowhere')}`, `--out=${join(root, 'c')}`]);
  assert.deepEqual([noBaseline.code, noBaseline.err.trim()], [2, `hmh: ${join(root, 'nowhere')} is not there`], 'the control arm\'s');
  // a set that is not valid is refused the same way, before any run
  const invalid = join(root, 'invalid');
  validTask(invalid, 'no-alt');
  rmSync(join(invalid, 'no-alt', 'reference-alt'), { recursive: true });
  const badSet = await cli(['bench', `--agentic=${invalid}`, '--stage0', `--config=${config}`, '--seed=11', `--out=${join(root, 'c')}`], home);
  assert.deepEqual([badSet.code, badSet.err.trim()], [2, 'hmh: the set is not valid, nothing is run:\n  no-alt: no alternate solution in the task (reference-alt/): the truth may be written to the one fix']);
  for (const name of ['a', 'b', 'c']) assert.equal(existsSync(join(root, name, 'runs.jsonl')), false, `${name}: no run was started`);
  assert.equal(existsSync(join(root, 'a')), false, 'a seed that is not a number writes nothing, not even the directory');
  // (the home's own skeleton has a bench/ directory as it is; what a stage run would add is under bench/agentic)
  assert.deepEqual([existsSync(join(home, 'bench', 'agentic')), readFileSync(config, 'utf8') === written], [false, true], 'the home got no output directory, and the file that was named is not touched');
}));

test('hmh bench --agentic --stage0: an endpoint that does not answer stops the command before any attempt - exit code 1, no record - and says how to go on', () => withHome(async (root, home) => {
  const set = join(root, 'set');
  validTask(set, 'real');
  // a port nothing listens on: one that was just given up
  const gone = createServer();
  await new Promise<void>((r) => gone.listen(0, '127.0.0.1', () => r()));
  const { port } = gone.address() as AddressInfo;
  await new Promise<void>((r) => gone.close(() => r()));
  const config = join(root, 'provider.json');
  writeFileSync(config, JSON.stringify({ provider: { baseUrl: `http://127.0.0.1:${port}/v1`, apiKey: KEY, model: 'm' } }));
  const out = join(root, 'out');
  const r = await cli(['bench', `--agentic=${set}`, '--stage0', `--config=${config}`, '--seed=11', `--out=${out}`, '--provider-wait=1'], home);
  assert.deepEqual([r.code, last(r.out, 2)], [1, ['  instrument faults on record: 0 - listed, not counted as failures', 'STOPPED: real control 0: the provider\'s endpoint has not answered for 1 s, no further attempt was taken - run the same command again to go on from the records']], plain(r.out));
  assert.deepEqual([existsSync(join(out, 'runs.jsonl')), existsSync(join(out, 'runs')), readFileSync(join(out, 'waits.jsonl'), 'utf8').trim().split('\n').length, readFileSync(join(out, 'plan.json'), 'utf8').includes('"seed": 11')], [false, false, 1, true], 'no run was started; the wait is on record beside the plan');
}));

test('hmh bench --agentic --stage0: stage 0 on one task, through the real command line and the real driver', () => withHome(async (root, home) => {
  const set = join(root, 'set');
  validTask(set, 'real');
  const model = await scriptedWorker([{ call: { name: 'list_dir', arguments: { path: '.' } } }, { text: 'nothing to do' }]);
  try {
    const config = join(root, 'provider.json');
    // things in the file that must not reach a run
    writeFileSync(config, JSON.stringify({ provider: { baseUrl: model.url, apiKey: KEY, model: 'scripted' }, autoEvolveEvery: 3, mcpServers: { never: { command: 'never-started' } } }));
    const out = join(root, 'out');
    const stage = (extra: string[]) => cli(['bench', `--agentic=${set}`, '--stage0', `--config=${config}`, ...extra], home);
    const r = await stage(['--seed=11', `--out=${out}`]);
    assert.equal(r.code, 0, `${plain(r.out)}${r.err}`);
    // on a machine whose temporary directory is under a node_modules with no checkout around it, the place is said
    // twice: once as it goes, once in the report. The lines are taken out here and checked on their own.
    const place = isolationOf(out);
    const ofThePlace = 'caveat' in place ? [place.caveat, `  WHERE THE WORKSPACES SAT: ${place.caveat}`] : [];
    const raw = plain(r.out).trimEnd().split('\n');
    assert.deepEqual(ofThePlace.map((l) => raw.includes(l)), ofThePlace.map(() => true), 'said when there is something installed above, not otherwise');
    const said = raw.filter((l) => !ofThePlace.includes(l));
    assert.deepEqual(said.slice(0, 5).map((l) => l.replace(/\d+ tokens$/, 'N tokens')), Array.from({ length: 5 }, (_, i) => `real control ${i} attempt 0: FAIL (truth 0/1, visible 1/1; final) N tokens`), 'a line for every run, as it ends');
    // the kernel counts what was sent and got, even from a model that reports no usage of its own
    const tokens = said.slice(0, 5).map((l) => Number(/ (\d+) tokens$/.exec(l)![1]));
    assert.ok(tokens.every((n) => Number.isSafeInteger(n) && n > 0), tokens.join(', '));
    const cost = [...tokens].sort((a, b) => a - b);
    assert.deepEqual(said.slice(5), [
      '',
      'stage 0: 0 tasks between the ceiling and the floor: under 10, add tasks',
      '  real: 0/5 (floor)',
      "  headroom 72.5% (the null arm's upper bound 0.275 over 5 runs)",
      `  spent so far: ${tokens.reduce((a, b) => a + b, 0)} tokens in stage 0, 0 in stage 1`,
      `  the null arm: 5 runs judged, median ${cost[2]} tokens a run`,
      '  instrument faults on record: 0 - listed, not counted as failures',
      'done: 5 runs started by this call',
    ], 'what was spent and what a run cost, read off the lines above; no price for a stage 1 that is not going to run');
    const kept = readdirSync(join(out, 'runs'));
    assert.deepEqual([kept, readFileSync(join(out, 'runs.jsonl'), 'utf8').trim().split('\n').length, JSON.parse(readFileSync(join(out, 'plan.json'), 'utf8')).seed, JSON.parse(readFileSync(join(out, 'stage0.json'), 'utf8')).verdict], [Array.from({ length: 5 }, (_, i) => `real--control--${i}--0`), 5, 11, 'too-few-tasks']);
    for (const name of kept) assert.equal(existsSync(join(out, 'runs', name, 'home', 'config.json')), false, `${name}: no copy of the key is left behind`);
    assert.equal(model.seen.filter((s) => s.tools > 0).length, 6, 'the listing and an answer in the first run, then one answer in each of the others');

    // the seed does not change, and it is said where it was published
    const moved = await stage(['--seed=12', `--out=${out}`]);
    assert.deepEqual([moved.code, moved.err.trim()], [2, `hmh: the seed was published as 11 in ${join(out, 'plan.json')}: it does not change`]);
    // a stopped evaluation is no reading: the exit code says so too
    const budget = join(root, 'budget');
    const stopped = await stage(['--seed=11', `--out=${budget}`, '--max-tokens=0']);
    assert.deepEqual([stopped.code, last(stopped.out, 2), existsSync(join(budget, 'stage0.json'))], [1, ['  instrument faults on record: 0 - listed, not counted as failures', 'STOPPED: stopped at the token budget: 0 tokens spent, no further run was started'], false]);
    // and stage 0 saying no, when both stages were asked for in one call
    const both = join(root, 'both');
    const no = await cli(['bench', `--agentic=${set}`, '--stage0', '--stage1', `--config=${config}`, '--seed=11', `--out=${both}`], home);
    assert.deepEqual([no.code, last(no.out, 2), existsSync(join(both, 'report.json'))], [1, ['  instrument faults on record: 0 - listed, not counted as failures', 'STOPPED: stage 0 said not to run: 0 tasks between the ceiling and the floor: under 10, add tasks'], false], 'stage 1 did not start');
    // without --out the evaluation is kept under the home
    const keptHome = await stage(['--seed=11']);
    assert.deepEqual([keptHome.code, readdirSync(join(home, 'bench', 'agentic')).length], [0, 1]);
  } finally { await model.close(); }
}));
