// Where the time of a real run went, from its trajectory: the model, the tools, and the handoff writes.
// Reads only a run directory's trajectory.jsonl and result.json - counts and durations, no text.
// A gap that ends in `context.compacted` is a handoff write (the pass runs the hook before the event);
// one that ends in `model.responded` is the model's own call.
//   node traj-analyze.mjs <gate run dir> [<gate run dir> ...]
import { readFileSync, readdirSync, existsSync } from 'node:fs';
import { join } from 'node:path';

const BUDGET = 40_000;
const name = (dir) => dir.replace(/[\\/]+$/, '').split(/[\\/]/).pop();
for (const dir of [...process.argv.slice(2)].sort()) {
  const resultPath = join(dir, 'result.json');
  if (!existsSync(resultPath)) { console.log(`${name(dir)}: no result yet`); continue; }
  const result = JSON.parse(readFileSync(resultPath, 'utf8'));
  const runDirs = readdirSync(join(dir, 'home', 'runs'));
  const lines = runDirs.flatMap((r) => readFileSync(join(dir, 'home', 'runs', r, 'trajectory.jsonl'), 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l))).sort((a, b) => a.ts.localeCompare(b.ts));
  const t = (e) => Date.parse(e.ts);
  let modelMs = 0, writeMs = 0, toolMs = 0, otherMs = 0;
  let pendingTool = null;
  let last = null;
  const passes = [];
  const turns = [];
  for (const e of lines) {
    if (!last) { last = e; continue; }
    const gap = t(e) - t(last);
    if (e.type === 'model.responded') { modelMs += gap; turns.push({ turn: turns.length + 1, ms: gap, wrote: false }); }
    else if (e.type === 'context.compacted') { writeMs += gap; passes.push({ turn: e.payload.turn, before: e.payload.charsBefore, after: e.payload.charsAfter, evicted: e.payload.evicted, handoff: e.payload.handoffChars, fresh: e.payload.fresh, ms: gap }); const lastTurn = turns.at(-1); if (lastTurn) lastTurn.wrote = true; }
    else if (e.type === 'tool.completed') { toolMs += pendingTool ? gap : 0; pendingTool = null; }
    else if (e.type === 'tool.requested') { otherMs += gap; pendingTool = e; }
    else otherMs += gap;
    last = e;
  }
  const toolOutputs = lines.filter((e) => e.type === 'tool.completed').map((e) => e.payload.outputChars ?? e.payload.chars ?? null).filter((n) => n !== null);
  const over = passes.filter((p) => p.after > BUDGET).length;
  console.log(JSON.stringify({
    run: name(dir), arm: dir.includes('--evolved--') ? 'evolved' : 'control', reason: result.reason, turns: result.turns, toolUses: result.toolUses,
    tokens: result.usage.promptTokens + result.usage.completionTokens, compactions: result.compactions, durationMin: +(result.durationMs / 60_000).toFixed(1),
    modelMin: +(modelMs / 60_000).toFixed(1), writeMin: +(writeMs / 60_000).toFixed(1), toolMin: +(toolMs / 60_000).toFixed(1), otherMin: +(otherMs / 60_000).toFixed(1),
    passesOverBudget: `${over} of ${passes.length}`, maxViewAfter: Math.max(0, ...passes.map((p) => p.after)), maxViewBefore: Math.max(0, ...passes.map((p) => p.before)),
    handoffChars: passes.map((p) => p.handoff), toolOutputChars: toolOutputs.length ? { n: toolOutputs.length, max: Math.max(...toolOutputs), over40k: toolOutputs.filter((n) => n > BUDGET).length } : 'not on the record',
    writeSeconds: passes.map((p) => +(p.ms / 1000).toFixed(0)), modelSeconds: turns.map((x) => +(x.ms / 1000).toFixed(0)),
  }));
}
