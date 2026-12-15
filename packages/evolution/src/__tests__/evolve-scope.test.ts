/**
 * The evolution cycle works inside a scope (2026-12-16): it reads what may be
 * delivered where it runs, and what it derives from that - a distilled note,
 * a proposed skill - is allowed exactly there. Until then it read everything
 * and wrote what it made of it globally, so a lesson of one project came to
 * act in another.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runEvolution } from '../evolve.ts';
import { appendMemory, readNotes } from '../memory.ts';
import { listCanary } from '../skills.ts';
import type { BenchCase } from '../bench.ts';

/** A skill is benched only for a failure mode a skill may be judged by: the preset names the one that may. */
const MODE = 'edit-target-miss';
const DISTILLED = 'a distilled lesson';

/** A SKILL.md in the library, under its scope. */
async function skill(home: string, state: 'active' | 'canary', name: string, workspace: string | null): Promise<void> {
  await mkdir(join(home, 'skills', state, name), { recursive: true });
  await writeFile(join(home, 'skills', state, name, 'SKILL.md'), `---\nname: ${name}\n${workspace ? `scope: "${workspace}"\n` : ''}description: what ${name} does\n---\nbody\n`, 'utf8');
}

/** A home with a bench, and evidence of two workspaces and of none - or, with `global`, only what holds everywhere. */
async function seed(home: string, evidence: 'mixed' | 'global' = 'mixed'): Promise<void> {
  await mkdir(join(home, 'bench', 'cases'), { recursive: true });
  await writeFile(join(home, 'bench', 'cases', 't1.task'), 'say OK1\nexpect: OK1\n', 'utf8');
  await writeFile(join(home, 'bench', 'cases', 't2.task'), 'say OK2\nexpect: OK2\n', 'utf8');
  await writeFile(join(home, 'config.json'), JSON.stringify({ evolution: { minPassRate: 0.4 } }), 'utf8');
  await mkdir(join(home, 'insights'), { recursive: true });
  const insight = (n: number, task: string, workspace?: string): string => JSON.stringify({ time: '2026-12-16T00:00:00.000Z', session: `s${n}`, task, outcome: 'ok', turns: 1, toolUses: 1, toolsUsed: [], ...(workspace ? { workspace } : {}) });
  const insights = evidence === 'global' ? [insight(1, 'reply the same way')] : [insight(0, 'fix the report', 'x'), insight(1, 'reply the same way'), insight(2, 'deploy the site', 'y')];
  await writeFile(join(home, 'insights', 'insights.jsonl'), insights.join('\n') + '\n', 'utf8');
  const notes: Array<[string, string | null]> = evidence === 'global'
    ? [['npm needs the proxy on this machine', null]]
    : [['in x the report takes the legacy flag', 'x'], ['npm needs the proxy on this machine', null], ['in y the site deploys from the dist folder', 'y']];
  for (const [note, workspace] of notes) for (let i = 0; i < 4; i++) await appendMemory(home, `${note} ${i}`, workspace);
  // the library: what holds everywhere, and what belongs to x
  await skill(home, 'active', 'everywhere-skill', null);
  await skill(home, 'active', 'of-x', 'x');
  await skill(home, 'canary', 'canary-everywhere', null);
  await skill(home, 'canary', 'canary-of-x', 'x');
}

/** A loopback stand-in for the model: the distillation gets its note, anything else an empty list. Both prompts are kept. */
async function withModel<T>(fn: (provider: never, distilledFrom: string[], asked: string[]) => Promise<T>): Promise<T> {
  const distilledFrom: string[] = [];
  const asked: string[] = [];
  const server = createServer((req, res) => {
    let body = '';
    req.on('data', (c: Buffer) => (body += c.toString()));
    req.on('end', () => {
      const messages = (JSON.parse(body) as { messages: Array<{ content: unknown }> }).messages;
      const system = String(messages[0]?.content ?? '');
      const user = String(messages[messages.length - 1]?.content ?? '');
      if (system.startsWith('You distill long-term memory notes')) distilledFrom.push(user);
      if (system.startsWith('You are the evolution module of hmharness')) asked.push(system + '\n' + user);
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ choices: [{ message: { role: 'assistant', content: distilledFrom.length ? DISTILLED : '[]' } }], usage: { prompt_tokens: 1, completion_tokens: 1 } }));
    });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
  try {
    const provider = { name: 'loopback', baseUrl: `http://127.0.0.1:${(server.address() as AddressInfo).port}/v1`, model: 'm', apiKey: 'k' } as never;
    return await fn(provider, distilledFrom, asked);
  } finally {
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
}

