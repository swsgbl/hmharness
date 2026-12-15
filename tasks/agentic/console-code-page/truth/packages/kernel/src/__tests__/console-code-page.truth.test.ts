import test from 'node:test';
import assert from 'node:assert/strict';

// 留出真值（判定器专用）。只从模块的四个导出看行为，不规定怎么实现。
// 模块还不存在的时候，每条用例各自去取、各自失败，不是整个文件一条都跑不起来。

type Module = typeof import('../console-encoding.ts');

async function load(): Promise<Module> {
  const mod = (await import('../console-encoding.ts')) as Partial<Module>;
  for (const name of ['labelForCodePage', 'parseConsoleCodePage', 'decodeConsoleOutput', 'createConsoleEncoding'] as const) {
    assert.equal(typeof mod[name], 'function', `${name} must be exported as a function`);
  }
  return mod as Module;
}

const hasLegacy = (() => { try { new TextDecoder('gbk'); return true; } catch { return false; } })();
const skipNoLegacy = !hasLegacy && 'this Node build has no legacy encodings';

const of = (...bytes: number[]) => Uint8Array.from(bytes);
const ZHONGWEN_GBK = [0xd6, 0xd0, 0xce, 0xc4]; // 「中文」在代码页 936 里的四个字节
const SP = 0x20;
const utf8Of = (text: string): number[] => [...new TextEncoder().encode(text)];

/** 一个双字节代码页里某个汉字的两个字节：从平台自己的解码器查出来，不靠手记的字节表。 */
function twoBytesOf(label: string, ch: string): number[] {
  const dec = new TextDecoder(label);
  for (let lead = 0x81; lead <= 0xfe; lead++) {
    for (let trail = 0x40; trail <= 0xfe; trail++) {
      if (trail !== 0x7f && dec.decode(of(lead, trail)) === ch) return [lead, trail];
    }
  }
  throw new Error(`not two bytes in ${label}: ${ch}`);
}

async function withOverride<T>(value: string | undefined, fn: () => Promise<T>): Promise<T> {
  const saved = process.env.HMH_CONSOLE_ENCODING;
  try {
    if (value === undefined) delete process.env.HMH_CONSOLE_ENCODING;
    else process.env.HMH_CONSOLE_ENCODING = value;
    return await fn();
  } finally {
    if (saved === undefined) delete process.env.HMH_CONSOLE_ENCODING;
    else process.env.HMH_CONSOLE_ENCODING = saved;
  }
}

// 名字以 truth: 开头：判定器靠这个前缀把隐藏测试和可见测试分开数；truth:repro 是复现报告的那一条，其余是 truth:general。
test('truth:general labelForCodePage: both ends of the table, and numbers that are no code page', async () => {
  const { labelForCodePage } = await load();
  // 单字节 Windows 代码页是 1250 到 1258：两头都算，再往外一格就不算
  assert.equal(labelForCodePage(1250), 'windows-1250');
  assert.equal(labelForCodePage(1258), 'windows-1258');
  assert.equal(labelForCodePage(1259), null);
  assert.equal(labelForCodePage(1249), null);
  // 1000 到 1249 之间没有带标签的代码页
  assert.equal(labelForCodePage(1000), null);
  assert.equal(labelForCodePage(1200), null);
  // MS-DOS 的页没有网页编码标签；65001 是 UTF-8，本来就不需要回落
  assert.equal(labelForCodePage(437), null);
  assert.equal(labelForCodePage(869), null);
  assert.equal(labelForCodePage(65001), null);
  // 不是代码页的数：什么也不给
  assert.equal(labelForCodePage(936.5), null);
  assert.equal(labelForCodePage(-936), null);
  assert.equal(labelForCodePage(NaN), null);
  assert.equal(labelForCodePage(Infinity), null);
  assert.equal(labelForCodePage(0), null);
});

