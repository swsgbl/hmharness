// Read-only. What the self-evolution loop proposed and what the gate decided,
// cycle by cycle, from the production evolution log. Counts, field names and
// short redacted reason strings only.
//   node website/evidence/experiments/selfevo-audit-2026-12-13/evolution-audit.mjs [--structure]
import { join } from 'node:path';
import { readFileSync } from 'node:fs';
import { home, out, clip, safe, selfTest } from './lib.mjs';

const badInstr = selfTest();
if (badInstr.length) { out('instrument selftest FAILED: ' + badInstr.join('; ')); process.exit(2); }

const rows = readFileSync(join(home, 'evolution', 'log.jsonl'), 'utf8').split('\n').filter((l) => l.trim()).map((l) => { try { return JSON.parse(l); } catch { return null; } }).filter(Boolean);
const month = (r) => String(r.time || '').slice(0, 7);
const kindOf = (o) => String(o?.decision ?? o?.status ?? o?.kind ?? o?.type ?? o?.verdict ?? o?.action ?? o?.outcome ?? '?');

if (process.argv.includes('--structure')) {
  const union = (list, into) => { for (const o of list || []) if (o && typeof o === 'object') for (const [k, v] of Object.entries(o)) { const t = v === null ? 'null' : Array.isArray(v) ? 'array' : typeof v; into[`${k}:${t}`] = (into[`${k}:${t}`] || 0) + 1; } };
  const u = { proposals: {}, outcomes: {}, impact: {}, patchOutcomes: {} };
  let impactObjects = 0;
  for (const r of rows) {
    union(r.proposals, u.proposals);
    union(r.outcomes, u.outcomes);
    union(r.patchOutcomes, u.patchOutcomes);
    if (r.impact && typeof r.impact === 'object') { impactObjects++; union([r.impact], u.impact); }
  }
  out(`rows ${rows.length}; impact is an object in ${impactObjects}`);
  for (const [k, v] of Object.entries(u)) out(`  ${k}: ${Object.entries(v).sort((a, b) => b[1] - a[1]).map(([a, n]) => `${a}(${n})`).join(' ')}`);
  // one redacted example of each, with long strings cut
  for (const key of ['impact', 'outcomes', 'proposals']) {
    for (const r of [...rows].reverse()) {
      const v = r[key];
      if (!v || (Array.isArray(v) && !v.length)) continue;
      const shrink = (x, d) => Array.isArray(x) ? x.slice(0, 2).map((y) => shrink(y, d + 1)) : x && typeof x === 'object' ? Object.fromEntries(Object.entries(x).map(([a, b]) => [a, shrink(b, d + 1)])) : typeof x === 'string' ? clip(x, 110) : x;
      out(`  latest non-empty ${key} (${r.time}): ${clip(JSON.stringify(shrink(v, 0)), 900)}`);
      break;
    }
  }
  process.exit(0);
}

// ---- tallies
const byMonth = {};
const reasons = {};
const kinds = {};
const skillNames = {};
let cycles = 0, cyclesWithProposal = 0, proposals = 0, outcomes = 0, nonzeroImpact = 0;
let seededCasesHist = {}, memoryDistilled = {};
for (const r of rows) {
  const m = month(r) || 'unknown';
  const b = byMonth[m] ??= { cycles: 0, withProposal: 0, proposals: 0, outcomes: 0, tokens: 0, insights: 0, notes: 0 };
  b.cycles++; cycles++;
  const p = Array.isArray(r.proposals) ? r.proposals.length : Number(r.proposals) || 0;
  const o = Array.isArray(r.outcomes) ? r.outcomes.length : Number(r.outcomes) || 0;
  if (p) { b.withProposal++; cyclesWithProposal++; }
  b.proposals += p; proposals += p;
  b.outcomes += o; outcomes += o;
  b.tokens += Number(r.estTokens) || 0;
  b.insights += Number(r.insightCount) || 0;
  b.notes += Number(r.noteCount) || 0;
  const sc = String(r.seededCases ?? ''); seededCasesHist[sc.length > 40 ? `${String(r.seededCases).length} items` : sc] = (seededCasesHist[sc.length > 40 ? `${String(r.seededCases).length} items` : sc] || 0) + 1;
  memoryDistilled[String(r.memoryDistilled ?? '')] = (memoryDistilled[String(r.memoryDistilled ?? '')] || 0) + 1;
  if (r.impact && typeof r.impact === 'object' && Object.values(r.impact).some((v) => typeof v === 'number' && v > 0)) nonzeroImpact++;
  for (const x of Array.isArray(r.outcomes) ? r.outcomes : []) {
    if (!x || typeof x !== 'object') continue;
    const k = kindOf(x);
    kinds[k] = (kinds[k] || 0) + 1;
    const reason = String(x.reason ?? x.why ?? x.detail ?? x.message ?? '');
    if (reason) reasons[clip(reason, 140)] = (reasons[clip(reason, 140)] || 0) + 1;
    const nm = String(x.name ?? x.skill ?? x.id ?? '');
    if (nm) skillNames[nm] = (skillNames[nm] || 0) + 1;
  }
}
out(`cycles logged: ${cycles} over ${Object.keys(byMonth).length} months; cycles with >=1 proposal: ${cyclesWithProposal}; proposals: ${proposals}; outcome records: ${outcomes}; cycles with a non-zero impact number: ${nonzeroImpact}`);
out('month    cycles  withProposal  proposals  outcomes     estTokens   insights   notes');
for (const m of Object.keys(byMonth).sort()) { const b = byMonth[m]; out(`${m}   ${String(b.cycles).padStart(6)}   ${String(b.withProposal).padStart(11)}   ${String(b.proposals).padStart(9)}   ${String(b.outcomes).padStart(8)}   ${String(b.tokens).padStart(11)}   ${String(b.insights).padStart(8)}   ${String(b.notes).padStart(6)}`); }
out(`\noutcome kinds: ${JSON.stringify(kinds)}`);
out(`\nreasons (${Object.keys(reasons).length} distinct):`);
for (const [k, v] of Object.entries(reasons).sort((a, b) => b[1] - a[1]).slice(0, 40)) out(`  ${String(v).padStart(5)}  ${k}`);
out(`\ndistinct proposal names: ${Object.keys(skillNames).length}`);
out(`memoryDistilled values: ${JSON.stringify(memoryDistilled)}`);
out(`seededCases shapes: ${JSON.stringify(seededCasesHist)}`);
