// Stage 0 of the pre-registered evaluation, read from the records in stage0-runs-2026-12-14.json and the
// probes in stage0-connectivity-2026-12-14.log - no number here is typed by hand.
//   node stage0-table.mjs             prints the reading: the gates, every task, the totals, the verdict, the pauses, the outages
//   node stage0-table.mjs --check     and fails if a line of it is not in stage0.md word for word
//   node stage0-table.mjs --selftest  how a probe line and a record are read, on lines as they were really written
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

/** The INSTRUMENT files as the export keeps them - `=== <file> ===` above the text of each launch's gates.
 *  { file, commit, taskset, above }: the commit is the first line of a file, `above` is the count of node_modules
 *  directories over the output directory (null: not recorded). A text with no such line is one launch's record. */
export const instrumentsOf = (text) => {
  const parts = String(text ?? '').replace(/\r\n/g, '\n').split(/^=== (.+?) ===$/m);
  const bodies = parts.length === 1 ? [['INSTRUMENT.txt', parts[0]]]
    : parts.slice(1).reduce((acc, part, i) => { if (i % 2 === 0) acc.push([part, '']); else acc[acc.length - 1][1] = part; return acc; }, []);
  return bodies.map(([file, body]) => ({ file, commit: /^[0-9a-f]{40}$/m.exec(body)?.[0] ?? '没有记录', taskset: body.includes('TASKSET-OK'), above: /node_modules at or above it: (\d+)/.exec(body)?.[1] ?? null }));
};

export const read = ({ instrument, plan, taskIds = [], verdict, runs, pauses }, probeLines) => {
  const control = runs.filter((r) => r.stage === 0 && r.arm === 'control');
  const judged = control.filter((r) => r.passed != null);
  const faults = control.filter((r) => r.fault !== undefined);
  // every task of the set as the run host keeps it, and any task a record names
  const tasks = [...new Set([...taskIds, ...control.map((r) => r.task)])].sort();
  const lost = {}; // fault records by task and run
  for (const r of faults) lost[`${r.task}#${r.run}`] = (lost[`${r.task}#${r.run}`] ?? 0) + 1;
  const judgedKeys = new Set(judged.map((r) => `${r.task}#${r.run}`));
  const voids = Object.entries(lost).filter(([k, c]) => c >= MAX_ATTEMPTS && !judgedKeys.has(k));
  const classOf = (j, p) => (j <= 0 ? '没跑' : p === j ? '天花板' : p === 0 ? '地板' : '中间');
  const lines = [];
  // every launch that spent anything has its own gates on file (stage 0 ran on two instrument commits)
  const launches = instrumentsOf(instrument);
  lines.push(`仪器:运行宿主的提交 ${launches.map((l) => `\`${l.commit}\`(${l.file})`).join('、')};题集指纹 \`${plan.tasks}\`;种子 ${plan.seed};模型 ${plan.model}。`);
  lines.push(`两道闸,每次启动各读一遍:${launches.map((l) => `${l.file}:题集门禁 ${l.taskset ? 'TASKSET-OK' : '没有通过的记录'},输出目录上方的 \`node_modules\` ${l.above ?? '没有记录'} 个`).join(';')}。`);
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
  lines.push(`类别:天花板 ${classes.filter((c) => c === '天花板').length} 道,地板 ${classes.filter((c) => c === '地板').length} 道,中间 ${classes.filter((c) => c === '中间').length} 道,没跑 ${classes.filter((c) => c === '没跑').length} 道${verdict ? '' : '(到目前;阶段 0 没有结束)'}。`);
  if (verdict) {
    // the same records, read a second time: by this script and by the orchestrator that wrote the verdict
    const asTheOrchestratorSays = { '没跑': 'unrun', '天花板': 'ceiling', '地板': 'floor', '中间': 'middle' };
    const differs = verdict.tasks.filter((t) => asTheOrchestratorSays[classOf(judged.filter((r) => r.task === t.task).length, judged.filter((r) => r.task === t.task && r.passed === true).length)] !== t.class).map((t) => t.task);
    lines.push(differs.length || verdict.tasks.length !== tasks.length ? `这里的类别读法与编排器写下的不一致:${differs.join(', ') || '题数不同'}。` : `这里的类别读法与编排器写下的逐道一致(${verdict.tasks.length} 道)。`);
  }
  lines.push(verdict ? `结论(编排器写下的原话):\`${verdict.verdict}\` - ${verdict.reason}` : '结论:还没有。阶段 0 没有结束,没有结论文件。');
  lines.push(`阶段 1 要至少 ${MIN_TASKS} 道「中间」的题。`);
  const pausesOfNote = pauses.filter((l) => / (paused|resumed): /.test(l));
  lines.push(`守卫:暂停 ${pausesOfNote.filter((l) => l.includes(' paused: ')).length} 次,续跑 ${pausesOfNote.filter((l) => l.includes(' resumed: ')).length} 次。被暂停截断的尝试没有记录,它花掉的 token 不在上面的数里。`);
  const outages = outagesOf(probeLines.map(probeOf));
  lines.push(outages.length ? `端点不通(从 node 与 curl 都不通)共 ${outages.length} 阵:${outages.map((o) => `${day(o.from)} ${local(o.from)}–${local(o.to)}(${minutes(o.to - o.from)}${o.nothing ? `,其中 ${o.nothing} 次探测连对照站点也不通` : ''})`).join(';')}。` : '端点不通:一次也没有记到。');
  return lines;
};

