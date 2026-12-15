/**
 * The alternate solution of the task console-code-page: the same contract as
 * the task text states it, read another way - one pass over the bytes with a
 * buffer per stretch, the decoders kept in a table, the code pages as a lookup.
 */
import { spawnSync } from 'node:child_process';

export interface ConsoleEncoding {
  /** The label to read console output with when it is not UTF-8; null when there is none. Resolved once. */
  label(): Promise<string | null>;
}

const NAMED_PAGES: Readonly<Record<number, string>> = { 932: 'shift_jis', 936: 'gbk', 949: 'euc-kr', 950: 'big5', 54936: 'gb18030' };

export function labelForCodePage(codePage: number): string | null {
  if (typeof codePage !== 'number' || !Number.isInteger(codePage) || codePage < 1) return null;
  return NAMED_PAGES[codePage] ?? (codePage >= 1250 && codePage <= 1258 ? `windows-${codePage}` : null);
}

export function parseConsoleCodePage(text: string): number | null {
  const trimmed = String(text ?? '').trim();
  const hit = /(\d{3,5})\s*$/.exec(trimmed);
  if (!hit) return null;
  const before = hit.index > 0 ? trimmed[hit.index - 1] : '';
  return before >= '0' && before <= '9' ? null : Number(hit[1]);
}

const table = new Map<string, TextDecoder | null>();
function kept(label: string): TextDecoder | null {
  if (!table.has(label)) {
    let made: TextDecoder | null = null;
    try { made = new TextDecoder(label, { fatal: true }); } catch { made = null; }
    table.set(label, made);
  }
  return table.get(label) ?? null;
}
const whole = (decoder: TextDecoder | null, bytes: Uint8Array): string | null => {
  if (!decoder) return null;
  try { return decoder.decode(bytes); } catch { return null; }
};

const UTF8 = kept('utf-8');
const TWO_BYTE = ['gbk', 'gb18030', 'big5', 'shift_jis', 'euc-kr'];
/** What double-byte text looks like once it has been misread as UTF-8: Latin-1 range and combining marks, nothing else. */
const misreadAsUtf8 = (text: string): boolean => {
  for (const ch of text) {
    const cp = ch.codePointAt(0) as number;
    if (cp >= 0x80 && !(cp <= 0x24f || (cp >= 0x300 && cp <= 0x36f))) return false;
  }
  return true;
};
const lengthOf = (lead: number): number => (lead >= 0xc2 && lead <= 0xdf ? 2 : lead >= 0xe0 && lead <= 0xef ? 3 : lead >= 0xf0 && lead <= 0xf4 ? 4 : 0);

function stretch(bytes: Uint8Array, legacy: TextDecoder | null, doubleByte: boolean): string {
  const asUtf8 = whole(UTF8, bytes);
  const asLegacy = whole(legacy, bytes);
  if (asUtf8 !== null) return asLegacy === null || !doubleByte || !misreadAsUtf8(asUtf8) ? asUtf8 : asLegacy;
  if (asLegacy !== null) return asLegacy;
  // character by character: what reads as UTF-8 is UTF-8; the rest is one run for the legacy label
  let out = '';
  let run: number[] = [];
  const close = (): void => { if (run.length) { out += whole(legacy, Uint8Array.from(run)) ?? '\ufffd'.repeat(run.length); run = []; } };
  for (let i = 0; i < bytes.length;) {
    const n = lengthOf(bytes[i]);
    const one = n > 0 && i + n <= bytes.length ? whole(UTF8, bytes.subarray(i, i + n)) : null;
    if (one === null) { run.push(bytes[i]); i += 1; } else { close(); out += one; i += n; }
  }
  close();
  return out;
}

export function decodeConsoleOutput(bytes: Uint8Array, label?: string | null): string {
  const all: Uint8Array = bytes instanceof Uint8Array ? bytes : Uint8Array.from(bytes as ArrayLike<number>);
  const clean = whole(UTF8, all);
  if (clean !== null) return clean;
  const legacy = label ? kept(label) : null;
  const doubleByte = !!label && TWO_BYTE.includes(label);
  let out = '';
  let pending: number[] = [];
  const close = (): void => { if (pending.length) { out += stretch(Uint8Array.from(pending), legacy, doubleByte); pending = []; } };
  for (let i = 0; i < all.length; i++) {
    if (all[i] >= 0x80) { pending.push(all[i]); continue; }
    close();
    out += String.fromCharCode(all[i]);
  }
  close();
  return out;
}

function windowsConsoleLabel(): string | null {
  try {
    const r = spawnSync('chcp.com', [], { encoding: 'buffer', windowsHide: true, timeout: 5000, stdio: ['ignore', 'pipe', 'ignore'] });
    const page = parseConsoleCodePage(Buffer.isBuffer(r.stdout) ? r.stdout.toString('latin1') : String(r.stdout ?? ''));
    return page === null ? null : labelForCodePage(page);
  } catch {
    return null;
  }
}

export function createConsoleEncoding(probe: () => string | null, platform: string = process.platform): ConsoleEncoding {
  let settled: Promise<string | null> | undefined;
  const decide = (): string | null => {
    const asked = (process.env.HMH_CONSOLE_ENCODING ?? '').trim();
    if (asked) return /^\d+$/.test(asked) ? labelForCodePage(Number(asked)) : kept(asked) ? asked : null;
    return platform === 'win32' ? probe() : null;
  };
  return {
    label(): Promise<string | null> {
      settled ??= new Promise<string | null>((resolve) => {
        Promise.resolve().then(decide, () => null).then(resolve, () => resolve(null));
      });
      return settled;
    },
  };
}

export const consoleEncoding: ConsoleEncoding = createConsoleEncoding(windowsConsoleLabel);
