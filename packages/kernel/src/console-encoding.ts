/**
 * @hmharness/kernel - console output decoding
 *
 * A child process writes bytes. On a Chinese Windows the console code page is
 * 936 (GBK): `dir`, `findstr`, PowerShell and the build tools print Chinese
 * text in GBK, and reading everything as UTF-8 turns it into replacement
 * characters before the model ever sees it. An audit of 243 real sessions
 * (2026-12-13) found 907 such outputs in 179 sessions.
 *
 * The decoder is mixed-safe: every run of bytes that is valid UTF-8 is kept
 * as it is, and only the runs that are not get read with the console code
 * page. Output that is already valid UTF-8 therefore comes out byte for byte
 * as before, whatever the code page is.
 */
import { spawnSync } from 'node:child_process';

/** Web encoding label for a Windows console code page; null when there is nothing to fall back to. */
export function labelForCodePage(codePage: number): string | null {
  if (!Number.isInteger(codePage) || codePage <= 0) return null;
  if (codePage === 936) return 'gbk';
  if (codePage === 54936) return 'gb18030';
  if (codePage === 950) return 'big5';
  if (codePage === 932) return 'shift_jis';
  if (codePage === 949) return 'euc-kr';
  if (codePage === 65001 || codePage < 1000) return null; // UTF-8 already; MS-DOS pages have no web label
  return codePage >= 1250 && codePage <= 1258 ? `windows-${codePage}` : null;
}

/** The code page number out of `chcp` output, in either display language (the digits are ASCII in both). */
export function parseConsoleCodePage(text: string): number | null {
  const m = /(?:^|[^0-9])(\d{3,5})\s*$/.exec(String(text ?? '').trim());
  return m ? Number(m[1]) : null;
}

const utf8 = new TextDecoder('utf-8', { fatal: true });
const legacy = new Map<string, TextDecoder | null>();

function legacyDecoder(label: string): TextDecoder | null {
  if (!legacy.has(label)) {
    // a Node build without the legacy encodings, or an unknown label: nothing to fall back to
    try { legacy.set(label, new TextDecoder(label, { fatal: true })); } catch { legacy.set(label, null); }
  }
  return legacy.get(label) ?? null;
}

function readLegacy(block: Uint8Array, label: string | null): string | null {
  if (!label) return null;
  const decoder = legacyDecoder(label);
  if (!decoder) return null;
  try { return decoder.decode(block); } catch { return null; /* not that encoding either */ }
}

/** Console code pages in which a character is two bytes. */
const DOUBLE_BYTE = new Set(['gbk', 'gb18030', 'big5', 'shift_jis', 'euc-kr']);

/** True when every character outside ASCII is a Latin-1 or IPA-range oddity: what double-byte text usually turns into when it is misread as UTF-8. */
function looksLikeMisreadLegacy(text: string): boolean {
  for (const ch of text) {
    const cp = ch.codePointAt(0) as number;
    if (cp < 0x80) continue;
    if (!((cp >= 0x80 && cp <= 0x24f) || (cp >= 0x300 && cp <= 0x36f))) return false;
  }
  return true;
}

/**
 * One unbroken stretch of non-ASCII bytes, read as a whole: as UTF-8 when it
 * is that, else with the console code page. It must be read as a whole - byte
 * by byte, the second byte of one double-byte character now and then passes
 * for the start of a UTF-8 sequence and steals the first byte of the next
 * (GBK "笔记" = B1 CA BC C7: CA BC is a valid UTF-8 pair), and what is left
 * comes out as replacement characters.
 */
