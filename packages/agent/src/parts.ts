/**
 * @hmharness/agent - the catalogue of the harness's parts
 *
 * A run is made of parts that can be had in more than one way: how its context
 * is managed, how approval is asked for, what limits it has. A part is set by
 * the configuration, by the caller that runs the task, or by neither - and
 * then it runs as its default. This is the list, read off what a run was
 * started with: names and small numbers only, never the configuration itself,
 * so that a trajectory says which harness actually ran.
 */
import type { HmhConfig } from '@hmharness/kernel';

export type PartRole = 'context' | 'summary' | 'verification' | 'limits';

/** One part of the harness as a run had it. `source` says who set it. */
export interface HarnessPart {
  role: PartRole;
  name: string;
  source: 'config' | 'caller' | 'default';
  /** What it was set with, when it was set with something. */
  detail?: string;
}

/** What a catalogue is read off: the configuration, and what the caller named for this run. */
export interface PartsInput {
  cfg: HmhConfig;
  /** The caller's own cap on this run's turns, when it named one. */
  maxTurns?: number;
  /** The caller's grant of the run's actions for this run (the CLI's `--yes`). */
  yes?: boolean;
}

/** The parts of the harness, in a fixed order, as this run has them. */
export function partsOf(input: PartsInput): HarnessPart[] {
  const { cfg } = input;
  const second = cfg.contextManager?.mode === 'v2';
  return [
    { role: 'context', name: second ? 'v2' : 'prune', source: cfg.contextManager?.mode !== undefined ? 'config' : 'default' },
    { role: 'summary', name: second ? 'handoff' : 'rolling-digest', source: second ? 'config' : 'default' },
    // the configuration's `auto` approves everything whoever else was asked; the caller's grant comes next
    cfg.approval === 'auto'
      ? { role: 'verification', name: 'auto', source: 'config' }
      : input.yes
        ? { role: 'verification', name: 'yes', source: 'caller' }
        : { role: 'verification', name: 'ask', source: 'default' },
    typeof input.maxTurns === 'number'
      ? { role: 'limits', name: 'max-turns', source: 'caller', detail: String(input.maxTurns) }
      : { role: 'limits', name: 'no-turn-cap', source: 'default' },
  ];
}

/** The catalogue as one flat record, a role to how it ran: a part at its default is named alone, one that was set says who set it and with what. */
export function partsRecord(parts: HarnessPart[]): Record<string, string> {
  const out: Record<string, string> = {};
  for (const p of parts) out[p.role] = p.source === 'default' ? p.name : `${p.name} (${p.source}${p.detail ? `: ${p.detail}` : ''})`;
  return out;
}
