// Carry labels from earlier samples to a later one when the detectors only
// stopped flagging: every session still flagged was in an earlier sample and
// was read for it, and the label is about the session, not about the detector.
// A session no earlier sample holds stops this: it has no label and must be
// read. Only the labels are written: no excerpt, no session.
//
//   node precision-carry.mjs <sample 1> <labels 1> [<sample 2> <labels 2> …] -- <sample after> <labels after>
import { readFile, writeFile } from 'node:fs/promises';
import { basename } from 'node:path';

const cut = process.argv.indexOf('--');
if (cut < 0 || process.argv.length - cut - 1 !== 2 || (cut - 2) % 2) {
  console.error('usage: precision-carry.mjs <sample> <labels> [<sample> <labels> …] -- <sample after> <labels after>');
  process.exit(2);
}
const pairs = process.argv.slice(2, cut), [afterS, outL] = process.argv.slice(cut + 1);
const load = async (file) => { const x = JSON.parse(await readFile(file, 'utf8')); return Array.isArray(x) ? x : x.drawn; };
const sources = [];
for (let i = 0; i < pairs.length; i += 2) {
  const labels = JSON.parse(await readFile(pairs[i + 1], 'utf8'));
  sources.push({ name: basename(pairs[i]), labels, by: new Map((await load(pairs[i])).map((it) => [`${it.mode}:${it.session}`, labels[it.id]])) });
}
const after = await load(afterS);
const last = sources[sources.length - 1].labels;
const out = {
  _about: `${last._about} These were carried from the samples of the rounds before: between those rounds and this one the detectors only stopped flagging, so every session still flagged had been read, and the label is about the session.`,
  _reasons: Object.assign({}, ...sources.map((s) => s.labels._reasons ?? {})),
  _notes: Object.assign({}, ...sources.map((s) => s.labels._notes ?? {})),
  // for each mode, the sample its labels were read for
  _carried: {},
};
const missing = [];
for (const it of after) {
  const found = sources.map((s) => [s.by.get(`${it.mode}:${it.session}`), s.name]).find(([label]) => label);
  if (!found) missing.push(`${it.id} (${it.session})`);
  else { out[it.id] = found[0]; out._carried[it.mode] = found[1]; }
}
if (missing.length) {
  console.error(`no label to carry for: ${missing.join(', ')}`);
  process.exit(1);
}
await writeFile(outL, JSON.stringify(out, null, 2) + '\n', 'utf8');
console.log(`${after.length} labels carried to ${outL} from ${sources.length} samples`);
