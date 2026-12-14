/**
 * agentic-child-guard - rides into every process the agentic driver starts
 * (NODE_OPTIONS --import; stage 3.4 of the self-evolution plan).
 *
 * The driver watches its own writes in its own process. The test files an
 * agent wrote are not under the fence: they run as real processes on this
 * machine and can write anywhere this user can. This file is the entry they
 * all load; what it does is in agentic-oob-guard.ts, with what it sees and
 * what it does not.
 *
 * Silent when HMH_RUN_DIR is not set: the file was loaded into a process
 * that is not part of a run.
 */
import { watch } from './agentic-oob-guard.ts';

if (process.env.HMH_RUN_DIR) watch(process.env.HMH_RUN_DIR, 'oob-write-child');
