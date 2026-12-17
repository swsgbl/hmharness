// Where the time of a real run went, from its trajectory and its record - the fifth real reading (2026-12-17).
// Reads only a gate run directory's trajectory.jsonl, trace.jsonl and result.json - counts and durations, no text.
// The fourth reading's analyzer (traj-analyze-3.mjs) and one thing more: how each write of a pass was made,
// whole or one section appended. The event does not say; the kernel's rule does, replayed over the lengths:
// with no handoff standing, or when a section of the arm's size would not fit beside the one that stands
// (standing + 2 + section > cap), the handoff is written again whole; else one section is added. The
// control arm's section is the cap itself, so it never appends. An appended section makes the handoff
// longer by at most 2 + section: a pass whose length grew otherwise is counted, as a check on the replay.
//   node traj-analyze-4.mjs <gate run dir> [<gate run dir> ...]      (SECTION=<n> for the candidate's section, 1000; CAP=<n>, 8000)
import { readFileSync, readdirSync, existsSync } from 'node:fs';
import { join } from 'node:path';

const BUDGET = 40_000;
const CAP = Number(process.env.CAP ?? 8_000);
const SECTION = Number(process.env.SECTION ?? 1_000);
const GAP = 2;
const name = (dir) => dir.replace(/[\\/]+$/, '').split(/[\\/]/).pop();
const out = [];
for (const dir of [...process.argv.slice(2)].sort()) {
  const resultPath = join(dir, 'result.json');
  if (!existsSync(resultPath)) { console.log(JSON.stringify({ run: name(dir), note: 'no result yet' })); continue; }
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
    if (e.type === 'model.responded') { modelMs += gap; turns.push({ turn: turns.length + 1, ms: gap }); }
    else if (e.type === 'context.compacted') { writeMs += gap; passes.push({ turn: e.payload.turn, fresh: Boolean(e.payload.fresh), before: e.payload.charsBefore, after: e.payload.charsAfter, evicted: e.payload.evicted, handoff: e.payload.handoffChars, ms: gap, writeMs: e.payload.writeMs ?? null, writes: e.payload.writes ?? null, shortened: e.payload.shortenedCalls ?? 0, completionTokens: e.payload.writeUsage?.completionTokens ?? null, cut: e.payload.handoffCutChars ?? 0 }); }
    else if (e.type === 'tool.completed') { toolMs += pendingTool ? gap : 0; pendingTool = null; }
    else if (e.type === 'tool.requested') { otherMs += gap; pendingTool = e; }
    else otherMs += gap;
    last = e;
  }
  // the kind of each pass's write, replayed: the section is the cap itself for the control (it never appends), the candidate's size for the candidate
  const arm = dir.includes('--evolved--') ? 'evolved' : 'control';
  const section = arm === 'evolved' ? SECTION : CAP;
  let standing = null;
  let appendMismatch = 0;
  const kinds = passes.map((p) => {
    if (!(p.writes > 0)) { if (p.handoff !== null) standing = p.handoff; return null; }
    const append = standing !== null && standing + GAP + section <= CAP;
    const kind = p.writes > 1 ? 'multi' : append ? 'append' : 'whole';
    // the check: an appended section grows the handoff by 1 to 2 + section (an empty answer leaves it as it was)
    if (append && p.writes === 1 && p.handoff !== null && standing !== null && !(p.handoff - standing >= 0 && p.handoff - standing <= GAP + section)) appendMismatch++;
    if (p.handoff !== null) standing = p.handoff;
    return kind;
  });
  const byKind = {};
  passes.forEach((p, i) => {
    const k = kinds[i];
    if (!k) return;
    const b = (byKind[k] ??= { passes: 0, calls: 0, completionTokens: 0, writeMs: 0, cutChars: 0 });
    b.passes++; b.calls += p.writes; b.completionTokens += p.completionTokens ?? 0; b.writeMs += p.writeMs ?? 0; b.cutChars += p.cut;
  });
  for (const b of Object.values(byKind)) { b.completionPerCall = b.calls ? +(b.completionTokens / b.calls).toFixed(0) : null; b.secondsPerCall = b.calls ? +((b.writeMs / b.calls) / 1000).toFixed(1) : null; }
  // what the tools put into the transcript: arguments (counted as they are since 2026-12-17) and outputs
  const tracePath = join(dir, 'trace.jsonl');
  let calls = 0, argsChars = 0, results = 0, resultChars = 0, resultsOverHalf = 0;
  // the calls by tool name: how many of them fetched an evicted output back (recall_context) says whether
  // the model went back for what the passes took out, and so brought the passes on itself
  const byTool = {};
  if (existsSync(tracePath)) {
    for (const l of readFileSync(tracePath, 'utf8').split('\n').filter(Boolean)) {
      let e; try { e = JSON.parse(l); } catch { continue; }
      if (e.kind === 'tool_call') { calls++; argsChars += JSON.stringify(e.args ?? {}).length; byTool[e.name ?? '?'] = (byTool[e.name ?? '?'] ?? 0) + 1; }
      else if (e.kind === 'tool_result') { results++; const n = (e.output ?? '').length; resultChars += n; if (n > BUDGET / 2) resultsOverHalf++; }
    }
  }
  const durationMin = result.durationMs / 60_000;
  const record = { handoffWriteMs: result.handoffWriteMs ?? null, contextUsage: result.contextUsage ?? null };
  const eventWriteMs = passes.reduce((n, p) => n + (p.writeMs ?? 0), 0);
  const hookCalls = passes.reduce((n, p) => n + (p.writes ?? 0), 0);
  const hookCompletion = passes.reduce((n, p) => n + (p.completionTokens ?? 0), 0);
  const cutChars = passes.reduce((n, p) => n + p.cut, 0);
  out.push({
    run: name(dir), arm, reason: result.reason, passed: result.passed ?? null, turns: result.turns, toolUses: result.toolUses,
    tokens: result.usage.promptTokens + result.usage.completionTokens, contextTokens: record.contextUsage ? record.contextUsage.promptTokens + record.contextUsage.completionTokens : null,
    compactions: result.compactions, durationMin: +durationMin.toFixed(1),
    modelMin: +(modelMs / 60_000).toFixed(1), writeMin: +(writeMs / 60_000).toFixed(1), toolMin: +(toolMs / 60_000).toFixed(1), otherMin: +(otherMs / 60_000).toFixed(1),
    writeShare: +((record.handoffWriteMs ?? writeMs) / result.durationMs).toFixed(2),
    handoffWriteMsOnRecord: record.handoffWriteMs, writeMsOnEvents: eventWriteMs === 0 ? null : eventWriteMs, writeMsFromTimestamps: writeMs,
    passes: passes.length, fresh: passes.filter((p) => p.fresh).length, passesOverBudget: passes.filter((p) => p.after > BUDGET).length, maxAfter: Math.max(0, ...passes.map((p) => p.after)),
    // the passes that wrote a handoff, and the calls of the hook over them, as the events say (a pass may write nothing, or more than once)
    passesWithWrite: passes.filter((p) => (p.writes ?? 0) > 0).length, hookCalls,
    // how the writes were made: whole, or a section appended (the rule replayed over the lengths; a pass with several calls is `multi`)
    writesKind: byKind, kinds, appendMismatch,
    // what the cap took off the writes, pass by pass and over the run; and how much a call of the hook wrote
    handoffCutChars: passes.map((p) => p.cut), cutChars, passesWithCut: passes.filter((p) => p.cut > 0).length,
    hookCompletionTokens: hookCompletion, completionPerHookCall: hookCalls ? +(hookCompletion / hookCalls).toFixed(0) : null,
    handoffChars: passes.map((p) => p.handoff), evictedAPass: passes.map((p) => p.evicted), writeSeconds: passes.map((p) => +(p.ms / 1000).toFixed(0)), writeCompletionTokens: passes.map((p) => p.completionTokens),
    callsShortened: passes.reduce((n, p) => n + p.shortened, 0),
    toolChars: { calls, argsChars, results, resultChars, resultsOverHalf }, recalls: byTool.recall_context ?? 0, byTool,
    modelSeconds: turns.map((x) => +(x.ms / 1000).toFixed(0)),
  });
}
for (const line of out) console.log(JSON.stringify(line));
