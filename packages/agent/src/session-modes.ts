/**
 * @hmharness/agent - session failure modes
 * What a finished run's own trajectory showed, for its insight record
 * (2026-12-13, stage 2 of the self-evolution plan). `outcome` says only
 * whether the model produced a final answer; this says how the work went.
 */
import { readFile, stat } from 'node:fs/promises';
import { analyseTrajectory, failureModes, parseTranscript, type FailureModeId } from '@hmharness/evolution';

/** Where a run's part of a transcript begins: a resumed session appends to the
 *  same file, so its size before the run is the byte the run's own records
 *  start after. A file that does not exist yet begins at 0. */
export async function transcriptSize(file: string): Promise<number> {
  try { return (await stat(file)).size; } catch { return 0; }
}

/** The failure modes of the run recorded in `file` from byte `from`, read back
 *  after the run's last write. `{}` says the run was looked at and had nothing
 *  to report. A file that cannot be read is `undefined`: the record is then
 *  written without the field. */
export async function sessionFailureModes(file: string, from = 0): Promise<Partial<Record<FailureModeId, number>> | undefined> {
  let bytes: Buffer;
  try { bytes = await readFile(file); } catch { return undefined; }
  // bytes, not characters: the part before `from` may hold any text
  return failureModes(analyseTrajectory(parseTranscript(bytes.subarray(from).toString('utf8'))));
}
