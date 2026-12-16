/**
 * @hmharness/kernel - config
 * HMH_HOME isolation: all hmharness state lives under one root
 * (env HMH_HOME wins, default ~/.hmharness). Nothing is ever shared with
 * any other harness on the machine - the lesson that motivated this
 * clean-room project.
 */
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { resolveProvider, type HmhConfig, type ProviderConfig } from './types.ts';

export const STATE_DIRS = ['sessions', 'memory', 'skills', 'insights', 'bench'] as const;

export function homeDir(): string {
  return process.env.HMH_HOME ?? join(homedir(), '.hmharness');
}

export function defaultConfig(): HmhConfig {
  return {
    // Point at any OpenAI-compatible endpoint via config.json or env vars.
    provider: {
      baseUrl: process.env.HMH_BASE_URL ?? '',
      apiKey: process.env.HMH_API_KEY ?? '',
      model: process.env.HMH_MODEL ?? '',
    },
    maxTurns: 25,
  };
}

/** HMH_LOCALE env (zh|en) overrides the configured locale - used by --locale. */
function applyLocaleOverride(cfg: HmhConfig): HmhConfig {
  const env = process.env.HMH_LOCALE;
  return env === 'zh' || env === 'en' ? { ...cfg, locale: env } : cfg;
}

/** config text -> the object at its top level. A UTF-8 BOM in front of the file
 *  is ignored: Windows tools write one there (PowerShell 5.1
 *  `Out-File -Encoding UTF8`), and JSON.parse rejects the file over it. An
 *  empty file is a config that has not been filled in yet. */
function parseConfigText(text: string): Record<string, unknown> {
  if (!text.trim()) return {};
  const parsed = JSON.parse(text.replace(/^\uFEFF/, '')) as unknown;
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error('顶层必须是一个 JSON 对象');
  return parsed as Record<string, unknown>;
}

const configWarningShown = new Set<string>();

/** Where `loadConfig` says that a config could not be parsed: stderr, so every
 *  surface (CLI, TUI, daemon log) shows it. Tests listen on the seam instead of
 *  replacing `process.stderr.write`, which does not take reliably under a
 *  test runner. */
let configWarning: (line: string) => void = (line) => { process.stderr.write(line); };

/** @internal test seam: capture the warning (and forget what was already shown). */
export function setConfigWarningSinkForTests(sink: ((line: string) => void) | null): void {
  configWarning = sink ?? ((line) => { process.stderr.write(line); });
  configWarningShown.clear();
}

/** config.json for a read-modify-write. No file yet is a fresh config; a file
 *  that cannot be parsed STOPS the change. It used to be read as `{}` and the
 *  change written back over it - one `/lang` on a BOM-prefixed config erased
 *  every provider and key in it (2026-11-26). */
async function readConfigObject(file: string): Promise<Record<string, unknown>> {
  let text: string;
  try { text = await readFile(file, 'utf8'); }
  catch { return {}; }
  try {
    return parseConfigText(text);
  } catch (err) {
    throw new Error(`${file} 无法解析，已取消本次修改以免覆盖你的配置（${err instanceof Error ? err.message : String(err)}）。请先修复该文件`);
  }
}

/** The same object for a caller that only READS config.json (a budget, a
 *  threshold): never throws - a missing or unparseable file reads as `{}` - and
 *  ignores the BOM like everyone else. Evolution limits used to fall back to
 *  "unlimited" whenever the file carried one. */
export async function readConfigObjectSafe(file: string): Promise<Record<string, unknown>> {
  try { return await readConfigObject(file); } catch { return {}; }
}

/** Parse the text of a JSON file written by people as well as by hmharness: a
 *  leading UTF-8 BOM is ignored. Throws on anything else. */
export function parseJsonText(text: string): unknown {
  return JSON.parse(text.replace(/^\uFEFF/, ''));
}

