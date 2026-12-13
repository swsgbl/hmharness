import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createConsoleEncoding, decodeConsoleOutput, labelForCodePage, parseConsoleCodePage } from '../console-encoding.ts';

// the reference decoder of the platform: used to derive what GBK bytes mean,
// so that no expectation here depends on a hand-remembered byte table
const hasLegacy = (() => { try { new TextDecoder('gbk'); return true; } catch { return false; } })();
const skipNoLegacy = !hasLegacy && 'this Node build has no legacy encodings';
const GBK = [0xd6, 0xd0, 0xce, 0xc4]; // "中文" in the console code page 936
const UTF8 = new TextEncoder().encode('中文 done ✓');

test('decodeConsoleOutput: valid UTF-8 comes back byte for byte, whatever the label', () => {
  const want = new TextDecoder('utf-8').decode(UTF8);
  assert.equal(decodeConsoleOutput(UTF8, null), want);
  assert.equal(decodeConsoleOutput(UTF8, 'gbk'), want);
  assert.equal(decodeConsoleOutput(new Uint8Array(0), 'gbk'), '');
});

test('decodeConsoleOutput: bytes of the console code page are read with it', { skip: skipNoLegacy }, () => {
  const want = new TextDecoder('gbk').decode(Uint8Array.from(GBK));
  assert.equal(decodeConsoleOutput(Uint8Array.from(GBK), 'gbk'), want);
  assert.equal(want, '中文');
});

test('decodeConsoleOutput: a mixed stream keeps its UTF-8 part and repairs the rest', { skip: skipNoLegacy }, () => {
  const mixed = new Uint8Array([...UTF8.subarray(0, 6), 0x20, ...GBK, 0x20, ...UTF8.subarray(6)]);
  // the UTF-8 part (中文), a space, the GBK part (中文), a space, then the rest of the UTF-8 text (which opens with its own space)
  assert.equal(decodeConsoleOutput(mixed, 'gbk'), '中文 中文  done ✓');
  // without a fallback the valid part is still left exactly as it was
  assert.equal(decodeConsoleOutput(mixed, null), '中文 \ufffd\ufffd\ufffd\ufffd  done ✓');
  // a legacy stretch followed at once by a multi-byte character: neither may swallow the other
  assert.equal(decodeConsoleOutput(new Uint8Array([...GBK, ...UTF8.subarray(12)]), 'gbk'), '中文✓');
  assert.equal(decodeConsoleOutput(new Uint8Array([...UTF8.subarray(12), ...GBK]), 'gbk'), '✓中文');
});

test('decodeConsoleOutput: nothing to fall back to leaves one replacement character per undecodable byte', () => {
  assert.equal(decodeConsoleOutput(Uint8Array.from(GBK), null), '\ufffd'.repeat(4));
  assert.equal(decodeConsoleOutput(Uint8Array.from(GBK), 'no-such-encoding'), '\ufffd'.repeat(4));
  // a multi-byte character cut in half is not valid UTF-8 either
  assert.equal(decodeConsoleOutput(UTF8.subarray(0, 2), null), '\ufffd\ufffd');
});

let gbkTable: Map<string, number[]> | null = null;
/** GBK bytes of a string, looked up from the platform's own decoder (Node has no encoder for it). */
function gbkBytes(text: string): number[] {
  if (!gbkTable || gbkTable.size === 0) {
    gbkTable = new Map();
    const dec = new TextDecoder('gbk');
    for (let lead = 0x81; lead <= 0xfe; lead++) {
      for (let trail = 0x40; trail <= 0xfe; trail++) {
        if (trail === 0x7f) continue;
        const ch = dec.decode(Uint8Array.of(lead, trail));
        if (ch.length === 1 && ch !== '\ufffd' && !gbkTable.has(ch)) gbkTable.set(ch, [lead, trail]);
      }
    }
  }
  const out: number[] = [];
  for (const ch of text) {
    const b = gbkTable.get(ch);
    if (!b) throw new Error('not representable in GBK: ' + ch);
    out.push(...b);
  }
  return out;
}
function ascii(text: string): number[] { return [...text].map((c) => c.charCodeAt(0)); }

