/**
 * `hmh session audit [--since YYYY-MM-DD] [--shapes] [--json]`
 *
 * Failure modes of real sessions, counted from their transcripts: the product
 * form of the audit of 2026-12-13 (stage 2 of the self-evolution plan). The
 * command reads a home and writes nothing to it. The counting is
 * @hmharness/evolution's (`auditSessions`, `formatSessionAudit`); this file is
 * the command line around it - options in, text out - so that both can be
 * tested without starting the CLI.
 */
import { auditSessions, formatSessionAudit, type AuditLocale } from '@hmharness/evolution';

export interface SessionAuditOptions {
  /** `YYYY-MM-DD` (local midnight of that day) or any date and time */
  since?: string;
  /** also quote, redacted, what was run and returned */
  shapes: boolean;
  /** the report as JSON instead of a table */
  json: boolean;
}

export const SESSION_AUDIT_USAGE = 'usage: hmh session audit [--since YYYY-MM-DD] [--shapes] [--json]';

/** The options of `hmh session audit`, or an error a person can read. */
export function parseSessionAuditArgs(args: string[]): SessionAuditOptions | { error: string } {
  const out: SessionAuditOptions = { shapes: false, json: false };
  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    if (a === '--shapes') out.shapes = true;
    else if (a === '--json') out.json = true;
    else if (a === '--since' || a.startsWith('--since=')) {
      const value = a === '--since' ? args[++i] : a.slice('--since='.length);
      if (!value || value.startsWith('--')) return { error: `--since needs a date, for example: hmh session audit --since 2026-11-25` };
      out.since = value;
    } else return { error: `unknown option ${a} for "hmh session audit" (${SESSION_AUDIT_USAGE})` };
  }
  return out;
}

/** Exit code 0 = a report was written; 2 = the options were wrong (the reason is written to `err`). */
export async function runSessionAudit(
  args: string[],
  home: string,
  locale: AuditLocale,
  out: (text: string) => void,
  err: (text: string) => void,
): Promise<number> {
  const opts = parseSessionAuditArgs(args);
  if ('error' in opts) { err(`hmh: ${opts.error}\n`); return 2; }
  let report;
  try {
    report = await auditSessions(home, opts);
  } catch (e) {
    err(`hmh: ${String((e as Error)?.message ?? e)}\n`);
    return 2;
  }
  out((opts.json ? JSON.stringify(report, null, 2) : formatSessionAudit(report, locale)) + '\n');
  return 0;
}
