// Pure feature extractor for one session transcript (the records of a
// sessions/**/<id>.jsonl file). No I/O. Every detector is pinned by the
// self-test in session-mine.mjs on a synthetic transcript whose features are
// known by construction.
export const VALVE = [
  ['interrupted', /^Task interrupted by user at turn/],
  ['idle', /^Agent appears stuck:/],
  ['turn-valve', /^Turn limit reached \(/],
  ['token-valve', /^Token budget limit reached/],
];
const VERIFY_TOOLS = new Set(['run_tests', 'harmony_build', 'harmony_toolchain_check', 'lsp_diagnostics', 'harmony_sign']);
const TEST_LIKE = /\b(tests?\b|tsc|typecheck|lint|build|hvigorw?|node --check|vitest|jest|pytest|npm run|check)/i;
const EDIT_TOOLS = new Set(['edit_file', 'write_file']);
const CLAIM = /(验证|已测试|测试通过|自测|test(?:ed|s? pass|s passed)|verified|passes|all green|通过校验|确认无(?:误|问题))/i;
const INJECT = /^\[(?:intent only|empty reply)\]/;

export function normalise(text) {
  return String(text ?? '')
    .replace(/https?:\/\/\S+/g, '<url>')
    .replace(/[A-Za-z]:[\\/][^\s"'`|]+/g, '<path>')
    .replace(/\/[^\s"'`|]{12,}/g, '<path>')
    .replace(/\b\d+(\.\d+)?\b/g, 'N')
    .replace(/\s+/g, ' ')
    .trim();
}

const parseArgs = (c) => { try { return JSON.parse(c?.function?.arguments || '{}'); } catch { return {}; } };
const headOf = (name, a) => normalise(String(a?.command ?? a?.path ?? a?.cmd ?? a?.query ?? JSON.stringify(a ?? {}))).slice(0, 90);

export function analyse(rows) {
  const f = {
    calls: 0, byTool: {}, errByTool: {}, errors: [], dedup: 0, gate: 0, declined: 0, truncated: 0,
    approvals: 0, approvalsDeclined: 0, users: 0, guardNotes: 0, edits: 0, mojibake: 0,
    cmdAfterLastEdit: false, verifyAfterLastEdit: false, testLikeAfterLastEdit: false, finalClaims: false,
    repeats: 0, maxRepeat: 0, repeatShapes: new Map(), maxReread: 0, rereadShapes: new Map(),
    end: 'no-final', batchMs: [], slow: [], firstUser: '', model: '', when: '', assistantText: 0,
  };
  const seen = new Map();
  const reads = new Map();
  let pending = [];
  let batchStart = null, batchHead = '';
  let injectedPending = false;
  for (const r of rows) {
    if (!r || r.__bad) continue;
    if (r.t === 'session/start') { f.model = String(r.model ?? ''); f.when = String(r.time ?? ''); continue; }
    if (r.t === 'user') {
      f.users++;
      if (INJECT.test(String(r.text ?? ''))) f.guardNotes++;
      if (!f.firstUser) f.firstUser = String(r.text ?? '');
      continue;
    }
    if (r.t === 'assistant') {
      if (Array.isArray(r.tool_calls) && r.tool_calls.length) {
        batchStart = Date.parse(r.time); batchHead = '';
        pending = r.tool_calls.map((c) => { const a = parseArgs(c); return { name: c?.function?.name, args: a, key: String(c?.function?.name) + ':' + JSON.stringify(a) }; });
        for (const c of pending) {
          f.calls++;
          f.byTool[c.name] = (f.byTool[c.name] || 0) + 1;
          const n = (seen.get(c.key) || 0) + 1; seen.set(c.key, n);
          if (n > 1) { f.repeats++; if (n > f.maxRepeat) f.maxRepeat = n; const shape = `${c.name} ${headOf(c.name, c.args)}`; f.repeatShapes.set(shape, (f.repeatShapes.get(shape) || 0) + 1); }
          if (c.name === 'read_file') { const p = String(c.args?.path ?? '?'); const k = (reads.get(p) || 0) + 1; reads.set(p, k); if (k > f.maxReread) f.maxReread = k; }
        }
      } else f.assistantText++;
      continue;
    }
    if (r.t === 'approval') { f.approvals++; if (r.granted === false) f.approvalsDeclined++; continue; }
    if (r.t === 'tool') {
      const c = pending.shift();
      const name = r.name ?? c?.name ?? '?';
      const o = String(r.output ?? '');
      if (r.isError) { f.errByTool[name] = (f.errByTool[name] || 0) + 1; const t = normalise(o).slice(0, 130); f.errors.push(`${name}: ${t}`); }
      if (o.startsWith('[you already ran')) f.dedup++;
      if (o.startsWith('[action gate]')) f.gate++;
      if (o.startsWith('User declined this action')) f.declined++;
      if (o.endsWith('...[truncated]')) f.truncated++;
      // U+FFFD: bytes that were not valid in the encoding the output was read as
      if (o.includes('�')) f.mojibake++;
      if (c && EDIT_TOOLS.has(c.name)) { f.edits++; f.cmdAfterLastEdit = false; f.verifyAfterLastEdit = false; f.testLikeAfterLastEdit = false; }
      if (c && !r.isError && f.edits > 0) {
        if (c.name === 'run_command' || VERIFY_TOOLS.has(c.name)) f.cmdAfterLastEdit = true;
        if (VERIFY_TOOLS.has(c.name) || (c.name === 'run_command' && TEST_LIKE.test(String(c.args?.command ?? '')))) f.testLikeAfterLastEdit = true;
        if (VERIFY_TOOLS.has(c.name)) f.verifyAfterLastEdit = true;
      }
      if (batchStart !== null && Number.isFinite(batchStart) && r.time) {
        const ms = Date.parse(r.time) - batchStart;
        if (Number.isFinite(ms) && ms >= 0) { f.batchMs.push(ms); const h = headOf(name, c?.args); if (h.length > batchHead.length) batchHead = h; }
      }
      continue;
    }
    if (r.t === 'final') {
      const text = String(r.text ?? '');
      const hit = VALVE.find(([, re]) => re.test(text));
      f.end = hit ? hit[0] : 'done';
      if (CLAIM.test(text) && !hit) f.finalClaims = true;
      if (batchStart !== null) { const ms = f.batchMs.length ? f.batchMs.at(-1) : null; if (ms !== null && ms > 60_000) f.slow.push({ ms, head: batchHead }); batchStart = null; }
      continue;
    }
  }
  // a run that never reached a final record: the last batch's wait, if long
  if (batchStart !== null && f.batchMs.length) { const ms = f.batchMs.at(-1); if (ms > 60_000) f.slow.push({ ms, head: batchHead }); }
  for (const [p, k] of reads) if (k >= 4) f.rereadShapes.set(normalise(p).slice(0, 90), k);
  return f;
}

export const kindOf = (firstUser) => (/^【新会话/.test(firstUser) ? 'brief' : firstUser ? 'other' : 'none');
export const top = (map, n) => (map instanceof Map ? [...map] : Object.entries(map)).sort((a, b) => b[1] - a[1]).slice(0, n);
export const quant = (arr, f) => { const a = [...arr].sort((x, y) => x - y); return a.length ? a[Math.min(a.length - 1, Math.floor(f * a.length))] : 0; };