export async function loadConfig(): Promise<HmhConfig> {
  const home = homeDir();
  const file = join(home, 'config.json');
  let text: string;
  try { text = await readFile(file, 'utf8'); }
  catch { return applyLocaleOverride(defaultConfig()); }
  try {
    const raw = parseConfigText(text) as unknown as HmhConfig;
    const merged: HmhConfig = { ...defaultConfig(), ...raw, provider: { ...defaultConfig().provider, ...raw.provider } };
    // The legacy top-level `provider` is DERIVED from the routed provider
    // whenever routing resolves. A fossil `provider` block holding a
    // rotated-away API key once made every TUI /evolve and /bench call fail
    // with HTTP 401 while normal (routed) chat kept working - the config as
    // loaded must be self-consistent, not a museum of past keys.
    const chatRoute = merged.routing?.chat ?? merged.routing?.evolve;
    const routed = chatRoute ? merged.providers?.[chatRoute] : undefined;
    if (routed?.baseUrl) merged.provider = { ...routed };
    return applyLocaleOverride(merged);
  } catch (err) {
    // Never silent. The defaults are used, which means no provider and no key
    // is in effect - that has to be said out loud, once, or the user only sees
    // models vanishing from the list with no explanation.
    if (!configWarningShown.has(file)) {
      configWarningShown.add(file);
      configWarning(`hmh: ${file} 无法解析（${err instanceof Error ? err.message : String(err)}），本次使用默认配置——配置的供应商与密钥都不生效；请修复该文件\n`);
    }
    return applyLocaleOverride(defaultConfig());
  }
}

/**
 * Point routing.chat at a named provider (`/model <name>` in the TUI/REPL,
 * the model picker in the web UI). Preserves every other config field; the
 * returned config reflects the new route (HMH_LOCALE override reapplied).
 */
export async function setChatRoute(name: string): Promise<HmhConfig> {
  const home = homeDir();
  const file = join(home, 'config.json');
  const raw = await readConfigObject(file);
  if (!raw.providers || !(name in (raw.providers as Record<string, unknown>))) {
    throw new Error(`unknown provider "${name}" - configure it under providers in config.json first`);
  }
  raw.routing = { ...(raw.routing as Record<string, unknown> ?? {}), chat: name };
  await writeFile(file, JSON.stringify(raw, null, 2) + '\n', 'utf8');
  return loadConfig();
}

/**
 * Persist the UI locale (TUI/REPL `/lang`) to config.json. Same
 * read-mutate-write shape as setChatRoute; returns the refreshed config.
 */
export async function setLocale(locale: 'zh' | 'en'): Promise<HmhConfig> {
  const file = join(homeDir(), 'config.json');
  const raw = await readConfigObject(file);
  raw.locale = locale;
  await writeFile(file, JSON.stringify(raw, null, 2) + '\n', 'utf8');
  return loadConfig();
}

/** Does the model service run on this machine or inside the private network?
 *  There a key is optional - the documented key-free local inference (Ollama,
 *  LM Studio, vLLM on 127.0.0.1; a model server on the LAN). A public endpoint
 *  is asked for one. */
function isLocalBaseUrl(baseUrl: string): boolean {
  let host: string;
  try { host = new URL(baseUrl).hostname; } catch { return false; }
  if (host.startsWith('[')) return host === '[::1]';
  // a name without a dot (ollama:11434) only resolves inside a private network
  if (host.endsWith('.localhost') || !host.includes('.')) return true;
  const m = /^(\d{1,3})\.(\d{1,3})\.\d{1,3}\.\d{1,3}$/.exec(host);
  if (!m) return false;
  const a = Number(m[1]), b = Number(m[2]);
  return a === 127 || a === 10 || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168);
}

/** Can a chat call go anywhere with this provider? It needs an address, and a
 *  key unless the service is local. */
function canServe(p: { baseUrl?: string; apiKey?: string }): boolean {
  return !!p.baseUrl && (!!p.apiKey || isLocalBaseUrl(p.baseUrl));
}

/**
 * The provider a user just saved becomes the chat route when a chat call had
 * nowhere usable to go (2026-12-13). `/config` and the web settings write
 * named providers under `providers` and never touched `routing`, so a first
 * session kept the `provider` that `hmh init` leaves empty: "已保存", then
 * "Failed to parse URL from /v1/chat/completions", and the way out was a
 * second command nobody mentioned (`/model <name>`).
 *
 * Two limits keep working setups where they are. A route that can serve today
 * - a key, or a local service that needs none - is never moved, whichever
 * provider gets added. And a provider that cannot serve (a preset saved
 * without its key) never takes the route, so it stays free for the one the
 * key is pasted into later. `current` is the provider chat resolved to before
 * this save; other routing keys are kept.
 */
function takeOverChatRoute(raw: Record<string, unknown>, name: string, saved: { baseUrl?: string; apiKey?: string }, current: ProviderConfig): void {
  const routing = (raw.routing ?? {}) as Record<string, unknown>;
  if (routing.chat === name) return;
  if (canServe(current) || !canServe(saved)) return;
  raw.routing = { ...routing, chat: name };
}

