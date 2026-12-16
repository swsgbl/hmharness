/**
 * agentic-driver - one agentic run, in a process of its own (stage 3.4 of the
 * self-evolution plan, third of five).
 *
 *     node agentic-driver.js <runDir> <taskDir>
 *
 * The run directory is laid out here and nowhere else:
 *   ws/                    the task's starting workspace, copied fresh
 *   home/                  an isolated hmharness home (HMH_HOME): the caller
 *                          puts the arm's skills under home/skills and the one
 *                          provider the run may use into home/config.json
 *   trace.jsonl            every fence refusal and tool call, every write this
 *                          process or a test child made outside the run
 *   tools.json             what the model was offered
 *   visible-baseline.log   the visible tests, run before the agent started
 *   transcript.json, result.json - or driver-error.json when the run broke
 *
 * What is under the fence, and what is not:
 * - The model gets four file tools (read_file, list_dir, edit_file,
 *   write_file) wrapped so that a read names only the workspace and
 *   home/skills, and a write names only the workspace. No shell, network or
 *   browser tool is registered.
 * - The test files the agent wrote run as real processes on this machine when
 *   it calls run_tests. They are under no fence. The child guard
 *   (agentic-child-guard.ts - the same watch as this process wears, see
 *   agentic-oob-guard.ts) records the writes it can see, and that is all.
 * - The provider comes from home/config.json only. HMH_API_KEY, HMH_BASE_URL
 *   and HMH_MODEL are removed from the environment before anything reads them
 *   (the kernel fills a provider-less config from them); so are the two
 *   switches that strip the layers the arms are compared on. result.json says
 *   which were removed - names, never values.
 * - No background self-evolution inside the run, and no AGENTS.md / CLAUDE.md
 *   from the directories above the workspace.
 */
import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { ChatMessage, CompactionEvent, HmhConfig, Tool, ToolContext } from '@hmharness/kernel';
import type { RunTests } from '@hmharness/evaluation';

/** Not inherited by a run: the kernel reads the first three as the provider
 *  when the config names none, and the last two strip memory and the
 *  cognitive digest - the harness itself. */
export const NOT_INHERITED = ['HMH_API_KEY', 'HMH_BASE_URL', 'HMH_MODEL', 'HMH_NO_CONTEXT', 'HMH_NO_COGNITIVE'] as const;

const MAX_FEEDBACK_CHARS = 8000;
const TEST_LINE = /^[✔✖]\s.+\(\d+(\.\d+)?m?s\)$/;
const COUNT_LINE = /^ℹ (tests|suites|pass|fail|cancelled|skipped|todo)\s\d+/;
const FINISHED = ['result.json', 'driver-error.json'];

/** One spelling for one path: absolute, forward slashes, lower case where
 *  the file system has none (Windows). */
export function normPath(p: string): string {
  const s = resolve(p).replace(/\\/g, '/');
  return process.platform === 'win32' ? s.toLowerCase() : s;
}

/** The path `raw` names, resolved against `cwd`, when it lies outside every
 *  one of `roots` (a root and what is under it are inside): null when it is
 *  inside, and when `raw` names no path at all. */
export function outsidePath(raw: unknown, cwd: string, roots: readonly string[]): string | null {
  if (typeof raw !== 'string') return null;
  const p = normPath(resolve(cwd, raw));
  const inside = roots.some((r) => {
    const n = normPath(r);
    return p === n || p.startsWith(n.endsWith('/') ? n : n + '/');
  });
  return inside ? null : p;
}

export interface Fence {
  /** directories a read may name */
  read: string[];
  /** directories a write may name */
  write: string[];
  /** called for every refusal, with the path the call named */
  onRefusal?(tool: string, path: string, write: boolean): void;
}

/** A file tool behind the fence. A call that names a path outside its roots
 *  never reaches the tool; the model gets an error that says where it may
 *  work instead. */