interface Cycle { home: string; report: Awaited<ReturnType<typeof runEvolution>>; distilledFrom: string[]; benchedWith: string[] }

/** One cycle over the seeded evidence, inside the given scope: a preset proposal is written, benched and promoted. What the bench was given as skills is kept. */
async function cycle(workspace: string | null | undefined, evidence: 'mixed' | 'global' = 'mixed'): Promise<Cycle> {
  const home = await mkdtemp(join(tmpdir(), 'hmh-evscope-'));
  await seed(home, evidence);
  return withModel(async (provider, distilledFrom): Promise<Cycle> => {
    const benchedWith: string[] = [];
    const report = await runEvolution({
      home, provider,
      ...(workspace === undefined ? {} : { workspace }),
      // passes 3 of the 4 train cases (75%) and the holdout: admitted by the 0.4 floor, and promoted
      runCase: async (c: BenchCase, skillsPrompt: string) => {
        benchedWith.push(skillsPrompt);
        if (c.name === 'reply-determinism') return 'HMH-OK';
        if (c.name === 'toolchain-ohpm-status') return 'OK';
        return c.name === 'toolchain-report' ? 'nope' : `OK${c.name.slice(1)}`;
      },
      presetProposals: [{ name: 'scoped-or-not', description: 'd', skill_md: '# scoped or not\nreferences not rules', failureMode: MODE }],
      log: () => {},
    });
    assert.deepEqual(report.outcomes.map((o) => [o.name, o.action]), [['scoped-or-not', 'promoted']], JSON.stringify(report.outcomes));
    return { home, report, distilledFrom, benchedWith };
  });
}

async function cleanup(home: string): Promise<void> { await rm(home, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 }); }

test('inside a workspace the cycle reads that workspace\'s evidence and the global, and what it derives belongs to the workspace', { timeout: 60_000 }, async () => {
  const { home, report, distilledFrom, benchedWith } = await cycle('x');
  try {
    assert.deepEqual([report.workspace, report.insightCount, report.noteCount], ['x', 2, 8], 'the x insight and the global one; the x notes and the global ones');
    // the distillation saw x's notes and the global ones, and not y's
    assert.equal(distilledFrom.length, 1);
    assert.ok(distilledFrom[0]!.includes('legacy flag') && distilledFrom[0]!.includes('proxy on this machine'), distilledFrom[0]);
    assert.ok(!distilledFrom[0]!.includes('dist folder'), "another workspace's notes are not in it: " + distilledFrom[0]);
    // the distilled note is written as x's, though the cycle used to write it globally
    assert.deepEqual((await readNotes(home)).filter((n) => n.text.startsWith('(distilled)')).map((n) => n.text), [`(distilled) ${DISTILLED} [ws:x]`]);
    assert.equal(report.memoryDistilled, DISTILLED);
    // and the skill it proposed carries the scope in its front matter
    const canary = await listCanary(home);
    assert.deepEqual(canary.map((s) => [s.name, s.scope]), [['canary-everywhere', { workspace: null }], ['canary-of-x', { workspace: 'x' }], ['scoped-or-not', { workspace: 'x' }]]);
    assert.equal(await readFile(canary.find((s) => s.name === 'scoped-or-not')!.file, 'utf8'), '---\nscope: "x"\n---\n# scoped or not\nreferences not rules');
    // the bench is run as a session of x would be: with x's own skills and what holds everywhere
    assert.ok(benchedWith.length > 0);
    for (const block of benchedWith) {
      assert.ok(block.includes('what of-x does') && block.includes('what everywhere-skill does'), block);
    }
  } finally { await cleanup(home); }
});

