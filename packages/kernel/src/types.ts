/**
 * @hmharness/kernel - types
 * The kernel contract surface. Deliberately small: a Tool, a chat message,
 * a provider config. Everything else in hmharness composes from these.
 */
import { httpFetch } from './http-transport.ts';

/** A JSON-Schema-shaped parameter description (OpenAI tool-call format). */
export interface JsonSchema {
  type: string;
  properties?: Record<string, unknown>;
  required?: string[];
  [key: string]: unknown;
}

/** Uniform tool execution result. */
export interface ToolResult {
  output: string;
  isError?: boolean;
}

/** Per-invocation context handed to every tool. */
export interface ToolContext {
  /** Working directory for filesystem/shell tools. */
  cwd: string;
  /** hmharness home (isolated state root, e.g. ~/.hmharness). */
  home: string;
}

/** A capability the agent may call. The entire extension surface. */
export interface Tool {
  name: string;
  description: string;
  parameters: JsonSchema;
  /**
   * Declarative risk marker: when this returns true the loop must obtain
   * user approval before executing (see LoopOptions.approval). Absent or
   * false means read-only / safe. Remote (MCP) tools default to needing
   * approval unless their server is marked trusted.
   */
  needsApproval?(args: Record<string, unknown>, ctx?: ToolContext): boolean;
  /**
   * Read-only: the result depends only on (args, world state) and executing
   * it never changes world state (read_file, list_dir). The loop's repeat
   * dedup serves a cached result ONLY for readOnly tools, and only while no
   * state-changing call has run since. Absent = state-changing: an exact
   * repeat always executes for real.
   */
  readOnly?: boolean;
  /**
   * Never served from the loop's repeat dedup: an exact repeat always
   * executes and returns its whole result. For a read-only tool whose full
   * result is the point - a cached 500-char head is the one thing
   * `recall_context` exists to prevent.
   */
  noDedup?: boolean;
  execute(args: Record<string, unknown>, ctx: ToolContext): Promise<ToolResult>;
}

/** OpenAI-style chat message, reused across provider adapters. */
export interface ChatMessage {
  role: 'system' | 'user' | 'assistant' | 'tool';
  content: string | null;
  /** Native image attachments (data URLs) for MULTIMODAL chat models
   * (2026-10-22 default-multimodal policy): the provider assembles these
   * into OpenAI image_url content parts on the wire, so the chat model
   * sees the actual image instead of a pre-described text summary. Only
   * user messages carry them; content stays plain text for every
   * downstream consumer (transcript/compaction/preview are untouched).
   * Text-only chat models never set this - they keep the describe-chain
   * detour (chatVision prefix). */
  images?: string[];
  tool_calls?: Array<{
    id: string;
    type: 'function';
    function: { name: string; arguments: string };
  }>;
  tool_call_id?: string;
  name?: string;
}

/**
 * Default-multimodal policy (2026-10-22): the CHAT model is assumed to see
 * images natively unless its provider is explicitly marked
 * `supportsVision: false`. Callers use this to decide between sending
 * images as native attachments (multimodal) and the describe-chain detour
 * (text-only) - never unconditionally describing.
 */
export function chatSeesImages(p: ProviderConfig): boolean {
  return p.supportsVision !== false;
}

/** Connection settings for an OpenAI-compatible endpoint. */
export interface ProviderConfig {
  baseUrl: string;
  apiKey: string;
  model: string;
  /** Custom auth header name for gateways that reject Bearer (e.g. 'X-Api-Key'
   *  for freellmapi). Omit for standard Authorization: Bearer; on 401 the
   *  provider renegotiates with X-Api-Key automatically. */
  authHeader?: string;
  /** Per-request timeout override (ms). Slow reasoning models (free-tier
   *  tokenrouter took 84s on an evolve-sized prompt vs the 120s default)
   *  set e.g. 240000 on the evolve/bench routes. */
  timeoutMs?: number;
  /** Explicit context window (tokens) for this model. Overrides the
   *  built-in registry; the transcript budget then scales to the window
   *  (see window.ts) instead of the fixed legacy default. */
  contextWindow?: number;
  /** Capability marker: can this model accept image input?
   *  Set `false` on a text-only model that is (or might be) named by
   *  `routing.vision`. resolveProvider('vision') then SKIPS it instead of
   *  silently posting screenshots to a blind model - which answers HTTP 200
   *  with "I can't view the image" and used to be graded as "the expected
   *  UI text is not on screen" (a FALSE-NEGATIVE regression FAIL).
   *  Omitted = unknown, and the provider is used as before. */
  supportsVision?: boolean;
}