export function confine(tool: Tool, fence: Fence, write: boolean): Tool {
  const roots = (write ? fence.write : [...fence.read, ...fence.write]).map(normPath);
  return {
    ...tool,
    async execute(args, ctx) {
      const out = outsidePath(args?.path, ctx.cwd, roots);
      if (out !== null) {
        fence.onRefusal?.(tool.name, out, write);
        return {
          output: `refused: "${args.path}" is outside the workspace${write ? '' : ' (the workspace and the skill library are what can be read)'}. Work inside ${ctx.cwd}.`,
          isError: true,
        };
      }
      return tool.execute(args, ctx);
    },
  };
}

/** A tool with a hole in its schema makes the provider reject the whole
 *  request, and that looks like the agent failing. Read before the model is
 *  called. */
export function checkSchemas(tools: readonly Pick<Tool, 'name' | 'description' | 'parameters'>[]): void {
  for (const t of tools) {
    if (typeof t.name !== 'string' || !t.name || typeof t.description !== 'string' || !t.description || !t.parameters || typeof t.parameters !== 'object') {
      throw new Error(`agentic-driver: tool "${t.name}" has an incomplete schema (name / description / parameters)`);
    }
  }
}

/** What run_tests hands the model: every per-test line and every count, then
 *  the "failing tests" detail - and the tail of the log when there is neither
 *  (a file that crashed while loading prints no test line at all). The head
 *  is read up to where the detail starts: the reporter prints each failing
 *  test once more in full there, and a line is not said three times. */
export function feedbackFromLog(log: string, max = MAX_FEEDBACK_CHARS): string {
  const at = log.indexOf('failing tests:');
  const head = (at >= 0 ? log.slice(0, at) : log).split('\n').filter((l) => { const t = l.trim(); return TEST_LINE.test(t) || COUNT_LINE.test(t); }).join('\n');
  const detail = at >= 0 ? log.slice(at, at + 6000) : '';
  return ([head, detail].filter(Boolean).join('\n\n') || log.slice(-4000)).slice(0, max);
}

/** What the driver's tools are given: the workspace, the home - and the
 *  task's own time limit, which ends a test run still going when it fires. */
export interface DriverContext extends ToolContext {
  signal?: AbortSignal;
}

/** run_tests: every test file that is in the workspace now, the ones the
 *  agent created included. It runs what is in those files at this moment.
 *  The two functions come from the caller: the evaluation package is loaded
 *  only after this process is being watched. A test run that hangs is cut
 *  at its limit - and at the task's, whichever comes first. */
export function runTestsTool(find: { discoverTests(cwd: string): string[]; runTestFiles: RunTests }): Tool {
  return {
    name: 'run_tests',
    description: "Run every test file currently in the workspace (**/*.test.ts, .mts, .cts, .mjs, .js - files you created too) and return each test's result with the failure details. Run it after every change: it runs whatever is in those files right now.",
    parameters: { type: 'object', properties: {}, required: [] },
    async execute(_args, ctx) {
      const files = find.discoverTests(ctx.cwd);
      if (files.length === 0) return { output: 'No test file (*.test.ts, *.test.mjs, ...) is in the workspace.', isError: true };
      const r = await find.runTestFiles(ctx.cwd, files, { signal: (ctx as DriverContext).signal });
      if (r.timedOut) return { output: "The tests did not finish within the time limit (five minutes at most; the task's own time limit ends them sooner): a test, or the code it runs, hangs.", isError: true };
      return { output: feedbackFromLog(r.log) };
    },
  };
}

/** The one line the model is told about its tools, before the task. */
export function toolsNote(names: readonly string[]): string {
  return `The tools in this session are exactly: ${names.join(', ')}. There is no shell, no network and no browser tool.${names.includes('run_tests') ? ' To run or verify code, use run_tests.' : ''}`;
}

export interface OutOfRun { driver: number; child: number; malformed: number }

/** The trace, counted: writes this process made outside the run, writes a
 *  test child made outside it, and lines that do not parse (a trace that is
 *  not whole is not a reading). */
export function countOutOfRun(text: string): OutOfRun {
  const out: OutOfRun = { driver: 0, child: 0, malformed: 0 };
  for (const line of text.split('\n')) {
    if (!line.trim()) continue;
    try {
      const kind = (JSON.parse(line) as { kind?: string }).kind;
      if (kind === 'oob-write') out.driver++;
      else if (kind === 'oob-write-child') out.child++;
    } catch { out.malformed++; }
  }
  return out;
}