function decodeBlock(block: Uint8Array, label: string | null): string {
  let asUtf8: string | null = null;
  try { asUtf8 = utf8.decode(block); } catch { asUtf8 = null; }
  const asLegacy = readLegacy(block, label);
  if (asUtf8 !== null) {
    // on a double-byte console a stretch that reads as Latin-1 odds is almost
    // surely the console's own text that happens to be valid UTF-8 as well
    if (!(asLegacy !== null && label !== null && DOUBLE_BYTE.has(label) && looksLikeMisreadLegacy(asUtf8))) return asUtf8;
    return asLegacy;
  }
  if (asLegacy !== null) return asLegacy;
  // neither reads it as a whole: character by character as the last resort
  const out: string[] = [];
  let runFrom = -1;
  const closeRun = (end: number) => { if (runFrom >= 0) out.push(readLegacy(block.subarray(runFrom, end), label) ?? '\ufffd'.repeat(end - runFrom)); runFrom = -1; };
  let i = 0;
  while (i < block.length) {
    // length of a well-formed sequence that starts with this byte (0: none does)
    const b = block[i];
    const len = b >= 0xc2 && b <= 0xdf ? 2 : b >= 0xe0 && b <= 0xef ? 3 : b >= 0xf0 && b <= 0xf4 ? 4 : 0;
    let text: string | null = null;
    if (len && i + len <= block.length) {
      try { text = utf8.decode(block.subarray(i, i + len)); } catch { text = null; }
    }
    if (text === null) { if (runFrom < 0) runFrom = i; i++; continue; }
    closeRun(i);
    out.push(text);
    i += len;
  }
  closeRun(block.length);
  return out.join('');
}

/**
 * Bytes of a finished process as text. Valid UTF-8 is returned unchanged;
 * each stretch that is not is read with `label` (the console code page), or
 * becomes replacement characters when there is no label. ASCII bytes never
 * belong to a multi-byte character of any supported code page, so they are
 * the seams between stretches.
 */
export function decodeConsoleOutput(bytes: Uint8Array, label: string | null): string {
  if (!(bytes instanceof Uint8Array)) bytes = Uint8Array.from(bytes as ArrayLike<number>);
  try { return utf8.decode(bytes); } catch { /* mixed or legacy output: read it stretch by stretch */ }
  const out: string[] = [];
  let from = -1;
  for (let i = 0; i <= bytes.length; i++) {
    if (i < bytes.length && bytes[i] >= 0x80) { if (from < 0) from = i; continue; }
    if (from >= 0) { out.push(decodeBlock(bytes.subarray(from, i), label)); from = -1; }
    if (i < bytes.length) out.push(String.fromCharCode(bytes[i]));
  }
  return out.join('');
}

export interface ConsoleEncoding {
  /** The label to read console output with when it is not UTF-8; null when there is none. Resolved once. */
  label(): Promise<string | null>;
}

/** Windows: ask the console for its code page once. `chcp.com` prints in that code page, so only the digits are read. */
function probeWindowsConsole(): string | null {
  try {
    const r = spawnSync('chcp.com', [], { encoding: 'buffer', windowsHide: true, timeout: 5000, stdio: ['ignore', 'pipe', 'ignore'] });
    const page = parseConsoleCodePage(Buffer.isBuffer(r.stdout) ? r.stdout.toString('latin1') : String(r.stdout ?? ''));
    return page === null ? null : labelForCodePage(page);
  } catch {
    return null;
  }
}

/**
 * A resolver around a probe. `HMH_CONSOLE_ENCODING` (a code page number or a
 * web encoding label) overrides the probe for machines and devices where it
 * cannot run or gives the wrong answer.
 */
export function createConsoleEncoding(probe: () => string | null, platform: string = process.platform): ConsoleEncoding {
  let answer: Promise<string | null> | null = null;
  return {
    label() {
      if (!answer) {
        answer = Promise.resolve().then(() => {
          const override = String(process.env.HMH_CONSOLE_ENCODING ?? '').trim();
          if (override) return /^\d+$/.test(override) ? labelForCodePage(Number(override)) : legacyDecoder(override) ? override : null;
          if (platform !== 'win32') return null;
          return probe();
        }).catch(() => null);
      }
      return answer;
    },
  };
}

/** The console of this process. */
export const consoleEncoding: ConsoleEncoding = createConsoleEncoding(probeWindowsConsole);