/** User-level configuration (HMH_HOME/config.json). */
export interface HmhConfig {
  provider: ProviderConfig;
  maxTurns: number;
  /** 'ask' (default) prompts before risky tools; 'auto' approves everything. */
  approval?: 'ask' | 'auto';
  /** Rough context budget in chars before old tool outputs get pruned. */
  maxContextChars?: number;
  /** Context management, second version: opt-in with `mode: 'v2'`. Every
   *  evicted tool output can be fetched back through `recall_context`, the
   *  evicted text is written into a structured handoff, a fresh window opens
   *  after enough rebuilds or when pruning cannot bring the transcript down,
   *  and the usage the provider reports can start a compaction early. Absent,
   *  or any other mode: the prune and its rolling digest, as before. */
  contextManager?: {
    mode?: 'legacy' | 'v2';
    /** The system prompt of the rolling digest - the prune's summary, which a run on
     *  the legacy path writes whenever its context is compacted. The default asks for at
     *  most 120 words of kept facts. */
    digestPrompt?: string;
    /** The system prompt of the handoff hook. The default asks for fixed sections - for the handoff written again whole; for one section more when a section fits beside the handoff that stands; and, on a roll, for one section in place of the sections added since the base. */
    handoffPrompt?: string;
    /** The most a handoff may be, in chars (default 8,000). */
    maxHandoffChars?: number;
    /** The most one appended section of the handoff is, in chars (default 8,000 - the handoff's own cap, so every write after the first writes the handoff again whole). Lower, a write adds one section about what was evicted since while a section fits beside the handoff that stands. */
    handoffSectionChars?: number;
    /** Whether the handoff rolls when no section fits beside it any more (default false - no real reading has kept it yet, 2026-12-17). The handoff that stands is a base - the last write made whole - and the sections added after it. On: a write that could not append one more section, where one would fit beside the base, writes the sections since the base and what was evicted now into one section, and keeps the base; the handoff is written again whole only when a section would not fit beside the base either. */
    handoffRoll?: boolean;
    /** With `handoffRoll` on, a write rolls once this many sections stand since the base (default 0: as many as fit beside the base, a roll only when one more would not fit). Set to 1, the handoff stands at the base and one section. Nothing changes while `handoffRoll` is off. */
    handoffRollAfter?: number;
    /** A handoff is written over what was evicted only once at least this many chars of evicted output wait (default 20,000; 0 is a write on every pass, as it was until 2026-12-17). Under a small window a pass came on almost every turn of a real run, and every write wrote the handoff again whole; on a real reading with 20,000, 9 of 14 passes and 6 of 18 wrote a handoff where every pass had, and the runs were shorter. What waits is in the store all the same, and can be fetched back; a window that is about to open writes over everything that waits, whatever this says. */
    handoffMinEvictedChars?: number;
    /** A fresh window opens after the handoff has been rebuilt this many times (default 4). */
    rebuildsBeforeFresh?: number;
    /** The share of the model's window at which the usage the provider reports starts a compaction (default 0.75). */
    usageTrigger?: number;
    /** Messages kept after a fresh window, from a turn boundary (default 8). */
    keepRecentMessages?: number;
    /** The most the store of evicted outputs holds, in chars (default 2,000,000). */
    storeMaxChars?: number;
    /** The most of one evicted output the handoff hook is shown: its head, and its tail (default 6,000). */
    summarizeChunkChars?: number;
    /** The most the hook is shown at once, over all outputs (default 48,000). */
    summarizeMaxChars?: number;
  };
  /** MCP servers whose tools are projected into the registry at startup. */
  mcpServers?: Record<string, McpServerImport>;
  /** SSH hosts the agent may operate (name -> {host,user,port,keyPath}).
   *  Secrets stay in HMH_HOME; the ssh_run tool reads them from here. */
  sshHosts?: Record<string, { host: string; user: string; port?: number; keyPath?: string }>;
  /** Vision-capable provider for see_image (any OpenAI-compatible endpoint). */
  vision?: ProviderConfig;
  /** Tried in order after `vision` fails (multi-provider resilience). */
  visionFallbacks?: ProviderConfig[];
  /** UI + system-prompt language. Default 'zh'. */
  locale?: 'zh' | 'en';
  /** UI theme preference: 'dark' (default) | 'light' | 'system'. */
  theme?: 'dark' | 'light' | 'system';
  /** Action gate (v0.24 P2A research, 2026-10-15): when enabled, a
   *  sequence-conditioned world-model gate consults before every tool call
   *  and refuses historically-risky patterns (read_file->edit_file style).
   *  DEFAULT OFF: live experiments (66 runs) showed zero task gain on
   *  non-failing populations at ~2x token cost — opt-in for production A/B
   *  telemetry only. tau = minimum acceptable success rate (default 0.7). */
  gate?: { enabled?: boolean; tau?: number };
  /** Run a background evolution cycle after every N recorded insights
   *  (default 3; 0 disables). Tier 3 of the feedback ladder: Tier 1 = raw
   *  error self-notes (every task, zero cost), Tier 2 = one model-call
   *  lesson per erroring task (instant reflection), Tier 3 = this - full
   *  cycle with bench gate. Guards unchanged: double-gate, holdout, poison
   *  screen; writes skills/ + memory/ + evolution logs, and repo code only
   *  when evolution.autoPatch is explicitly enabled. */
  autoEvolveEvery?: number;
  /** Evolution-cycle options. autoPatch (default FALSE) opts into code-level
   *  self-evolution (the DGM-style sandboxed patch loop). Off by default:
   *  self-modifying systems are unsafe by default (the DGM paper's own
   *  framing) - with it off, evolution writes only skills/ + memory/ + its
   *  own logs, never repo code. */
  evolution?: {
    /** Enable the code-patch (self-modification) step. Default false. */
    autoPatch?: boolean;
    /** The step that proposes a setting for one part of the harness - today
     *  the second context manager's. Default false. `true`: a cycle reads the
     *  setting in force and each of its neighbours on a scripted session - no
     *  model is called and no token is spent - and keeps as a proposal the
     *  neighbour that keeps more facts on the session held out for judging;
     *  nothing is written to this configuration, the proposal is on the
     *  cycle's report and in evolution/parts.jsonl. With `gate` too: a kept
     *  proposal is read on real tasks before it is applied - every task of the
     *  directory under both settings, paired - and is applied only if it is not
     *  worse there, the part was in play (a compaction happened), and its cost
     *  is within `maxCostRatio` of the setting in force's. A task under which
     *  no run compacted says nothing about a context setting and is not
     *  counted, for the candidate or against it; and `kept` on fewer pairs
     *  than the gate is registered for (60, over the tasks under which the
     *  part was in play) is read `too few pairs` and nothing is applied,
     *  unless `applyOnFewPairs` is set - a directory too small to make that
     *  many pairs can then never have a proposal applied without it. What was
     *  in force is recorded (evolution/parts-applied.jsonl) and comes back with
     *  `hmh evolve --undo-part`. Know what it means to give the gate: real
     *  model calls - `maxTokens` is read before every run, and no further run
     *  starts in a cycle once that many were spent - and the tasks' tests run
     *  as real processes on this machine. It needs a process that can read a
     *  part and run a task (the cli's), and a run on the second context
     *  manager: the prune has no setting a scripted session can read. */
    parts?: boolean | { gate: { tasks: string; maxTokens: number; repeats?: number; maxCostRatio?: number; applyOnFewPairs?: boolean } };
    /** The gate of a proposal's own task (stage 3.4, fifth part). Off unless
     *  this is set. On, a proposal of the evolution loop may carry a task
     *  that reproduces the failure mode it names, and the candidate is run on
     *  it under both arms before its bench: a candidate its own task calls
     *  worse is rejected there. Know what it means to turn it on: real model
     *  calls - `maxTokens` is read before every run, and no further run
     *  starts in a cycle once that many were spent - and the tests the model
     *  wrote for its task run as real processes on this machine, under no
     *  fence, before anything is spent on the task. `repeats`: pairs an arm
     *  is run - 6 unless given, never fewer than 2 or more than 6. */
    agenticGate?: { maxTokens: number; repeats?: number };
  };
  /** Named vendor endpoints for multi-provider routing. */
  providers?: Record<string, ProviderConfig>;
  /** Web UI exposure. Default loopback-only (zero remote attack surface).
   *  LAN/WAN listening REQUIRES a token: the approval endpoint is RCE by
   *  design, so any non-loopback bind without auth is a remote-code-execution
   *  hole, not a feature. */
  web?: {
    /** 'loopback' (default) | 'lan' | 'wan'. lan = bind 0.0.0.0, host-allowlist
     *  accepts private-range IPs; wan = same but host-allowlist is disabled
     *  (any Host/Origin header accepted) because WAN visitors arrive through
     *  NAT/frp/tailscale domains we cannot enumerate. Token is MANDATORY for
     *  both. */
    exposure?: 'loopback' | 'lan' | 'wan';
    /** Shared secret for non-loopback access. Sent as ?key= on first load,
     *  then via the X-Hmh-Key header (SSE cannot set custom headers, so the
     *  page keeps the key in sessionStorage and appends it to /api/events). */
    token?: string;
    /** Internet tunnel intent (cloudflared Quick Tunnel / pinggy). Set from
     *  the pairing modal; on restart the server brings the tunnel back so
     *  previously printed QR URLs do not rot into Cloudflare 1033 pages. */
    tunnel?: boolean;
  };
  /** Per-purpose provider names resolved against `providers`. */
  routing?: {
    /** main chat loop (default: `provider`) */
    chat?: string;
    /** see_image (default: `vision`) */
    vision?: string;
    /** evolution meta-calls (default: chat) */
    evolve?: string;
    /** bench runner (default: chat) */
    bench?: string;
    /** LLM-as-judge session scoring (J1; default: chat). Point it at a
     *  DIFFERENT model family than the actor so preference pairs are not
     *  self-graded. */
    judge?: string;
    /** the writes of the context manager - the handoff of the second
     *  manager, the digest of the prune (default: chat). Only the model
     *  that writes them asks this route: on a real run under a small window
     *  (2026-12-17) 18 passes wrote the handoff for 21.5 of the run's 26.6
     *  minutes, so a faster model here shortens every pass, and nothing
     *  else is asked of it. */
    context?: string;
  };
  /** BrowserOS (AI browser) driving — the browser_* tool family. The
   *  agent launches a DEDICATED instance (own profile under HMH_HOME,
   *  loopback CDP only); the user's daily browser is never touched. */
  browser?: {
    /** explicit BrowserOS executable path (overrides discovery) */
    executablePath?: string;
    /** CDP port of the hmh-owned instance (default 9223) */
    cdpPort?: number;
    /** run the owned instance headless (default false — visible window,
     *  watchable and loggable-into) */
    headless?: boolean;
  };
}

