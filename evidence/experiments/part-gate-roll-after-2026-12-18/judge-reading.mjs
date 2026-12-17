// Judge a real reading of the part gate by the four rules written before launch (readings six and
// seven share them word for word). It reads what the instrument wrote (summary.json) and what the
// analyzer found (traj-analysis.jsonl) and prints the numbers each rule turns on. It decides nothing
// on its own beyond saying which rules hold; a pair that was not judged does not count, and with
// fewer than two pairs there is no verdict.
//   node judge-reading.mjs <work dir> <analysis.jsonl>
import fs from 'node:fs';
import path from 'node:path';

const [workDir, analysisFile] = process.argv.slice(2);
if (!workDir || !analysisFile) { console.log('usage: node judge-reading.mjs <work dir> <analysis.jsonl>'); process.exit(2); }

const summary = JSON.parse(fs.readFileSync(path.join(workDir, 'summary.json'), 'utf8'));
const analysis = new Map(fs.readFileSync(analysisFile, 'utf8').trim().split(/\r?\n/).map((line) => {
  const record = JSON.parse(line);
  return [record.run, record];
}));

const num = (value, digits = 0) => {
  if (typeof value !== 'number' || !Number.isFinite(value)) return String(value);
  return digits ? value.toFixed(digits) : String(Math.round(value));
};
const ratio = (over, under) => (under ? over / under : Number.NaN);
const rollsOf = (record) => {
  const kinds = record?.kindsOnRecord ?? [];
  return kinds.flat().filter((kind) => kind === 'roll').length;
};
const testCalls = (record) => record?.byTool?.run_tests ?? 0;
const ranCleanly = (run, record) => !run.timedOut && !/error|crash|fault|exception|provider/i.test(`${run.reason ?? ''} ${record?.reason ?? ''}`);

const rows = [];
const seen = new Map();
for (const run of summary.runs) {
  const record = analysis.get(path.basename(run.dir ?? ''));
  if (!record) throw new Error(`the analyzer has no record for ${run.dir}`);
  const number = typeof run.run === 'number' ? run.run : Number(/--(\d+)$/.exec(run.dir)?.[1] ?? seen.get(run.arm) ?? 1);
  seen.set(run.arm, number + 1);
  const writes = run.writes ?? {};
  rows.push({
    number, arm: run.arm, run, record,
    merges: writes.merges ?? 0, appends: writes.appends ?? 0, rolls: rollsOf(record), unsaid: writes.unsaid ?? 0,
    perWrite: record.completionPerHookCall, tokens: record.tokens, handoffMean: record.handoffMean,
    handoffMax: record.handoffMax, cutChars: record.cutChars, passesWithCut: record.passesWithCut,
    recalls: record.recalls, tests: testCalls(record), clean: ranCleanly(run, record),
  });
}
rows.sort((a, b) => a.number - b.number);

console.log('| # | arm | result | reason | turns | compactions | tokens | writes whole / append / roll | output tokens per write | handoff first / mean / max | cut by the cap | recalls | test calls | handoff write ms | minutes |');
console.log('|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|');
for (const row of rows) {
  const { run, record } = row;
  const kind = (name) => record.writesKind?.[name] ?? {};
  const perCall = (name) => (kind(name).calls ? `${num(kind(name).completionPerCall)} tokens, ${num(kind(name).secondsPerCall, 1)} s` : 'none');
  console.log(`| ${row.number} | ${row.arm} | ${run.passed === true ? 'pass' : run.passed === false ? 'fail' : 'no verdict'} | ${run.reason ?? ''} | ${run.turns} | ${run.compactions} | ${num(row.tokens)} | ${row.merges} / ${row.appends} / ${row.rolls} | ${num(row.perWrite)} (whole: ${perCall('merge')}; append: ${perCall('append')}; roll: ${perCall('roll')}) | ${num(record.firstHandoffChars)} / ${num(row.handoffMean)} / ${num(row.handoffMax)} | ${row.passesWithCut} passes, ${num(row.cutChars)} chars | ${row.recalls} | ${row.tests} | ${num(run.handoffWriteMs)} | ${num(record.durationMin, 1)} |`);
}

