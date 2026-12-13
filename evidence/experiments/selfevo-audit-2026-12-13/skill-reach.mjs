// Read-only. C0 of the 2026-11-25 plan: after the skill-reach fix (v0.23.52),
// what share of sessions that had skills injected actually read a SKILL.md?
// Same pairing logic as the published audit (website/evidence/experiments/
// skill-reach-2026-11-25/audit.mjs); the all-time totals must match it.
//   node website/evidence/experiments/selfevo-audit-2026-12-13/skill-reach.mjs [--cutoff 2026-11-25T06:00:00Z]
import { join } from 'node:path';
import { readdirSync, readFileSync } from 'node:fs';
import { home, listSessions, readJsonl, out, clip, selfTest } from './lib.mjs';

const badInstr = selfTest();
if (badInstr.length) { out('instrument selftest FAILED: ' + badInstr.join('; ')); process.exit(2); }
const opt = (name, d) => { const i = process.argv.indexOf(name); return i >= 0 ? process.argv[i + 1] : d; };
const CUTOFF = opt('--cutoff', '2026-11-25T06:00:00Z');

const insightsDir = join(home, 'insights');
const injected = new Map();
let insightRows = 0;
for (const f of readdirSync(insightsDir).filter((x) => x.endsWith('.jsonl'))) {
  for (const l of readFileSync(join(insightsDir, f), 'utf8').split('\n')) {
    if (!l.trim()) continue;
    let j; try { j = JSON.parse(l); } catch { continue; }
    insightRows++;
    const s = j.skillsInjected;
    if (Array.isArray(s) && s.length > 0 && j.session) injected.set(String(j.session), s);
  }
}

const files = listSessions();
const tot = { found: 0, hit: 0, attempts: 0, failed: 0, injected: 0, readNames: 0 };
const per = { before: { found: 0, hit: 0, attempts: 0, failed: 0, injected: 0, readNames: 0 }, after: { found: 0, hit: 0, attempts: 0, failed: 0, injected: 0, readNames: 0 } };
const firstText = {}, models = {}, readSkills = {}, neverRead = {};
const toolNames = {}, skillArgs = {}, afterKind = {};
let afterSessions = [];
for (const [sid, skills] of injected) {
  const f = files.find((p) => p.file.includes(sid));
  if (!f) continue;
  const { rows } = readJsonl(f.file);
  const start = rows.find((r) => r && r.t === 'session/start');
  const when = String(start?.time ?? rows.find((r) => r && r.time)?.time ?? '');
  const period = when >= CUTOFF ? 'after' : 'before';
  const bucket = per[period];
  bucket.found++; tot.found++;
  let pending = [];
  let hit = false, attempts = 0, failed = 0;
  const readOk = new Set();
  let firstUser = '';
  for (const r of rows) {
    if (!r || r.__bad) continue;
    if (r.t === 'user' && !firstUser) firstUser = String(r.text ?? '');
    if (r.t === 'assistant' && Array.isArray(r.tool_calls)) {
      pending = r.tool_calls.map((c) => { let a = {}; try { a = JSON.parse(c.function?.arguments || '{}'); } catch { /* keep empty */ } return { name: c.function?.name, path: String(a.path ?? '') }; });
    } else if (r.t === 'tool' && r.name === 'read_file') {
      const c = pending.shift();
      if (c && /SKILL\.md/i.test(c.path)) {
        attempts++; bucket.attempts++; tot.attempts++;
        if (r.isError) { failed++; bucket.failed++; tot.failed++; } else {
          hit = true;
          const m = c.path.replace(/\\/g, '/').match(/skills\/(?:active\/|canary\/)?([^/]+)\/SKILL\.md/i);
          const nm = m ? m[1] : '?';
          readOk.add(nm);
          readSkills[nm] = (readSkills[nm] || 0) + 1;
        }
      }
    }
  }
  if (hit) { bucket.hit++; tot.hit++; }
  bucket.injected += skills.length; bucket.readNames += readOk.size;
  tot.injected += skills.length; tot.readNames += readOk.size;
  for (const s of skills) if (!readOk.has(s)) neverRead[s] = (neverRead[s] || 0) + 1;
  if (period === 'after') {
    const key = clip(firstUser, 60) || '(no user text)';
    firstText[key] = (firstText[key] || 0) + 1;
    models[String(start?.model ?? '?')] = (models[String(start?.model ?? '?')] || 0) + 1;
    // other channels: any tool call whose arguments name a SKILL.md or the skills folder
    const channel = {};
    for (const r of rows) {
      if (!r || r.__bad || r.t !== 'assistant' || !Array.isArray(r.tool_calls)) continue;
      for (const c of r.tool_calls) {
        toolNames[c.function?.name] = (toolNames[c.function?.name] || 0) + 1;
        const args = String(c.function?.arguments ?? '');
        if (/skill\.md|[/\\]skills[/\\]/i.test(args)) channel[c.function?.name] = (channel[c.function?.name] || 0) + 1;
      }
    }
    const kind = /^【新会话/.test(firstUser) ? 'brief' : (firstUser ? 'other' : 'none');
    const k = afterKind[kind] ??= { sessions: 0, read: 0, withSkillArgs: 0 };
    k.sessions++; if (hit) k.read++; if (Object.keys(channel).length) k.withSkillArgs++;
    for (const [n, v] of Object.entries(channel)) skillArgs[n] = (skillArgs[n] || 0) + v;
    afterSessions.push({ sid, when, model: start?.model, skills: skills.length, readOk: [...readOk], hit });
  }
}