test('decodeConsoleOutput: a double-byte stretch is read as a whole, not byte by byte', { skip: skipNoLegacy }, () => {
  // GBK "笔记" is B1 CA BC C7. Read byte by byte, CA BC passes for a UTF-8 pair and steals
  // the first byte of the second character; what is left over comes out as replacement characters.
  // This is the real output of `dir` on a folder with that name.
  const dir = new Uint8Array([...ascii('plain\r\n'), ...gbkBytes('笔记'), 13, 10]);
  assert.equal(decodeConsoleOutput(dir, 'gbk'), 'plain\r\n笔记\r\n');
  assert.equal(new TextDecoder('gbk').decode(Uint8Array.from(gbkBytes('笔记'))), '笔记', 'control: the bytes really are that word');
  // what `copy` prints on a Chinese Windows
  const copy = new Uint8Array([...gbkBytes('已复制'), ...ascii(' 1 '), ...gbkBytes('个文件。'), 13, 10]);
  assert.equal(decodeConsoleOutput(copy, 'gbk'), '已复制 1 个文件。\r\n');
  // a longer stretch, every character of it
  const sentence = '当前目录没有找到指定的文件，请检查路径后重试。鸿蒙开发工具链';
  const bytes = Uint8Array.from(gbkBytes(sentence));
  assert.equal(decodeConsoleOutput(bytes, 'gbk'), sentence);
  assert.equal(decodeConsoleOutput(bytes, 'gbk'), new TextDecoder('gbk').decode(bytes), 'same as the platform decoder reading it directly');
  // on a console with a single-byte code page there is no way to read it: it comes out as whatever those bytes are there
  const word = Uint8Array.from(gbkBytes('笔记'));
  assert.equal(decodeConsoleOutput(word, 'windows-1252'), new TextDecoder('windows-1252').decode(word));
  // with no code page at all the bytes are read the way any UTF-8 reader reads them: the two halves
  // of the two characters pass for a UTF-8 pair and come out as one odd character
  assert.equal(decodeConsoleOutput(word, null), '\ufffd\u02bc\ufffd');
  assert.equal(decodeConsoleOutput(word, null), Buffer.from(word).toString('utf8'), 'same as the Node default this module replaces');
});

test('decodeConsoleOutput: a stretch that is valid UTF-8 and console text at once is read by what the console is', { skip: skipNoLegacy }, () => {
  // 0xC4 0xA1: a GBK character, and the UTF-8 encoding of U+0121
  const both = Uint8Array.of(0xc4, 0xa1);
  assert.equal(new TextDecoder('utf-8').decode(both), '\u0121', 'control: it is valid UTF-8');
  assert.equal(decodeConsoleOutput(both, 'gbk'), '\u0121', 'output that is valid UTF-8 as a whole is UTF-8, whatever the console');
  // inside mixed output the stretch is read by what the console is
  const mixed = new Uint8Array([...both, ...ascii(' '), ...gbkBytes('笔记')]);
  assert.equal(decodeConsoleOutput(mixed, 'gbk'), new TextDecoder('gbk').decode(both) + ' 笔记', 'on a GBK console it is GBK');
  assert.equal(decodeConsoleOutput(mixed, 'windows-1252'), '\u0121 ' + new TextDecoder('windows-1252').decode(Uint8Array.from(gbkBytes('笔记'))), 'on a single-byte console UTF-8 wins');
  assert.equal(decodeConsoleOutput(mixed, null), '\u0121 \ufffd\u02bc\ufffd', 'with no console encoding UTF-8 wins where it reads');
  // the price on a double-byte console: an accented word inside mixed output is read as console text
  const cafe = new Uint8Array([...ascii('caf'), 0xc3, 0xa9, ...ascii(' '), ...gbkBytes('笔记')]);
  assert.ok(decodeConsoleOutput(cafe, 'windows-1252').startsWith('caf\u00e9 '), 'single-byte console: the word survives');
  assert.ok(decodeConsoleOutput(cafe, 'gbk').startsWith('caf') && !decodeConsoleOutput(cafe, 'gbk').includes('\u00e9'), 'GBK console: the same bytes are two bytes of GBK');
  // the other shape a misread double-byte stretch takes: combining marks (CC 80 CC 81 is two GBK characters as well)
  const marks = new Uint8Array([...gbkBytes('笔记'), ...ascii(' '), 0xcc, 0x80, 0xcc, 0x81]);
  assert.equal(decodeConsoleOutput(marks, 'gbk'), '笔记 ' + new TextDecoder('gbk').decode(Uint8Array.of(0xcc, 0x80, 0xcc, 0x81)), 'combining marks inside mixed output are console text on a double-byte console');
  assert.equal(decodeConsoleOutput(marks, 'windows-1252'), new TextDecoder('windows-1252').decode(Uint8Array.from(gbkBytes('笔记'))) + ' \u0300\u0301', 'and are left alone on a single-byte console');
});

