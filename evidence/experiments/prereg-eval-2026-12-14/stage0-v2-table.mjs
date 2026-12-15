// Stage 0 of the pre-registered evaluation, second version (24 tasks: the nine new ones run by this launch,
// the fifteen read from the first round's records), read from stage0-v2-runs-2026-12-15.json, the probes in
// stage0-v2-connectivity-2026-12-15.log and the lines of stage0-v2-launch-2026-12-15.log - no number here is
// typed by hand. It is stage0-table.mjs with the gate of this launch read in its own form, and with the first
// round's records checked against the copy that was published with them.
//   node stage0-v2-table.mjs             prints the reading
//   node stage0-v2-table.mjs --check     and fails if a line of it is not in stage0-v2.md word for word
//   node stage0-v2-table.mjs --selftest  how a probe line, the gate record and the first-round check are read
// Times are given as UTC+8; the logs keep UTC.
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const NULL_RUNS = 5; // PREREG_NULL_RUNS, packages/evolution/src/prereg.ts
const MAX_ATTEMPTS = 3; // a run whose this many attempts were all lost is void: MAX_ATTEMPTS, packages/evolution/src/prereg-run.ts
const MIN_TASKS = 10; // PREREG_MIN_TASKS, the same file

/** One probe line of the connectivity log: { at, kind } - ok, out (the endpoint out of reach from node and curl), none (nothing reachable), node / curl / neutral (that side alone failed). Any other line: null. */
export const probeOf = (line) => {
  // a failed curl result has a space in it ("000(exit 28)/6020ms"), so each result is read up to the next label
  const m = /^(\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d)\.\d+Z node: amd (.+?), neutral (.+?) \| curl: amd (.+?), neutral (\S+)/.exec(line);
  if (!m) return null;
  const [, stamp, nodeAmd, nodeNeutral, curlAmd, curlNeutral] = m;
  const nodeBad = /^ERR/.test(nodeAmd), curlBad = /^0/.test(curlAmd), neutralBad = /^ERR/.test(nodeNeutral) || /^0/.test(curlNeutral);
  const kind = nodeBad && curlBad ? (neutralBad ? 'none' : 'out') : nodeBad ? 'node' : curlBad ? 'curl' : neutralBad ? 'neutral' : 'ok';
  return { at: Date.parse(`${stamp}Z`), kind };
};

/** The stretches in which the endpoint was out of reach from node and curl, in a row. */
export const outagesOf = (probes) => {
  const out = [];
  let open = null;
  for (const p of probes.filter(Boolean)) {
    const outOfReach = p.kind === 'out' || p.kind === 'none';
    if (outOfReach) {
      open ??= { from: p.at, to: p.at, probes: 0, nothing: 0 };
      open.to = p.at;
      open.probes++;
      if (p.kind === 'none') open.nothing++;
    } else if (open) {
      out.push(open);
      open = null;
    }
  }
  if (open) out.push(open);
  return out;
};

const local = (ms) => new Date(ms + 8 * 3_600_000).toISOString().slice(11, 19);
const day = (ms) => new Date(ms + 8 * 3_600_000).toISOString().slice(5, 10);
const n = (x) => x.toLocaleString('en-US');
const minutes = (ms) => { const s = Math.round(ms / 1000); return `${Math.floor(s / 60)} 分 ${s % 60} 秒`; };
const median = (xs) => { const a = [...xs].sort((x, y) => x - y); const m = a.length >> 1; return a.length ? (a.length % 2 ? a[m] : (a[m - 1] + a[m]) / 2) : null; };

/** The gate record of this launch (launch-v2-precheck): the commit on the second line, and the lines that begin with each check - kept whole. */
export const instrumentOf = (text) => {
  const lines = String(text ?? '').replace(/\r\n/g, '\n').split('\n');
  const line = (start) => lines.find((l) => l.startsWith(start)) ?? null;
  return {
    commit: /^[0-9a-f]{40}$/.exec(lines[1] ?? '')?.[0] ?? '没有记录',
    packages: line('OK   packages/ against'),
    tasks: line('OK   tasks/agentic against'),
    fingerprint: line('OK   fingerprint(tasks/agentic)'),
    records: line("OK   the first round's records:"),
    ready: lines.includes('LAUNCH-V2-READY'),
    above: /node_modules at or above it: (\d+)/.exec(text ?? '')?.[1] ?? null,
  };
};

