/**
 * The alternate solution of the task sanitize-username: the same contract as the task
 * text states it, written another way - the name looked for with an index search over a
 * lower-cased copy instead of a regular expression, the tree walked with a stack of
 * directories instead of recursion, and the bytes judged by one small table of rules.
 */
import { copyFileSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { basename, dirname, extname, join } from 'node:path';

export const PLACEHOLDER = '<user>';

/** The environment variables that may name the home directory, in the order they are asked. */
const HOME_VARIABLES = ['HMH_HOME_OVERRIDE_FOR_SANITIZER', 'USERPROFILE', 'HOME'] as const;
const LOOKED_AT = 4096;
const CONTROL_SHARE = 0.02;

/** A byte that says "machine" rather than "text": below tab, or between return and space. */
const isControl = (b: number): boolean => b < 9 || (b > 13 && b < 32);

export function currentUsername(): string {
  for (const name of HOME_VARIABLES) {
    const value = process.env[name];
    if (value === undefined) continue;
    const segments = value.split(/[\\/]/).filter((part) => part.length > 0);
    return segments.length > 0 ? segments[segments.length - 1]! : '';
  }
  return '';
}

/** Every place `needle` occurs in `text`, case folded; the pieces are cut by the same offsets. */
export function sanitizeText(text: string, username: string): string {
  if (username.length < 2) return text;
  const folded = text.toLowerCase();
  const needle = username.toLowerCase();
  const pieces: string[] = [];
  let from = 0;
  for (let at = folded.indexOf(needle); at !== -1; at = folded.indexOf(needle, from)) {
    pieces.push(text.slice(from, at), PLACEHOLDER);
    from = at + needle.length;
  }
  pieces.push(text.slice(from));
  return pieces.join('');
}

export function isProbablyText(buf: Buffer): boolean {
  for (const b of buf) if (b === 0) return false;
  let control = 0;
  const end = Math.min(buf.length, LOOKED_AT);
  for (let i = 0; i < end; i++) if (isControl(buf[i]!)) control++;
  return control / Math.max(1, end) < CONTROL_SHARE;
}

export function sanitizeBuffer(buf: Buffer, username: string): Buffer {
  return isProbablyText(buf) ? Buffer.from(sanitizeText(buf.toString('utf8'), username), 'utf8') : buf;
}

export function containsUsername(buf: Buffer, username: string): boolean {
  if (username.length === 0 || !isProbablyText(buf)) return false;
  return buf.toString('utf8').toLowerCase().includes(username.toLowerCase());
}

export interface SanitizeTreeResult {
  filesScanned: number;
  filesReplaced: number;
  binaryCopied: number;
}

export function sanitizeTree(src: string, dst: string, username: string): SanitizeTreeResult {
  const result: SanitizeTreeResult = { filesScanned: 0, filesReplaced: 0, binaryCopied: 0 };
  let root: ReturnType<typeof statSync>;
  try {
    root = statSync(src);
  } catch {
    throw new Error(`sanitizeTree: source missing: ${src}`);
  }
  if (!root.isDirectory()) throw new Error(`sanitizeTree: source missing: ${src}`);
  const pending: Array<[string, string]> = [[src, dst]];
  while (pending.length > 0) {
    const [from, to] = pending.pop()!;
    mkdirSync(to, { recursive: true });
    for (const entry of readdirSync(from).sort()) {
      const here = join(from, entry);
      const there = join(to, entry);
      if (statSync(here).isDirectory()) {
        pending.push([here, there]);
        continue;
      }
      result.filesScanned++;
      const bytes = readFileSync(here);
      if (!isProbablyText(bytes)) {
        copyFileSync(here, there);
        result.binaryCopied++;
        continue;
      }
      const text = bytes.toString('utf8');
      const washed = sanitizeText(text, username);
      if (washed !== text) result.filesReplaced++;
      writeFileSync(there, washed, 'utf8');
    }
  }
  return result;
}

export function sanitizeFileTo(srcPath: string, dstPath: string, username: string): { replaced: boolean } {
  const bytes = readFileSync(srcPath);
  const out = sanitizeBuffer(bytes, username);
  mkdirSync(dirname(dstPath), { recursive: true });
  writeFileSync(dstPath, out);
  return { replaced: !out.equals(bytes) };
}

export function sanitizedFileName(name: string): string {
  const ext = extname(name);
  return ext ? `${basename(name, ext)}.sanitized${ext}` : `${name}.sanitized`;
}
``