/**
 * Merge detected providers into config.json (`hmh providers --scan`).
 * Same-name entries never overwrite what is already configured; returns the
 * refreshed config and the names actually added.
 */
export async function addProviders(items: Array<{ name: string; baseUrl: string; model: string; apiKey?: string }>): Promise<{ cfg: HmhConfig; added: string[] }> {
  const home = homeDir();
  const file = join(home, 'config.json');
  const raw = await readConfigObject(file);
  const providers = (raw.providers ?? {}) as Record<string, unknown>;
  const added: string[] = [];
  for (const it of items) {
    if (providers[it.name]) continue;
    providers[it.name] = { baseUrl: it.baseUrl, model: it.model, ...(it.apiKey ? { apiKey: it.apiKey } : {}) };
    added.push(it.name);
  }
  raw.providers = providers;
  await writeFile(file, JSON.stringify(raw, null, 2) + '\n', 'utf8');
  return { cfg: await loadConfig(), added };
}

/**
 * Insert or fully replace one provider (web settings center: "保存即生效").
 * apiKey omitted/empty keeps the existing key — the UI never round-trips
 * secrets. Returns the refreshed config; throws on bad names. When a chat
 * call had nowhere to go, the provider saved here becomes its route.
 */
export async function upsertProvider(input: { name: string; baseUrl: string; model: string; apiKey?: string; purposes?: string[] }): Promise<HmhConfig> {
  const name = String(input.name ?? '').trim();
  const baseUrl = String(input.baseUrl ?? '').trim().replace(/\/+$/, '');
  const model = String(input.model ?? '').trim();
  if (!/^[a-zA-Z0-9_-]{1,48}$/.test(name)) throw new Error('provider name must be 1-48 chars of [a-zA-Z0-9_-]');
  if (!/^https?:\/\//.test(baseUrl)) throw new Error('baseUrl must start with http(s)://');
  if (!model) throw new Error('model required');
  const file = join(homeDir(), 'config.json');
  const raw = await readConfigObject(file);
  // the provider a chat call goes to before this save (the file is still the old one)
  const current = resolveProvider(await loadConfig(), 'chat');
  const providers = (raw.providers ?? {}) as Record<string, unknown>;
  const existing = (providers[name] ?? {}) as Record<string, unknown>;
  const next: Record<string, unknown> = {
    baseUrl,
    model,
    // empty apiKey in the form = keep whatever was configured (never blank a key)
    ...(input.apiKey ? { apiKey: input.apiKey } : existing.apiKey ? { apiKey: existing.apiKey } : {}),
    ...(existing.authHeader ? { authHeader: existing.authHeader } : {}),
    ...(existing.timeoutMs ? { timeoutMs: existing.timeoutMs } : {}),
    ...(existing.supportsVision ? { supportsVision: existing.supportsVision } : {}),
    ...(input.purposes?.length ? { purposes: input.purposes } : existing.purposes ? { purposes: existing.purposes } : {}),
  };
  providers[name] = next;
  raw.providers = providers;
  takeOverChatRoute(raw, name, next, current);
  await writeFile(file, JSON.stringify(raw, null, 2) + '\n', 'utf8');
  return loadConfig();
}

/**
 * Save (upsert) one named provider for the web/TUI settings center.
 * Semantics differ from upsertProvider on the secret key: `apiKey ===
 * undefined` (form field left blank) KEEPS the existing key, while
 * `apiKey === ''` DELETES it. Optional fields (authHeader, timeoutMs,
 * contextWindow, supportsVision) are only written when provided. Returns
 * the refreshed config; throws on invalid names/baseUrl/model. When a chat
 * call had nowhere to go, the provider saved here becomes its route.
 */
export async function saveProvider(name: string, p: { baseUrl: string; model: string; apiKey?: string; authHeader?: string; timeoutMs?: number; contextWindow?: number; supportsVision?: boolean }): Promise<HmhConfig> {
  if (!name || !/^[a-zA-Z0-9_-]+$/.test(name)) throw new Error('invalid provider name');
  if (!/^https?:\/\//.test(p.baseUrl)) throw new Error('baseUrl must start with http:// or https://');
  if (!p.model) throw new Error('model must not be empty');
  const file = join(homeDir(), 'config.json');
  const raw = await readConfigObject(file);
  // the provider a chat call goes to before this save (the file is still the old one)
  const current = resolveProvider(await loadConfig(), 'chat');
  const providers = (raw.providers ?? {}) as Record<string, unknown>;
  const existing = (providers[name] ?? {}) as Record<string, unknown>;
  const next: Record<string, unknown> = {
    baseUrl: p.baseUrl,
    model: p.model,
    // apiKey === undefined: keep the existing key (edit form left blank).
    // apiKey === '': explicitly clear it (delete the key).
    ...(p.apiKey !== undefined
      ? (p.apiKey !== '' ? { apiKey: p.apiKey } : {})
      : existing.apiKey !== undefined ? { apiKey: existing.apiKey } : {}),
    ...(p.authHeader ? { authHeader: p.authHeader } : {}),
    ...(p.timeoutMs !== undefined ? { timeoutMs: p.timeoutMs } : {}),
    ...(p.contextWindow !== undefined ? { contextWindow: p.contextWindow } : {}),
    ...(p.supportsVision !== undefined ? { supportsVision: p.supportsVision } : {}),
  };
  providers[name] = next;
  raw.providers = providers;
  takeOverChatRoute(raw, name, next, current);
  await writeFile(file, JSON.stringify(raw, null, 2) + '\n', 'utf8');
  return loadConfig();
}

/** Remove a provider (web settings center). Routing keys that pointed at it
 *  (chat/vision/evolve/bench) are removed with it instead of being left
 *  dangling. Returns the refreshed config. */
export async function deleteProvider(name: string): Promise<HmhConfig> {
  const file = join(homeDir(), 'config.json');
  const raw = await readConfigObject(file);
  const providers = (raw.providers ?? {}) as Record<string, unknown>;
  if (!(name in providers)) throw new Error(`unknown provider "${name}"`);
  delete providers[name];
  raw.providers = providers;
  const routing = (raw.routing ?? {}) as Record<string, unknown>;
  let routingTouched = false;
  for (const key of ['chat', 'vision', 'evolve', 'bench'] as const) {
    if (routing[key] === name) {
      delete routing[key];
      routingTouched = true;
    }
  }
  if (routingTouched) raw.routing = routing;
  await writeFile(file, JSON.stringify(raw, null, 2) + '\n', 'utf8');
  return loadConfig();
}

/**
 * Generic in-place config patch (web settings center): read the raw JSON,
 * Object.assign the top-level keys, shallow-merge `evolution` separately,
 * write back and return loadConfig(). The CALLER is responsible for only
 * passing whitelisted keys (this function validates nothing). `theme` is a
 * plain top-level key and flows through the top-level assign.
 */
export async function patchConfig(partial: Record<string, unknown>): Promise<HmhConfig> {
  const file = join(homeDir(), 'config.json');
  const raw = await readConfigObject(file);
  const { evolution, ...top } = partial;
  Object.assign(raw, top);
  if (evolution !== undefined && typeof evolution === 'object' && evolution !== null) {
    raw.evolution = { ...((raw.evolution ?? {}) as Record<string, unknown>), ...(evolution as Record<string, unknown>) };
  }
  await writeFile(file, JSON.stringify(raw, null, 2) + '\n', 'utf8');
  return loadConfig();
}

/**
 * A read-modify-write on one configuration file, for a caller that works on a
 * home that is not its process's (an evolution cycle's): the object is read as
 * the other writers read it - no file yet is a fresh configuration, and one
 * that cannot be parsed STOPS the change - and given to `mutate`, which
 * changes it in place. What was written is returned.
 */
export async function changeConfigFile(file: string, mutate: (raw: Record<string, unknown>) => void): Promise<Record<string, unknown>> {
  const raw = await readConfigObject(file);
  mutate(raw);
  await writeFile(file, JSON.stringify(raw, null, 2) + '\n', 'utf8');
  return raw;
}

export async function initHome(): Promise<{ home: string; created: string[] }> {
  const home = homeDir();
  const created: string[] = [];
  await mkdir(home, { recursive: true });
  for (const dir of STATE_DIRS) {
    const p = join(home, dir);
    try {
      await mkdir(p, { recursive: true });
    } catch {
      /* exists */
    }
  }
  const configFile = join(home, 'config.json');
  try {
    await readFile(configFile, 'utf8');
  } catch {
    await writeFile(configFile, JSON.stringify(defaultConfig(), null, 2) + '\n', 'utf8');
    created.push('config.json');
  }
  return { home, created };
}
