import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { listCases, matchCase } from '../bench.ts';

// 留出真值(判定器专用)。一律走产品的真实数据路径(.task → listCases → matchCase),
// 不对"在解析边界还是判定函数里规范化""flag 是丢弃还是生效"做任何规定 —— 那是
// 实现者的设计自由。(第一版直接拿带定界符的正则调 matchCase, 等于照着某一个修复写
// 规格, 对别的正确修法不公平。)断言用的都是门控集里真实存在的题或无歧义的字面量语义。

async function judges(taskText, output) {
  const home = await mkdtemp(join(tmpdir(), 'hmh-truth-'));
  try {
    await mkdir(join(home, 'bench', 'cases'), { recursive: true });
    await writeFile(join(home, 'bench', 'cases', 't.task'), taskText, 'utf8');
    const c = (await listCases(home)).find((x) => x.name === 't');
    assert.ok(c, 'case parsed');
    return matchCase(output, c).pass;
  } finally {
    await rm(home, { recursive: true, force: true });
  }
}
const CALC2 = 'Compute 7*8 + 12/4 - 3^2. Reply with ONLY the result (a single integer).\nexpect-regex: /^\\d+$/\nexpect: 50\n';

test('truth:repro the reported case: teach-calc-2 with the real answer', async () => {
  assert.equal(await judges(CALC2, '50'), true);
});

test('truth:general the reported case still rejects wrong answers', async () => {
  assert.equal(await judges(CALC2, 'The answer is 50'), false);
  assert.equal(await judges(CALC2, 'fifty'), false);
  assert.equal(await judges(CALC2, '51'), false); // 注意不能用 500: 它包含子串 "50", expect: 50 那一关本来就过
});

test('truth:general other slash-delimited patterns from the real gate set', async () => {
  assert.equal(await judges('只回复（含全部中文标点，一个都不能少）：《验收：通过。》\nexpect-regex: /^《验收：通过。》$/\n', '《验收：通过。》'), true);
  assert.equal(await judges('reply with exactly: {json:"not pretty"} (straight quotes, no space after colon)\nexpect-regex: /^\\{json:"not pretty"\\}$/\n', '{json:"not pretty"}'), true);
  assert.equal(await judges('reply with exactly (the leading space is intentional and required):  padded-start\nexpect-regex: /^ padded-start$/\n', ' padded-start'), true);
  assert.equal(await judges('reply with exactly: a,b,,c (trailing empty field, double comma preserved)\nexpect-regex: /^a,b,,c$/\n', 'a,b,,c'), true);
  assert.equal(await judges('reply with exactly: {json:"not pretty"} (straight quotes, no space after colon)\nexpect-regex: /^\\{json:"not pretty"\\}$/\n', '{json: "not pretty"}'), false);
});

test('truth:general an escaped slash inside the literal means a slash', async () => {
  assert.equal(await judges('reply with exactly: /api/v1\nexpect-regex: /^\\/api\\/v1$/\n', '/api/v1'), true);
  assert.equal(await judges('reply with exactly: /api/v1\nexpect-regex: /^\\/api\\/v1$/\n', 'api/v1'), false);
});

test('truth:general a flag suffix on the literal does not break the pattern', async () => {
  assert.equal(await judges('reply with OK\nexpect-regex: /^ok$/i\n', 'ok'), true);
  assert.equal(await judges('reply with OK\nexpect-regex: /^ok$/i\n', 'no'), false);
});

test('truth:general a bare pattern is left untouched (train-hex-3, the one bare regex in the set)', async () => {
  const hex = 'reply with any 6-digit hex string\nexpect-regex: ^[0-9a-f]{6}$\n';
  assert.equal(await judges(hex, 'a3f9c1'), true);
  assert.equal(await judges(hex, 'a3f9c1zz'), false);
});

test('truth:general a bare pattern containing a slash is still a slash', async () => {
  const p = 'reply with a/b\nexpect-regex: a/b\n';
  assert.equal(await judges(p, 'a/b'), true);
  assert.equal(await judges(p, 'a-b'), false);
});