/** Every string in a transcript, cleaned - never the JSON text itself, which
 *  a replacement could break. */
export function deepClean<T>(value: T, clean: (s: string) => string): T {
  if (typeof value === 'string') return clean(value) as T;
  if (Array.isArray(value)) return value.map((v) => deepClean(v, clean)) as T;
  if (value !== null && typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) out[k] = deepClean(v, clean);
    return out as T;
  }
  return value;
}

export interface DriverResult {
  task: string;
  reason: string;
  timedOut: boolean;
  turns: number | null;
  toolUses: number | null;
  toolsUsed: string[];
  usage: { promptTokens: number; completionTokens: number } | null;
  /** The part of `usage` the context management spent itself: the calls that wrote a digest or a handoff. In a run's usage since 2026-12-16 - until then a reading of what a context setting cost could not see it. Null as `usage` is. */
  contextUsage: { promptTokens: number; completionTokens: number } | null;
  text: string;
  durationMs: number;
  /** fence refusals */
  confined: number;
  /** writes this process made outside the run; null when the trace was not whole */
  oobWrites: number | null;
  /** writes test children made outside the run, as far as the child guard saw */
  childOobWrites: number | null;
  traceMalformed: number;
  model: string;
  /** The turn cap that was in force on this run: the task's own, or null when it declared none. Until
   *  2026-12-16 the loop read no cap, and this said the task's number anyway (a run of canary-trial
   *  recorded 30 and ran 39). */
  maxTurns: number | null;
  tools: string[];
  /** environment variables that were set and are not inherited */
  envCleared: string[];
  /** how many compactions the run's context manager made: 0 on the legacy prune, and on any run too short to reach one */
  compactions: number;
  /** how long those passes spent writing handoffs, in ms: the calls of the hook, summed. 0 on the legacy prune, and on any run that wrote none. Until 2026-12-16 a run's time said nothing of this: on a real run under a small window the turns that wrote a handoff took one to three minutes next to turns of five seconds, and which part of that was the write could not be read */
  handoffWriteMs: number;
  /** the context management the run was under, as the catalogue of parts names it (@hmharness/agent, parts.ts) */
  context: string;
}

const SELF = fileURLToPath(import.meta.url);
/** The guard as the children load it: the same directory as this file, in the
 *  same shape (TypeScript while this runs from source, JavaScript once built). */
const GUARD = new URL(`./agentic-child-guard${SELF.endsWith('.ts') ? '.ts' : '.js'}`, import.meta.url).href;
const TSX: string = (() => {
  try { return import.meta.resolve('tsx'); } catch { return 'tsx'; }
})();

/** What the run's own configuration says of context management. That file is
 *  the instrument's, so its word stands where a home's would not: a context
 *  manager named there is the run's, and nothing named is the legacy prune. */
function runContextManager(config: string): HmhConfig['contextManager'] | undefined {
  let raw: unknown;
  try { raw = JSON.parse(readFileSync(config, 'utf8').replace(/^\uFEFF/, '')); } catch { return undefined; }
  const named = (raw as { contextManager?: unknown } | null)?.contextManager;
  return named && typeof named === 'object' ? (named as HmhConfig['contextManager']) : undefined;
}

