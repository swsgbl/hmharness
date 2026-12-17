/**
 * @hmharness/agent - runner
 * The shared agent-task execution layer. CLI maps its events to terminal
 * output; the web frontend maps them to SSE - one behavior, two frontends.
 * Also owns the native registry factory (spawn_agent recursion) and the
 * approval gate construction.
 */
import {
  chatSeesImages,
  ContextManager,
  handoffPrompt,
  homeDir,
  loadConfig,
  loadTranscript,
  replayableConversation,
  resolveProvider,
  getGoal,
  mcpServerTools,
  Registry,
  runLoop,
  Session,
  type ChatMessage,
  type CompactionEvent,
  type DeltaKind,
  type HmhConfig,
  type LoopApproval,
  type LoopResult,
  type McpClient,
  type McpServerConfig,
  type McpServerImport,
  type ToolContext,
} from '@hmharness/kernel';
import { brief, createTrajectoryRecorder, settleRecord } from '@hmharness/observability';
import { CognitiveRunRecorder } from './cognitive-recorder.ts';
import { readFile } from 'node:fs/promises';
import { readFileSync, writeFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { extractFeatures, routeDecision, recordRoutingOutcome } from '@hmharness/kernel';
import { appendMemory, listSkills, readInsights, readNotes, recentInsights, retrieveInsights, recordInsight, redactSecrets, loadConfiguredSecrets, retrieveMemory, skillsToPrompt, sessionGetsCanary, canaryWatermark, listCanary, workspaceForCwd, scopeAllows, scopeOf, type EmbeddingProvider, type SkillEntry } from '@hmharness/evolution';
import { sessionFailureModes, transcriptSize } from './session-modes.ts';
import { digestPromptOf, partsOf, partsRecord } from './parts.ts';
import { harmonyTools } from '@hmharness/domain-harmony';
import { opsTools } from '@hmharness/domain-ops';
import { discoverServers, lspTools } from '@hmharness/lsp';
import { discoverBrowsers, browserTools } from '@hmharness/browser';
import { discoverExtensionBridgeSync, extensionTools } from '@hmharness/extension';
import { pageReadSink, lspObserveSink, observeBuildTools } from './code-wm-recorder.ts';
import * as readline from 'node:readline/promises';
import { stdin } from 'node:process';
import { baseTools } from './tools.ts';
import { forgeTools } from './forge.ts';
import { buildSystemPrompt } from './prompt.ts';
import { strings } from './i18n.ts';
import { makeSpawnTool, MAX_SPAWN_DEPTH, type SpawnBase } from './spawn.ts';
import { buildConditionedGate } from './gate.ts';
import { withTopologyGovernance } from './topology-live.ts';

/** Flatten the config.json shape into the runtime discriminated union. */
export function toServerConfig(c: McpServerImport): McpServerConfig {
  if (c.type === 'http') return { type: 'http', url: c.url ?? '', headers: c.headers, trusted: c.trusted };
  return { type: 'stdio', command: c.command ?? '', args: c.args, env: c.env, trusted: c.trusted };
}

/**
 * Current spawn base, set per task so a long-lived registry (REPL, web
 * server) always routes sub-agents to the CURRENT session and gate.
 */
export const spawnBase: { current?: SpawnBase } = {};

export function nativeRegistry(depth: number, opts: { lsp?: boolean; browser?: boolean; extension?: boolean; workspaceRoot?: string } = {}): Registry {
  const reg = new Registry();
  reg.registerAll(baseTools).registerAll(observeBuildTools(harmonyTools, homeDir())).registerAll(opsTools).registerAll(forgeTools);
  // W6: LSP Tier-0 code-intelligence tools — registered ONLY when a real
  // server is discoverable on PATH; a machine with no language servers
  // must not carry dead tools. Discovery is synchronous (memoized PATH
  // probe) so the registry is complete when this function returns.
  if (opts.lsp !== false) {
    try {
      // healthy-only: a PATH shim whose toolchain lacks the component would
      // register a tool that always errors — skip it, keep the registry honest
      if (discoverServers().some((s) => s.healthy)) {
        // onObserve feeds the PERSISTED Code World Model (round 43): every
        // lsp_symbols/lsp_diagnostics pull becomes durable entity/relation/
        // diagnostic evidence — best-effort, same store as the extension
        // recorder, never able to fail the tool that observed.
        reg.registerAll(lspTools({ workspaceRoot: opts.workspaceRoot ?? process.cwd(), home: homeDir(), onObserve: lspObserveSink(homeDir()) }));
      }
    } catch { /* lsp optional: never block tool assembly */ }
  }
  // BrowserOS browser_* family — same rule: only when a BrowserOS binary
  // is discoverable + healthy. Trust is enforced at launch time (like lsp
  // clientFor): an untrusted binary produces an actionable error, not a
  // dead tool. The user's daily browser is never touched — tools drive a
  // dedicated instance.
  if (opts.browser !== false) {
    try {
      if (discoverBrowsers().some((b) => b.healthy)) {
        reg.registerAll(browserTools({ workspaceRoot: opts.workspaceRoot ?? process.cwd(), home: homeDir() }));
      }
    } catch { /* browser optional: never block tool assembly */ }
  }
  // extension_* family (2026-10-04, ChatGPT-style browser-extension bridge)
  // — the user's REAL browser via the paired extension. Same dead-tools
  // rule, but liveness is a STATE FILE the bridge keeps fresh (registry
  // build stays sync); registration additionally requires an extension
  // to be CONNECTED right now, and the tools themselves re-check the
  // bridge over HTTP on every call.
  if (opts.extension !== false) {
    try {
      const bridge = discoverExtensionBridgeSync(homeDir());
      if (bridge.healthy && bridge.connected) {
        // onPageRead feeds the PERSISTED Code World Model (round 38):
        // every real-browser page observation becomes durable RuntimeFact
        // evidence — best-effort, never able to fail the tool itself.
        reg.registerAll(extensionTools({ home: homeDir(), onPageRead: pageReadSink(homeDir()) }));
      }
    } catch { /* extension optional: never block tool assembly */ }
  }
  if (depth < MAX_SPAWN_DEPTH) {
    // blueprint M10: every spawn_agent is governed by the live topology
    // (role contract + shared budget + immutable multi-agent.jsonl audit);
    // governance failure falls back to the bare spawn (never blocks work)
    reg.register(
      withTopologyGovernance(makeSpawnTool({
        depth,
        getBase: () =>
          spawnBase.current ?? {
            provider: { baseUrl: '', apiKey: '', model: '' },
            ctx: { cwd: process.cwd(), home: homeDir() },
          },
        buildChildRegistry: nativeRegistry,
      })),
    );
  }
  return reg;
}

export async function buildRegistry(opts: { mcp?: boolean; announce?: boolean } = {}): Promise<{ reg: Registry; clients: McpClient[] }> {
  const reg = nativeRegistry(0);
  const clients: McpClient[] = [];
  if (opts.mcp !== false) {
    const cfg = await loadConfig();
    const servers = Object.entries(cfg.mcpServers ?? {});
    if (servers.length > 0) {
      await Promise.all(
        servers.map(async ([name, raw]) => {
          try {
            const { client, tools } = await mcpServerTools(name, toServerConfig(raw));
            for (const t of tools) {
              try {
                reg.register(t);
              } catch {
                /* name collision after sanitization - first server wins */
              }
            }
            clients.push(client);
            if (opts.announce !== false) console.log(`  [mcp] ${name}: ${tools.length} tools attached`);
          } catch (err) {
            if (opts.announce !== false) console.log(`  [mcp] ${name}: unavailable (${String(err).slice(0, 140)})`);
          }
        }),
      );
    }
  }
  return { reg, clients };
}

/** Discover AGENTS.md / CLAUDE.md / .cursorrules by walking up from cwd to
 *  the workspace root. Deeper files take precedence (Codex convention). Only
 *  the first hit is returned; null when nothing found. */
async function discoverAgentsMd(cwd: string): Promise<string | null> {
  const NAMES = ['AGENTS.md', 'CLAUDE.md', '.cursorrules'];
  let dir = cwd;
  while (true) {
    for (const name of NAMES) {
      try { return await readFile(join(dir, name), 'utf8'); } catch { /* not here */ }
    }
    const parent = dirname(dir);
    if (parent === dir) break; // filesystem root
    dir = parent;
  }
  return null;
}

/** Retrieval-based context pack: task-relevant memories, not the whole file.
 *  P0 canary: ~20% of sessions (deterministic by session id) also receive
 *  the canary skill block, watermarked as experimental references - the
 *  impact loop compares these sessions against the rest. */
/** Trivial-task detection: greetings, identity questions, and short chitchat
 *  don't need memory/skills/insights injection (~4K tokens of overhead the
 *  model ignores anyway). Skipping keeps the prompt lean for 90% of turns. */
export function isTrivialTask(task: string): boolean {
  const t = task.trim();
  if (t.length > 100) return false; // long enough to be substantive
  // note: no \b after CJK chars (they're outside \w so \b never fires there)
  if (/^(你好|hi|hello|hey|嗨|哈喽|在吗|在么)[\s。.!！?？~～]*$/i.test(t)) return true;
  if (/(你是谁|介绍.{0,4}自己|who are you|introduce yourself|what are you|你的名字|你叫什么)/i.test(t)) return true;
  if (/^(谢谢|thanks|thank you|ok|好的|嗯|哦|收到|明白)[\s。.!！]*$/i.test(t)) return true;
  if (/^(再见|bye|goodbye|exit|退出)[\s。.!！]*$/i.test(t)) return true;
  return false;
}

export async function contextPack(task: string, sessionId?: string, opts: { workspace?: string | null; embedding?: EmbeddingProvider } = {}) {
  const home = homeDir();

  // Trivial tasks (greetings, identity questions): skip memory/skills/insights
  // injection entirely — the model doesn't need them for "你好" and they add
  // ~4K tokens of noise that dilutes the identity anchor
  if (isTrivialTask(task)) {
    return { memory: '', skills: '', insights: '', cognitive: '', skillsInjected: [] as string[] };
  }

  // where this runs decides what it may be shown of what was learned
  // elsewhere: a skill of another workspace is not on offer here, and outside
  // every workspace only skills that hold everywhere are (scope.ts, 2026-12-16)
  const scope = scopeOf(opts.workspace);
  const allowed = (entries: SkillEntry[]): SkillEntry[] => entries.filter((s) => scopeAllows(s.scope, scope));

  const [memory, skills, insights, cognitive] = await Promise.all([
    // HMH_NO_CONTEXT=1 strips the harness EXPERIENCE layer (memory +
    // task-relevant insights) — the full-ablation arm for §26. The v0.22.3
    // reading showed tool-reliability digest alone has no result effect;
    // the live hypothesis is that the VALUE lives in the lessons layer,
    // which was present in BOTH arms of every ablation so far.
    process.env.HMH_NO_CONTEXT === '1'
      ? Promise.resolve('')
      : retrieveMemory(home, task, { workspace: opts.workspace ?? undefined, embedding: opts.embedding }),
    listSkills(home).then(allowed),
    // 2026-09-27 plan A: experience retrieval - the K most RELEVANT past
    // insights for THIS task (bigram similarity, recency tiebreak) instead
    // of the 5 most recent; a task similar to one from a month ago now
    // surfaces that lesson instead of five unrelated recent rows.
    // Plan C had lessons of other projects delivered here with an origin
    // stamp; since 2026-12-16 only what may be delivered here is retrieved.
    process.env.HMH_NO_CONTEXT === '1'
      ? Promise.resolve('')
      : retrieveInsights(home, task, { workspace: opts.workspace ?? undefined }),
    // blueprint M3: the world model feeds the planner — which tools history
    // trusts/distrusts lands in the system prompt (empty until ≥3 steps of
    // evidence exist, so cold starts see nothing). HMH_NO_COGNITIVE=1 strips
    // it — the ablation arm for §26's harness-contribution measurement.
    process.env.HMH_NO_COGNITIVE === '1'
      ? Promise.resolve('')
      : import('@hmharness/cognitive').then((m) => m.buildContextDigest(home)).catch(() => ''),
  ]);
  let canaryBlock = '';
  let canaryNames: string[] = [];
  if (sessionId && sessionGetsCanary(sessionId)) {
    const canary = allowed(await listCanary(home));
    if (canary.length > 0) {
      canaryNames = canary.map((s) => s.name);
      canaryBlock = canaryWatermark(canaryNames) + '\n' + skillsToPrompt(canary);
    }
  }
  // 2026-12-05: every layer here is text an earlier run wrote into this home,
  // and that run's task may have carried a pasted key. Whatever is replayed
  // into a prompt has the credentials configured in this home removed, whichever
  // reader produced the block (a memory note, a skill description, a lesson).
  const known = await loadConfiguredSecrets(home);
  const clean = (text: string): string => redactSecrets(text, known);
  return {
    memory: clean(memory),
    skills: clean(skillsToPrompt(skills) + (canaryBlock ? '\n' + canaryBlock : '')),
    insights: clean(insights),
    cognitive: clean(cognitive),
    skillsInjected: [...skills.map((s) => s.name), ...canaryNames],
  };
}

/**
 * Terminal approval gate: auto mode passes everything; a TTY gets a y/N
 * prompt (reusing a caller-provided readline); a pipe gets a safe deny.
 * The kernel loop denies by default when no gate is wired at all.
 *
 * Persistent approval (Codex's .rules pattern): once a user approves a
 * command pattern (e.g. "hdc shell"), it is saved to
 * HMH_HOME/approved-rules.json and auto-approved next time. Rules are
 * matched by the tool name + args prefix. The hard-deny patterns in
 * tools.ts always override rules - dangerous commands are never auto-approved.
 */
export interface ApprovedRule { tool: string; argPrefix: string; time: string }

export function loadApprovedRules(home: string): ApprovedRule[] {
  try { return JSON.parse(readFileSync(join(home, 'approved-rules.json'), 'utf8')); } catch { return []; }
}
function saveApprovedRules(home: string, rules: ApprovedRule[]): void {
  try { writeFileSync(join(home, 'approved-rules.json'), JSON.stringify(rules, null, 2)); } catch { /* best effort */ }
}
/** Structured rule matching (review fix: raw string prefix was exploitable -
 *  `node scripts/` prefix was hit by `node scripts/../../evil.js`). Now:
 *  parses the rule as structured args, string values match by prefix AND no
 *  path SEGMENT of the extension may be `..` (a boundary-only check missed
 *  `node scripts/sub/../../evil.js`, whose first differing segment is `sub`). */
export function matchesRule(rules: ApprovedRule[], toolName: string, args: Record<string, unknown>): boolean {
  return rules.some((r) => {
    if (r.tool !== toolName) return false;
    try {
      const ruleArgs = JSON.parse(r.argPrefix) as Record<string, unknown>;
      for (const [k, rv] of Object.entries(ruleArgs)) {
        const av = args[k];
        if (typeof rv === 'string' && typeof av === 'string') {
          if (!av.startsWith(rv)) return false;
          if (av.slice(rv.length).split(/[\\/]+/).includes('..')) return false;
        } else if (rv !== av) {
          return false;
        }
      }
      return true;
    } catch { return false; }
  });
}

/** Live unattended-mode override (2026-09-25 user request: "YOLO 需要即时
 *  生效"). Flipping this applies at the VERY NEXT approval ask of any running
 *  task - not only from the next session. The web /yolo command and the TUI
 *  /yolo toggle both write it AND persist via patchConfig, so it survives
 *  restarts (one selection = the standing default). */
export const liveYolo = { on: false };

export function makeApproval(cfg: HmhConfig, yes: boolean, sharedRl?: readline.Interface): LoopApproval {
  const t = strings(cfg.locale ?? 'zh');
  const home = homeDir();
  return {
    async ask(toolName, args) {
      if (yes || cfg.approval === 'auto' || liveYolo.on) return true;
      // Persistent rules: patterns the user previously approved are auto-passed
      if (matchesRule(loadApprovedRules(home), toolName, args)) return true;
      const brief = JSON.stringify(args).slice(0, 120);
      if (!stdin.isTTY) {
        console.error(t.approvalDeniedNoTty(toolName, brief));
        return false;
      }
      const rl = sharedRl ?? readline.createInterface({ input: stdin, output: process.stdout });
      let answer: string;
      try {
        answer = (await rl.question(`\x1b[33m${t.approvalPrompt(toolName, brief)}\x1b[0m`)).trim().toLowerCase();
      } finally {
        if (!sharedRl) rl.close();
      }
      const granted = answer === 'y' || answer === 'yes';
      // Save approved patterns for future auto-approval (skip simple argless tools)
      if (granted && Object.keys(args).length > 0) {
        const rules = loadApprovedRules(home);
        const argsStr = JSON.stringify(args);
        if (!rules.some((r) => r.tool === toolName && r.argPrefix === argsStr)) {
          rules.push({ tool: toolName, argPrefix: argsStr, time: new Date().toISOString() });
          saveApprovedRules(home, rules);
        }
      }
      return granted;
    },
  };
}

export interface RunnerEvents {
  onLine?(line: string): void;
  onDelta?(kind: DeltaKind, chunk: string): void;
  onToolCall?(name: string, args: Record<string, unknown>): void;
  onToolResult?(name: string, output: string, isError: boolean, notRun?: 'gate' | 'declined' | 'timeout'): void;
  onApproval?(name: string, args: Record<string, unknown>, granted: boolean): void;
  /** A runtime-steering user message entered the running loop's transcript. */
  onInjected?(message: string): void;
  /** A compaction of the second context manager, as it happens: what went, and whether a window was opened. An instrument that reads whether the part was in play counts these. */
  onCompaction?(event: CompactionEvent): void;
  onFinal?(r: { text: string; turns: number; toolUses: number; sessionId: string; usage?: { promptTokens: number; completionTokens: number }; messages?: ChatMessage[] }): void;
}

/** Live runtime-steering channel (web Ctrl+Enter / TUI Enter-while-running):
 *  the caller pushes user messages into `queue`; the running loop drains them
 *  between tool batches. `active` flips to false when the task ends, so the
 *  caller can route a late push into the next task's queue instead. */
export interface InjectChannel {
  queue: string[];
  active: boolean;
}

/** Poll-shaped runtime steering (codex Enter-inject semantics): poll() is
 *  drained at every turn boundary; each returned entry becomes a user turn
 *  in the running loop. */
export interface InjectPoll {
  poll(): Array<{ text: string }>;
}

export interface AgentTaskOptions {
  task: string;
  /** Native image attachments (data URLs) for multimodal chat models:
   * passed through to the first user message when the chat provider sees
   * images (default-multimodal policy, 2026-10-22). Text-only providers
   * never get these - the caller describes images into text instead. */
  images?: string[];
  registry: Registry;
  cfg?: HmhConfig;
  ctx?: ToolContext;
  yes?: boolean;
  /** Overrides the terminal gate (web supplies a remote one). */
  approvalAsk?: LoopApproval['ask'];
  resumeMessages?: ChatMessage[];
  /** Continue THIS session's rollout (append) instead of starting a new one -
   *  codex Resume semantics: one thread, one JSONL, appended across turns. */
  sessionId?: string;
  events?: RunnerEvents;
  /** AbortSignal: cancels the agent loop at the next turn boundary. */
  signal?: AbortSignal;
  /** Runtime-steering channel (web Ctrl+Enter / TUI Enter-while-running):
   *  either the push queue (InjectChannel, drained between tool batches) or
   *  the poll shape (drained at every turn boundary). */
  inject?: InjectChannel | InjectPoll;
  /** Fork this run from an existing session: the new rollout records the
   *  parent session id as `forkedFrom` in its session_meta. */
  forkFrom?: string;
  /** Session goal: injected into the system prompt and persisted under
   *  HMH_HOME/goals.json (when unset or null, the persisted goal for the
   *  session is used, so the goal survives resumes/forks). */
  goal?: string | null;
  /** `false`: the workspace inherits no AGENTS.md / CLAUDE.md / .cursorrules
   *  from the directories above it. For a caller that runs a task in a
   *  throwaway workspace (the agentic bench): the machine's own instructions
   *  are not part of what is being measured, and they were ending up in the
   *  transcript. Default: inherit, as every interactive surface does. */
  inheritInstructions?: boolean;
  /** A hard cap on this run's turns, for a caller that runs a task on its
   *  own behalf and has bounded it itself - the agentic bench's driver, for a
   *  task that declares one: the run ends with reason "turn-valve" when it is
   *  reached. Absent: no cap. A session a person drives is not capped, and
   *  the config's `maxTurns` is not a cap on a session: since the hard cap
   *  became a checkpoint (kernel window.ts) it was passed here and read by
   *  nobody (2026-12-16). */
  maxTurns?: number;
  /** The run's token valve, for a caller that measures on its own behalf with a
   *  model of its own and must have no valve in reach (the reading of context
   *  management, its control row). Absent: the kernel's. A caller that runs a
   *  task for a person leaves it - the valve is what stops a runaway spend. */
  maxTotalTokens?: number;
}

/** The conversation after a task: what was there before, the user's line, and
 *  the turns the task added. `result.messages` is [system prompt, ...the
 *  replayed prefix, the user's line, ...new turns]; only the new turns extend
 *  a thread - the next task replays the prefix itself and prepends its own
 *  system prompt. `prefix` is what the task was handed as `resumeMessages`
 *  (a plan directive rides in it and is not part of the thread). This is the
 *  one place the TUI, the REPL and the ACP host build their history. */
export function extendConversation(
  previous: ChatMessage[],
  task: string,
  result: { messages: ChatMessage[] },
  prefix: ChatMessage[] = previous,
): ChatMessage[] {
  return [...previous, { role: 'user', content: task }, ...replayableConversation(result.messages.slice(1 + prefix.length + 1))];
}

/** The words the rolling digest is asked in. The reading of context management (context-reading.ts) knows a digest request by them, never by the prompt: the prompt is a setting. */
export const DIGEST_ASK = 'NEWLY EVICTED CONTENT';

/** Run one full agent task end-to-end; audit + insight recording included. */
export async function runAgentTask(opts: AgentTaskOptions): Promise<LoopResult & { sessionId: string; toolsUsed: string[] }> {
  const cfg = opts.cfg ?? (await loadConfig());
  const ctx = opts.ctx ?? { cwd: process.cwd(), home: homeDir() };
  // 2026-12-05: a task text written to a local record has the credentials
  // configured in this home removed, not only the key shapes
  const knownSecrets = await loadConfiguredSecrets(ctx.home);
  const events = opts.events ?? {};
  // inject accepts either the push channel (legacy) or the poll shape
  const injectChannel = opts.inject && 'queue' in opts.inject ? opts.inject : undefined;
  const injectPoll = opts.inject && 'poll' in opts.inject ? opts.inject : undefined;
  if (injectChannel) injectChannel.active = true; // channel is live for this task
  // resume = append to the same rollout; a missing/unreadable id falls back
  // to a fresh session so a renamed-away file never breaks the conversation
  const resumed = opts.sessionId ? await Session.resume(ctx.home, opts.sessionId) : null;
  const session = resumed ?? Session.create(ctx.home, ctx.cwd, cfg.provider.model, opts.forkFrom ? { forkedFrom: opts.forkFrom } : {});
  // a resumed session appends to one file: what is read back at the end is this run's part of it
  const transcriptFrom = resumed ? await transcriptSize(session.file) : 0;
  // session-level goal: explicit opts.goal wins; otherwise the persisted
  // goal (HMH_HOME/goals.json) carries over into resumed/forked sessions
  const goal = opts.goal ?? (await getGoal(ctx.home, session.id));
  // V2 M1 flight recorder: every run leaves a typed, replayable trajectory
  // under <home>/runs/<run-id>/. Best-effort by contract - storage failures
  // are swallowed inside the recorder and can never fail the task itself.
  const traj = createTrajectoryRecorder(ctx.home, { task: opts.task, model: cfg.provider.model, cwd: ctx.cwd });
  // the harness this run actually has, as names: which context manager, how approval is asked for, what limits
  traj.emit('run.started', 'user', { task: brief(opts.task, 400), parts: partsRecord(partsOf({ cfg, maxTurns: opts.maxTurns, yes: opts.yes })) });
  // Cognitive OS (blueprint 2026-09 CL-001): the same tool-call stream also
  // feeds the COGNITIVE trajectory store + episodic memory index, so goal/
  // exploration/learning layers have real data from day one. Best-effort.
  const cogRec = new CognitiveRunRecorder(ctx.home, opts.task, session.id, ctx.cwd);
  // V2 M10 shadow router: log what the adaptive router WOULD pick vs the live
  // static route - data for a later, gated switch (never steers traffic now)
  {
    const routing = (cfg as { routing?: Record<string, string> }).routing ?? {};
    const features = extractFeatures(opts.task);
    const sug = routeDecision(features, {
      actual: routing.chat ?? 'default',
      harmonyRoute: routing['chat-harmony'],
      heavyRoute: routing['chat-heavy'],
      defaultRoute: routing.chat ?? 'default',
    });
    void recordRoutingOutcome(ctx.home, {
      time: new Date().toISOString(),
      task: redactSecrets(opts.task, knownSecrets).slice(0, 400),
      features: sug.features,
      actual: sug.actual,
      suggested: sug.suggested,
      reason: sug.reason,
    }).catch(() => undefined);
  }
  // workspace scoping + optional embedding hybrid for memory retrieval.
  // Embeddings only when routing.embedding is EXPLICITLY set - an inherited
  // chat route would 404 on /embeddings once per task for nothing.
  const workspace = await workspaceForCwd(ctx.home, ctx.cwd);
  const embeddingRoute = (cfg as { routing?: Record<string, string> }).routing?.['embedding'];
  const embedding = embeddingRoute && cfg.providers?.[embeddingRoute]
    ? cfg.providers[embeddingRoute] as EmbeddingProvider
    : undefined;
  // contextPack needs the session id: canary injection is deterministic
  // per-session (stable attribution), decided before the prompt is built
  const pack = await contextPack(opts.task, session.id, { workspace, embedding });

  const agentsMd = opts.inheritInstructions === false ? null : await discoverAgentsMd(ctx.cwd);
  const system = buildSystemPrompt({
    cwd: ctx.cwd,
    home: ctx.home,
    memory: pack.memory,
    skills: pack.skills,
    insights: pack.insights,
    ...(pack.cognitive ? { cognitive: pack.cognitive } : {}),
    model: cfg.provider.model,
    locale: cfg.locale,
    agentsMd: agentsMd ?? undefined,
    ...(goal ? { goal } : {}),
  });

  // system prompt token count: the prompt has been quietly growing (Codex 9
  // instructions + AGENTS.md + memory + skills + insights) while no cost gate
  // watches IT - this makes the size visible every run (review finding #5)
  const systemTokens = Math.ceil(system.length / 4);
  events.onLine?.(`  [prompt] system: ${system.length} chars (~${systemTokens} tokens) · ${agentsMd ? 'AGENTS.md: yes' : 'no AGENTS.md'}`);
  traj.emit('context.assembled', 'system', {
    systemChars: system.length,
    systemTokens,
    agentsMd: Boolean(agentsMd),
    memoryChars: pack.memory.length,
    skills: pack.skills.length,
    insights: pack.insights.length,
    cognitiveChars: pack.cognitive.length,
  });

  await session.user(opts.task);

  // YOLO fix: when yes=true the caller's approvalAsk (TUI dialog, web remote
  // gate) must NOT override the auto-approve gate - it used to take
  // precedence unconditionally, so /yolo was cosmetic (user-reported).
  // 2026-09-25: the live toggle also gates a caller-supplied approvalAsk -
  // the web remote gate is bypassed the moment /yolo goes on, mid-run too.
  const approval: LoopApproval = (opts.approvalAsk && !opts.yes)
    ? { ask: async (name, args) => (liveYolo.on ? true : opts.approvalAsk!(name, args)) }
    : makeApproval(cfg, opts.yes === true);
  spawnBase.current = {
    provider: resolveProvider(cfg, 'chat'),
    ctx,
    approval,
    session,
    onLine: (l) => events.onLine?.(l),
  };

  // default-multimodal (2026-10-22): only attach images natively when the
  // chat model can actually see them; a text-only chat model must receive
  // text the caller already described
  const nativeImages = chatSeesImages(resolveProvider(cfg, 'chat')) ? opts.images : undefined;
  // Continuing a session means continuing its CONVERSATION. A caller that hands
  // over only the session id (the browser sidebar) used to get a fresh context
  // every time: the rollout grew, the model saw one message. `resumeMessages`,
  // when given, is the caller's own history and wins - an empty array is a
  // deliberate fresh start (the web's "new task").
  const resume = opts.resumeMessages
    ?? (resumed ? replayableConversation((await loadTranscript(resumed.file))?.messages ?? []) : []);
  const messages: ChatMessage[] = [
    { role: 'system', content: system },
    ...resume,
    { role: 'user', content: opts.task, ...(nativeImages && nativeImages.length ? { images: nativeImages } : {}) },
  ];

  const toolsUsed: string[] = [];
  // self-noted failure patterns: 2+ errors from one tool become a memory
  // note, so the NEXT session starts knowing what broke this one (the
  // self-evolution loop's missing per-session feedback channel)
  const toolErrors = new Map<string, string[]>();
  // rolling digest hook: compaction-evicted tool output is distilled into a
  // persistent summary note by the chat model instead of being dropped
  // (failures degrade silently to the deterministic prune inside the kernel)
  const chatProvider = resolveProvider(cfg, 'chat');
  // the writes of the context manager - the digest here, the handoff of the second manager below - are made
  // by the provider routed for `context` when the home named one, and by the chat route otherwise
  const contextProvider = resolveProvider(cfg, 'context');
  const { chat: chatFn, countModelCall } = await import('@hmharness/kernel');
  // Each of these calls says what it spent, counted as the loop counts a call: until 2026-12-16 the calls that wrote a digest or a handoff were in no run's usage, and what a context setting costs could not be read where it is spent (under a small window a handoff was written on most turns).
  const summarizeContext = async (input: { previousDigest: string | null; evicted: string[] }) => {
    const messages: ChatMessage[] = [
      { role: 'system', content: digestPromptOf(cfg) },
      { role: 'user', content: (input.previousDigest ? `PREVIOUS DIGEST (merge, keep still-relevant facts):\n${input.previousDigest}\n\n` : '') + `${DIGEST_ASK}:\n${input.evicted.join('\n---\n').slice(0, 24_000)}` },
    ];
    const r = await chatFn(contextProvider, messages, undefined, { signal: opts.signal });
    return { text: r.message.content ?? '', usage: countModelCall(r, messages.reduce((n, m) => n + (m.content?.length ?? 0), 0)) };
  };
  // Context management, second version (config contextManager.mode === 'v2'):
  // what was evicted is written into a structured handoff by a model on the
  // `context` route, and can be fetched back through recall_context. A failed
  // call leaves the prune, as it does for the digest. Absent, or any other
  // mode: the prune and the digest, as before.
  const cm = cfg.contextManager?.mode === 'v2' ? cfg.contextManager : undefined;
  // the settings as they stand: `mode` and `handoffPrompt` ride along, and the manager reads neither as a setting
  const contextManager = cm && new ContextManager(cm, async (input) => {
    const prompt = handoffPrompt(input, cm.handoffPrompt);
    const r = await chatFn(contextProvider, [{ role: 'system', content: prompt.system }, { role: 'user', content: prompt.user }], undefined, { signal: opts.signal });
    return { text: r.message.content ?? '', usage: countModelCall(r, prompt.system.length + prompt.user.length) };
  });
  // v0.24 P2A research: opt-in conditioned action gate (config gate.enabled,
  // DEFAULT OFF — the 66-run live arc: mechanism + selectivity proven, task
  // gain unproven, ~2x token cost on non-failing runs; production A/B only)
  const gateTau = cfg.gate?.tau ?? 0.7;
  const actionGate = cfg.gate?.enabled === true ? await buildConditionedGate(ctx.home, gateTau) : undefined;
  if (actionGate) traj.emit('gate.enabled', 'system', { tau: gateTau });
  const result = await runLoop({
    provider: chatProvider,
    registry: opts.registry,
    messages,
    ctx,
    signal: opts.signal,
    // the cap is the caller's when it named one (AgentTaskOptions.maxTurns); the config's number is not a cap on a session
    maxTurns: opts.maxTurns,
    // the token valve is the caller's when it named one (AgentTaskOptions.maxTotalTokens); absent: the kernel's
    maxTotalTokens: opts.maxTotalTokens,
    maxContextChars: cfg.maxContextChars,
    summarizeContext,
    contextManager,
    // runtime steering: drain the caller's injection channel after each tool
    // batch; the injected text lands as a user message in the live transcript
    // (web Ctrl+Enter / TUI Enter-while-running)
    injectQueue: injectChannel ? () => injectChannel.queue.length ? injectChannel.queue.shift()! : null : undefined,
    // poll-shaped steering: drained at every turn boundary (codex semantics)
    injections: injectPoll,
    approval: spawnBase.current.approval,
    toolGate: actionGate,
    events: {
      onDelta: (kind, chunk) => events.onDelta?.(kind, chunk),
      onInjected: (message) => {
        // keep the rollout complete: an injected user message is part of the
        // session transcript, not just the working copy
        void session.user(message);
        traj.emit('user.injected', 'user', { preview: brief(message, 160) });
        events.onInjected?.(message);
      },
      onToolCall: (name, args) => {
        toolsUsed.push(name);
        traj.emit('tool.requested', 'tool', { name, args: brief(args, 120) });
        cogRec.call(name, args);
        events.onToolCall?.(name, args);
      },
      onToolResult: (name, output, isError, notRun) => {
        void session.tool(name, output, isError);
        if (notRun) {
          // Refused by the action gate, declined by the user, or not approved in
          // time: the tool never
          // ran, so this is not the tool failing. It used to be recorded as one
          // and learned from - a gate refusal of `web_search` became another
          // failed `web_search` in the statistics the gate is built from, so a
          // blocked action type could never recover (2026-11-26).
          traj.emit('tool.completed', 'tool', { name, isError, notRun, preview: brief(output, 120), chars: output.length });
          cogRec.skip(name);
        } else {
          if (isError) {
            const list = toolErrors.get(name) ?? [];
            list.push(output.split('\n')[0].slice(0, 120));
            toolErrors.set(name, list);
            traj.emit('error.observed', 'tool', { name, preview: brief(output, 160) });
          }
          // the whole length of the result rides along (2026-12-17): the readings keep a head of each output, and could not say how many results a run's cap had cut
          traj.emit('tool.completed', 'tool', { name, isError, preview: brief(output, 120), chars: output.length });
          cogRec.result(name, output, isError);
        }
        events.onToolResult?.(name, output, isError, notRun);
      },
      onApproval: (name, args, granted) => {
        void session.approval(name, granted);
        traj.emit(granted ? 'tool.approved' : 'tool.denied', 'system', { name });
        events.onApproval?.(name, args, granted);
      },
      onGate: (name, _args, allowed, reason) => {
        // v0.24 P2A telemetry: every gate consult lands in the trajectory —
        // production A/B reads these events, not lab reconstructions
        traj.emit('gate.consulted', 'system', { name, allowed, reason: reason ? brief(reason, 200) : undefined });
      },
      onCompaction: (e) => {
        // every compaction of the second context manager is on the record: what went, how large the view was and became, whether a window was opened, how many old calls were cut to their head, what the cap took off a handoff that ran past it, and how each write of the handoff was made
        traj.emit('context.compacted', 'system', { turn: e.turn, reason: e.reason, charsBefore: e.charsBefore, charsAfter: e.charsAfter, evicted: e.evicted.length, handoffChars: e.handoffChars, fresh: e.fresh, ...(e.shortenedCalls ? { shortenedCalls: e.shortenedCalls } : {}), writes: e.writes, writeMs: e.writeMs, writeUsage: e.writeUsage, ...(e.handoffCutChars ? { handoffCutChars: e.handoffCutChars } : {}), ...(e.writeKinds ? { writeKinds: e.writeKinds } : {}) });
        events.onCompaction?.(e);
      },
      onAssistant: async (m) => {
        // stamp the event when the message lands, not after the session
        // write drains - awaiting first made model.responded land AFTER
        // run.completed in the timeline
        traj.emit('model.responded', 'agent', { contentChars: m.content?.length ?? 0, toolCalls: m.tool_calls?.length ?? 0 });
        await session.assistant(m.content ?? null, m.tool_calls, chatProvider.model);
      },
    },
  }).catch(async (err: unknown) => {
    // the failure is on record before it surfaces - same reason as below
    await settleRecord(traj.finish({ success: false, reason: 'error', error: brief(String(err), 200) }, { toolUses: toolsUsed.length }));
    // The rollout EXISTS on disk (session/create + the user event were written
    // before the loop started), but the throw used to hide its id from every
    // caller — the TUI never bound currentSessionId on the error path, so
    // /export said "nothing to export" and the next task silently forked a
    // fresh session. Attach the id; error paths keep the thread bound.
    throw Object.assign(err instanceof Error ? err : new Error(String(err)), { sessionId: session.id });
  });
  // the task ended (or died): late pushes must queue for the NEXT task instead
  // of silently vanishing into a channel nothing drains
  if (injectChannel) injectChannel.active = false;
  if (actionGate) traj.emit('gate.summary', 'system', actionGate.stats());
  // The run record is on disk before the task is reported done: finish() resolves
  // once the recorder's queue - every append and the summary write - has
  // drained. It used to be fired without the await, and the recorder is a
  // fire-and-forget queue: measured 2026-11-27 on the released code, at the
  // instant the task returned the record was still incomplete in 22 of 40 runs
  // (37 of 40 with every core busy) - the last events, or the summary, landed
  // a moment later. A reader of `runs/` right after a task (a test, a list
  // refresh, an export) would find its tail missing; on a slow CI runner one did.
  // The record is an audit trail: if it cannot be written - or takes absurdly
  // long - the task itself still stands and the answer is not held up for it
  // (settleRecord bounds the wait).
  await settleRecord(traj.finish(
    { success: result.reason === 'final', reason: result.reason },
    { turns: result.turns, toolUses: result.toolUses, promptTokens: result.usage.promptTokens, completionTokens: result.usage.completionTokens },
  ));
  // cognitive trajectory + episodic index land AFTER the observability
  // recorder settles, still before onFinal so callers can rely on both
  await cogRec.finish(result.reason === 'final', { turns: result.turns, toolUses: result.toolUses, task: opts.task });
  // routing.outcome backfill: did the ACTUAL route succeed? (shadow stats)
  {
    const routing = (cfg as { routing?: Record<string, string> }).routing ?? {};
    const features = extractFeatures(opts.task);
    const sug = routeDecision(features, {
      actual: routing.chat ?? 'default',
      harmonyRoute: routing['chat-harmony'],
      heavyRoute: routing['chat-heavy'],
      defaultRoute: routing.chat ?? 'default',
    });
    void recordRoutingOutcome(ctx.home, {
      time: new Date().toISOString(),
      task: redactSecrets(opts.task, knownSecrets).slice(0, 400),
      features: sug.features,
      actual: sug.actual,
      suggested: sug.suggested,
      reason: sug.reason,
      outcome: result.reason === 'final' ? 'ok' : result.reason,
      tokens: result.usage.promptTokens + result.usage.completionTokens,
    }).catch(() => undefined);
  }

  // ---- instant feedback: learn from THIS task's mistakes, not 8 tasks later ----
  // Tier 1 (always, zero cost): raw error pattern → memory self-note. Lowered
  // to 1 failure for system-level patterns (shell incompat, auth, missing
  // binary) - those never self-correct on retry; 2 for generic errors.
  try {
    const SYSTEM_ERR = /not (recognized|found|exist)|ENOENT|EACCES|ECONN|HTTP 4\d\d|authentication|unauthorized|command not found|is not an? (internal|external)/i;
    for (const [name, errs] of toolErrors) {
      const systemLevel = errs.some((e) => SYSTEM_ERR.test(e));
      const threshold = systemLevel ? 1 : 2;
      if (errs.length < threshold) continue;
      const notes = await readNotes(ctx.home);
      const last = notes.slice(-40).map((n) => n.text).join('\n');
      if (last.includes(`[self-note] tool ${name}`)) continue;
      await appendMemory(ctx.home, `[self-note] tool ${name} failed ${errs.length}x in one session; samples: ${[...new Set(errs)].slice(0, 2).join(' | ')}`, workspace ?? undefined);
    }
  } catch {
    /* memory is best-effort; never fail the task on it */
  }

  // Tier 2 (if errors occurred): one quick model call - "what went wrong,
  // what to do differently" - written to memory immediately. This is the
  // per-session reflection the user asked for: mistakes corrected in real
  // time, not batched 8 sessions later.
  if (toolErrors.size > 0) {
    void (async () => {
      try {
        const { chat: chatFn } = await import('@hmharness/kernel');
        const provider = resolveProvider(cfg, 'evolve');
        if (!provider.apiKey) return;
        const errSummary = [...toolErrors.entries()].map(([n, e]) => `${n}: ${[...new Set(e)].slice(0, 2).join('; ')}`).join('\n').slice(0, 600);
        const task = opts.task.slice(0, 150);
        const r = await chatFn(provider, [
          { role: 'system', content: 'You distill agent failure lessons. Given a task and its tool errors, output ONE actionable note (max 180 chars) starting with a verb: what to do differently next time on THIS machine/environment. If the errors are trivial/transient, output exactly NONE.' },
          { role: 'user', content: `Task: ${task}\nTool errors:\n${errSummary}` },
        ]);
        const lesson = (r.message.content ?? '').trim();
        if (lesson && lesson.toUpperCase() !== 'NONE' && lesson.length < 300) {
          await appendMemory(ctx.home, `[lesson] ${lesson}`, workspace ?? undefined);
        }
      } catch {
        /* reflection is best-effort */
      }
    })();
  }

  await session.final(result.text, result.turns, result.toolUses);
  // what the run's own trajectory showed (stage 2 of the self-evolution plan,
  // 2026-12-13): `outcome` says only whether an answer came, and it was `ok`
  // for 95.9% of 2440 run records. The transcript is complete here - the
  // session's writes are chained and the last one was awaited.
  let trajectory: Awaited<ReturnType<typeof sessionFailureModes>>;
  try { trajectory = await sessionFailureModes(session.file, transcriptFrom); } catch { /* the record is written without it */ }
  await recordInsight(ctx.home, {
    time: new Date().toISOString(),
    session: session.id,
    // the whole task: recordInsight redacts it and only then shortens it
    // (a task shortened here first left the start of a pasted key in the archive)
    task: opts.task,
    // 2026-11-25: use the kernel's own stop reason (the same signal the
    // observability trajectory, the cognitive recorder and the routing
    // backfill already consume above) instead of re-deriving a two-valued
    // "turn-budget"/"ok" from the turn count. The old line made every task
    // that merely finished inside the budget read as "ok", so the impact
    // loop's okRate measured "did not time out", not outcome.
    // SCOPE - honest boundary: reason==='final' means "the model produced a
    // final answer", NOT "the answer is correct". Correctness needs an
    // external verifier; this fix aligns the signal and stops mis-labelling
    // valve/interrupt stops as successes.
    outcome: result.reason === 'final' ? 'ok' : result.reason,
    turns: result.turns,
    toolUses: result.toolUses,
    toolsUsed: [...new Set(toolsUsed)],
    ...(trajectory ? { failureModes: trajectory } : {}),
    skillsInjected: pack.skillsInjected,
    // plan C (2026-09-27): provenance for cross-project experience - a
    // lesson learned in project A stays retrievable everywhere (plan A
    // retrieval is global) AND carries its origin so the model can weigh
    // "same tooling" vs "different codebase" advice appropriately
    ...(workspace ? { workspace } : {}),
  });
  // daily self-evolution: every N insights, one background cycle fires
  // (default on; autoEvolveEvery: 0 disables). Fire-and-forget - it never
  // blocks the reply, and its own guards (bench gate, holdout, poison
  // screen, skills/+memory/ only) apply unchanged.
  const every = cfg.autoEvolveEvery ?? 3;
  if (every > 0) {
    try {
      const count = (await readInsights(ctx.home, 10_000)).length;
      if (count > 0 && count % every === 0) void triggerBackgroundEvolve(ctx.home);
    } catch {
      /* insight count is best-effort */
    }
  }
  // The conversation rides along so cross-task callers (web thread mode, the
  // TUI, the REPL, ACP hosts) can extend their thread with the assistant turns.
  // It is the transcript the LOOP had - [system, ...replayed prefix, the user's
  // line, ...assistant steps, tool results, the answer]. Until 0.23.56 the
  // input array was returned here instead: every follow-up in every surface
  // then saw the user's earlier lines and not one thing the assistant had done.
  const conversation = result.messages;
  events.onFinal?.({ text: result.text, turns: result.turns, toolUses: result.toolUses, sessionId: session.id, usage: result.usage, messages: conversation });
  return { ...result, sessionId: session.id, toolsUsed: [...new Set(toolsUsed)] };
}

/** One background evolution cycle (auto-triggered). Logs to the evolution
 *  journal only; failures never surface into the user's chat. */
async function triggerBackgroundEvolve(home: string): Promise<void> {
  try {
    // the gate of a proposal's own task is read off the config here too: on
    // in a process that registered a runner (the cli's), off with the reason otherwise - kept on the report
    const { buildCaseRunner, carriedGateOf, runEvolution } = await import('@hmharness/evolution');
    const { defaultConfig, loadConfig, resolveProvider, chat } = await import('@hmharness/kernel');
    const cfg = await loadConfig();
    const provider = resolveProvider(cfg, 'evolve');
    if (!provider.apiKey) return; // no provider configured - stay quiet
    const reg = nativeRegistry(0);
    // 2026-11-25 root cause #2: this runner used to drop the skills prompt
    // (its signature ignored the second argument), so the baseline and the
    // candidate got identical messages and the gate compared A against A.
    // Non-tool cases now go through the shared case-runner, which always
    // injects; tool cases pass the prompt into the loop's system prompt.
    const plainRunCase = buildCaseRunner({ chat: (msgs) => chat(provider, msgs) });
    await runEvolution({
      home,
      provider,
      runCase: async (c, skillsPrompt) => {
        if (c.tools) {
          const { buildSystemPrompt } = await import('./prompt.ts');
          const res2 = await runLoop({
            provider,
            registry: reg,
            messages: [
              { role: 'system', content: buildSystemPrompt({ cwd: process.cwd(), home, memory: '', skills: skillsPrompt ?? '', insights: '', model: provider.model }) },
              { role: 'user', content: c.prompt },
            ],
            ctx: { cwd: process.cwd(), home },
            maxTurns: 6,
          });
          return res2.text;
        }
        return plainRunCase(c, skillsPrompt ?? '');
      },
      agentic: carriedGateOf(cfg, home, provider),
      log: () => undefined,
    });
    void defaultConfig; // referenced for type stability of the dynamic import
  } catch {
    /* background cycle failures are recorded by runEvolution itself or stay silent */
  }
}
