/**
 * @hmharness/agent - the catalogue of the harness's parts
 *
 * A run is made of parts that can be had in more than one way: how its context
 * is managed, how its summary is written, how approval is asked for, what limits
 * it has. A part is set by the configuration, by the caller that runs the task,
 * or by neither - and then it runs as its default. This is the list, read off
 * what a run was started with: names and small numbers only, never the
 * configuration itself, so that a trajectory says which harness actually ran.
 * A part that was set with a prompt says so by a short hash of it: the setting
 * is the part's version, and the same setting is always the same name. The
 * second context manager, whose setting is more than a prompt, is named by a
 * short hash of the settings it has beyond their defaults (the kernel's
 * contextVersionOf); a part with a prompt names the prompt alone.
 */
import { createHash } from 'node:crypto';
import { contextVersionOf, type HmhConfig } from '@hmharness/kernel';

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

/** The system prompt the rolling digest is written by when the configuration names none. */
export const DEFAULT_DIGEST_PROMPT = 'You compress evicted agent transcript content into a dense factual digest. Keep: what was done, key results, paths, versions, decisions, errors and their fixes. Drop: raw listings, repetition, fluff. Max 120 words. Plain text bullets, no preamble.';

/** Eight hex signs of a text: a part's setting named shortly. */
export const shortHash = (text: string): string => createHash('sha256').update(text).digest('hex').slice(0, 8);

/** The prompt the rolling digest is written by, as this run has it: the configuration's, or the default. */
export function digestPromptOf(cfg: HmhConfig): string {
  const set = cfg.contextManager?.digestPrompt;
  return typeof set === 'string' && set.trim() ? set : DEFAULT_DIGEST_PROMPT;
}

const named = (prompt: string | undefined): string | undefined => (typeof prompt === 'string' && prompt.trim() ? prompt : undefined);

/** How the run's summary is written: the second version's handoff, or the prune's rolling digest - each by the prompt it was given, when one was. */
function summaryOf(second: boolean, cfg: HmhConfig): HarnessPart {
  if (second) {
    const prompt = named(cfg.contextManager?.handoffPrompt);
    return prompt ? { role: 'summary', name: 'handoff', source: 'config', detail: `handoff prompt ${shortHash(prompt)}` } : { role: 'summary', name: 'handoff', source: 'config' };
  }
  const prompt = named(cfg.contextManager?.digestPrompt);
  return prompt ? { role: 'summary', name: 'rolling-digest', source: 'config', detail: `digest prompt ${shortHash(prompt)}` } : { role: 'summary', name: 'rolling-digest', source: 'default' };
}

/** How the run's context is managed: the second version or the prune, and - on the second - the version of its settings when it has any beyond the defaults. */
function contextOf(cm: HmhConfig['contextManager'] | undefined): HarnessPart {
  const version = contextVersionOf(cm);
  return { role: 'context', name: cm?.mode === 'v2' ? 'v2' : 'prune', source: cm?.mode !== undefined ? 'config' : 'default', ...(version ? { detail: `settings ${version}` } : {}) };
}

/** The parts of the harness, in a fixed order, as this run has them. */
export function partsOf(input: PartsInput): HarnessPart[] {
  const { cfg } = input;
  const second = cfg.contextManager?.mode === 'v2';
  return [
    contextOf(cfg.contextManager),
    summaryOf(second, cfg),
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
