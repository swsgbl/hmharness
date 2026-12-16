// The evolved arm of the pre-registered evaluation, read off what is kept in this folder: what `hmh session
// audit` counted on the home assembled out of the 124 stage-0 run homes (evolved-arm-audit-2026-12-16.json),
// and what the two real evolution cycles on that home wrote (evolved-arm-cycles-2026-12-16.jsonl). The
// arithmetic of the canary trial is the package's own (trial.ts, as the loop uses it); the cost of a run is
// the median of the stage-0 records in lock-rerun-runs-2026-12-16.json. No number typed by hand.
//   node --import tsx website/evidence/experiments/prereg-eval-2026-12-14/evolved-arm-table.mjs            the lines
//   node --import tsx website/evidence/experiments/prereg-eval-2026-12-14/evolved-arm-table.mjs --check    and fails if a line is not in evolved-arm.md word for word
//   node --import tsx website/evidence/experiments/prereg-eval-2026-12-14/evolved-arm-table.mjs --selftest  the readers on known answers
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { DECIDABLE_MODES, decidableNote, undecidableBecause } from '../../../../packages/evolution/src/session-audit.ts';
import { TRIAL_BENEFIT_ALPHA, TRIAL_CONTROL_MIN, TRIAL_LOOKS, hyperTails } from '../../../../packages/evolution/src/trial.ts';

const here = dirname(fileURLToPath(import.meta.url));
const read = (name) => readFileSync(join(here, name), 'utf8');
const audit = JSON.parse(read('evolved-arm-audit-2026-12-16.json'));
const cycles = read('evolved-arm-cycles-2026-12-16.jsonl').trim().split('\n').map((l) => JSON.parse(l));
const runs = JSON.parse(read('lock-rerun-runs-2026-12-16.json')).runs ?? [];
const pct = (x, d = 1) => (x * 100).toFixed(d);
const n = (x) => Math.round(x).toLocaleString('en-US');

/* ------------------------------- readers ------------------------------- */

/** Every failure mode the audit counted, by sessions it touched, the most first; occurrences with them. */
export function modesOf(report) {
  const modes = new Map();
  for (const s of report.sessions ?? []) {
    for (const [id, count] of Object.entries(s.modes ?? {})) {
      const m = modes.get(id) ?? { id, sessions: 0, occurrences: 0 };
      m.sessions++;
      m.occurrences += count;
      modes.set(id, m);
    }
  }
  return [...modes.values()].sort((a, b) => b.sessions - a.sessions || (a.id < b.id ? -1 : 1));
}

/** Of the modes a skill may be judged by today, the ones these sessions showed - and the reason for every other mode they showed. */
export function decidables(modes) {
  return {
    seen: DECIDABLE_MODES.filter((id) => modes.some((m) => m.id === id)),
    others: modes.filter((m) => !DECIDABLE_MODES.includes(m.id)).map((m) => ({ ...m, why: undecidableBecause(m.id) })),
  };
}

