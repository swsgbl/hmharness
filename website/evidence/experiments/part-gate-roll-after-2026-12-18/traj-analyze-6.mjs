// Where the time of a real run went, from its trajectory and its record - the seventh real reading (2026-12-18),
// the roll that comes once one section stands since the base (handoffRollAfter, #141). The sixth reading's
// analyzer with one thing added: ROLL_AFTER, replayed as the kernel does it - a section is appended only
// while fewer than that many stand since the base, then the write rolls. At 0 the rule is the sixth reading's.
// Reads only a gate run directory's trajectory.jsonl, trace.jsonl and result.json -
// counts and durations, no text.
// The fifth reading's analyzer (traj-analyze-4.mjs) and one thing changed: how each write of a pass was made
// is now on the record (the event's writeKinds, #139) and that is what is counted. The kernel's rule is still
// replayed over the lengths, as a check on the record: with no handoff standing, a whole write; a section
// when one fits beside the handoff that stands (standing + 2 + section <= cap); else, on the candidate's arm,
// a roll when sections stand since the base and one would fit beside the base; else whole. The control's
// section is the cap itself, so it never appends. A pass with several writes has no lengths in between: the
// replay takes the pass's end and is marked unsure.
//   node traj-analyze-6.mjs <gate run dir> [<gate run dir> ...]      (SECTION=<n> for the candidate's section, 1000; CAP=<n>, 8000; ROLL_AFTER=<n>, 0)
import { readFileSync, readdirSync, existsSync } from 'node:fs';
import { join } from 'node:path';

