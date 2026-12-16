/**
 * `hmh evolve` with evolution.parts set, through the real `main.ts` in a child
 * process: the search for a part's setting runs on the real reading - the cli
 * is the one that can read a part - inside a real cycle, and its proposal is on
 * the cycle's log and in evolution/parts.jsonl. A stand-in model answers the
 * cycle and the bench; no real key, no real model, and the search itself asks
 * no model: the reading has a stand-in of its own.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createServer } from 'node:http';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { contextVersionOf, type ChatMessage } from '@hmharness/kernel';

const MAIN = fileURLToPath(new URL('../main.ts', import.meta.url));
const PASS = 'hdc hvigorw ohpm HMH-OK OK1 OK2'; // passes every case of the seeded bench
const plain = (s: string): string => s.replace(/\x1b\[[0-9;]*m/g, '');

function cli(args: string[], home: string): Promise<{ code: number | null; out: string; err: string }> {
  return new Promise((resolve) => {
    const child = spawn(process.execPath, ['--import', 'tsx', MAIN, ...args], { env: { ...process.env, HMH_HOME: home }, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
    // the search reads fifteen rows on the workshop and four on the session held out: half a minute on a development machine, a slower one gets more
    const timer = setTimeout(() => child.kill(), 280_000);
    let out = '', err = '';
    child.stdout!.setEncoding('utf8');
    child.stderr!.setEncoding('utf8');
    child.stdout!.on('data', (d: string) => { out += d; });
    child.stderr!.on('data', (d: string) => { err += d; });
    child.on('exit', (code) => { clearTimeout(timer); resolve({ code, out, err }); });
  });
}

/** A model for everything a cycle asks when there is nothing to propose: no skill proposal, and the bench cases, which all pass. */
async function standInModel(): Promise<{ url: string; close(): Promise<void> }> {
  const sse = (delta: object, finish: string | null = null): string => `data: ${JSON.stringify({ choices: [{ delta, finish_reason: finish }] })}\n\n`;
  const server = createServer((req, res) => {
    let body = '';
    req.on('data', (c: Buffer) => (body += c.toString()));
    req.on('end', () => {
      if (!(req.url || '').includes('/chat/completions')) { res.writeHead((req.url || '').includes('/models') ? 200 : 404, { 'content-type': 'application/json' }); res.end('{}'); return; }
      const parsed = JSON.parse(body) as { messages?: ChatMessage[]; stream?: boolean };
      const text = String((parsed.messages ?? [])[0]?.content ?? '').startsWith('You are the evolution module of hmharness') ? '[]' : PASS;
      if (parsed.stream) {
        res.writeHead(200, { 'content-type': 'text/event-stream' });
        res.write(sse({ content: text }));
        res.end(sse({}, 'stop') + 'data: [DONE]\n\n');
        return;
      }
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ choices: [{ message: { role: 'assistant', content: text }, finish_reason: 'stop' }], usage: { prompt_tokens: 10, completion_tokens: 5 } }));
    });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address() as { port: number };
  return { url: `http://127.0.0.1:${port}/v1`, close: () => new Promise<void>((resolve) => { server.closeAllConnections?.(); server.close(() => resolve()); }) };
}

/** A home with no evidence and no bench of its own, its provider the stand-in; the second context manager when said. */
function seed(home: string, url: string, evolution?: object, contextManager?: object): void {
  mkdirSync(join(home, 'insights'), { recursive: true });
  writeFileSync(join(home, 'insights', 'insights.jsonl'), '', 'utf8');
  writeFileSync(join(home, 'config.json'), JSON.stringify({ provider: { baseUrl: url, apiKey: 'not-a-key', model: 'scripted' }, ...(evolution ? { evolution } : {}), ...(contextManager ? { contextManager } : {}) }), 'utf8');
}
const partsOf = (home: string): Array<Record<string, any>> => readFileSync(join(home, 'evolution', 'parts.jsonl'), 'utf8').split('\n').filter((l) => l.trim()).map((l) => JSON.parse(l));
const lastReport = (home: string): Record<string, any> => readFileSync(join(home, 'evolution', 'log.jsonl'), 'utf8').split('\n').filter((l) => l.trim()).map((l) => JSON.parse(l)).at(-1);

async function withHome(fn: (home: string, model: { url: string }) => Promise<void>): Promise<void> {
  const root = mkdtempSync(join(tmpdir(), 'hmh-part-cli-'));
  const model = await standInModel();
  try { await fn(join(root, 'home'), model); } finally { await model.close(); rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 }); }
}

test('hmh evolve with evolution.parts set, on the second context manager: the search runs on the real reading and proposes the wider hook - kept, and applied nowhere', { timeout: 300_000 }, () => withHome(async (home, model) => {
  seed(home, model.url, { parts: true }, { mode: 'v2' });
  const before = readFileSync(join(home, 'config.json'), 'utf8');
  const r = await cli(['evolve'], home);
  assert.equal(r.code, 0, plain(r.out + r.err).slice(-2000));
  const out = plain(r.out);
  // said once, with what it found
  assert.match(out, /part-evolution proposed: keeps more on the session held out/);
  assert.equal(out.split('\n').filter((l) => l.includes('part-evolution')).length, 1, out.slice(-3000));
  // the record: what was in force, the neighbour it read best on the workshop, how each read where
  const [line] = partsOf(home);
  assert.equal(line.part, 'context.management');
  assert.deepEqual(line.proposal.change, { key: 'summarizeChunkChars', from: 6_000, to: 12_000 });
  assert.deepEqual(line.proposal.settings, { summarizeChunkChars: 12_000 });
  assert.equal(line.proposal.version, contextVersionOf({ mode: 'v2', summarizeChunkChars: 12_000 }));
  assert.deepEqual([line.incumbent.settings, line.incumbent.version], [{}, null]);
  assert.equal(line.read, 16, 'every neighbour of the setting in force');
  assert.deepEqual([line.workshop.inForce.right, line.workshop.inForce.asked, line.workshop.candidate.right], [44, 59, 59]);
  // the setting in force keeps 54 of 71 on the session held out since 2026-12-17 (a handoff written once 20,000 chars wait; 52 before), and the wider hook all of them
  assert.deepEqual([line.heldOut.reading, line.heldOut.inForce.right, line.heldOut.inForce.asked, line.heldOut.candidate.right], ['better', 54, 71, 71]);
  // the cycle's own log keeps it too, and the configuration is as it was: this step proposes
  assert.equal(lastReport(home).partOutcome?.status, 'proposed');
  assert.equal(readFileSync(join(home, 'config.json'), 'utf8'), before);
}));

test('hmh evolve with evolution.parts set, on the prune: nothing to tune, said and recorded; unset: nothing read, nothing said, nothing recorded', { timeout: 120_000 }, () => withHome(async (home, model) => {
  seed(home, model.url, { parts: true });
  const prune = await cli(['evolve'], home);
  assert.equal(prune.code, 0, plain(prune.out + prune.err).slice(-2000));
  assert.match(plain(prune.out), /part-evolution nothing to tune: the run is on the prune/);
  assert.deepEqual(partsOf(home).map((l) => [l.status, l.proposal ?? null]), [['nothing to tune', null]]);
  seed(home, model.url);
  const off = await cli(['evolve'], home);
  assert.equal(off.code, 0, plain(off.out + off.err).slice(-2000));
  assert.ok(!plain(off.out).includes('part-evolution'), plain(off.out).slice(-1500));
  assert.equal(lastReport(home).partOutcome, undefined);
  assert.equal(partsOf(home).length, 1, 'the cycle before is still in the record, and nothing was added');
}));