const evolved = rows.filter((row) => row.arm !== 'control');
const controls = rows.filter((row) => row.arm === 'control');
const pairs = evolved.map((candidate) => ({
  candidate,
  control: controls.find((row) => Math.abs(row.number - candidate.number) === 1),
})).filter((pair) => pair.control);
console.log(`\npairs judged: ${pairs.length} of ${evolved.length} candidate runs; replay mismatches: ${rows.map((row) => row.record.replayMismatch ?? 0).join(', ')}`);

const results = [];
for (const [index, pair] of pairs.entries()) {
  const { control, candidate } = pair;
  const line = [];
  line.push(`pair ${index + 1} (runs ${control.number} and ${candidate.number}):`);
  line.push(`  (a) mechanism - rolls ${candidate.rolls}; output tokens per write ${num(candidate.perWrite)} against ${num(control.perWrite)} = ${num(ratio(candidate.perWrite, control.perWrite), 3)} (held: lower and under two thirds)`);
  line.push(`  (b) no pair lost - test calls ${candidate.tests} against ${control.tests}; clean run ${candidate.clean ? 'yes' : 'NO'} against ${control.clean ? 'yes' : 'no'}; results ${candidate.run.passed} against ${control.run.passed} (${candidate.run.reason} / ${control.run.reason})`);
  line.push(`  (c) tokens ${num(candidate.tokens)} against ${num(control.tokens)} = ${num(ratio(candidate.tokens, control.tokens), 3)} (held: at most 1.1)`);
  line.push(`  (d) handoff mean ${num(candidate.handoffMean)} against ${num(control.handoffMean)} = ${num(ratio(candidate.handoffMean, control.handoffMean), 3)} (held: at most 1.1); max ${num(candidate.handoffMax)} against ${num(control.handoffMax)}`);
  line.push(`  time, recorded only - handoff write ms ${num(candidate.run.handoffWriteMs)} against ${num(control.run.handoffWriteMs)}; wall ${num(candidate.record.durationMin, 1)} against ${num(control.record.durationMin, 1)} minutes`);
  console.log(line.join('\n'));
  results.push({
    a: candidate.rolls >= 1 && candidate.perWrite < control.perWrite && ratio(candidate.perWrite, control.perWrite) < 2 / 3,
    b: candidate.tests >= control.tests && candidate.clean && !(candidate.run.passed === false && control.run.passed === true),
    c: ratio(candidate.tokens, control.tokens) <= 1.1,
    d: ratio(candidate.handoffMean, control.handoffMean) <= 1.1,
  });
}

const held = { a: results.every((r) => r.a), b: results.every((r) => r.b), c: results.every((r) => r.c), d: results.every((r) => r.d) };
const missing = evolved.length - pairs.length;
const allHeld = results.length >= 2 && missing === 0 && Object.values(held).every(Boolean);
console.log(`\n(a) ${held.a ? 'holds' : 'FAILS'}, (b) ${held.b ? 'holds' : 'FAILS'}, (c) ${held.c ? 'holds' : 'FAILS'}, (d) ${held.d ? 'holds' : 'FAILS'}`);
console.log(results.length < 2 || missing
  ? `no verdict: ${results.length} pair(s) judged, ${missing} run(s) without a pair - fewer than two pairs decides nothing`
  : allHeld ? 'all four hold on both pairs: the rules written before launch say the defaults may change (one pull request, the small sample stated plainly)' : 'at least one fails: the defaults stay');

// The extra item of reading seven: how much the cap cut off each roll.
console.log('\nwhat the cap cut off, per roll:');
for (const row of rows) {
  const kinds = row.record.kindsOnRecord ?? [];
  const cuts = row.record.handoffCutChars ?? [];
  const rolls = kinds.map((pass, at) => ({ pass, at })).filter(({ pass }) => Array.isArray(pass) && pass.includes('roll'));
  const cutOnRolls = rolls.reduce((sum, { at }) => sum + (cuts[at] ?? 0), 0);
  const onRecord = row.record.writesKind?.roll?.cutChars ?? 0;
  console.log(`  run ${row.number} (${row.arm}): ${rolls.length} rolls; cut chars at each: [${rolls.map(({ at }) => cuts[at] ?? '-').join(', ')}]; rolls cut: ${rolls.filter(({ at }) => (cuts[at] ?? 0) > 0).length}; chars cut on rolls: ${cutOnRolls}${cutOnRolls === onRecord ? '' : ` (the per-kind record says ${onRecord})`} of ${row.cutChars} cut in all`);
}
