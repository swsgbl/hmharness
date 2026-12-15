#!/usr/bin/env node
/**
 * launch-dryrun.mjs - how the stage 0 of the protocol's second version is
 * launched, measured before any token was spent (2026-12-15).
 *
 * The orchestrator (packages/cli/src/agentic-run.ts) runs every task of the
 * set directory five times; it has no "only these tasks" switch. So how does
 * one run the nine new tasks alone and read the room over the twenty-four?
 * This puts a stand-in driver in the place of the agent - no model is called,
 * no token is spent, no provider is asked - and counts what the orchestrator
 * starts, in three shapes of launch:
 *
 *   carry   a new output directory holding the first round's runs.jsonl and
 *           nothing else
 *   fresh   an empty output directory
 *   budget  carry, with a token budget that the carried tokens count against
 *
 * Usage, from a checkout, with HMH_HOME pointed at a scratch directory:
 *   node --import tsx website/evidence/experiments/prereg-eval-2026-12-14/launch-dryrun.mjs \
 *     <task set dir> <the first round's output dir> <scratch root> <carry|fresh|budget>
 *
 * The scratch root is removed and made again, and must sit outside any
 * checkout. The first round's directory is only read. The controls of the
 * task set run for real before anything is counted (they need no model).
 */
import { cpSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const { runAgentic, reportText } = await import('../../../../packages/cli/src/agentic-run.ts');

const [SET, FROM, ROOT, MODE = 'carry'] = process.argv.slice(2);
if (!SET || !FROM || !ROOT) throw new Error('usage: launch-dryrun.mjs <task set dir> <the first round\'s output dir> <scratch root> [carry|fresh|budget]');
if (!['carry', 'fresh', 'budget'].includes(MODE)) throw new Error(`unknown mode ${MODE}`);
if (existsSync(ROOT)) rmSync(ROOT, { recursive: true, force: true });
mkdirSync(ROOT, { recursive: true });

/** what one stand-in run reports as spent: small, so the plain shapes read clearly; a round number in the budget shape */
const TOKENS = MODE === 'budget' ? 1_000_000 : 1_000;
const firstRound = (readFileSync(join(FROM, 'runs.jsonl'), 'utf8')).split('\n').filter((l) => l.trim()).map((l) => JSON.parse(l));
const carried = firstRound.reduce((n, r) => n + (typeof r.tokens === 'number' ? r.tokens : 0), 0);
const budget = MODE === 'budget' ? carried + 2_500_000 : undefined;

const config = join(ROOT, 'config.json');
// an address that is never asked (the stand-in driver is used), and a name: there is no key in this file
writeFileSync(config, JSON.stringify({ provider: { baseUrl: 'http://127.0.0.1:9/', model: 'DeepSeek-V4.1-Flash' } }, null, 2));

const calls = [];
const standIn = async (req) => {
  calls.push(req);
  return { kind: 'judged', passed: true, reason: 'stand-in driver: dry run, nothing was asked of a model', tokens: TOKENS, judge: null, confined: 0, durationMs: 1 };
};

const out = join(ROOT, `out-${MODE}`);
mkdirSync(out, { recursive: true });
if (MODE !== 'fresh') cpSync(join(FROM, 'runs.jsonl'), join(out, 'runs.jsonl'));

const report = await runAgentic({
  tasks: SET, out, config, stage0: true, seed: 20261214, ...(budget !== undefined ? { maxTokens: budget } : {}),
  execute: standIn,
});

const byTask = new Map();
for (const c of calls) byTask.set(c.task.meta.id, (byTask.get(c.task.meta.id) ?? 0) + 1);
const count = (list, cls) => list.filter((t) => t.class === cls).length;
const lines = [];
lines.push(`mode ${MODE}`);
lines.push(`put into the new directory beforehand: ${MODE === 'fresh' ? 'nothing' : 'runs.jsonl of the first round (' + firstRound.length + ' lines), and nothing else'}`);
lines.push(`runs started by this call: ${calls.length} over ${byTask.size} tasks - ${[...byTask].map(([t, n]) => `${t} ${n}`).join(', ')}`);
lines.push(`tokens on the first round's records: ${carried}${budget !== undefined ? `; budget given: ${budget} (the first round's tokens + 2,500,000)` : ''}`);
lines.push(`tokens spent as the records of the new directory stand: stage 0 ${report.spent.stage0}, stage 1 ${report.spent.stage1}`);
lines.push(`stopped: ${report.stopped ?? 'no'}`);
if (report.stage0) {
  const s = report.stage0;
  lines.push(`stage 0 on record in the new directory: ${s.tasks.length} tasks; verdict ${s.verdict}`);
  lines.push(`  ${s.reason}`);
  lines.push(`  judged runs ${s.tasks.reduce((n, t) => n + t.runs, 0)}, passes ${s.tasks.reduce((n, t) => n + t.passes, 0)}; ceilings ${count(s.tasks, 'ceiling')}, middle ${count(s.tasks, 'middle')}, floors ${count(s.tasks, 'floor')}, unrun ${count(s.tasks, 'unrun')}`);
  lines.push(`  the fifteen of the first round: ${s.tasks.filter((t) => !byTask.has(t.task)).map((t) => `${t.task} ${t.passes}/${t.runs}`).join(', ')}`);
} else lines.push('stage 0 did not finish in the new directory');
const plan = readFileSync(join(out, 'plan.json'), 'utf8');
lines.push(`plan.json of the new directory: ${plan.replace(/\s+/g, ' ').replace(/"written":"[^"]*"/, '"written":"<the time of this call>"')}`);
lines.push(`instrument faults on record: ${report.instrumentFaults}`);
lines.push('--- reportText, as the orchestrator prints it ---');
lines.push(reportText(report));
const text = lines.join('\n') + '\n';
writeFileSync(join(ROOT, `result-${MODE}.txt`), text);
process.stdout.write(text);