/** Resolve a purpose to a concrete provider config (routing > legacy fields).
 *
 * For 'vision' a provider explicitly marked `supportsVision: false` is NOT
 * accepted: it is skipped so the dedicated `vision` block (or the chat
 * default) wins instead. Rationale - `routing.vision` used to shadow the
 * `vision` block unconditionally, so a text-only model there received every
 * screenshot and replied "I can't view the image" with HTTP 200; the UI
 * regression tool then reported a FAIL about the app instead of a provider
 * failure (false negative, mis-attributed to the product). */
export function resolveProvider(cfg: HmhConfig, purpose: 'chat' | 'vision' | 'evolve' | 'bench' | 'judge' | 'context'): ProviderConfig {
  if (purpose === 'vision') {
    const chain = visionProviderChain(cfg);
    if (chain.length > 0) return chain[0];
    return cfg.vision ?? cfg.provider;
  }
  const named = cfg.routing?.[purpose] ?? cfg.routing?.chat;
  if (named && cfg.providers?.[named]) return cfg.providers[named];
  return cfg.provider;
}

/**
 * Ordered vision candidates: routing.vision provider, the legacy `vision`
 * block, then `visionFallbacks`; de-duplicated by endpoint+model and with
 * providers marked `supportsVision: false` removed. If everything is marked
 * blind the unfiltered list is returned, so callers still get today's
 * (failing, but informative) behaviour instead of "no vision provider".
 * A caller looping this chain turns a blind/dead provider into a retry
 * rather than a wrong answer.
 */