test('outside every workspace the cycle reads only what holds everywhere, and what it derives holds everywhere', { timeout: 60_000 }, async () => {
  // said so, and by leaving it out: the working directory belongs to no workspace of this home
  for (const workspace of [null, undefined]) {
    const { home, report, distilledFrom, benchedWith } = await cycle(workspace);
    try {
      assert.deepEqual([report.workspace, report.insightCount, report.noteCount], [null, 1, 4]);
      assert.equal(distilledFrom.length, 1);
      assert.ok(!distilledFrom[0]!.includes('legacy flag') && !distilledFrom[0]!.includes('dist folder'), "a workspace's notes are not in it: " + distilledFrom[0]);
      assert.deepEqual((await readNotes(home)).filter((n) => n.text.startsWith('(distilled)')).map((n) => n.text), [`(distilled) ${DISTILLED}`]);
      // the library keeps everything, each under its scope: x's canary is still there, and is not delivered outside x
      const canary = await listCanary(home);
      assert.deepEqual(canary.map((s) => [s.name, s.scope]), [['canary-everywhere', { workspace: null }], ['canary-of-x', { workspace: 'x' }], ['scoped-or-not', { workspace: null }]]);
      assert.equal(await readFile(canary.find((s) => s.name === 'scoped-or-not')!.file, 'utf8'), '# scoped or not\nreferences not rules', 'a global skill is written as it was');
      // the bench sees no skill of x's
      assert.ok(benchedWith.length > 0);
      for (const block of benchedWith) assert.ok(!block.includes('what of-x does') && block.includes('what everywhere-skill does'), block);
    } finally { await cleanup(home); }
  }
});

test('in a workspace, what the cycle derives is the workspace\'s even when all it read holds everywhere', { timeout: 60_000 }, async () => {
  // the cycle is one of the things derived from: it saw the workspace's own skills by name, and worked on its bench
  const { home, report, distilledFrom } = await cycle('x', 'global');
  try {
    assert.deepEqual([report.workspace, report.insightCount, report.noteCount], ['x', 1, 4]);
    assert.ok(distilledFrom[0]!.includes('proxy on this machine'), distilledFrom[0]);
    assert.deepEqual((await readNotes(home)).filter((n) => n.text.startsWith('(distilled)')).map((n) => n.text), [`(distilled) ${DISTILLED} [ws:x]`]);
    assert.deepEqual((await listCanary(home)).map((s) => [s.name, s.scope]), [['canary-everywhere', { workspace: null }], ['canary-of-x', { workspace: 'x' }], ['scoped-or-not', { workspace: 'x' }]]);
  } finally { await cleanup(home); }
});

test('asked for proposals, the model is told only of the skills that may be delivered where the cycle runs', { timeout: 60_000 }, async () => {
  const home = await mkdtemp(join(tmpdir(), 'hmh-evscope-'));
  await seed(home, 'global');
  try {
    for (const workspace of ['x', null] as const) {
      await withModel(async (provider, _distilledFrom, asked) => {
        await runEvolution({ home, provider, workspace, runCase: async () => 'nope', log: () => {} });
        assert.ok(asked.length > 0, `workspace ${workspace}: the cycle asked for proposals`);
        for (const prompt of asked) {
          assert.ok(prompt.includes('everywhere-skill') && prompt.includes('canary-everywhere'), `workspace ${workspace}: what holds everywhere is named`);
          assert.equal(prompt.includes('of-x'), workspace === 'x', `workspace ${workspace}: a skill of x is named only in x`);
          assert.equal(prompt.includes('canary-of-x'), workspace === 'x', `workspace ${workspace}: a canary of x is named only in x`);
        }
      });
    }
  } finally { await cleanup(home); }
});
