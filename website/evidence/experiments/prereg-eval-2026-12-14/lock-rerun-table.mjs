// The re-run of lock-being-rewritten (protocol v3, docs/research/prereg-eval-protocol-v3-2026-12-16.md), read
// from the records in lock-rerun-runs-2026-12-16.json and the probes in lock-rerun-connectivity-2026-12-16.log -
// no number here is typed by hand. It is stage0-v2-table.mjs's way of reading, with this launch's gate read in its
// own form and this launch's own runs told apart from the 122 records carried in before it.
//   node lock-rerun-table.mjs             prints the reading
//   node lock-rerun-table.mjs --check     and fails if a line of it is not in lock-rerun.md word for word
//   node lock-rerun-table.mjs --selftest  how a probe line, the gate record and the split of the records are read
// Times are given as UTC+8; the logs keep UTC.
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const TASK = 'lock-being-rewritten';
const MAX_ATTEMPTS = 3; // a run whose this many attempts were all lost is void: MAX_ATTEMPTS, packages/evolution/src/prereg-run.ts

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
  if (open) out.push(out);
  return out;
};

const local = (ms) => new Date(ms + 8 * 3_600_000).toISOString().slice(11, 19);
const day = (ms) => new Date(ms + 8 * 3_600_000).toISOString().slice(5, 10);
const n = (x) => x.toLocaleString('en-US');
const minutes = (ms) => { const s = Math.round(ms / 1000); return `${Math.floor(s / 60)} 分 ${s % 60} 秒`; };

/** The gate record of this launch (launch-rerun-precheck): the commit on the second line, and the lines that begin with each check - kept whole. */
export const instrumentOf = (text) => {
  const lines = String(text ?? '').replace(/\r\n/g, '\n').split('\n');
  const line = (start) => lines.find((l) => l.startsWith(start)) ?? null;
  return {
    commit: /^[0-9a-f]{40}$/.exec(lines[1] ?? '')?.[0] ?? '没有记录',
    packages: line('OK   packages/ against'),
    tasks: line('OK   tasks/agentic against'),
    fingerprint: line('OK   fingerprint(tasks/agentic)'),
    stay: line('OK   the records that stay:'),
    carried: line('OK   the records in '),
    config: line('OK   the config '),
    ready: lines.includes('LAUNCH-RERUN-READY'),
    above: /node_modules at or above it: (\d+)/.exec(text ?? '')?.[1] ?? null,
  };
};

/** The records of the null arm, in two: those carried in before the launch (every task but this one) and this launch's own. */
export const split = (runs) => {
  const ofNull = (r) => r.stage === 0 && r.arm === 'control';
  const carried = runs.filter((r) => r.task !== TASK && ofNull(r));
  const own = runs.filter((r) => r.task === TASK && ofNull(r)).sort((a, b) => a.run - b.run || a.attempt - b.attempt);
  return { carried, own };
};

const WHY = { assertion: '断言', 'timed-out': '判定超时', 'did-not-run': '测试没能跑起来' };