/** Whether the first round's records are in this bundle as they were published: by task, run and attempt, the whole record. `fresh` counts the records of this launch - those no published record has the key of. */
export const firstRoundIn = (runs, published) => {
  const keyOf = (r) => `${r.task}#${r.run}/${r.attempt}`;
  const byKey = new Map(runs.map((r) => [keyOf(r), r]));
  const publishedKeys = new Set(published.map(keyOf));
  let same = 0; const differing = [];
  for (const r of published) {
    const mine = byKey.get(keyOf(r));
    if (mine && JSON.stringify(mine) === JSON.stringify(r)) same++; else differing.push(`${r.task}#${r.run}`);
  }
  return { same, differing, fresh: runs.filter((r) => !publishedKeys.has(keyOf(r))) };
};

/** The lines of the launch log that carry a reading: kept whole, each begins as the orchestrator wrote it. */
export const launchLines = (text) => String(text ?? '').replace(/\r\n/g, '\n').split('\n')
  .map((l) => l.trim()).filter((l) => /^(headroom |spent so far: |the null arm: |stage 1 at that price: |instrument faults on record: |done: |exit=)/.test(l));

/** How long the judged runs of the null arm took, and how many of them ended at the task's time limit (durationMs and reason, as the orchestrator wrote them). */
export const timed = (rows, label) => {
  const judgedRows = rows.filter((r) => r.stage === 0 && r.arm === 'control' && r.passed != null);
  const atLimit = judgedRows.filter((r) => r.reason === 'timeout');
  const d = judgedRows.map((r) => r.durationMs).filter((x) => typeof x === 'number').sort((a, b) => a - b);
  return `${label}:有判定的运行 ${judgedRows.length} 次,到了题目时间上限的 ${atLimit.length} 次${atLimit.length ? `(${atLimit.map((r) => `${r.task} 第 ${r.run + 1} 次`).join('、')})` : ''};每次中位 ${(median(d) / 60_000).toFixed(1)} 分钟,最长 ${(d.at(-1) / 60_000).toFixed(1)} 分钟,超过 25 分钟的 ${d.filter((x) => x > 25 * 60_000).length} 次。`;
};