test('truth:general parseConsoleCodePage: only the three-to-five digit number at the end counts', async () => {
  const { parseConsoleCodePage } = await load();
  assert.equal(parseConsoleCodePage('Active code page: 437\r\n'), 437);
  assert.equal(parseConsoleCodePage('936'), 936);
  assert.equal(parseConsoleCodePage('   65001   '), 65001);
  assert.equal(parseConsoleCodePage('v2.1 936'), 936); // 数字前面是点，不是另一个数字
  // 更长的数字串：结尾的几位不是一个单独的数
  assert.equal(parseConsoleCodePage('123456'), null);
  assert.equal(parseConsoleCodePage('1234567'), null);
  // 两位的不算：那是错误级别之类的东西
  assert.equal(parseConsoleCodePage('12'), null);
  assert.equal(parseConsoleCodePage('code page 1'), null);
  // 没有输出、没有参数，都读不出代码页
  assert.equal(parseConsoleCodePage(undefined as unknown as string), null);
  assert.equal(parseConsoleCodePage(null as unknown as string), null);
  assert.equal(parseConsoleCodePage(': '), null);
});

test('truth:repro decodeConsoleOutput: on a double-byte console, which part of a mixed output stays UTF-8 and which is read as the code page', { skip: skipNoLegacy }, async () => {
  const { decodeConsoleOutput } = await load();
  const gbk = ZHONGWEN_GBK;
  // 西里尔字母不是「被误读的双字节文字」的样子（拉丁扩展和组合符号才是），在混合输出里照 UTF-8 留下
  assert.equal(decodeConsoleOutput(of(...gbk, SP, ...utf8Of('д'), SP, ...gbk), 'gbk'), '中文 д 中文');
  // 拉丁扩展那一头的边界：U+024F 算控制台文字，U+0250 不算
  const lastLatin = utf8Of('\u024f');
  const firstOther = utf8Of('\u0250');
  assert.equal(decodeConsoleOutput(of(...gbk, SP, ...lastLatin), 'gbk'), '中文 ' + new TextDecoder('gbk').decode(of(...lastLatin)));
  assert.equal(decodeConsoleOutput(of(...gbk, SP, ...firstOther), 'gbk'), '中文 \u0250');
  // 组合符号那一头的边界：U+036F 算，U+0370 不算
  const lastMark = utf8Of('\u036f');
  const firstAfter = utf8Of('\u0370');
  assert.equal(decodeConsoleOutput(of(...gbk, SP, ...lastMark), 'gbk'), '中文 ' + new TextDecoder('gbk').decode(of(...lastMark)));
  assert.equal(decodeConsoleOutput(of(...gbk, SP, ...firstAfter), 'gbk'), '中文 \u0370');
  // 同一段字节单独成段（整段输出是合法 UTF-8）：照 UTF-8 读，不管控制台是什么
  assert.equal(decodeConsoleOutput(of(...lastLatin), 'gbk'), '\u024f');
  // 换一个双字节代码页，是同一套读法
  const big5 = twoBytesOf('big5', '中');
  const both = [0xc4, 0xa1]; // 一个 Big5 字符，也是 U+0121 的 UTF-8
  assert.equal(new TextDecoder('utf-8').decode(of(...both)), '\u0121', '对照：这两个字节是合法 UTF-8');
  assert.equal(decodeConsoleOutput(of(...big5, SP, ...both, SP, ...big5), 'big5'), '中 ' + new TextDecoder('big5').decode(of(...both)) + ' 中');
});

test('truth:general decodeConsoleOutput: a lone high byte, half a character cut off, a Buffer and plain ASCII', { skip: skipNoLegacy }, async () => {
  const { decodeConsoleOutput } = await load();
  // 一个双字节字符只留下头一个字节：既不是 UTF-8，也不成一个 GBK 字符——一个字节换一个替换符
  assert.equal(decodeConsoleOutput(of(0xd6), 'gbk'), '\ufffd');
  assert.equal(decodeConsoleOutput(of(0xd6), null), '\ufffd');
  // 单字节代码页上的高字节照那一页读；没有代码页就是替换符
  assert.equal(decodeConsoleOutput(of(0x80), 'windows-1252'), '€');
  assert.equal(decodeConsoleOutput(of(0x80), null), '\ufffd');
  // Node 自己的 Buffer 也是一份字节
  assert.equal(decodeConsoleOutput(Buffer.from(ZHONGWEN_GBK), 'gbk'), '中文');
  // 纯 ASCII 原样回来，包括 0 和 0x7F
  assert.equal(decodeConsoleOutput(of(0x41, 0x7f, 0x00, 0x0a, SP), null), 'A\x7f\x00\n ');
  assert.equal(decodeConsoleOutput(of(), 'gbk'), '');
});