const line = (label, b) => out(`${label}: sessions with skills injected and a transcript ${b.found}; read at least one SKILL.md ${b.hit} (${b.found ? (b.hit / b.found * 100).toFixed(1) : '-'}%); read_file calls on a SKILL.md ${b.attempts}, of which failed ${b.failed} (${b.attempts ? (b.failed / b.attempts * 100).toFixed(0) : '-'}%); skill names injected ${b.injected}, of which read back ${b.readNames} (${b.injected ? (b.readNames / b.injected * 100).toFixed(1) : '-'}%)`);
out(`insight rows ${insightRows}; sessions with skills injected ${injected.size}`);
line('ALL TIME      ', tot);
line(`before cutoff `, per.before);
line(`after  cutoff `, per.after);
out(`(cutoff ${CUTOFF})`);
if (afterSessions.length) {
  afterSessions.sort((a, b) => a.when.localeCompare(b.when));
  out(`after-cutoff sessions run ${afterSessions[0].when.slice(0, 16)} .. ${afterSessions.at(-1).when.slice(0, 16)}`);
  out('models: ' + JSON.stringify(models));
  out('most frequent first user messages (clipped):');
  for (const [k, v] of Object.entries(firstText).sort((a, b) => b[1] - a[1]).slice(0, 14)) out(`  ${String(v).padStart(4)}  ${k}`);
  out(`distinct first messages: ${Object.keys(firstText).length} over ${afterSessions.length} sessions`);
  out('after-cutoff sessions by kind of first message: ' + Object.entries(afterKind).map(([k, v]) => `${k}: ${v.sessions} sessions, read a skill body ${v.read}, any tool call naming a skill path ${v.withSkillArgs}`).join(' | '));
  out('tool calls after the cutoff whose arguments name a SKILL.md or the skills folder, by tool: ' + JSON.stringify(skillArgs));
  out('tool calls after the cutoff, by tool: ' + Object.entries(toolNames).sort((a, b) => b[1] - a[1]).slice(0, 30).map(([k, v]) => `${k}=${v}`).join(' '));
  out('skills actually read at any time (all periods), by successful read_file calls:');
  for (const [k, v] of Object.entries(readSkills).sort((a, b) => b[1] - a[1]).slice(0, 25)) out(`  ${String(v).padStart(4)}  ${clip(k, 70)}`);
  const nr = Object.entries(neverRead).sort((a, b) => b[1] - a[1]);
  out(`skill names injected but never read in their session: ${nr.length} distinct; top:`);
  for (const [k, v] of nr.slice(0, 20)) out(`  ${String(v).padStart(4)}  ${clip(k, 70)}`);
}