export function visionProviderChain(cfg: HmhConfig): ProviderConfig[] {
  const routed = cfg.routing?.vision ? cfg.providers?.[cfg.routing.vision] : undefined;
  const all = [routed, cfg.vision, ...(cfg.visionFallbacks ?? []), cfg.provider].filter(
    (p): p is ProviderConfig => Boolean(p && p.baseUrl),
  );
  const seen = new Set<string>();
  const unique = all.filter((p) => {
    const k = `${p.baseUrl}|${p.model}`;
    if (seen.has(k)) return false;
    seen.add(k);
    return true;
  });
  const sighted = unique.filter((p) => p.supportsVision !== false);
  return sighted.length > 0 ? sighted : unique;
}

/**
 * Did the model answer "I can't see any image" instead of describing one?
 * A blind (text-only) provider returns HTTP 200 with prose like this, so
 * callers MUST NOT treat such a reply as evidence about the image - for UI
 * regression that is the difference between a provider failure and a
 * product FAIL. Checked on the head of the answer, where refusals live.
 */
export function isVisionRefusal(text: string): boolean {
  const head = (text ?? '').trim().slice(0, 600);
  if (!head) return false;
  return VISION_REFUSAL_PATTERNS.some((re) => re.test(head));
}

/** Head-of-answer phrases that mean "I never looked at the image". Kept as
 *  small separate patterns so each one is verifiable on its own. */