export const read = ({ instrument, plan, verdict, runs, pauses, endedAt }, probeLines, launch, published) => {
  const control = runs.filter((r) => r.stage === 0 && r.arm === 'control');
  const judged = control.filter((r) => r.passed != null);
  const faults = control.filter((r) => r.fault !== undefined);
  const tasks = [...verdict.tasks.map((t) => t.task)].sort();
  const lost = {}; // fault records by task and run
  for (const r of faults) lost[`${r.task}#${r.run}`] = (lost[`${r.task}#${r.run}`] ?? 0) + 1;
  const judgedKeys = new Set(judged.map((r) => `${r.task}#${r.run}`));
  const voids = Object.entries(lost).filter(([k, c]) => c >= MAX_ATTEMPTS && !judgedKeys.has(k));
  const classOf = (j, p) => (j <= 0 ? '没跑' : p === j ? '天花板' : p === 0 ? '地板' : '中间');
  const lines = [];
  const gate = instrumentOf(instrument);
  lines.push(`仪器:运行宿主的提交 \`${gate.commit}\`(INSTRUMENT.txt);题集指纹 \`${plan.tasks}\`;种子 ${plan.seed};模型 ${plan.model}。`);
  lines.push(`发跑前的闸(INSTRUMENT.txt 的原话;${gate.ready ? 'LAUNCH-V2-READY' : '没有 LAUNCH-V2-READY 这一行'}):${[gate.packages, gate.tasks, gate.fingerprint, gate.records].map((l) => l ?? '没有这一行的记录').join(';')};输出目录上方的 \`node_modules\` ${gate.above ?? '没有记录'} 个。`);
  // the table stands on its own, with an empty line above it, whatever renders the page
  lines.push('');
  lines.push('| 题 | 有判定 / 计划 | 通过 | 类别 | 作废的运行 | 故障 | token |');
  lines.push('| --- | --- | --- | --- | --- | --- | --- |');
  for (const task of tasks) {
    const j = judged.filter((r) => r.task === task), p = j.filter((r) => r.passed === true).length;
    const v = voids.filter(([k]) => k.startsWith(`${task}#`)).length;
    const f = faults.filter((r) => r.task === task).length;
    lines.push(`| ${task} | ${j.length} / ${NULL_RUNS} | ${p} | ${classOf(j.length, p)} | ${v} | ${f} | ${n(j.reduce((s, r) => s + r.tokens, 0))} |`);
  }
  const passes = judged.filter((r) => r.passed === true).length;
  const classes = tasks.map((t) => classOf(judged.filter((r) => r.task === t).length, judged.filter((r) => r.task === t && r.passed === true).length));
  lines.push(`有判定 ${judged.length} 次(计划 ${tasks.length * NULL_RUNS} 次),其中通过 ${passes} 次。`);
  const instrumentFaults = runs.filter((r) => r.fault === 'instrument').length;
  lines.push(`故障 ${faults.length} 次:供应商 ${faults.length - instrumentFaults} 次,仪器 ${instrumentFaults} 次;作废的运行 ${voids.length} 次(${MAX_ATTEMPTS} 次尝试都断,不再重取)。`);
  lines.push(`token:${n(runs.reduce((s, r) => s + (typeof r.tokens === 'number' ? r.tokens : 0), 0))};有判定的运行每次中位 ${n(Math.round(median(judged.map((r) => r.tokens))))} token。`);
  lines.push(`类别:天花板 ${classes.filter((c) => c === '天花板').length} 道,地板 ${classes.filter((c) => c === '地板').length} 道,中间 ${classes.filter((c) => c === '中间').length} 道,没跑 ${classes.filter((c) => c === '没跑').length} 道。`);
  // the same records, read a second time: by this script and by the orchestrator that wrote the verdict
  const asTheOrchestratorSays = { '没跑': 'unrun', '天花板': 'ceiling', '地板': 'floor', '中间': 'middle' };
  const differs = verdict.tasks.filter((t) => asTheOrchestratorSays[classOf(judged.filter((r) => r.task === t.task).length, judged.filter((r) => r.task === t.task && r.passed === true).length)] !== t.class).map((t) => t.task);
  lines.push(differs.length || verdict.tasks.length !== tasks.length ? `这里的类别读法与编排器写下的不一致:${differs.join(', ') || '题数不同'}。` : `这里的类别读法与编排器写下的逐道一致(${verdict.tasks.length} 道)。`);
  lines.push(`结论(编排器写下的原话):\`${verdict.verdict}\` - ${verdict.reason}。`);
  const h = verdict.headroom;
  lines.push(`余量(编排器写下的):通过率 ${h.passRate.toFixed(4)}(${passes} / ${judged.length}),单侧 80% 置信上界 ${h.upperBound.toFixed(4)},余量 ${(h.headroom * 100).toFixed(1)} 个点 - ${h.enough ? '够' : '不够'} 30 个点。`);
  lines.push(`阶段 1 要至少 ${MIN_TASKS} 道「中间」的题;编排器点名的 ${verdict.kept.length} 道:${verdict.kept.join('、')}。`);
  for (const l of launchLines(launch)) lines.push(`编排器收尾的原话:${l}`);
  // the first round's records, against the copy published with its page; and what this launch added
  if (published) {
    const first = firstRoundIn(runs, published.runs);
    lines.push(first.differing.length ? `第一轮的 ${published.runs.length} 条记录在这里有 ${first.same} 条与已发布的逐字相同,不同的:${first.differing.slice(0, 5).join(', ')}${first.differing.length > 5 ? ', …' : ''}。`
      : `第一轮的 ${published.runs.length} 条记录原样在这个文件里,与已发布的那一份逐条相同。`);
    const fj = first.fresh.filter((r) => r.stage === 0 && r.arm === 'control' && r.passed != null);
    const ff = first.fresh.filter((r) => r.stage === 0 && r.arm === 'control' && r.fault !== undefined);
    lines.push(`这一轮新跑 ${first.fresh.length} 条:有判定 ${fj.length} 次,通过 ${fj.filter((r) => r.passed === true).length} 次,故障 ${ff.length} 次(仪器 ${first.fresh.filter((r) => r.fault === 'instrument').length} 次),token ${n(first.fresh.reduce((s, r) => s + (typeof r.tokens === 'number' ? r.tokens : 0), 0))}。`);
    lines.push(timed(first.fresh, '这一轮的时长'));
    // the runs that ended at the task's time limit: did the model work slowly, or wait on something? Its token
    // rate against the median of the task's other judged runs says which (a low one is a run that was waiting)
    const rate = (r) => r.tokens / (r.durationMs / 60_000);
    const fresh = first.fresh;
    lines.push(`到上限的运行,token 消耗速率对同题的中位:${fresh.filter((r) => r.reason === 'timeout' && typeof r.durationMs === 'number').map((r) => `${r.task} 第 ${r.run + 1} 次 ${Math.round(rate(r) / 1000)}k 对 ${Math.round(median(fresh.filter((x) => x.task === r.task && x.reason !== 'timeout').map(rate)) / 1000)}k`).join(';')}(每分钟)。`);
    // what the judged failures of this launch look like: the held-out and the visible counts the judge wrote
    lines.push('');
    lines.push('| 题 | 第几次 | 真值 | 可见 | 判题器记的原因 |');
    lines.push('| --- | --- | --- | --- | --- |');
    const why = { assertion: '断言', 'timed-out': '判定超时', 'did-not-run': '测试没能跑起来' };
    for (const r of fresh.filter((x) => x.passed === false)) {
      lines.push(`| ${r.task} | ${r.run + 1} | ${r.judge ? `${r.judge.truthPass} / ${r.judge.truthTotal}` : '—'} | ${r.judge ? `${r.judge.visiblePass} / ${r.judge.visibleTotal}` : '—'} | ${r.reason === 'timeout' ? '运行到了题目的时间上限' : why[r.judge?.reason] ?? r.judge?.reason} |`);
    }
  }
  // what a run cost, with the faults and the void attempts spread over the runs that were judged; and stage 1 at that price
  const total = runs.reduce((s, r) => s + (typeof r.tokens === 'number' ? r.tokens : 0), 0);
  const faultEvery = faults.length ? `每 ${(judged.length / faults.length).toFixed(1)} 次有判定的运行有 1 次` : '一次也没有';
  lines.push(`阶段 0 实测(两轮合计):有判定的运行 ${judged.length} 次,每次中位 ${n(Math.round(median(judged.map((r) => r.tokens))))} token;连同故障与作废的尝试,一共花了 ${n(total)} token,摊到每次有判定的运行是 ${n(Math.round(total / judged.length))} token;故障 ${faults.length} 次(供应商 ${faults.length - instrumentFaults} 次、仪器 ${instrumentFaults} 次;${faultEvery})。`);
  lines.push(`按摊算,阶段 1(编排器点名的 ${verdict.kept.length} 道、两条臂、每臂 ${NULL_RUNS} 次,共 ${verdict.kept.length * 2 * NULL_RUNS} 次)约 ${n(Math.round((total / judged.length) * verdict.kept.length * 2 * NULL_RUNS))} token;编排器那一行是按中位算的。`);
  lines.push(timed(runs, '两轮合计的时长'));
  const pausesOfNote = pauses.filter((l) => / (paused|resumed): /.test(l));
  lines.push(`守卫:暂停 ${pausesOfNote.filter((l) => l.includes(' paused: ')).length} 次,续跑 ${pausesOfNote.filter((l) => l.includes(' resumed: ')).length} 次。被暂停截断的尝试没有记录,它花掉的 token 不在上面的数里。`);
  lines.push(`结束(守卫记录的原话):${pauses.find((l) => / stage 0 has ended/.test(l)) ?? '没有这一行'}`);
  const outages = outagesOf(probeLines.map(probeOf));
  lines.push(outages.length ? `端点不通(从 node 与 curl 都不通)共 ${outages.length} 阵:${outages.map((o) => `${day(o.from)} ${local(o.from)}–${local(o.to)}(${minutes(o.to - o.from)}${o.nothing ? `,其中 ${o.nothing} 次探测连对照站点也不通` : ''})`).join(';')}。` : '端点不通:一次也没有记到。');
  return lines;
};

