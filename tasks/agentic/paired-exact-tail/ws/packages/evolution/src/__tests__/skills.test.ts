import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { deleteDraft, listCanary, listDrafts, listSkills, promoteCanary, promoteSkill, rollbackSkill, unpromoteSkill, withdrawPromotion, writeDraft } from '../skills.ts';

let home: string;
before(async () => {
  home = await mkdtemp(join(tmpdir(), 'hmh-skills-'));
});
after(async () => {
  await rm(home, { recursive: true, force: true });
});

const version = (name: string, v: string): string => `---\nname: ${name}\ndescription: ${v}\n---\n# ${v}\n`;
const descriptionOf = (entries: Array<{ name: string; description: string }>, name: string): string => entries.find((s) => s.name === name)?.description ?? '';
const inSlot = (entries: Array<{ name: string }>, name: string): boolean => entries.some((s) => s.name === name);

test('skill lifecycle: draft -> canary promote -> re-promote archives -> rollback restores to the slot it came from', async () => {
  await writeDraft(home, 'ut-skill', version('ut-skill', 'v1'));
  // default promotion targets canary (P0): the bench gate earns a canary
  // slot, full activation comes from the impact loop's evidence
  await promoteSkill(home, 'ut-skill');
  assert.ok(inSlot(await listCanary(home), 'ut-skill'));
  assert.equal((await listDrafts(home)).length, 0);

  await writeDraft(home, 'ut-skill', version('ut-skill', 'v2'));
  const p2 = await promoteSkill(home, 'ut-skill');
  assert.equal(p2.archivedPrevious, true);

  const ok = await rollbackSkill(home, 'ut-skill');
  assert.equal(ok, true);
  // v1 was a canary skill: it comes back as one
  assert.match(descriptionOf(await listCanary(home), 'ut-skill'), /v1/);
  // and not as fully active: a rollback must not widen what a sample of sessions saw to every session
  assert.equal(inSlot(await listSkills(home), 'ut-skill'), false);
  // v2 is in no slot any more, and it is not deleted either
  assert.equal((await listCanary(home)).filter((s) => s.name === 'ut-skill').length, 1);
  const rejected = (await readdir(join(home, 'skills', 'archive'))).filter((n) => n.startsWith('rejected-') && n.endsWith('_ut-skill'));
  assert.equal(rejected.length, 1);
  assert.match(await readFile(join(home, 'skills', 'archive', rejected[0], 'SKILL.md'), 'utf8'), /v2/);
});

test('unpromote moves active back to drafts; deleteDraft removes', async () => {
  // v1 sits in the canary slot since the rollback; graduating it is how a skill becomes active
  assert.equal(await promoteCanary(home, 'ut-skill'), true);
  assert.ok(inSlot(await listSkills(home), 'ut-skill'));
  assert.equal(await unpromoteSkill(home, 'ut-skill'), true);
  assert.ok(inSlot(await listDrafts(home), 'ut-skill'));
  assert.equal(await deleteDraft(home, 'ut-skill'), true);
  assert.equal((await listDrafts(home)).length, 0);
});

test('rollback: a skill archived from the active slot returns to active, to the latest dated snapshot, never to a rejected one', async () => {
  const name = 'rt-skill';
  await writeDraft(home, name, version(name, 'a3'));
  await promoteSkill(home, name, { canary: false });
  const archive = join(home, 'skills', 'archive');
  for (const [dir, v] of [['2026-01-01T00-00-00_rt-skill', 'a1'], ['2026-01-02T00-00-00_rt-skill', 'a2']] as const) {
    await mkdir(join(archive, dir), { recursive: true });
    await writeFile(join(archive, dir, 'SKILL.md'), version(name, v), 'utf8');
  }
  // a rejected snapshot sorts after every dated one
  const bad = 'rejected-2099-01-01T00-00-00_rt-skill';
  await mkdir(join(archive, bad), { recursive: true });
  await writeFile(join(archive, bad, 'SKILL.md'), version(name, 'bad'), 'utf8');

  assert.equal(await rollbackSkill(home, name), true);
  assert.match(descriptionOf(await listSkills(home), name), /a2$/, 'the latest dated snapshot, not the rejected one that sorts last');
  assert.equal(inSlot(await listCanary(home), name), false);
  // and the version it replaced was kept as a rejected snapshot, not deleted
  const all = (await readdir(archive)).filter((n) => n.startsWith('rejected-') && n.endsWith('_rt-skill'));
  assert.equal(all.length, 2, all.join(', '));
  let sawA3 = false;
  for (const n of all) if (/a3/.test(await readFile(join(archive, n, 'SKILL.md'), 'utf8'))) sawA3 = true;
  assert.ok(sawA3, 'a3 is kept in the archive');
});

test('rollback with no snapshot to go back to moves nothing', async () => {
  await writeDraft(home, 'ns-skill', version('ns-skill', 'n1'));
  await promoteSkill(home, 'ns-skill');
  assert.equal(await rollbackSkill(home, 'ns-skill'), false);
  assert.match(descriptionOf(await listCanary(home), 'ns-skill'), /n1/, 'the skill stays where it is');
});

test('withdrawPromotion: a first promotion that failed leaves the canary slot, and nothing else changes', async () => {
  const name = 'wf-skill';
  await writeDraft(home, name, version(name, 'w1'));
  await promoteSkill(home, name);
  assert.ok(inSlot(await listCanary(home), name), 'control: it had been promoted');
  assert.deepEqual(await withdrawPromotion(home, name), { withdrawn: true, restored: false });
  // the gate said no: no session reads it any more
  assert.equal(inSlot(await listCanary(home), name), false);
  assert.equal(inSlot(await listSkills(home), name), false);
  const kept = (await readdir(join(home, 'skills', 'archive'))).filter((n) => n.startsWith('rejected-') && n.endsWith('_wf-skill'));
  assert.equal(kept.length, 1, 'kept in the archive, not deleted');
});

test('withdrawPromotion: an earlier active version returns to active, and the failed one is set aside', async () => {
  const name = 'wa-skill';
  await writeDraft(home, name, version(name, 'b1'));
  await promoteSkill(home, name, { canary: false });
  await writeDraft(home, name, version(name, 'b2'));
  await promoteSkill(home, name); // b1 (active) is archived, b2 goes to canary
  assert.ok(inSlot(await listCanary(home), name) && !inSlot(await listSkills(home), name));
  assert.deepEqual(await withdrawPromotion(home, name), { withdrawn: true, restored: true });
  assert.match(descriptionOf(await listSkills(home), name), /b1$/);
  assert.equal(inSlot(await listCanary(home), name), false, 'the failed version does not stay next to the restored one');
});

test('withdrawPromotion: an earlier canary version returns to canary', async () => {
  const name = 'wc-skill';
  await writeDraft(home, name, version(name, 'c1'));
  await promoteSkill(home, name);
  await writeDraft(home, name, version(name, 'c2'));
  await promoteSkill(home, name); // c1 (canary) is archived
  assert.deepEqual(await withdrawPromotion(home, name), { withdrawn: true, restored: true });
  assert.match(descriptionOf(await listCanary(home), name), /c1$/);
  assert.equal(inSlot(await listSkills(home), name), false);
});

test('names are sanitized (path-safety)', async () => {
  await writeDraft(home, 'evil/../name', 'x');
  const drafts = await listDrafts(home);
  assert.ok(drafts.every((d) => !d.name.includes('/') && !d.name.includes('..')));
  await deleteDraft(home, 'evil-name');
});