export const VISION_REFUSAL_PATTERNS: RegExp[] = [
  /i\s*(?:'|\u2019)?(?:m|am)\s*(?:not\s+able|unable)\s+to\s+(?:view|see|access|read|analy[sz]e)/i,
  /i\s+can(?:'|\u2019)?t\s+(?:view|see|access|read|analy[sz]e)\s+(?:the|this|that|any|an)?\s*(?:\w+\s+)?(?:image|images|picture|photo|screenshot)/i,
  /\bcannot\s+(?:view|see|access|read)\s+(?:the|this|that|any)?\s*(?:\w+\s+)?(?:image|images|picture|photo|screenshot)/i,
  /unable\s+to\s+(?:view|see|process|access|analy[sz]e)\s+(?:the|this|any)?\s*(?:\w+\s+)?(?:image|images|picture|photo|screenshot)/i,
  /no\s+image\s+(?:was\s+|is\s+)?(?:provided|attached|received|supplied|included)/i,
  /i\s+don(?:'|\u2019)?t\s+see\s+(?:an|any)\s+image/i,
  /i\s+(?:do\s+not|don(?:'|\u2019)?t)\s+have\s+(?:the\s+)?(?:ability|capability)\s+to\s+(?:view|see|process)\s+(?:image|images|the\s+image)/i,
  /as\s+an?\s+(?:ai|artificial\s+intelligence|language\s+model|text[- ]only\s+model)[^.\n]{0,60}(?:can(?:'|\u2019)?t|cannot|unable|do\s+not)/i,
  /\bi\s+can(?:'|\u2019)?t\s+\w+\s+(?:the|this)\s+(?:image|screenshot|picture|photo)/i,
  /\u6211\s*(?:\u65e0\u6cd5|\u4e0d\u80fd|\u6ca1\u6cd5|\u770b\u4e0d\u5230)\s*(?:\u67e5\u770b|\u770b\u5230|\u8bc6\u522b|\u8bfb\u53d6|\u7406\u89e3|\u770b\u89c1)?[^\u3002\n]{0,12}(?:\u56fe\u7247|\u56fe\u50cf)/,
  /(?:\u65e0\u6cd5|\u4e0d\u80fd)\s*(?:\u67e5\u770b|\u8bc6\u522b|\u8bfb\u53d6)\s*(?:\u56fe\u7247|\u56fe\u50cf)/,
  /\u4f5c\u4e3a\s*(?:\u4e00\u4e2a)?\s*(?:AI|\u4eba\u5de5\u667a\u80fd|\u8bed\u8a00\u6a21\u578b|\u6587\u672c\u6a21\u578b)[^\u3002\n]{0,30}(?:\u65e0\u6cd5|\u4e0d\u80fd)/,
  /(?:\u672a|\u6ca1\u6709)(?:\u6536\u5230|\u770b\u5230|\u68c0\u6d4b\u5230)\s*(?:\u4efb\u4f55)?\s*\u56fe\u7247/,
  // observed live 2026-09-11 from the local text-only @quality endpoint:
  // "The device screen cannot be described because the provided image is
  //  unsupported or unavailable. FOUND: No readable UI text" - it parroted
  // the required FOUND: line while admitting it never received the image.
  /(?:image|screenshot|picture|photo)\s+(?:is\s+|was\s+|appears\s+)?(?:unsupported|unavailable|not\s+supported|invalid|unreadable|missing)/i,
  /(?:unsupported|unavailable|invalid|unreadable)\s+(?:image|screenshot|picture|photo|image\s+format|attachment)/i,
  /(?:cannot|can(?:'|\u2019)?t|unable\s+to)\s+be\s+described/i,
  /(?:unable|not\s+able)\s+to\s+describe\s+(?:the|this|any)?\s*(?:image|screenshot|screen|picture|photo)/i,
];

/** The `FOUND: <text>` line the regression prompt demands, or null. */
export function foundLineText(described: string): string | null {
  const m = /found:\s*(.+)/i.exec(described ?? '');
  return m ? m[1].trim().replace(/[.。]+$/, '') : null;
}

/**
 * Did the model itself report reading NO text? Then there is no evidence
 * about the app either way - the screen may be blank, or the provider may be
 * blind. Either way this is "no verdict", NOT a product FAIL (confirm from
 * the device view tree instead).
 */
export function foundNothing(described: string): boolean {
  const fnd = foundLineText(described);
  if (fnd === null) return false;
  return /^(?:no|none|n\/?a|nil|nothing|null|-{1,3})[\s\S]{0,40}$/i.test(fnd) || /no\s+readable\s+(?:ui\s+)?text/i.test(fnd);
}


/** One row of `/model` listings: a named provider and what it currently serves. */
export interface ProviderView {
  name: string;
  model: string;
  baseUrl: string;
  /** purposes this provider resolves for right now (chat/vision/evolve/bench; judge and context where a home routed them to it by name) */
  purposes: string[];
}

export function listProviders(cfg: HmhConfig): ProviderView[] {
  const purposesOf = (n: string): string[] => {
    const out: string[] = [];
    for (const p of ['chat', 'vision', 'evolve', 'bench', 'judge', 'context'] as const) {
      // judge and context fall to chat when they are not routed (resolveProvider): they are marked only where a home named them - until 2026-12-17 a provider routed for them was listed as serving nothing
      const own = p === 'judge' || p === 'context';
      const named = cfg.routing?.[p] ?? (!own && p !== 'vision' ? cfg.routing?.chat : undefined);
      if (named !== n) continue;
      // a provider marked text-only does not serve vision, whatever routing says
      if (p === 'vision' && cfg.providers?.[n]?.supportsVision === false) continue;
      out.push(p);
    }
    return out;
  };
  if (cfg.providers && Object.keys(cfg.providers).length) {
    return Object.entries(cfg.providers).map(([name, p]) => ({ name, model: p.model, baseUrl: p.baseUrl, purposes: purposesOf(name) }));
  }
  return [{ name: 'default', model: cfg.provider.model, baseUrl: cfg.provider.baseUrl, purposes: ['chat', 'vision', 'evolve', 'bench'] }];
}

/** Built-in OpenAI-compatible presets (source of truth for docs/PROVIDERS.md). */
export interface ProviderPreset {
  name: string;
  baseUrl: string;
  envVar: string;
  model: string;
  /** auth header the gateway requires (freellmapi: X-Api-Key) */
  authHeader?: string;
}

export const PROVIDER_PRESETS: ProviderPreset[] = [
  { name: 'deepseek', baseUrl: 'https://api.deepseek.com/v1', envVar: 'DEEPSEEK_API_KEY', model: 'deepseek-chat' },
  { name: 'kimi', baseUrl: 'https://api.moonshot.cn/v1', envVar: 'MOONSHOT_API_KEY', model: 'kimi-latest' },
  { name: 'glm', baseUrl: 'https://open.bigmodel.cn/api/coding/paas/v4', envVar: 'ZHIPU_API_KEY', model: 'glm-5.3' },
  { name: 'qwen', baseUrl: 'https://dashscope.aliyuncs.com/compatible-mode/v1', envVar: 'DASHSCOPE_API_KEY', model: 'qwen3-max' },
  { name: 'openai', baseUrl: 'https://api.openai.com/v1', envVar: 'OPENAI_API_KEY', model: 'gpt-5' },
  { name: 'siliconflow', baseUrl: 'https://api.siliconflow.cn/v1', envVar: 'SILICONFLOW_API_KEY', model: 'deepseek-ai/DeepSeek-V3.2-Exp' },
  { name: 'openrouter', baseUrl: 'https://openrouter.ai/api/v1', envVar: 'OPENROUTER_API_KEY', model: 'openrouter/auto' },
  { name: 'nvidia-nim', baseUrl: 'https://integrate.api.nvidia.com/v1', envVar: 'NVIDIA_API_KEY', model: 'meta/llama-3.2-90b-vision-instruct' },
  { name: 'groq', baseUrl: 'https://api.groq.com/openai/v1', envVar: 'GROQ_API_KEY', model: 'llama-3.3-70b-versatile' },
  { name: 'together', baseUrl: 'https://api.together.xyz/v1', envVar: 'TOGETHER_API_KEY', model: 'meta-llama/Llama-3.3-70B-Instruct-Turbo' },
  { name: 'xai', baseUrl: 'https://api.x.ai/v1', envVar: 'XAI_API_KEY', model: 'grok-4' },
  { name: 'minimax', baseUrl: 'https://api.minimaxi.com/v1', envVar: 'MINIMAX_API_KEY', model: 'MiniMax-M2' },
  { name: 'volc-ark', baseUrl: 'https://ark.cn-beijing.volces.com/api/v3', envVar: 'ARK_API_KEY', model: 'doubao-seed-1-6' },
  { name: 'stepfun', baseUrl: 'https://api.stepfun.com/v1', envVar: 'STEPFUN_API_KEY', model: 'step-3' },
  { name: 'hunyuan', baseUrl: 'https://api.hunyuan.cloud.tencent.com/v1', envVar: 'HUNYUAN_API_KEY', model: 'hunyuan-turbos-latest' },
  { name: 'ollama', baseUrl: 'http://127.0.0.1:11434/v1', envVar: '', model: 'qwen3:8b' },
  { name: 'lm-studio', baseUrl: 'http://127.0.0.1:1234/v1', envVar: '', model: 'local-model' },
];

/**
 * Detect locally available providers, dsh-style: presets whose env var is
 * set, plus anything configured in ~/.opencode (opencode.json providers).
 * Already-configured names are excluded. Read-only - callers decide whether
 * to merge into config via addProviders().
 */
export async function detectLocalProviders(cfg: HmhConfig, readFileFn: typeof import('node:fs/promises')['readFile']): Promise<ProviderPreset[]> {
  const known = new Set(Object.keys(cfg.providers ?? {}));
  const found: ProviderPreset[] = [];
  for (const p of PROVIDER_PRESETS) {
    if (known.has(p.name)) continue;
    // cloud presets: available when their env var is set; local-inference
    // presets are intentionally NOT auto-added (caller opts in by hand)
    if (p.envVar && process.env[p.envVar]) found.push(p);
  }
  // local OpenAI-compatible gateways: an env key plus a live /v1/models on a
  // common loopback port (e.g. freellmapi on 3002, ollama on 11434); the
  // probe negotiates auth (Bearer, then X-Api-Key) and remembers the scheme
  for (const [envVar, ports] of [
    ['FREELLM_API_KEY', [3002, 8080]],
    ['OPENAI_COMPAT_API_KEY', [8080, 3000]],
  ] as const) {
    if (!process.env[envVar] || found.some((x) => x.name === envVar.toLowerCase().replace('_api_key', ''))) continue;
    for (const port of ports) {
      try {
        const key = process.env[envVar];
        let r = await httpFetch(`http://127.0.0.1:${port}/v1/models`, {
          headers: { Authorization: `Bearer ${key}` },
          signal: AbortSignal.timeout(800),
        });
        let authHeader: string | undefined;
        if (r.status === 401) {
          r = await httpFetch(`http://127.0.0.1:${port}/v1/models`, {
            headers: { 'X-Api-Key': key },
            signal: AbortSignal.timeout(800),
          });
          if (r.ok) authHeader = 'X-Api-Key';
        }
        if (!r.ok) continue;
        const d = (await r.json()) as { data?: Array<{ id?: string }> };
        const model = d.data?.[0]?.id ?? 'auto';
        found.push({ name: envVar.toLowerCase().replace('_api_key', ''), baseUrl: `http://127.0.0.1:${port}/v1`, envVar: `(local gateway, key from ${envVar})`, model, ...(authHeader ? { authHeader } : {}) });
        break;
      } catch {
        /* port closed - try next */
      }
    }
  }
  // opencode config carries provider ids + baseURLs + models
  try {
    const { homedir } = await import('node:os');
    const { join } = await import('node:path');
    for (const f of [join(homedir(), '.opencode', 'opencode.json'), join(process.cwd(), '.opencode.json')]) {
      let raw: string;
      try { raw = await readFileFn(f, 'utf8'); } catch { continue; }
      const oc = JSON.parse(raw) as { provider?: Record<string, { npm?: string; models?: Record<string, unknown>; options?: { baseURL?: string } }> };
      for (const [id, def] of Object.entries(oc.provider ?? {})) {
        if (known.has(id) || found.some((x) => x.name === id)) continue;
        const baseURL = def.options?.baseURL ?? '';
        const firstModel = Object.keys(def.models ?? {})[0] ?? '';
        if (baseURL && firstModel) {
          found.push({ name: id, baseUrl: baseURL, envVar: `(opencode: ${f.includes('.opencode.json') && !f.includes(homedir()) ? 'project' : 'user'})`, model: firstModel });
        }
      }
    }
  } catch {
    /* unreadable opencode config is fine */
  }
  return found;
}

/** Shape used in config.json (kernel/src/mcp.ts has the runtime client). */
export interface McpServerImport {
  type: 'stdio' | 'http';
  command?: string;
  args?: string[];
  env?: Record<string, string>;
  url?: string;
  headers?: Record<string, string>;
  /** Skip the per-call approval prompt for this server's tools. */
  trusted?: boolean;
}