export const read = ({ instrument, plan, verdict, runs, pauses }, probeLines, launchLog = '') => {
  const { carried, own } = split(runs);
  const judgedOf = (rows) => rows.filter((r) => r.passed != null);
  const passesOf = (rows) => rows.filter((r) => r.passed === true).length;
  const tokensOf = (rows) => rows.reduce((s, r) => s + (typeof r.tokens === 'number' ? r.tokens : 0), 0);
  const ownJudged = judgedOf(own), carriedJudged = judgedOf(carried);
  const p = passesOf(ownJudged);
  const gate = instrumentOf(instrument);
  const lines = [];
  lines.push(`仪器:运行宿主的提交 \`${gate.commit}\`(INSTRUMENT.txt);题集指纹 \`${plan.tasks}\`;种子 ${plan.seed};模型 ${plan.model}。`);
  lines.push(`发跑前的闸(INSTRUMENT.txt 的原话;${gate.ready ? 'LAUNCH-RERUN-READY' : '没有 LAUNCH-RERUN-READY 这一行'}):${[gate.packages, gate.tasks, gate.fingerprint, gate.stay, gate.carried, gate.config].map((l) => l ?? '没有这一行的记录').join(';')};输出目录上方的 \`node_modules\` ${gate.above ?? '没有记录'} 个。`);
  // the table stands on its own, with an empty line above it, whatever renders the page
  lines.push('');
  lines.push('| 第几次 | 判定 | 真值 | 可见 | 记下的原因 | token | 分钟 |');
  lines.push('| --- | --- | --- | --- | --- | --- | --- |');
  for (const r of ownJudged) {
    lines.push(`| ${r.run + 1} | ${r.passed === true ? '通过' : '没过'} | ${r.judge ? `${r.judge.truthPass} / ${r.judge.truthTotal}` : '—'} | ${r.judge ? `${r.judge.visiblePass} / ${r.judge.visibleTotal}` : '—'} | ${r.passed === true ? '—' : r.reason === 'timeout' ? '运行到了题目的时间上限' : WHY[r.judge?.reason] ?? r.judge?.reason} | ${n(r.tokens)} | ${(r.durationMs / 60_000).toFixed(1)} |`);
  }
  const ownFaults = own.filter((r) => r.fault !== undefined);
  lines.push(`这道题新跑 ${ownJudged.length} 次:通过 ${p} 次,没过 ${ownJudged.length - p} 次;故障 ${ownFaults.length} 次;token ${n(tokensOf(own))};到了题目时间上限的 ${ownJudged.filter((r) => r.reason === 'timeout').length} 次。`);
  const lost = {};
  for (const r of ownFaults) lost[`${r.task}#${r.run}`] = (lost[`${r.task}#${r.run}`] ?? 0) + 1;
  const judgedKeys = new Set(ownJudged.map((r) => `${r.task}#${r.run}`));
  const voids = Object.entries(lost).filter(([k, c]) => c >= MAX_ATTEMPTS && !judgedKeys.has(k));
  lines.push(`作废的运行 ${voids.length} 次(${MAX_ATTEMPTS} 次尝试都断,不再重取)。`);
  lines.push(`留下的 23 道题的记录(两轮,发跑之前原样写进来):有判定 ${carriedJudged.length} 次,通过 ${passesOf(carriedJudged)} 次,故障 ${carried.filter((r) => r.fault !== undefined).length} 次,token ${n(tokensOf(carried))}。`);
  lines.push(`24 道合并:有判定 ${carriedJudged.length + ownJudged.length} 次,通过 ${passesOf(carriedJudged) + p} 次。`);
  const classOf = (j, passes) => (j <= 0 ? '没跑' : passes === j ? '天花板' : passes === 0 ? '地板' : '中间');
  lines.push(`这道题的类别,按新跑的记录:${classOf(ownJudged.length, p)};编排器写下的 24 道里:${verdict.tasks.filter((t) => t.class === 'ceiling').length} 道天花板、${verdict.tasks.filter((t) => t.class === 'floor').length} 道地板、${verdict.tasks.filter((t) => t.class === 'middle').length} 道中间。`);
  lines.push(`结论(编排器写下的原话):\`${verdict.verdict}\` - ${verdict.reason}。`);
  const h = verdict.headroom;
  lines.push(`编排器写下的余量:通过率 ${h.passRate.toFixed(4)}(${passesOf(carriedJudged) + p} / ${carriedJudged.length + ownJudged.length}),单侧 80% 置信上界 ${h.upperBound.toFixed(4)},余量 ${(h.headroom * 100).toFixed(1)} 个点 - ${h.enough ? '够' : '不够'} 30 个点。`);
  lines.push(`阶段 1 要至少 10 道「中间」的题;编排器点名的 ${verdict.kept.length} 道:${verdict.kept.join('、')}。`);
  for (const l of String(launchLog).replace(/\r\n/g, '\n').split('\n').map((l) => l.trim()).filter((l) => /^(headroom |spent so far: |the null arm: |stage 1 at that price: |instrument faults on record: |done: |exit=)/.test(l))) lines.push(`编排器收尾的原话:${l}`);
  if (typeof verdict.runs === 'number') lines.push(`编排器按功效计算写下的 r:每道题每臂 ${verdict.runs} 次(协议第 5 节:r 在阶段 1 开始之前公开并提交)。`);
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
  expect(probeOf('2026-12-14T17:33:42.202Z node: amd 401/320ms, neutral 200/50ms | curl: amd 401/314ms, neutral 200/84ms')?.kind, 'ok', 'a probe that reached both');
  expect(probeOf('2026-12-14T17:22:42.588Z node: amd ERR:TimeoutError/6000ms, neutral 200/61ms | curl: amd 000(exit 28)/6020ms, neutral 200/101ms')?.kind, 'out', 'the endpoint out of reach from node and curl');
  expect(probeOf('2026-12-16T00:02:41.218Z logger started (node v24.23.0)'), null, 'the first line is not a probe');
  const t0 = Date.parse('2026-12-16T00:00:00Z');
  const at = (kind, s) => ({ at: t0 + s * 1000, kind });
  expect(outagesOf([at('ok', 0), at('out', 20), at('none', 50), at('ok', 110)]), [{ from: t0 + 20e3, to: t0 + 50e3, probes: 2, nothing: 1 }], 'one closed stretch');
  const sha = (c) => c.repeat(40);
  const full = instrumentOf(`=== launch 2026/12/16 周三  8:03:12.07 \n${sha('b')}\nOK   packages/ against 5ada3de: 1 path(s) differ, 1 of them test files or version numbers\nOK   tasks/agentic against 5ada3de: 2 path(s) differ - exactly the held-out tests and the alternate of lock-being-rewritten, so the other 23 tasks are as they were\nOK   fingerprint(tasks/agentic) = 78f3e831839d9ac4 over 24 task directories (want 78f3e831839d9ac4 over 24)\nOK   the records that stay: 122 lines, 78,192,156 tokens on them (want 122, 78,192,156); sha256 665b51908bb8c002\nOK   the records in G:\\hmh-eval\\lock-rerun\\out: written in from the second round and read back, the 122 that stay, byte for byte (37127 bytes); none of lock-being-rewritten\nOK   the config G:\\hmh-eval\\calibration\\config-ds.json: it names the model DeepSeek-V4.1-Flash (want DeepSeek-V4.1-Flash; nothing else of it is read out)\nLAUNCH-RERUN-READY\nG:\\hmh-eval\\lock-rerun\\out: node_modules at or above it: 0\nISOLATED\n`);
  expect([full.commit, full.ready, full.above, full.packages, full.stay], [sha('b'), true, '0', 'OK   packages/ against 5ada3de: 1 path(s) differ, 1 of them test files or version numbers', 'OK   the records that stay: 122 lines, 78,192,156 tokens on them (want 122, 78,192,156); sha256 665b51908bb8c002'], 'the gate of a launch that was ready');
  expect([instrumentOf('').commit, instrumentOf('').ready, instrumentOf('').carried, instrumentOf('').above], ['没有记录', false, null, null], 'no record at all');
  // the records in two: carried (other tasks, the null arm) and this launch's own (this task, in the order of their runs)
  const rec = (task, run, passed) => ({ task, run, attempt: 0, stage: 0, arm: 'control', passed, tokens: 1 });
  const s = split([rec(TASK, 3, true), rec('other', 0, true), rec(TASK, 1, false), { ...rec(TASK, 0, true), arm: 'evolved' }, { ...rec('x', 0, true), stage: 1 }]);
  expect([s.carried.map((r) => r.task), s.own.map((r) => r.run)], [['other'], [1, 3]], 'carried apart from own, own in the order of their runs');
  console.log(wrong ? `SELFTEST-NOT-OK (${wrong})` : 'SELFTEST-OK');
  process.exit(wrong ? 1 : 0);
}

const bundle = JSON.parse(readFileSync(join(here, 'lock-rerun-runs-2026-12-16.json'), 'utf8'));
const lines = read(bundle, readFileSync(join(here, 'lock-rerun-connectivity-2026-12-16.log'), 'utf8').split('\n'), readFileSync(join(here, 'lock-rerun-launch-2026-12-16.log'), 'utf8'));
if (process.argv.includes('--check')) {
  const page = readFileSync(join(here, 'lock-rerun.md'), 'utf8').replace(/\r\n/g, '\n');
  const missing = lines.filter((l) => l && !page.includes(l));
  for (const l of missing) console.log(`NOT IN lock-rerun.md: ${l}`);
  console.log(missing.length ? 'lock-rerun.md DIFFERS FROM THE RECORDS' : `lock-rerun.md: ${lines.length} lines read back from the records, each word for word`);
  process.exit(missing.length ? 1 : 0);
}
console.log(lines.join('\n'));