test('decodeConsoleOutput: a large clean buffer is decoded in one pass', () => {
  const big = new TextEncoder().encode('行'.repeat(70_000) + 'x'.repeat(100_000));
  const started = Date.now();
  assert.equal(decodeConsoleOutput(big, 'gbk'), Buffer.from(big).toString('utf8'));
  assert.ok(Date.now() - started < 2000, 'a 310 KB buffer must not take seconds');
});

test('labelForCodePage: the console code pages an agent is likely to meet', () => {
  assert.equal(labelForCodePage(936), 'gbk');
  assert.equal(labelForCodePage(54936), 'gb18030');
  assert.equal(labelForCodePage(950), 'big5');
  assert.equal(labelForCodePage(932), 'shift_jis');
  assert.equal(labelForCodePage(949), 'euc-kr');
  assert.equal(labelForCodePage(1252), 'windows-1252');
  assert.equal(labelForCodePage(65001), null); // UTF-8 already
  assert.equal(labelForCodePage(437), null); // ASCII only; no web label for it
  // the single-byte Windows pages are 1250 to 1258: nothing above them has a label either
  assert.equal(labelForCodePage(1361), null); // Korean Johab
  assert.equal(labelForCodePage(54936), 'gb18030');
  assert.equal(labelForCodePage(0), null);
});

test('parseConsoleCodePage: the number is read out of either display language', () => {
  assert.equal(parseConsoleCodePage('Active code page: 936\r\n'), 936);
  assert.equal(parseConsoleCodePage('活\u52a8\u9875: 65001\n'), 65001);
  assert.equal(parseConsoleCodePage('\ufffd\ufffd\ufffd\ufffd: 936'), 936); // bytes read with the wrong decoding: the digits survive
  assert.equal(parseConsoleCodePage(''), null);
  assert.equal(parseConsoleCodePage('chcp is not recognized'), null);
  assert.equal(parseConsoleCodePage('returned 2'), null); // an error level, not a code page
  assert.equal(parseConsoleCodePage('936 is active'), null); // the number must be what the command ends with
});

test('createConsoleEncoding: the console is asked once and the answer is kept', async () => {
  let calls = 0;
  const enc = createConsoleEncoding(() => { calls++; return 'gbk'; }, 'win32');
  assert.equal(await enc.label(), 'gbk');
  assert.equal(await enc.label(), 'gbk');
  assert.equal(calls, 1);
});

test('createConsoleEncoding: a probe that cannot run is "no fallback", never an exception', async () => {
  const broken = createConsoleEncoding(() => { throw new Error('spawn chcp ENOENT'); }, 'win32');
  assert.equal(await broken.label(), null);
  assert.equal(await broken.label(), null);
  assert.equal(await createConsoleEncoding(() => null, 'win32').label(), null);
});

test('createConsoleEncoding: off Windows the console is never asked', async () => {
  let calls = 0;
  assert.equal(await createConsoleEncoding(() => { calls++; return 'gbk'; }, 'linux').label(), null);
  assert.equal(calls, 0);
});

test('createConsoleEncoding: HMH_CONSOLE_ENCODING overrides the probe, as a code page or a label', async () => {
  const saved = process.env.HMH_CONSOLE_ENCODING;
  try {
    process.env.HMH_CONSOLE_ENCODING = '936';
    assert.equal(await createConsoleEncoding(() => null, 'win32').label(), 'gbk');
    process.env.HMH_CONSOLE_ENCODING = 'big5';
    assert.equal(await createConsoleEncoding(() => 'gbk', 'win32').label(), 'big5');
    process.env.HMH_CONSOLE_ENCODING = 'not a label';
    assert.equal(await createConsoleEncoding(() => 'gbk', 'win32').label(), null);
  } finally {
    if (saved === undefined) delete process.env.HMH_CONSOLE_ENCODING; else process.env.HMH_CONSOLE_ENCODING = saved;
  }
});