if (process.argv.includes('--selftest')) {
  const rows = [
    ['2026-12-14T17:33:42.202Z node: amd 401/320ms, neutral 200/50ms | curl: amd 401/314ms, neutral 200/84ms', 'ok'],
    ['2026-12-14T17:22:42.588Z node: amd ERR:TimeoutError/6000ms, neutral 200/61ms | curl: amd 000(exit 28)/6020ms, neutral 200/101ms', 'out'],
    ['2026-12-14T17:21:07.024Z node: amd ERR:ENOTFOUND/5972ms, neutral ERR:TimeoutError/6000ms | curl: amd 000(exit 28)/6018ms, neutral 000(exit 28)/6018ms', 'none'],
    ['2026-12-14T17:15:47.760Z node: amd ERR:TimeoutError/6000ms, neutral 200/77ms | curl: amd 401/369ms, neutral 200/83ms', 'node'],
    ['2026-12-14T17:28:12.923Z node: amd 401/307ms, neutral 200/55ms | curl: amd 000(exit 28)/6022ms, neutral 200/96ms', 'curl'],
    ['2026-12-14T17:34:02.845Z node: amd 401/311ms, neutral ERR:TimeoutError/6000ms | curl: amd 401/318ms, neutral 200/103ms', 'neutral'],
  ];
  let wrong = 0;
  for (const [line, want] of rows) {
    const got = probeOf(line)?.kind;
    if (got !== want) { wrong++; console.log(`NOT AS EXPECTED  ${line.slice(0, 40)}...: got ${got}, wanted ${want}`); } else console.log(`ok  ${line.slice(11, 19)} -> ${want}`);
  }
  const quiet = probeOf('2026-12-14T17:11:54.935Z logger started (node v24.23.0)') === null && probeOf('    steps: lookup4 ok') === null && probeOf('') === null;
  console.log(quiet ? 'ok  the first line and steps lines are not probes' : 'NOT AS EXPECTED  a line that is not a probe was read as one');
  if (!quiet) wrong++;
  const t0 = Date.parse('2026-12-14T17:00:00Z');
  const at = (kind, s) => ({ at: t0 + s * 1000, kind });
  const windows = outagesOf([at('ok', 0), at('ok', 10), at('out', 20), at('none', 50), at('out', 80), at('ok', 110), at('out', 140)]);
  const want2 = JSON.stringify([{ from: t0 + 20e3, to: t0 + 80e3, probes: 3, nothing: 1 }, { from: t0 + 140e3, to: t0 + 140e3, probes: 1, nothing: 0 }]);
  console.log(JSON.stringify(windows) === want2 ? 'ok  two stretches: one closed, one still open at the end of the log' : `NOT AS EXPECTED  stretches: ${JSON.stringify(windows)}`);
  if (JSON.stringify(windows) !== want2) wrong++;
  // the gates of every launch, on texts as the export writes them: two files with their names above, one
  // without a name, one that failed its gate, nothing at all
  const sha = (c) => c.repeat(40);
  const gates = [
    instrumentsOf(`=== INSTRUMENT-1-aaaa.txt ===\n${sha('a')}\n\nTASKSET-OK\nnode_modules at or above it: 0\nISOLATED\n=== INSTRUMENT.txt ===\n${sha('b')}\n\nTASKSET-OK\nnode_modules at or above it: 0\nISOLATED\n`),
    instrumentsOf(`${sha('c')}\n\nTASKSET-OK\nnode_modules at or above it: 0\nISOLATED\n`),
    instrumentsOf(`=== INSTRUMENT.txt ===\n${sha('d')}\n\nTASKSET-DIFFERS\n`),
    instrumentsOf(''),
  ];
  const wantGates = [
    [{ file: 'INSTRUMENT-1-aaaa.txt', commit: sha('a'), taskset: true, above: '0' }, { file: 'INSTRUMENT.txt', commit: sha('b'), taskset: true, above: '0' }],
    [{ file: 'INSTRUMENT.txt', commit: sha('c'), taskset: true, above: '0' }],
    [{ file: 'INSTRUMENT.txt', commit: sha('d'), taskset: false, above: null }],
    [{ file: 'INSTRUMENT.txt', commit: '没有记录', taskset: false, above: null }],
  ];
  const gatesRight = JSON.stringify(gates) === JSON.stringify(wantGates);
  console.log(gatesRight ? 'ok  the gates of every launch: two named files, one unnamed, one that failed a gate, nothing' : `NOT AS EXPECTED  gates: ${JSON.stringify(gates)}`);
  if (!gatesRight) wrong++;
  // and the two lines the page starts its table with (the first line was once read as the name of a file)
  const head = read({ instrument: `=== INSTRUMENT.txt ===\n${sha('e')}\n\nTASKSET-OK\nnode_modules at or above it: 2\n`, plan: { tasks: 'deadbeef', seed: 7, model: 'm' }, taskIds: [], verdict: null, runs: [], pauses: [] }, []);
  const headRight = head[0] === `仪器:运行宿主的提交 \`${sha('e')}\`(INSTRUMENT.txt);题集指纹 \`deadbeef\`;种子 7;模型 m。`
    && head[1] === '两道闸,每次启动各读一遍:INSTRUMENT.txt:题集门禁 TASKSET-OK,输出目录上方的 `node_modules` 2 个。'
    && head[2] === '' && head[3].startsWith('| 题 |');
  console.log(headRight ? 'ok  the first lines of the reading: the commit of each launch, its gates, an empty line, the table' : `NOT AS EXPECTED  the first lines: ${head.slice(0, 4).join(' / ')}`);
  if (!headRight) wrong++;
  console.log(wrong ? `SELFTEST-NOT-OK (${wrong})` : 'SELFTEST-OK');
  process.exit(wrong ? 1 : 0);
}

const lines = read(JSON.parse(readFileSync(join(here, 'stage0-runs-2026-12-14.json'), 'utf8')), readFileSync(join(here, 'stage0-connectivity-2026-12-14.log'), 'utf8').split('\n'));
if (process.argv.includes('--check')) {
  const page = readFileSync(join(here, 'stage0.md'), 'utf8');
  const missing = lines.filter((l) => !page.includes(l));
  for (const l of missing) console.log(`NOT IN stage0.md: ${l}`);
  console.log(missing.length ? 'stage0.md DIFFERS FROM THE RECORDS' : `stage0.md: ${lines.length} lines read back from the records, each word for word`);
  process.exit(missing.length ? 1 : 0);
}
console.log(lines.join('\n'));
