import test from 'node:test';
import assert from 'node:assert/strict';
import { access, mkdtemp, readFile, readdir, rm, mkdir, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import * as skills from '../skills.ts';

// 留出真值（判定器专用）。只看文件系统上留下了什么：哪个位置上是哪一版、档案里有什么。
// 不规定怎么实现（快照怎么记自己从哪儿来，是实现自己的事）。

const fresh = async (): Promise<string> => mkdtemp(join(tmpdir(), 'rollback-truth-'));
const exists = async (p: string): Promise<boolean> => {
  try { await access(p); return true; } catch { return false; }
};
const text = async (dir: string): Promise<string | null> => {
  try { return await readFile(join(dir, 'SKILL.md'), 'utf8'); } catch { return null; }
};
const rejected = async (home: string, safe: string): Promise<string[]> =>
  (await readdir(join(home, 'skills', 'archive'))).filter((d) => d.startsWith('rejected-') && d.endsWith(`_${safe}`)).sort();
const slot = (home: string, where: 'canary' | 'active', safe: string): string => join(home, 'skills', where, safe);
const md = (v: string): string => `---\ndescription: ${v}\n---\n# ${v}\n`;

async function withHome(fn: (home: string) => Promise<void>): Promise<void> {
  const home = await fresh();
  try {
    await fn(home);
  } finally {
    await rm(home, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
  }
}

// 名字以 truth: 开头：判定器靠这个前缀把隐藏测试和可见测试分开数；truth:repro 是复现报告的那一条，其余是 truth:general。
test('truth:repro a first promotion that is rejected: the rollback puts the previous version back into the canary slot, not the active one', async () => withHome(async (home) => {
  await skills.writeDraft(home, 'sk', md('v1'));
  await skills.promoteSkill(home, 'sk');
  await skills.writeDraft(home, 'sk', md('v2'));
  const second = await skills.promoteSkill(home, 'sk');
  assert.equal(second.archivedPrevious, true, 'the first version was archived when the second was promoted');
  assert.equal(await text(slot(home, 'canary', 'sk')), md('v2'));

  assert.equal(await skills.rollbackSkill(home, 'sk'), true);
  assert.equal(await text(slot(home, 'canary', 'sk')), md('v1'), 'the previous version is back where it was: the canary slot');
  assert.equal(await exists(slot(home, 'active', 'sk')), false, 'not in the active slot');
  const aside = await rejected(home, 'sk');
  assert.equal(aside.length, 1);
  assert.equal(await text(join(home, 'skills', 'archive', aside[0])), md('v2'), 'the rejected version is kept, as a rejected snapshot');
}));

test('truth:guard a rollback from the active slot: the previous version returns to the active slot and not to the canary one', async () => withHome(async (home) => {
  await skills.writeDraft(home, 'sk', md('v1'));
  await skills.promoteSkill(home, 'sk', { canary: false });
  await skills.writeDraft(home, 'sk', md('v2'));
  await skills.promoteSkill(home, 'sk', { canary: false });

  assert.equal(await skills.rollbackSkill(home, 'sk'), true);
  assert.equal(await text(slot(home, 'active', 'sk')), md('v1'));
  assert.equal(await exists(slot(home, 'canary', 'sk')), false, 'a snapshot that came from the active slot does not go to the canary slot');
  const aside = await rejected(home, 'sk');
  assert.equal(aside.length, 1);
  assert.equal(await text(join(home, 'skills', 'archive', aside[0])), md('v2'));
}));

test('truth:general a rejected version is history, not the previous version: a second rollback returns the version archived before it', async () => withHome(async (home) => {
  await skills.writeDraft(home, 'sk', md('v1'));
  await skills.promoteSkill(home, 'sk');
  await skills.writeDraft(home, 'sk', md('v2'));
  await skills.promoteSkill(home, 'sk');
  assert.equal(await skills.rollbackSkill(home, 'sk'), true); // v1 back in the canary slot; v2 rejected
  assert.equal(await text(slot(home, 'canary', 'sk')), md('v1'));

  await skills.writeDraft(home, 'sk', md('v3'));
  await skills.promoteSkill(home, 'sk');
  assert.equal(await text(slot(home, 'canary', 'sk')), md('v3'));
  assert.equal(await skills.rollbackSkill(home, 'sk'), true);
  // 档案里 v2 那份被否决的快照排在带日期的快照后面；回滚不许拿它当「上一个版本」
  assert.equal(await text(slot(home, 'canary', 'sk')), md('v1'));
  const aside = await rejected(home, 'sk');
  assert.equal(aside.length, 2);
  const kept = await Promise.all(aside.map((d) => text(join(home, 'skills', 'archive', d))));
  assert.deepEqual(kept.map((t) => (t === md('v2') ? 'v2' : t === md('v3') ? 'v3' : String(t))).sort(), ['v2', 'v3']);
}));

test('truth:general only rejected snapshots in the archive: there is no version to go back to and nothing in the slots moves', async () => withHome(async (home) => {
  assert.equal(typeof skills.withdrawPromotion, 'function', 'withdrawPromotion must be exported as a function');
  await skills.writeDraft(home, 'sk', md('v1'));
  await skills.promoteSkill(home, 'sk');
  await skills.withdrawPromotion(home, 'sk'); // v1 is set aside as rejected; nothing else exists
  await skills.writeDraft(home, 'sk', md('v2'));
  await skills.promoteSkill(home, 'sk');
  assert.equal(await text(slot(home, 'canary', 'sk')), md('v2'));

  assert.equal(await skills.rollbackSkill(home, 'sk'), false, 'a rejected version is not a version to go back to');
  assert.equal(await text(slot(home, 'canary', 'sk')), md('v2'), 'the live copy stays');
  assert.equal((await rejected(home, 'sk')).length, 1);
}));

test('truth:guard a rollback with no snapshot answers false and moves nothing', async () => withHome(async (home) => {
  await skills.writeDraft(home, 'sk', md('v1'));
  await skills.promoteSkill(home, 'sk');
  assert.equal(await skills.rollbackSkill(home, 'sk'), false);
  assert.equal(await text(slot(home, 'canary', 'sk')), md('v1'));
  assert.equal((await rejected(home, 'sk')).length, 0);
}));

test('truth:general withdrawing a promotion that has no previous version: it leaves the canary slot too and is kept as a rejected snapshot', async () => withHome(async (home) => {
  assert.equal(typeof skills.withdrawPromotion, 'function', 'withdrawPromotion must be exported as a function');
  await skills.writeDraft(home, 'sk', md('v1'));
  await skills.promoteSkill(home, 'sk');
  assert.equal(await text(slot(home, 'canary', 'sk')), md('v1'));

  const r = await skills.withdrawPromotion(home, 'sk');
  assert.deepEqual(r, { withdrawn: true, restored: false });
  assert.equal(await exists(slot(home, 'canary', 'sk')), false, 'the rejected promotion leaves the slot the sessions read');
  assert.equal(await exists(slot(home, 'active', 'sk')), false);
  const aside = await rejected(home, 'sk');
  assert.equal(aside.length, 1);
  assert.equal(await text(join(home, 'skills', 'archive', aside[0])), md('v1'));
}));

test('truth:general withdrawing a promotion that has a previous version: the previous one returns to the slot it came from and the rejected one is archived', async () => withHome(async (home) => {
  assert.equal(typeof skills.withdrawPromotion, 'function', 'withdrawPromotion must be exported as a function');
  await skills.writeDraft(home, 'sk', md('v1'));
  await skills.promoteSkill(home, 'sk'); // canary
  await skills.writeDraft(home, 'sk', md('v2'));
  await skills.promoteSkill(home, 'sk', { canary: false }); // v1 archived from the canary slot; v2 active

  const r = await skills.withdrawPromotion(home, 'sk');
  assert.deepEqual(r, { withdrawn: true, restored: true });
  assert.equal(await text(slot(home, 'canary', 'sk')), md('v1'), 'back to the slot v1 was promoted from');
  assert.equal(await exists(slot(home, 'active', 'sk')), false, 'and only there: v2 is not left in the active slot');
  const aside = await rejected(home, 'sk');
  assert.equal(aside.length, 1);
  assert.equal(await text(join(home, 'skills', 'archive', aside[0])), md('v2'));
}));

test('truth:general two withdrawals in a row: both rejected versions are kept and neither covers the other', async () => withHome(async (home) => {
  assert.equal(typeof skills.withdrawPromotion, 'function', 'withdrawPromotion must be exported as a function');
  await skills.writeDraft(home, 'sk', md('v1'));
  await skills.promoteSkill(home, 'sk');
  await skills.withdrawPromotion(home, 'sk');
  await skills.writeDraft(home, 'sk', md('v2'));
  await skills.promoteSkill(home, 'sk');
  await skills.withdrawPromotion(home, 'sk');

  assert.equal(await exists(slot(home, 'canary', 'sk')), false);
  const aside = await rejected(home, 'sk');
  assert.equal(aside.length, 2);
  const kept = (await Promise.all(aside.map((d) => text(join(home, 'skills', 'archive', d))))).sort();
  assert.deepEqual(kept, [md('v1'), md('v2')]);
}));

test('truth:general the copy of the old layout (skills/<name> right under the root) is withdrawn with the rest; withdrawing nothing more reports nothing', async () => withHome(async (home) => {
  assert.equal(typeof skills.withdrawPromotion, 'function', 'withdrawPromotion must be exported as a function');
  const root = join(home, 'skills', 'sk');
  await mkdir(root, { recursive: true });
  await writeFile(join(root, 'SKILL.md'), md('root'), 'utf8');

  const r = await skills.withdrawPromotion(home, 'sk');
  assert.deepEqual(r, { withdrawn: true, restored: false });
  assert.equal(await exists(root), false);
  const aside = await rejected(home, 'sk');
  assert.equal(aside.length, 1);
  assert.equal(await text(join(home, 'skills', 'archive', aside[0])), md('root'));

  assert.deepEqual(await skills.withdrawPromotion(home, 'sk'), { withdrawn: false, restored: false }, 'nothing anywhere: nothing withdrawn, nothing restored');
  assert.equal((await rejected(home, 'sk')).length, 1, 'and the archive is left as it was');
}));
