// Precision of every failure-mode detector, from a drawn sample and its labels.
//   node precision-summary.mjs <sample file> <labels file> [--out <file>]
// Refuses to summarise a sample that is not labelled completely, or labels
// that name an item the sample does not hold. Writes counts and labels only -
// the excerpts of the sample file are of private sessions and stay in it.
import { readFile, writeFile } from 'node:fs/promises';

const argv = process.argv.slice(2);

if (argv.includes('--selftest')) {
  const near = (a, b) => Math.abs(a - b) < 0.002;
  const bad = [];
  if (!near(wilson(0, 0)[0], 0) || !near(wilson(0, 0)[1], 0)) bad.push('0 of 0 is not [0, 0]');
  if (!near(wilson(15, 15)[0], 0.796) || !near(wilson(15, 15)[1], 1)) bad.push(`15 of 15: ${wilson(15, 15)}`);
  if (!near(wilson(0, 15)[0], 0) || !near(wilson(0, 15)[1], 0.204)) bad.push(`0 of 15: ${wilson(0, 15)}`);
  if (!near(wilson(1, 15)[1], 0.298)) bad.push(`1 of 15, upper: ${wilson(1, 15)[1]}`);
  if (!(wilson(500, 1000)[0] > 0.469 && wilson(500, 1000)[1] < 0.531)) bad.push(`500 of 1000: ${wilson(500, 1000)}`);
  console.log(bad.length ? 'SELFTEST FAILED: ' + bad.join('; ') : 'selftest ok: the interval matches known values (0 of 0, 0 of 15, 1 of 15, 15 of 15, 500 of 1000)');
  process.exit(bad.length ? 1 : 0);
}

const [sampleFile, labelsFile] = argv;
if (!sampleFile || !labelsFile) { console.error('usage: precision-summary.mjs <sample file> <labels file> [--out <file>]'); process.exit(2); }
const sample = JSON.parse(await readFile(sampleFile, 'utf8'));
const labels = JSON.parse(await readFile(labelsFile, 'utf8'));

const ids = sample.drawn.map((d) => d.id);
const given = Object.keys(labels).filter((k) => !k.startsWith('_'));
const problems = [];
for (const id of ids) if (!(id in labels)) problems.push(`not labelled: ${id}`);
for (const id of given) if (!ids.includes(id)) problems.push(`a label for an item the sample does not hold: ${id}`);
if (new Set(ids).size !== ids.length) problems.push('the sample holds one id twice');
const reasons = labels._reasons ?? {};
for (const id of given) {
  const v = labels[id];
  if (v !== 'yes' && v !== 'unsure' && !/^no:[a-z-]+$/.test(v)) problems.push(`${id}: not a label the summary knows: ${v}`);
  else if (v.startsWith('no:') && !(v.slice(3) in reasons)) problems.push(`${id}: reason ${v.slice(3)} is not described`);
}
if (problems.length) { console.error(problems.join('\n')); process.exit(1); }

/** The 95% Wilson interval of `x` out of `n`. */
export function wilson(x, n, z = 1.96) {
  if (!n) return [0, 0];
  const p = x / n, d = 1 + (z * z) / n;
  const c = (p + (z * z) / (2 * n)) / d;
  const h = (z * Math.sqrt((p * (1 - p)) / n + (z * z) / (4 * n * n))) / d;
  return [Math.max(0, c - h), Math.min(1, c + h)];
}
const pct = (p) => `${Math.round(p * 100)}%`;

const modes = [...new Set([...(sample.every ?? []), ...Object.keys(sample.totals), ...ids.map((id) => id.replace(/#\d+$/, ''))])].sort();
const rows = [];
for (const mode of modes) {
  const items = sample.drawn.filter((d) => d.mode === mode);
  const n = items.length;
  const occurrences = sample.totals[mode] || 0;
  const yes = items.filter((d) => labels[d.id] === 'yes').length;
  const unsure = items.filter((d) => labels[d.id] === 'unsure').length;
  const no = items.filter((d) => String(labels[d.id]).startsWith('no:'));
  const byReason = {};
  for (const d of no) { const r = labels[d.id].slice(3); byReason[r] = (byReason[r] || 0) + 1; }
  rows.push({
    mode, occurrences, sampled: n, yes, no: no.length, unsure, noByReason: byReason,
    precision: n ? yes / n : null,
    // the unsure items counted as not the failure, and as the failure
    interval95: n ? [wilson(yes, n)[0], wilson(yes + unsure, n)[1]] : null,
    // a mode that was not drawn had occurrences; it was measured in another round or not at all
    state: n ? 'measured' : occurrences ? 'not drawn' : 'no occurrence',
  });
}
const line = (r) => r.sampled
  ? `${r.mode.padEnd(24)} of ${String(r.occurrences).padStart(4)}: sampled ${String(r.sampled).padStart(2)}  yes ${String(r.yes).padStart(2)}  no ${String(r.no).padStart(2)}  unsure ${r.unsure}  precision ${pct(r.precision).padStart(4)} (95% ${pct(r.interval95[0])} to ${pct(r.interval95[1])})${Object.keys(r.noByReason).length ? '  no because: ' + Object.entries(r.noByReason).map(([k, v]) => `${k} ${v}`).join(', ') : ''}`
  : r.occurrences
    ? `${r.mode.padEnd(24)} of ${String(r.occurrences).padStart(4)}: not drawn in this sample - nothing was labelled for it here`
    : `${r.mode.padEnd(24)} of    0: no occurrence in these sessions - nothing to label`;
for (const r of rows) console.log(line(r));

const out = argv.includes('--out') ? argv[argv.indexOf('--out') + 1] : null;
if (out) {
  await writeFile(out, JSON.stringify({
    about: labels._about, ...(labels._notes ? { notes: labels._notes } : {}), reasons, sample: { since: sample.since, seed: sample.seed, per: sample.per, sessions: sample.sessions, occurrences: sample.occurrences, modesDrawn: sample.modes ?? null },
    censusOfEveryOccurrence: sample.census, modes: rows,
    labels: sample.drawn.map((d) => ({ id: d.id, session: d.session, row: d.at, label: labels[d.id] })),
  }, null, 1) + '\n', 'utf8');
  console.log(`written: ${out}`);
}