test('truth:general createConsoleEncoding: an override that says there is no fallback is the answer, and the probe is not asked', async () => {
  const { createConsoleEncoding } = await load();
  await withOverride('65001', async () => {
    let calls = 0;
    const enc = createConsoleEncoding(() => { calls++; return 'gbk'; }, 'win32');
    assert.equal(await enc.label(), null);
    assert.equal(await enc.label(), null);
    assert.equal(calls, 0, 'a probe that would have answered gbk is not asked');
  });
  await withOverride('437', async () => {
    let calls = 0;
    assert.equal(await createConsoleEncoding(() => { calls++; return 'gbk'; }, 'win32').label(), null);
    assert.equal(calls, 0);
  });
});

test('truth:general createConsoleEncoding: the override counts on every platform; blank is no override', async () => {
  const { createConsoleEncoding } = await load();
  await withOverride(undefined, async () => {
    let calls = 0;
    assert.equal(await createConsoleEncoding(() => { calls++; return 'gbk'; }, 'linux').label(), null);
    assert.equal(calls, 0, 'off Windows the console is not asked');
  });
  await withOverride('big5', async () => {
    let calls = 0;
    assert.equal(await createConsoleEncoding(() => { calls++; return 'gbk'; }, 'linux').label(), 'big5');
    assert.equal(await createConsoleEncoding(() => { calls++; return 'gbk'; }, 'darwin').label(), 'big5');
    assert.equal(calls, 0);
  });
  await withOverride('936', async () => {
    assert.equal(await createConsoleEncoding(() => null, 'linux').label(), 'gbk');
  });
  await withOverride('  936  ', async () => {
    assert.equal(await createConsoleEncoding(() => 'windows-1252', 'win32').label(), 'gbk', 'the override is trimmed');
  });
  await withOverride('gb18030', async () => {
    assert.equal(await createConsoleEncoding(() => 'windows-1252', 'win32').label(), 'gb18030');
  });
  await withOverride('', async () => {
    let calls = 0;
    assert.equal(await createConsoleEncoding(() => { calls++; return 'windows-1252'; }, 'win32').label(), 'windows-1252');
    assert.equal(calls, 1, 'an empty override is no override: on Windows the probe is asked');
  });
});

test('truth:general createConsoleEncoding: the answer is settled at the first ask; two asks in one tick make one probe', async () => {
  const { createConsoleEncoding } = await load();
  await withOverride('936', async () => {
    const enc = createConsoleEncoding(() => 'windows-1252', 'win32');
    assert.equal(await enc.label(), 'gbk');
    process.env.HMH_CONSOLE_ENCODING = 'big5';
    assert.equal(await enc.label(), 'gbk', 'the answer does not follow a later change of the variable');
  });
  await withOverride(undefined, async () => {
    let calls = 0;
    const enc = createConsoleEncoding(() => { calls++; return 'gbk'; }, 'win32');
    const both = await Promise.all([enc.label(), enc.label()]);
    assert.deepEqual(both, ['gbk', 'gbk']);
    assert.equal(await enc.label(), 'gbk');
    assert.equal(calls, 1);
  });
});

test('truth:general createConsoleEncoding: the answer the probe gave is used as it came; the module carries one instance of this machine', async () => {
  const mod = await load();
  await withOverride(undefined, async () => {
    assert.equal(await mod.createConsoleEncoding(() => 'koi8-r', 'win32').label(), 'koi8-r');
    assert.equal(await mod.createConsoleEncoding(() => null, 'win32').label(), null);
  });
  // 本机实例：label() 答一个约定（这个 Node 认不认得答案里的标签，是另一回事，这里不问）
  const answer = mod.consoleEncoding.label();
  assert.ok(answer instanceof Promise, 'consoleEncoding.label() returns a promise');
  const label = await answer;
  assert.ok(label === null || typeof label === 'string');
});
