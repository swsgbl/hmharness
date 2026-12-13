// Shared helpers for the read-only audits in this directory.
// Everything printed goes through out(), which removes every credential
// configured on the machine, seven key shapes, long opaque tokens, the
// account name and network addresses. Only counts, field names and short
// redacted shapes are ever printed.
import { createRequire } from 'node:module';
import { homedir, userInfo } from 'node:os';
import { dirname, join, sep } from 'node:path';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

// <repo>/website/evidence/experiments/selfevo-audit-2026-12-13/lib.mjs
export const repoRoot = join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..', '..');
const require = createRequire(join(repoRoot, 'package.json'));
export const gate = require(join(repoRoot, 'scripts', 'secret-gate.cjs'));
export const home = process.env.HMH_HOME || join(homedir(), '.hmharness');

let cached = null;
export function knownSecrets() {
  if (!cached) cached = [...gate.configuredSecrets(gate.localConfig(home), process.env)];
  return cached;
}

const account = String(process.env.USERNAME || process.env.USER || (() => { try { return userInfo().username; } catch { return ''; } })() || '').trim();
const USER_RE = account.length >= 3 && !/\s/.test(account) ? new RegExp(account.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'gi') : null;

// session ids and run ids are structural, never credentials: they are lifted
// out before the catch-all runs so that reports stay readable
const ID_KEEP = /\b\d{4}-\d{2}-\d{2}T\d{2}-\d{2}-\d{2}-[a-z0-9]{6}\b|\brun_\d{14}_[a-z0-9]{6}\b/g;
const EXTRA = [
  [/\b[0-9a-fA-F]{24,}\b/g, '<hex>'],
  // any run of 20+ letters/digits that mixes both, unless it is a dated name
  [/\b(?![A-Za-z0-9_-]*\d{4}-\d{2}-\d{2})(?=[A-Za-z0-9_-]*[A-Za-z])(?=[A-Za-z0-9_-]*\d)[A-Za-z0-9_-]{20,}\b/g, '<tok>'],
  [/\b\d{1,3}(?:\.\d{1,3}){3}\b/g, '<ip>'],
  [/[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g, '<email>'],
];

export function safe(text) {
  let out = gate.redact(String(text), knownSecrets());
  if (USER_RE) out = out.replace(USER_RE, '<user>');
  const kept = [];
  out = out.replace(ID_KEEP, (m) => { kept.push(m); return `\u0000${kept.length - 1}\u0000`; });
  for (const [re, label] of EXTRA) out = out.replace(re, label);
  return out.replace(/\u0000(\d+)\u0000/g, (_, i) => kept[Number(i)]);
}

export function clip(text, n = 160) {
  const s = String(text ?? '').replace(/\s+/g, ' ').trim();
  return s.length > n ? s.slice(0, n) + '…' : s;
}

export function out(...args) {
  console.log(...args.map((a) => (typeof a === 'string' ? safe(a) : a)));
}

export function tally(map, top = 40) {
  return [...Object.entries(map)].sort((a, b) => b[1] - a[1]).slice(0, top).map(([k, v]) => `${k}=${v}`).join(' | ');
}

export function listSessions(root = home) {
  const base = join(root, 'sessions');
  const files = [];
  const walk = (dir, depth) => {
    let entries;
    try { entries = readdirSync(dir, { withFileTypes: true }); } catch { return; }
    for (const e of entries) {
      const p = join(dir, e.name);
      if (e.isDirectory()) { if (depth < 4) walk(p, depth + 1); continue; }
      if (!e.name.endsWith('.jsonl')) continue;
      let st;
      try { st = statSync(p); } catch { continue; }
      const rel = p.slice(base.length + 1).split(sep).join('/');
      const m = rel.match(/^(\d{4})\/(\d{2})\/(\d{2})\//);
      files.push({ file: p, rel, date: m ? `${m[1]}-${m[2]}-${m[3]}` : 'unknown', size: st.size, mtimeMs: st.mtimeMs });
    }
  };
  walk(base, 0);
  return files.sort((a, b) => a.rel.localeCompare(b.rel));
}

export function readJsonl(file) {
  const rows = [];
  let bad = 0;
  for (const l of readFileSync(file, 'utf8').split('\n')) {
    if (!l.trim()) continue;
    let j;
    try { j = JSON.parse(l); } catch { bad++; rows.push({ __bad: true }); continue; }
    rows.push(j);
  }
  return { rows, bad };
}

export function pickEven(items, n) {
  if (items.length <= n) return items;
  const step = items.length / n;
  return Array.from({ length: n }, (_, i) => items[Math.floor(i * step)]);
}

// Instrument self-test: synthetic samples built at runtime from pieces that
// are not credentials must not survive out(); plain words, structural ids and
// a dated name must.
export function selfTest() {
  const piece = 'qZ7' + 'wL3';
  const sampleSk = 'sk-' + piece.repeat(6);
  const sampleZp = 'ab12'.repeat(8) + '.' + 'Cd34'.repeat(4);
  const sampleMid = 'Zq7' + 'Lm4' + 'Tp9' + 'Xw2'.repeat(6); // 27 characters
  const sampleShort = 'aB3' + 'dEf7' + 'hJ9k' + 'Lm1'; // 14 characters: below every shape, only a configured-key match can catch it
  const sessionId = '2026-12-05T12-00-14-ab12cd', runId = 'run_20261205120014_ef3456';
  const dated = 'skill-reach-2099-01-02';
  const probe = `${sampleSk} ${sampleZp} ${sampleMid} account ${account || 'nobody'} at 10.0.0.5 ordinary words stay ${sessionId} ${runId} ${dated}`;
  const got = safe(probe);
  const bad = [];
  for (const [name, s] of [['sk-shape', sampleSk], ['zhipu-shape', sampleZp], ['opaque-27', sampleMid]]) if (got.includes(s)) bad.push(`${name} survived`);
  if (!got.includes('sk-[REDACTED]')) bad.push('sk shape not labelled');
  if (USER_RE && got.includes(account)) bad.push('account name survived');
  if (got.includes('10.0.0.5')) bad.push('address survived');
  if (!got.includes('ordinary words stay')) bad.push('plain text was damaged');
  for (const [name, s] of [['session id', sessionId], ['run id', runId], ['dated name', dated]]) if (!got.includes(s)) bad.push(`${name} was damaged`);
  // a configured secret passed by name is removed even when no shape knows it
  const masked = gate.redact(`x ${sampleShort} y`, [sampleShort]);
  if (masked.includes(sampleShort) || !masked.includes('[REDACTED:key]')) bad.push('configured-key redaction does not work');
  return bad;
}

// only when this file is the entry point: a script that takes the same flag
// runs selfTest() itself (the shared block once answered for a test that
// had not run)
const isEntryPoint = process.argv[1] && import.meta.url.endsWith(process.argv[1].replace(/\\/g, '/').split('/').pop());
if (isEntryPoint && process.argv.includes('--selftest')) {
  out(selfTest().length ? 'SELFTEST FAILED' : 'selftest ok: built samples, the account name and an address are removed; plain words and structural ids stay');
  process.exit(selfTest().length ? 1 : 0);
}
