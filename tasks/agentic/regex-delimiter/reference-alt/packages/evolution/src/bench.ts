/**
 * @hmharness/evolution - bench
 * The fitness signal for self-evolution. bench/cases/*.task files are:
 *   line 1        the prompt
 *   expect: a && b   substrings that must ALL appear in the final output
 *   expect-exact: "..."   the output equals this string (trimmed)
 *   expect-regex: /^\d+$/   a regex the output must match (whole output); may
                         be written as a /literal/flags or a bare pattern
 *   expect-none: a && b   substrings that must NOT appear
 *   expect-any: a || b    one of these substrings must appear
 *   tools: loop   (optional) run through the full agent loop with tools
 *   cost-cap: 1.3  (optional) candidate cost multiplier ceiling vs baseline
 * Skill or prompt changes must keep the bench green before promotion - the
 * evolve loop enforces this A/B (baseline vs candidate).
 *
 * Assertion upgrade (gate methodology): plain substring matching lets
 * verbose-but-wrong outputs pass; the structured modes pin exact shapes,
 * forbid failure markers, and (with cost-cap) stop a candidate that only
 * passes by burning 3x tokens. Old files keep working - `expect:` keeps
 * its ALL-substrings semantics.
 */
import { mkdir, readdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

export interface BenchCase {
  name: string;
  prompt: string;
  /** All substrings (split on &&) must appear in the output, case-insensitive. */
  expect: string[];
  /** Output must equal this string exactly (both trimmed). */
  expectExact?: string;
  /** Output must match this regex (whole output, case-sensitive unless flags say otherwise).
   *  Stored WITHOUT slash delimiters - see parseRegexLiteral. */
  expectRegex?: string;
  /** RegExp flags declared after the closing delimiter (e.g. `i` in `/x/i`). */
  expectRegexFlags?: string;
  /** Substrings that must NOT appear (failure-marker exclusion). */
  expectNone?: string[];
  /** At least ONE of these substrings must appear. */
  expectAny?: string[];
  /** When true the case runs through the full agent loop with tools. */
  tools: boolean;
  /** Holdout cases are excluded from the promotion gate and re-verify after promotion (anti-memorization, GDPevo style). */
  holdout: boolean;
  /** Candidate token-cost ceiling as a multiple of the baseline run. */
  costCap?: number;
}

export interface BenchResult {
  name: string;
  pass: boolean;
  detail: string;
}

export function matchExpect(output: string, expect: string[]): boolean {
  const lower = output.toLowerCase();
  return expect.every((e) => lower.includes(e.toLowerCase()));
}

/** Fence convention: when the reply is a fenced block, assertions test the
 *  fence INNER content (day-55 finding: models preserve literals verbatim
 *  inside code fences while normalizing them in prose - the fence is the
 *  reply convention that makes exactness attainable for habit-prone models).
 *  Tolerates a trailing space after the opening fence markers. */
export function fenceInner(output: string): string {
  const m = output.match(/```[a-zA-Z]*[ \t]*\r?\n([\s\S]*?)(?:\r?\n)?```/);
  return m ? m[1] : output;
}

/** Strip JS regex-literal delimiters from an `expect-regex:` value.
 *  Case files may write either `/^\d+$/` (literal style, optional trailing
 *  flags) or a bare pattern like `^[0-9a-f]{6}$`. Both must compile to the
 *  pattern the author intended - a literal passed through verbatim compiles
 *  to a regex that demands the slash characters themselves, so a correct
 *  answer like `50` can never match `/^\d+$/`. A bare pattern that merely
 *  starts with `/` (e.g. `/api/v2`) is returned unchanged. */
export function parseRegexLiteral(raw: string): { source: string; flags: string } {
  const s = raw.trim();
  if (!s.startsWith('/')) return { source: s, flags: '' };
  // find an unescaped closing delimiter; a `/` inside a [...] class is
  // literal, not a delimiter (mirrors the JS regex parser)
  let end = -1;
  let inClass = false;
  for (let i = 1; i < s.length; i++) {
    const ch = s[i];
    if (ch === '\\') { i++; continue; }
    if (inClass) { if (ch === ']') inClass = false; continue; }
    if (ch === '[') { inClass = true; continue; }
    if (ch === '/') { end = i; break; }
  }
  if (end === -1) return { source: s, flags: '' };
  const flags = s.slice(end + 1).trim();
  // only accept when the tail is a valid flag sequence; otherwise the
  // leading slash is part of the pattern, not a delimiter
  if (flags && !/^[dgimsuvy]*$/.test(flags)) return { source: s, flags: '' };
  return { source: s.slice(1, end), flags };
}

/** Full structured assertion: every declared mode must hold. */
export function matchCase(output: string, c: Pick<BenchCase, 'expect' | 'expectExact' | 'expectRegex' | 'expectRegexFlags' | 'expectNone' | 'expectAny'>): { pass: boolean; detail: string } {
  const body = fenceInner(output);
  if (c.expectExact !== undefined && body.trim() !== c.expectExact.trim()) {
    return { pass: false, detail: `exact mismatch: got "${body.trim().slice(0, 80)}"` };
  }
  if (c.expectRegex !== undefined) {
    try {
      if (!new RegExp(c.expectRegex, c.expectRegexFlags).test(body)) return { pass: false, detail: `regex mismatch: /${c.expectRegex.slice(0, 60)}/` };
    } catch {
      return { pass: false, detail: `invalid regex in case: ${c.expectRegex.slice(0, 40)}` };
    }
  }
  if (c.expectNone && c.expectNone.some((e) => body.toLowerCase().includes(e.toLowerCase()))) {
    return { pass: false, detail: `forbidden marker present: ${c.expectNone.join(' && ')}` };
  }
  if (c.expectAny && !c.expectAny.some((e) => body.toLowerCase().includes(e.toLowerCase()))) {
    return { pass: false, detail: `none of the allowed markers found: ${c.expectAny.join(' || ')}` };
  }
  if (!matchExpect(body, c.expect)) {
    return { pass: false, detail: `missing "${c.expect.join('" && "')}" in output` };
  }
  return { pass: true, detail: 'ok' };
}

export async function listCases(home: string): Promise<BenchCase[]> {
  const dir = join(home, 'bench', 'cases');
  let files: string[];
  try {
    files = (await readdir(dir)).filter((f) => f.endsWith('.task'));
  } catch {
    return [];
  }
  const cases: BenchCase[] = [];
  for (const f of files.sort()) {
    const raw = (await readFile(join(dir, f), 'utf8')).trim();
    const lines = raw.split('\n');
    const prompt = lines[0];
    const pick = (key: string) => {
      const l = lines.find((x) => x.startsWith(key + ':'));
      return l ? l.slice(key.length + 1).trim() : undefined;
    };
    const list = (key: string) => {
      const v = pick(key);
      return v ? v.split(/&&|\|\|/).map((s) => s.trim()).filter(Boolean) : undefined;
    };
    const costCap = Number(pick('cost-cap'));
    const regexRaw = pick('expect-regex');
    const regex = regexRaw !== undefined ? parseRegexLiteral(regexRaw) : undefined;
    cases.push({
      name: f.replace(/\.task$/, ''),
      prompt,
      expect: list('expect') ?? [],
      expectExact: pick('expect-exact')?.replace(/^"|"$/g, ''),
      expectRegex: regex?.source,
      expectRegexFlags: regex?.flags,
      expectNone: list('expect-none'),
      expectAny: list('expect-any'),
      tools: pick('tools') === 'loop',
      holdout: pick('holdout') === 'true',
      costCap: Number.isFinite(costCap) && costCap > 0 ? costCap : undefined,
    });
  }
  return cases;
}

export async function runBench(
  home: string,
  run: (c: BenchCase) => Promise<string>,
): Promise<{ results: BenchResult[]; passRate: number }> {
  const cases = await listCases(home);
  const results: BenchResult[] = [];
  for (const c of cases) {
    try {
      const out = await run(c);
      const r = matchCase(out, c);
      results.push({ name: c.name, pass: r.pass, detail: r.detail });
    } catch (err) {
      results.push({ name: c.name, pass: false, detail: String(err).slice(0, 120) });
    }
  }
  const passed = results.filter((r) => r.pass).length;
  // persist a history record: readiness's "eval-regression-stable" condition
  // reads evolution/benches/*.json - without these records the RL gate's
  // stability condition can never be met (day-20 audit gap)
  try {
    const dir = join(home, 'evolution', 'benches');
    await mkdir(dir, { recursive: true });
    const record = {
      time: new Date().toISOString(),
      total: cases.length,
      passed,
      passRate: cases.length === 0 ? 1 : passed / cases.length,
      results: results.map((r) => ({ name: r.name, pass: r.pass, detail: r.detail.slice(0, 200) })),
    };
    await writeFile(join(dir, `${record.time.replace(/[:.]/g, '-')}.json`), JSON.stringify(record, null, 2) + '\n', 'utf8');
  } catch { /* history is best-effort; the run result still returns */ }
  return { results, passRate: cases.length === 0 ? 1 : passed / cases.length };
}

/** Starter cases so the evolve gate has a signal from day one. */
export async function seedCases(home: string): Promise<string[]> {
  const dir = join(home, 'bench', 'cases');
  const written: string[] = [];
  const seeds: Array<[string, string]> = [
    ['toolchain-report.task', '运行鸿蒙工具链体检,然后逐项说出一共检查了哪三个工具的名称\nexpect: hdc && hvigorw && ohpm\ntools: loop\n'],
    ['reply-determinism.task', '只回复这六个字符,不要任何其他内容:HMH-OK\nexpect: HMH-OK\n'],
    ['toolchain-ohpm-status.task', '运行鸿蒙工具链体检,然后只回答 ohpm 的状态是 OK 还是 MISSING\nexpect: OK\ntools: loop\nholdout: true\n'],
  ];
  let existing: string[] = [];
  try {
    existing = await readdir(dir);
  } catch {
    /* first seed */
  }
  for (const [name, body] of seeds) {
    if (existing.includes(name)) continue;
    await mkdir(dir, { recursive: true });
    await writeFile(join(dir, name), body, 'utf8');
    written.push(name);
  }
  return written;
}