if (process.argv.includes('--selftest')) {
  let wrong = 0;
  const expect = (got, want, what) => { const ok = JSON.stringify(got) === JSON.stringify(want); if (!ok) wrong++; console.log(`${ok ? 'ok  ' : 'NOT AS EXPECTED  '}${what}${ok ? '' : `: got ${JSON.stringify(got)}`}`); };
  // probe lines as the recorder really wrote them
  expect(probeOf('2026-12-14T17:33:42.202Z node: amd 401/320ms, neutral 200/50ms | curl: amd 401/314ms, neutral 200/84ms')?.kind, 'ok', 'a probe that reached both');
  expect(probeOf('2026-12-14T17:22:42.588Z node: amd ERR:TimeoutError/6000ms, neutral 200/61ms | curl: amd 000(exit 28)/6020ms, neutral 200/101ms')?.kind, 'out', 'the endpoint out of reach from node and curl');
  expect(probeOf('2026-12-15T12:29:23.008Z logger started (node v24.23.0)'), null, 'the first line is not a probe');
  const t0 = Date.parse('2026-12-14T17:00:00Z');
  const at = (kind, s) => ({ at: t0 + s * 1000, kind });
  expect(outagesOf([at('ok', 0), at('out', 20), at('none', 50), at('ok', 110)]), [{ from: t0 + 20e3, to: t0 + 50e3, probes: 2, nothing: 1 }], 'one closed stretch');
  expect(outagesOf([at('ok', 0), at('out', 20)]), [{ from: t0 + 20e3, to: t0 + 20e3, probes: 1, nothing: 0 }], 'a stretch still open at the end');
  // the gate record in its own form, and a record that lacks a gate
  const sha = (c) => c.repeat(40);
  const full = instrumentOf(`=== launch 2026/12/15 周二 20:29:46.11 \n${sha('a')}\nOK   the checkout that will run: G:\\\\x at ${sha('a')}\nOK   packages/ against b88962d: 1 path(s) differ, 1 of them test files or version numbers\nOK   tasks/agentic against b88962d: 68 path(s) differ, every one under a directory of the nine\nOK   fingerprint(tasks/agentic) = e23162e964e4ae89 over 24 task directories (want e23162e964e4ae89 over 24)\nOK   the first round's records: 82 lines, 46,782,178 tokens on them (want 82, 46,782,178)\nLAUNCH-V2-READY\nG:\\\\out: node_modules at or above it: 0\n`);
  expect([full.commit, full.ready, full.above, full.packages, full.tasks], [sha('a'), true, '0', 'OK   packages/ against b88962d: 1 path(s) differ, 1 of them test files or version numbers', 'OK   tasks/agentic against b88962d: 68 path(s) differ, every one under a directory of the nine'], 'the gate of a launch that was ready');
  expect([instrumentOf('').commit, instrumentOf('').ready, instrumentOf('').packages, instrumentOf('').above], ['没有记录', false, null, null], 'no record at all');
  // the first round's records against the published copy: a the same, b changed, c missing, d new in this launch
  const rec = (task, run, passed, tokens) => ({ task, run, attempt: 0, stage: 0, arm: 'control', passed, tokens });
  const published = { runs: [rec('a', 0, true, 1), rec('b', 1, false, 2), rec('c', 2, true, 3)] };
  expect(firstRoundIn([rec('b', 1, true, 2), rec('d', 0, false, 9), rec('a', 0, true, 1)], published.runs), { same: 1, differing: ['b#1', 'c#2'], fresh: [rec('d', 0, false, 9)] }, 'one the same, one changed, one missing, one new');
  expect(firstRoundIn([rec('a', 0, true, 1), rec('b', 1, false, 2), rec('c', 2, true, 3)], published.runs), { same: 3, differing: [], fresh: [] }, 'all the same');
  // durations: a run at the time limit, one over 25 minutes, and a record with no judgement (a fault) left out
  expect(timed([rec('t', 0, true, 1), { ...rec('t', 1, false, 2), reason: 'timeout', durationMs: 1_800_000 }, { ...rec('t', 2, true, 3), durationMs: 60_000 }, rec('f', 3, undefined, 9)], 'x'),
    'x:有判定的运行 3 次,到了题目时间上限的 1 次(t 第 2 次);每次中位 15.5 分钟,最长 30.0 分钟,超过 25 分钟的 1 次。', 'durations');
  // the launch log's lines of reading, and only those
  expect(launchLines('=== stage0-v2 2026/12/15 周二 20:30:03.28 \nbaseline-outage-stop control 0 attempt 0: PASS (truth 7/7, visible 3/3; final) 75191 tokens\n\nheadroom 32.9% (the null arm\'s upper bound 0.671 over 119 runs)\nspent so far: 78901354 tokens in stage 0, 0 in stage 1\nexit=0 \n'),
    ['headroom 32.9% (the null arm\'s upper bound 0.671 over 119 runs)', 'spent so far: 78901354 tokens in stage 0, 0 in stage 1', 'exit=0'], 'the lines of reading, trimmed');
  console.log(wrong ? `SELFTEST-NOT-OK (${wrong})` : 'SELFTEST-OK');
  process.exit(wrong ? 1 : 0);
}

const bundle = JSON.parse(readFileSync(join(here, 'stage0-v2-runs-2026-12-15.json'), 'utf8'));
const published = JSON.parse(readFileSync(join(here, 'stage0-runs-2026-12-14.json'), 'utf8'));
const lines = read(bundle, readFileSync(join(here, 'stage0-v2-connectivity-2026-12-15.log'), 'utf8').split('\n'), readFileSync(join(here, 'stage0-v2-launch-2026-12-15.log'), 'utf8'), published);
if (process.argv.includes('--check')) {
  const page = readFileSync(join(here, 'stage0-v2.md'), 'utf8').replace(/\r\n/g, '\n');
  const missing = lines.filter((l) => l && !page.includes(l));
  for (const l of missing) console.log(`NOT IN stage0-v2.md: ${l}`);
  console.log(missing.length ? 'stage0-v2.md DIFFERS FROM THE RECORDS' : `stage0-v2.md: ${lines.length} lines read back from the records, each word for word`);
  process.exit(missing.length ? 1 : 0);
}
console.log(lines.join('\n'));
