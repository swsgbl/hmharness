// The first real reading (this folder's narrow-summary.json) replayed through the gate of a part as it
// is since #115: the eight recorded runs are answered to the gate from the record, and nothing is run.
// Prints what the gate says of them - by default, and as asked on few pairs (applyOnFewPairs).
//   (in the repository's root) node --import tsx website/evidence/experiments/part-gate-real-2026-12-16/reread-146.mts
// The output of 2026-12-17 is in reread-146.json, with the gate's tree at 1594f4b.
import { readFileSync } from 'node:fs';
import { judgePartSetting, type AgenticExecutor, type AgenticRunOutcome, type PartGate } from '../../../../packages/evolution/src/agentic-gate.ts';

type Recorded = { task: string; arm: 'control' | 'evolved'; run: number; attempt: number; passed: boolean | null; reason: string; compactions?: number; promptTokens: number; completionTokens: number };
const s = JSON.parse(readFileSync(new URL('./narrow-summary.json', import.meta.url), 'utf8')) as { runs: Recorded[]; maxTokens: number; repeats: number };
const next = new Map<string, number>();
const executor: AgenticExecutor = {
  prepare: async () => ({ problem: 'a carried task is not made ready here' }),
  tasks: async () => ({ ready: ['one-evidence-source', 'regex-delimiter'].map((id) => ({ id, dir: `/nowhere/${id}`, expect: { truth: 1, visible: 1 } })) }),
  run: async ({ task, arm }) => {
    const key = `${task.id}:${arm}`;
    const i = next.get(key) ?? 0;
    next.set(key, i + 1);
    const r = s.runs.filter((x) => x.task === task.id && x.arm === arm)[i];
    if (!r) throw new Error(`the record has no ${arm} run ${i + 1} of ${task.id}`);
    const out: AgenticRunOutcome = { passed: r.passed, tokens: r.promptTokens + r.completionTokens, fault: null, reason: r.reason, compactions: r.compactions };
    return out;
  },
};
const out: unknown[] = [];
for (const applyOnFewPairs of [undefined, true]) {
  next.clear();
  const gate: PartGate = { executor: executor as PartGate['executor'], opts: { tasks: 'tasks/agentic', maxTokens: s.maxTokens, repeats: s.repeats, ...(applyOnFewPairs !== undefined ? { applyOnFewPairs } : {}) } };
  const v = await judgePartSetting(gate);
  out.push({ applyOnFewPairs: applyOnFewPairs ?? null, reading: v.reading, inPlay: v.inPlay, notInPlay: v.notInPlay, pairs: v.pairs, costRatio: Number(v.costRatio.toFixed(3)), tokens: v.tokens, compactions: v.compactions, reason: v.reason });
}
console.log(JSON.stringify(out, null, 1));