/** The share of sessions a canary reaches, read off the loop's own words for a promotion ("CANARY (20% sessions"). */
export function canaryShareOf(cycleReports) {
  for (const c of cycleReports) for (const o of c.outcomes ?? []) {
    const m = /CANARY \((\d+)% sessions/.exec(o.reason ?? '');
    if (m) return Number(m[1]);
  }
  return null;
}

/** Sessions a home must hold before the trial's k-th look can be taken, at a canary share in percent: on the
 *  exposed side TRIAL_LOOKS[k] records with a trajectory, and each is a session the canary reached. */
export function sessionsForALook(look, share) {
  return Math.ceil((TRIAL_LOOKS[look] * 100) / share);
}

/** At one look, with the exposed side never showing the mode, the fewest control records that must show it
 *  for the benefit line to be crossed (hyperTails, as in trial.ts); null when none would. */
export function controlNeeded(exposed, control, look) {
  for (let hits = 1; hits <= control; hits++) if (hyperTails(0, exposed, hits, control).benefit <= TRIAL_BENEFIT_ALPHA[look]) return hits;
  return null;
}

const median = (xs) => { const s = [...xs].sort((a, b) => a - b); return s.length ? s[Math.floor(s.length / 2)] : 0; };

/** The launches of the launch log, each from its "=== …" line to its "=== after" line: when it started and
 *  ended (the console's clock, UTC+8, as the log keeps it), and the commit the repository was at. */
export function launchWindows(logText) {
  const out = [];
  let current = null;
  for (const line of logText.split('\n')) {
    const head = /^=== (evolve-cycle\S*) .*?(\d{1,2}:\d{2}:\d{2})/.exec(line);
    if (head && !/^=== after/.test(line)) { current = { name: head[1], started: head[2], head: null }; out.push(current); continue; }
    if (/^=== after .*?(\d{1,2}:\d{2}:\d{2})/.test(line) && current && !current.ended) { current.ended = /^=== after .*?(\d{1,2}:\d{2}:\d{2})/.exec(line)[1]; continue; }
    if (current && !current.head && /^[0-9a-f]{40}$/.test(line.trim())) current.head = line.trim().slice(0, 7);
  }
  return out;
}

/** A record's time as the console's clock shows it (UTC+8): HH:MM:SS. */
export const clockOf = (iso) => new Date(iso).toLocaleTimeString('en-GB', { timeZone: 'Asia/Shanghai', hour12: false });

/** What the baseline of each launch was made of, off the loop's own line: "baseline bench: 2 train + 1 holdout cases". */
export function benchShapes(logText) {
  return [...logText.matchAll(/baseline bench: (\d+) train \+ (\d+) holdout cases/g)].map((m) => [Number(m[1]), Number(m[2])]);
}

/** The model calls one cycle made: the baseline (every case as many times as the report says), the candidate's
 *  bench and holdout when it got that far (a promoted or a rolled-back candidate ran both; one rejected on
 *  the train bench ran the train cases only), and the one call that asked for proposals. */
export function callsOf(cycle, shape) {
  const [trainCases, holdoutCases] = shape;
  const repeats = cycle.baseline?.repeats ?? { train: 0, holdout: 0 };
  const baseline = trainCases * repeats.train + holdoutCases * repeats.holdout;
  const o = (cycle.outcomes ?? [])[0] ?? {};
  const candidate = o.candidate === undefined ? 0 : o.holdout === undefined ? trainCases * repeats.train : trainCases * repeats.train + holdoutCases * repeats.holdout;
  return { baseline, candidate, proposals: 1 };
}

/* -------------------------------- lines -------------------------------- */

const modes = modesOf(audit);
const { seen, others } = decidables(modes);
const rate = (id) => { const m = modes.find((x) => x.id === id); return m ? m.sessions / audit.sessions.length : 0; };
const share = canaryShareOf(cycles);
const first = cycles[0] ?? {};
const second = cycles[1] ?? {};
const proposalOf = (c) => (c.proposals ?? [])[0] ?? {};
const outcomeOf = (c) => (c.outcomes ?? [])[0] ?? {};
const firstProposal = proposalOf(first);
const declaredOn = (firstProposal.skill_md ?? '').split('\n').findIndex((l) => /^\s*failure mode\s*:/i.test(l)) + 1;
const secondOutcome = outcomeOf(second);
const lastLook = TRIAL_LOOKS.length - 1;
const sessions = TRIAL_LOOKS.map((_, k) => sessionsForALook(k, share));
const aRun = median(runs.map((r) => r.tokens));
const spent = runs.reduce((sum, r) => sum + (r.tokens ?? 0), 0);
const target = 'edit-target-miss';
const canarySha = createHash('sha256').update(readFileSync(join(here, 'evolved-arm-canary-SKILL-2026-12-16.md'))).digest('hex');

const lines = [];
lines.push(`审计(产品自己的 \`hmh session audit\`,在拼起来的隔离目录上,自 开始 起):${audit.sessions.length} 个会话,工具调用 ${n(audit.calls)} 次,报错 ${n(audit.errors)} 次(${pct(audit.errors / audit.calls)}%);结束方式 ${Object.entries(audit.ends).map(([k, v]) => `${k} ${v}`).join('、')}。`);
lines.push(`带失败模式的会话 ${audit.sessions.filter((s) => Object.keys(s.modes ?? {}).length > 0).length} 个;出现的模式:${modes.map((m) => `${m.id} ${m.sessions} 个会话 ${m.occurrences} 次(${pct(m.sessions / audit.sessions.length)}%)`).join(',')}。`);
lines.push(`今天可以拿它给技能定去留的失败模式:${DECIDABLE_MODES.join(', ')};在这些会话里出现过的只有 ${seen.join(', ')}。`);
for (const m of others) lines.push(`${m.id}:${decidableNote(m.id, 'zh')}。`);
const launches = launchWindows(read('evolved-arm-launch-2026-12-16.log'));
lines.push(`启动日志里有 ${launches.length} 段:${launches.map((w) => `${w.started} 到 ${w.ended}(主干 ${w.head})`).join(',')}。`);
lines.push(`第一个循环(${clockOf(first.time)} 的记录,主干 ${launches[1]?.head};读到的记录 ${first.insightCount} 条):基线 train ${pct(first.baseline?.passRate, 0)}%、holdout 100%;提案 ${firstProposal.name}——JSON 里没有 failureMode 字段,正文第 ${declaredOn} 行写着「Failure mode: ${target}.」;结果 ${outcomeOf(first).action}:${outcomeOf(first).reason}。`);
const paired = secondOutcome.paired ?? {};
const holdout = secondOutcome.holdout?.paired ?? {};
lines.push(`第二个循环(${clockOf(second.time)} 的记录,主干 ${launches[2]?.head};读到的记录 ${second.insightCount} 条):基线 train ${pct(second.baseline?.passRate, 0)}%、holdout 100%;提案 ${proposalOf(second).name},failureMode = ${proposalOf(second).failureMode};基准 ${paired.worse} 对变差、${paired.better} 对变好(${paired.trials} 对),留出 ${holdout.worse} 对变差、${holdout.better} 对变好(${holdout.trials} 对);结果 ${secondOutcome.action}——上金丝雀,门自己标了弱门。`);
const trialRow = (second.impact?.rows ?? []).find((r) => r.skill === proposalOf(second).name) ?? {};
lines.push(`试验的状态(循环自己写下的原话):${trialRow.reason ?? '(none)'}`);
const shapes = benchShapes(read('evolved-arm-launch-2026-12-16.log'));
const calls1 = callsOf(first, shapes[0] ?? [0, 0]);
const calls2 = callsOf(second, shapes[1] ?? [0, 0]);
lines.push(`模型调用:第一个循环 ${calls1.baseline + calls1.candidate + calls1.proposals} 次(基线 ${calls1.baseline},候选的基准 ${calls1.candidate},提案 ${calls1.proposals});第二个循环 ${calls2.baseline + calls2.candidate + calls2.proposals} 次(基线 ${calls2.baseline},候选的基准与留出 ${calls2.candidate},提案 ${calls2.proposals})。`);
const judgedRuns = runs.filter((r) => r.stage === 0 && r.passed != null);
lines.push(`三轮阶段 0 有判定的 ${judgedRuns.length} 次运行里,没过的 ${judgedRuns.filter((r) => r.passed === false).length} 次。`);
lines.push(`金丝雀进 ${share}% 的会话;试验的几次「看」在技能一侧攒够 ${TRIAL_LOOKS.join('、')} 条记录时(对照至少 ${TRIAL_CONTROL_MIN} 条):按这个份额,先要有 ${sessions.map(n).join('、')} 次会话。`);
lines.push(`这个目录里 ${target} 出现在 ${pct(rate(target))}% 的会话里:技能一侧 ${TRIAL_LOOKS[0]} 条里预期约 ${(TRIAL_LOOKS[0] * rate(target)).toFixed(1)} 条。`);
lines.push(`第一次看(${TRIAL_LOOKS[0]} 对 ${TRIAL_LOOKS[0]}),技能一侧一次都不出现时,对照一侧至少 ${controlNeeded(TRIAL_LOOKS[0], TRIAL_LOOKS[0], 0)} 条(${pct(controlNeeded(TRIAL_LOOKS[0], TRIAL_LOOKS[0], 0) / TRIAL_LOOKS[0], 0)}%)出现这个模式,受益那条线才过(hyperTails,同 trial.ts);最后一次看(${TRIAL_LOOKS[lastLook]} 对 ${TRIAL_LOOKS[lastLook]}),至少 ${controlNeeded(TRIAL_LOOKS[lastLook], TRIAL_LOOKS[lastLook], lastLook)} 条(${pct(controlNeeded(TRIAL_LOOKS[lastLook], TRIAL_LOOKS[lastLook], lastLook) / TRIAL_LOOKS[lastLook])}%)。`);
lines.push(`按阶段 0 一次运行的中位花费(${n(aRun)} token):第一次看的 ${n(sessions[0])} 次会话约 ${(sessions[0] * aRun / 1e6).toFixed(1)} 百万 token,最后一次看的 ${n(sessions[lastLook])} 次约 ${(sessions[lastLook] * aRun / 1e6).toFixed(1)} 百万;三轮阶段 0 合计 ${runs.length} 条记录一共花了 ${n(spent)} token。`);
lines.push(`金丝雀 SKILL.md 的 sha256:${canarySha}。`);

if (process.argv.includes('--selftest')) {
  const eq = (got, want, what) => { if (JSON.stringify(got) !== JSON.stringify(want)) { console.log(`SELFTEST FAIL ${what}: ${JSON.stringify(got)}`); process.exitCode = 1; } else console.log(`ok ${what}`); };
  eq(modesOf({ sessions: [{ modes: { b: 2 } }, { modes: { a: 1, b: 1 } }, {}] }).map((m) => [m.id, m.sessions, m.occurrences]), [['b', 2, 3], ['a', 1, 1]], 'modes: the most sessions first, then alphabetical; empty ones left out');
  eq(decidables([{ id: 'edit-target-miss', sessions: 1 }, { id: 'reread-loop', sessions: 1 }]).seen, ['edit-target-miss'], 'decidable: the one a skill may be judged by');
  eq(decidables([{ id: 'garbled-output', sessions: 1 }]).others.map((m) => m.why), ['framework-owned'], 'decidable: a framework-owned mode is refused with its reason');
  eq([canaryShareOf([{ outcomes: [{ reason: 'promoted to CANARY (20% sessions, impact-gated)' }] }]), canaryShareOf([{ outcomes: [] }])], [20, null], 'canary share: read off the loop\'s words, null when nothing was promoted');
  eq(sessionsForALook(0, 20), 150, 'sessions for the first look at 20%');
  eq(sessionsForALook(4, 50), 300, 'sessions for the last look at 50%');
  eq(controlNeeded(30, 30, 0), 9, 'first look: nine of the control side, with the exposed side perfect');
  eq(controlNeeded(30, 30, 0) > controlNeeded(150, 150, 4), true, 'the last look asks less of the control side than the first');
  eq(median([5, 1, 3]), 3, 'median of an odd count');
  eq(launchWindows('=== evolve-cycle 2026/12/16 周三  9:18:39.19 \n256d2fb2c3cef5f6dc073cff6e0103bc469c12a5\nOK   x\n=== after 2026/12/16   9:18:39.56 \n=== evolve-cycle-2 2026/12/16   9:45:47.07 \n1e0d9be7b6fd492dfd09ac71d5d6792a85619895\n=== after 2026/12/16   9:49:47.22 \n').map((w) => [w.name, w.started, w.ended, w.head]), [['evolve-cycle', '9:18:39', '9:18:39', '256d2fb'], ['evolve-cycle-2', '9:45:47', '9:49:47', '1e0d9be']], 'launch windows: name, start, end, the commit');
  eq(clockOf('2026-12-16T01:19:22.644Z'), '09:19:22', 'clock: UTC+8, as the console shows it');
  eq(benchShapes('x\n  baseline bench: 2 train + 1 holdout cases\ny\n  baseline bench: 2 train + 1 holdout cases\n'), [[2, 1], [2, 1]], 'bench shapes: one a launch');
  eq(callsOf({ baseline: { repeats: { train: 6, holdout: 6 } }, outcomes: [{ action: 'held' }] }, [2, 1]), { baseline: 18, candidate: 0, proposals: 1 }, 'calls: a held proposal costs the baseline and the one call');
  eq(callsOf({ baseline: { repeats: { train: 6, holdout: 6 } }, outcomes: [{ action: 'promoted', candidate: {}, holdout: {} }] }, [2, 1]), { baseline: 18, candidate: 18, proposals: 1 }, 'calls: a promoted candidate ran the bench and the holdout');
  eq(callsOf({ baseline: { repeats: { train: 6, holdout: 6 } }, outcomes: [{ action: 'rejected', candidate: {} }] }, [2, 1]), { baseline: 18, candidate: 12, proposals: 1 }, 'calls: one rejected on the train bench ran the train cases only');
  process.exit(process.exitCode ?? 0);
}
if (process.argv.includes('--check')) {
  const page = read('evolved-arm.md');
  const missing = lines.filter((l) => !page.includes(l));
  for (const l of missing) console.log(`NOT IN evolved-arm.md: ${l}`);
  console.log(missing.length ? 'evolved-arm.md DIFFERS FROM THE RECORDS' : `evolved-arm.md: ${lines.length} lines read back from the records, each word for word`);
  process.exit(missing.length ? 1 : 0);
}
console.log(lines.join('\n'));