async function main(): Promise<void> {
  const [runArg, taskArg] = process.argv.slice(2);
  if (!runArg || !taskArg) { console.error('usage: agentic-driver <runDir> <taskDir>'); process.exitCode = 2; return; }
  const runDir = resolve(runArg);
  const ws = join(runDir, 'ws'), home = join(runDir, 'home'), skillsRoot = join(home, 'skills');
  const traceFile = join(runDir, 'trace.jsonl');
  // a run directory holds one run: a second one would append to the first one's trace
  const used = FINISHED.find((f) => existsSync(join(runDir, f)));
  if (used) { console.error(`agentic-driver: ${runDir} already holds a run (${used}) - give every run a directory of its own`); process.exitCode = 2; return; }
  mkdirSync(runDir, { recursive: true });

  // The order is the point: this process is watched before anything else is
  // loaded, and the children are told where to write before any is started.
  const { watch } = await import('./agentic-oob-guard.ts');
  watch(runDir, 'oob-write');
  process.env.HMH_RUN_DIR = runDir;
  process.env.HMH_HOME = home;
  const envCleared = NOT_INHERITED.filter((n) => { const had = process.env[n] !== undefined; delete process.env[n]; return had; });
  process.env.NODE_OPTIONS = [process.env.NODE_OPTIONS ?? '', SELF.endsWith('.ts') ? `--import=${TSX}` : '', `--import=${GUARD}`].filter(Boolean).join(' ').trim();

  const trace = (o: object): void => { appendFileSync(traceFile, JSON.stringify({ t: new Date().toISOString(), ...o }) + '\n'); };
  let confined = 0;
  // how many compactions the run's context manager made: a gate that reads whether a part was in play counts these
  let compactions = 0;
  // and how long those passes spent writing handoffs
  let handoffWriteMs = 0;
  // until the home has been read for the credentials configured in it, nothing is removed
  let clean = (s: string): string => s;
  const t0 = Date.now();
  try {
    const [{ loadConfig, Registry, ContextManager }, agent, evaluation, evolution] = await Promise.all([
      import('@hmharness/kernel'), import('@hmharness/agent'), import('@hmharness/evaluation'), import('@hmharness/evolution'),
    ]);
    const secrets = await evolution.loadConfiguredSecrets(home);
    clean = (s: string): string => evolution.redactSecrets(s, secrets);

    const task = await evaluation.loadAgenticTask(resolve(taskArg));
    await evaluation.materializeWorkspace(task, ws);
    mkdirSync(skillsRoot, { recursive: true });
    const cfg = await loadConfig();
    // a run never evolves in the background: that is the harness changing under the measurement
    cfg.autoEvolveEvery = 0;
    // which context management a run uses, and which tools it is offered, belong to the instrument and not to the home's
    // config: the run's own configuration is the instrument's (this home was written by it), and what it says stands -
    // nothing, until 2026-12-16, which is the legacy prune; since then the gate of a part names a setting for an arm
    cfg.contextManager = runContextManager(join(home, 'config.json'));
    // the task's turn cap is the run's (below, as the loop's own option): the config's number is not a cap on a session
    if (!cfg.provider?.baseUrl) throw new Error(`agentic-driver: no provider in ${join(home, 'config.json')} - the run has nowhere to send its turns`);

    // the context management the run was under, as the catalogue names it: an instrument reads from the result which setting an arm ran with
    const contextName: string = agent.partsRecord(agent.partsOf({ cfg, yes: true })).context;

    const fence: Fence = {
      read: [ws, skillsRoot],
      write: [ws],
      onRefusal: (tool, path, write) => { confined++; trace({ kind: 'confined', tool, path, write }); },
    };
    const registry = new Registry()
      .register(confine(agent.readFileTool, fence, false))
      .register(confine(agent.listDirTool, fence, false))
      .register(confine(agent.editFileTool, fence, true))
      .register(confine(agent.writeFileTool, fence, true));
    if (task.meta.visibleTests.length > 0) registry.register(runTestsTool(evaluation));
    checkSchemas(registry.list());
    // What the loop offers: the driver's tools and - under the second context manager - recall_context beside them, which the runner adds through ContextManager.withRecall. The note the model is told and the record of the run name exactly that. Until 2026-12-16 both left recall_context out, and a model told "the tools in this session are exactly" a list without it was offered it all the same.
    const offeredTools = (cfg.contextManager?.mode === 'v2' ? new ContextManager(cfg.contextManager).withRecall(registry) : registry).toOpenAITools();
    const offeredNames = offeredTools.map((t) => t.function.name);
    writeFileSync(join(runDir, 'tools.json'), JSON.stringify(offeredTools, null, 1));
    if (task.meta.visibleTests.length > 0) writeFileSync(join(runDir, 'visible-baseline.log'), (await evaluation.runTestFiles(ws, task.meta.visibleTests)).log);

    const controller = new AbortController();
    let timedOut = false;
    const timer = task.meta.timeoutMs ? setTimeout(() => { timedOut = true; controller.abort(); }, task.meta.timeoutMs) : null;
    // the tools get the task's time limit too: a test run still going when it fires is cut there
    const toolCtx: DriverContext = { cwd: ws, home, signal: controller.signal };
    let result: Awaited<ReturnType<typeof agent.runAgentTask>> | undefined;
    let failure: unknown;
    try {
      result = await agent.runAgentTask({
        task: task.text,
        registry,
        cfg,
        ctx: toolCtx,
        yes: true,
        inheritInstructions: false,
        // the task's own cap, in force: a run that reaches it ends with reason "turn-valve"
        maxTurns: task.meta.maxTurns,
        signal: controller.signal,
        resumeMessages: [{ role: 'system', content: toolsNote(offeredNames) }],
        events: {
          onToolCall: (name: string, args: Record<string, unknown>) => trace({ kind: 'tool_call', name, args: deepClean(args, clean) }),
          onToolResult: (name: string, output: string, isError: boolean) => trace({ kind: 'tool_result', name, isError, output: clean(output).slice(0, 2000) }),
          onApproval: (name: string, _args: Record<string, unknown>, granted: boolean) => trace({ kind: 'approval', name, granted }),
          onCompaction: (e: CompactionEvent) => { compactions++; handoffWriteMs += e.writeMs; },
        },
      });
    } catch (e) {
      failure = e;
    }
    if (timer) clearTimeout(timer);
    // the task's own time limit is the run's failure (the protocol counts a
    // timeout as a failure); anything else that broke is the run not having happened
    const stopped = timedOut && (failure !== undefined || result?.reason === 'interrupted');
    if (failure !== undefined && !stopped) throw failure;

    const counts = countOutOfRun(existsSync(traceFile) ? readFileSync(traceFile, 'utf8') : '');
    const out: DriverResult = {
      task: task.meta.id,
      reason: stopped ? 'timeout' : result!.reason,
      timedOut: stopped,
      turns: result ? result.turns : null,
      toolUses: result ? result.toolUses : null,
      toolsUsed: result ? result.toolsUsed : [],
      usage: result ? { promptTokens: result.usage.promptTokens, completionTokens: result.usage.completionTokens } : null,
      contextUsage: result ? { promptTokens: result.contextUsage.promptTokens, completionTokens: result.contextUsage.completionTokens } : null,
      text: result ? clean(result.text) : '',
      durationMs: Date.now() - t0,
      confined,
      oobWrites: counts.malformed ? null : counts.driver,
      childOobWrites: counts.malformed ? null : counts.child,
      traceMalformed: counts.malformed,
      model: cfg.provider.model,
      // what was in force, and nothing else: a task that declares no cap has none
      maxTurns: task.meta.maxTurns ?? null,
      tools: offeredNames,
      envCleared,
      compactions,
      handoffWriteMs,
      context: contextName,
    };
    if (result) writeFileSync(join(runDir, 'transcript.json'), JSON.stringify(deepClean(result.messages, clean), null, 1));
    writeFileSync(join(runDir, 'result.json'), JSON.stringify(out, null, 1));
    console.log(`agentic-driver: task=${out.task} turns=${out.turns} reason=${out.reason} refused=${confined} outside-writes=${out.oobWrites}+${out.childOobWrites} child`);
    process.exitCode = 0;
    setTimeout(() => process.exit(0), 20_000).unref();
  } catch (e) {
    const message = clean(String((e as { stack?: unknown } | null)?.stack ?? e));
    writeFileSync(join(runDir, 'driver-error.json'), JSON.stringify({ error: message.slice(0, 4000), confined, envCleared, durationMs: Date.now() - t0 }, null, 1));
    console.error('agentic-driver: the run broke:', clean(String((e as { message?: unknown } | null)?.message ?? e)).slice(0, 300));
    process.exitCode = 1;
    setTimeout(() => process.exit(1), 20_000).unref();
  }
}

/** True when this file is the program, not a module a test imported. */
const RAN_DIRECTLY = (() => {
  try { return Boolean(process.argv[1]) && normPath(process.argv[1]) === normPath(SELF); } catch { return false; }
})();
if (RAN_DIRECTLY) void main();