const BUDGET = 40_000;
const CAP = Number(process.env.CAP ?? 8_000);
const SECTION = Number(process.env.SECTION ?? 1_000);
const GAP = 2;
const ROLL_AFTER = Number(process.env.ROLL_AFTER ?? 0);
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
    else if (e.type === 'context.compacted') { writeMs += gap; passes.push({ turn: e.payload.turn, fresh: Boolean(e.payload.fresh), before: e.payload.charsBefore, after: e.payload.charsAfter, evicted: e.payload.evicted, handoff: e.payload.handoffChars, ms: gap, writeMs: e.payload.writeMs ?? null, writes: e.payload.writes ?? null, kinds: e.payload.writeKinds ?? null, shortened: e.payload.shortenedCalls ?? 0, completionTokens: e.payload.writeUsage?.completionTokens ?? null, cut: e.payload.handoffCutChars ?? 0 }); }
    else if (e.type === 'tool.completed') { toolMs += pendingTool ? gap : 0; pendingTool = null; }
    else if (e.type === 'tool.requested') { otherMs += gap; pendingTool = e; }
    else otherMs += gap;
    last = e;
  }
  const arm = dir.includes('--evolved--') ? 'evolved' : 'control';
  const section = arm === 'evolved' ? SECTION : CAP;
  // the check on the record: the kernel's rule replayed over the lengths
  let standing = null, base = null, sections = 0, unsure = 0;
  let replayMismatch = 0;
  const replayed = passes.map((p) => {
    if (!(p.writes > 0)) { if (p.handoff !== null && p.handoff !== undefined) standing = p.handoff; return null; }
    const kinds = [];
    let multi = false;
    for (let i = 0; i < p.writes; i++) {
      const roomForOneMore = ROLL_AFTER === 0 || sections < ROLL_AFTER;
      const append = standing !== null && standing + GAP + section <= CAP && roomForOneMore;
      const roll = !append && arm === 'evolved' && sections > 0 && base !== null && base + GAP + section <= CAP;
      const kind = append ? 'append' : roll ? 'roll' : 'merge';
      kinds.push(kind);
      if (p.writes === 1 && p.handoff !== null && p.handoff !== undefined) {
        if (kind === 'merge') { base = p.handoff; sections = 0; }
        else if (kind === 'roll') sections = 1;
        else sections++;
        standing = p.handoff;
      } else multi = true;
    }
    if (multi) {
      // no lengths between the writes of one pass: take its end, and guess the sections from what the record says
      unsure++;
      if (p.handoff !== null && p.handoff !== undefined) standing = p.handoff;
      const rec = p.kinds ?? kinds;
      if (rec[0] === 'merge' && p.handoff != null) { base = p.handoff; sections = 0; }
      else sections = Math.max(1, rec.filter((k) => k !== 'merge').length);
    }
    const rec = p.kinds;
    if (rec && JSON.stringify(rec) !== JSON.stringify(kinds)) replayMismatch++;
    return kinds.length === 1 ? kinds[0] : 'multi';
  });
  // how the writes were made, as the record says: a pass with one write is counted under its way
  const byKind = {};
  passes.forEach((p, i) => {
    const k = !p.kinds ? 'unsaid' : p.kinds.length === 1 ? p.kinds[0] : 'multi';
    const b = (byKind[k] ??= { passes: 0, calls: 0, completionTokens: 0, writeMs: 0, cutChars: 0 });
    b.passes++; b.calls += p.writes ?? 0; b.completionTokens += p.completionTokens ?? 0; b.writeMs += p.writeMs ?? 0; b.cutChars += p.cut;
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
  const hookPrompt = passes.reduce((n, p) => n + (p.promptTokens ?? 0), 0);
  const cutChars = passes.reduce((n, p) => n + p.cut, 0);
  const wrote = passes.filter((p) => (p.writes ?? 0) > 0);
  const lengths = wrote.map((p) => p.handoff).filter((n) => n !== null && n !== undefined);
  const kindsFlat = passes.flatMap((p) => p.kinds ?? []);
  const firstWhole = passes.find((p) => (p.writes ?? 0) > 0)?.handoff ?? null;
  out.push({
    run: name(dir), arm, reason: result.reason, passed: result.passed ?? null, turns: result.turns, toolUses: result.toolUses,
    tokens: result.usage.promptTokens + result.usage.completionTokens, contextTokens: record.contextUsage ? record.contextUsage.promptTokens + record.contextUsage.completionTokens : null,
    compactions: result.compactions, durationMin: +durationMin.toFixed(1),
    modelMin: +(modelMs / 60_000).toFixed(1), writeMin: +(writeMs / 60_000).toFixed(1), toolMin: +(toolMs / 60_000).toFixed(1), otherMin: +(otherMs / 60_000).toFixed(1),
    writeShare: +((record.handoffWriteMs ?? writeMs) / result.durationMs).toFixed(2),
    handoffWriteMsOnRecord: record.handoffWriteMs, writeMsOnEvents: eventWriteMs === 0 ? null : eventWriteMs, writeMsFromTimestamps: writeMs,
    passes: passes.length, fresh: passes.filter((p) => p.fresh).length, passesOverBudget: passes.filter((p) => p.after > BUDGET).length, maxAfter: Math.max(0, ...passes.map((p) => p.after)),
    passesWithWrite: wrote.length, hookCalls, passesUnsaid: passes.filter((p) => (p.writes ?? 0) > 0 && !p.kinds).length, passesMultiWrite: passes.filter((p) => (p.writes ?? 0) > 1).length,
    // how the writes were made, as the record says (writeKinds); and the rule replayed over the lengths as a check
    writesKind: byKind, kindsOnRecord: passes.map((p) => p.kinds), merges: kindsFlat.filter((k) => k === 'merge').length, appends: kindsFlat.filter((k) => k === 'append').length, rolls: kindsFlat.filter((k) => k === 'roll').length,
    wholeWritesAfterTheFirst: kindsFlat.filter((k) => k === 'merge').length - 1, replayKinds: replayed, replayMismatch, replayUnsure: unsure,
    // what the cap took off the writes, pass by pass and over the run; and how much a call of the hook wrote
    handoffCutChars: passes.map((p) => p.cut), cutChars, passesWithCut: passes.filter((p) => p.cut > 0).length,
    hookCompletionTokens: hookCompletion, completionPerHookCall: hookCalls ? +(hookCompletion / hookCalls).toFixed(0) : null,
    // the handoff's length over the run: the first whole write (the candidate's base), and what stood after each pass that wrote
    firstHandoffChars: firstWhole, handoffLengthsAfterWrites: lengths, handoffMean: lengths.length ? Math.round(lengths.reduce((a, b) => a + b, 0) / lengths.length) : null, handoffMax: lengths.length ? Math.max(...lengths) : null,
    handoffChars: passes.map((p) => p.handoff), evictedAPass: passes.map((p) => p.evicted), writeSeconds: passes.map((p) => +(p.ms / 1000).toFixed(0)), writeCompletionTokens: passes.map((p) => p.completionTokens),
    callsShortened: passes.reduce((n, p) => n + p.shortened, 0),
    toolChars: { calls, argsChars, results, resultChars, resultsOverHalf }, recalls: byTool.recall_context ?? 0, byTool,
    modelSeconds: turns.map((x) => +(x.ms / 1000).toFixed(0)),
  });
}
for (const line of out) console.log(JSON.stringify(line));
