/**
 * `hmh bench --impact` for a canary skill that names the failure mode it was
 * proposed for (2026-12-13, stage 2 of the self-evolution plan; its trial,
 * 2026-12-14): the badge names what happens to the skill's slot, and the line
 * under the row says where its trial stands. A temporary home, the real
 * `main.ts` in a child process.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { listCanary, pinSkill, promoteSkill, unpinSkill, writeDraft, writeSkillTarget } from '@hmharness/evolution';

const MAIN = fileURLToPath(new URL('../main.ts', import.meta.url));
const LOOKS = [30, 60, 90, 120, 150];

/** A skill in the canary slot, named for the one failure mode a skill may be judged by today. */
async function seat(home: string, name: string): Promise<void> {
  await writeDraft(home, name, `---\nname: ${name}\ndescription: d\n---\nsteps`);
  await writeSkillTarget(home, name, 'edit-target-miss');
  await promoteSkill(home, name, { canary: true });
}
/** Records written now: `exposed` with the skill, `withMode` of them showing the mode; then `control` without it, `controlWithMode` showing it. */
async function writeRecords(home: string, name: string, exposed: number, withMode: number, control: number, controlWithMode: number): Promise<void> {
  const base = { time: new Date().toISOString(), outcome: 'ok', turns: 1, toolUses: 0, toolsUsed: [] };
  const line = (n: number, injected: string[], failureModes: Record<string, number>) => JSON.stringify({ ...base, session: `s${n}`, task: `task ${n}`, skillsInjected: injected, failureModes });
  await mkdir(join(home, 'insights'), { recursive: true });
  await writeFile(join(home, 'insights', 'insights.jsonl'), [
    ...Array.from({ length: exposed }, (_, i) => line(i, [name], i < withMode ? { 'edit-target-miss': 1 } : {})),
    ...Array.from({ length: control }, (_, i) => line(exposed + i, [], i < controlWithMode ? { 'edit-target-miss': 1 } : {})),
  ].join('\n') + '\n', 'utf8');
}
/** The output with its colours off: a mark and the words after it are painted apart. */
const plain = (out: string): string => out.replace(/\x1b\[[0-9;]*m/g, '');
const lineWith = (out: string, needle: string): string => out.split('\n').find((l) => l.includes(needle)) ?? '';

function cli(args: string[], home: string): Promise<{ code: number | null; out: string; err: string }> {
  return new Promise((resolve) => {
    const child = spawn(process.execPath, ['--import', 'tsx', MAIN, ...args], {
      env: { ...process.env, HMH_HOME: home, HMH_LOCALE: 'zh' }, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true,
    });
    const timer = setTimeout(() => child.kill(), 60_000);
    let out = '', err = '';
    child.stdout!.on('data', (d: Buffer) => (out += d.toString()));
    child.stderr!.on('data', (d: Buffer) => (err += d.toString()));
    child.on('exit', (code) => { clearTimeout(timer); resolve({ code, out, err }); });
  });
}

test('hmh bench --impact: a skill on trial is "IN TRIAL", and its line says which look it waits for and how each side stands', async () => {
  const home = await mkdtemp(join(tmpdir(), 'hmh-impact-target-'));
  try {
    await writeDraft(home, 'read-before-edit', '---\nname: read-before-edit\ndescription: d\n---\nsteps');
    await writeSkillTarget(home, 'read-before-edit', 'edit-target-miss');
    await promoteSkill(home, 'read-before-edit', { canary: true });
    // written after the skill was seated
    const base = { time: new Date().toISOString(), outcome: 'ok', turns: 1, toolUses: 0, toolsUsed: [] };
    const line = (n: number, injected: string[], failureModes: Record<string, number>) => JSON.stringify({ ...base, session: `s${n}`, task: `task ${n}`, skillsInjected: injected, failureModes });
    await mkdir(join(home, 'insights'), { recursive: true });
    await writeFile(join(home, 'insights', 'insights.jsonl'), [
      line(0, ['read-before-edit'], { 'edit-target-miss': 1 }), line(1, ['read-before-edit'], {}),
      line(2, [], { 'edit-target-miss': 1 }), line(3, [], { 'edit-target-miss': 1 }),
    ].join('\n') + '\n', 'utf8');
    const r = await cli(['bench', '--impact'], home);
    assert.equal(r.code, 0, r.err);
    const row = r.out.split('\n').find((l) => l.includes('read-before-edit')) ?? '';
    assert.ok(row.includes('IN TRIAL') && row.includes('read-before-edit'), r.out);
    for (const gone of ['needs data', 'PROMOTE', 'KEEP']) assert.ok(!row.includes(gone), `the badge is not "${gone}": ${row}`);
    const under = r.out.split('\n').find((l) => l.includes('waits for look 1 of 5')) ?? '';
    assert.ok(under.includes('waits for look 1 of 5: 2 of 30 exposed records with a trajectory, control 2 of 30 ("edit-target-miss" exposed 1/2 (50%), control 2/2 (100%))'), r.out);
    assert.ok(!under.includes('needs 8 sessions'), 'the trial counts looks, not the old floor: ' + r.out);
    assert.ok(r.out.includes('no verdicts strong enough to act on') && !r.out.includes('✓'), r.out);
    assert.equal((await listCanary(home)).length, 1, 'still a canary');
  } finally {
    await rm(home, { recursive: true, force: true, maxRetries: 5 });
  }
});

test('hmh bench --impact: a skill named for a failure mode no skill may be judged by is "UNJUDGED" - the reason is the measurement, and it leaves its slot', async () => {
  const home = await mkdtemp(join(tmpdir(), 'hmh-impact-undecidable-'));
  try {
    await writeDraft(home, 'verify-after-edit', '---\nname: verify-after-edit\ndescription: d\n---\nsteps');
    await writeSkillTarget(home, 'verify-after-edit', 'unverified-edit');
    await promoteSkill(home, 'verify-after-edit', { canary: true });
    const base = { time: new Date().toISOString(), outcome: 'ok', turns: 1, toolUses: 0, toolsUsed: [] };
    const line = (n: number, injected: string[], failureModes: Record<string, number>) => JSON.stringify({ ...base, session: `s${n}`, task: `task ${n}`, skillsInjected: injected, failureModes });
    // plenty on both sides, and the mode far less frequent with the skill: on the counts alone this promotes
    const rows: string[] = [];
    for (let i = 0; i < 10; i++) rows.push(line(i, ['verify-after-edit'], i < 2 ? { 'unverified-edit': 1 } : {}));
    for (let i = 10; i < 20; i++) rows.push(line(i, [], i < 16 ? { 'unverified-edit': 1 } : {}));
    await mkdir(join(home, 'insights'), { recursive: true });
    await writeFile(join(home, 'insights', 'insights.jsonl'), rows.join('\n') + '\n', 'utf8');
    const r = await cli(['bench', '--impact'], home);
    assert.equal(r.code, 0, r.err);
    const row = r.out.split('\n').find((l) => l.includes('verify-after-edit')) ?? '';
    assert.ok(row.includes('UNJUDGED'), 'nothing is decided on a mode no skill may be judged by, and the trial is over: ' + r.out);
    const under = r.out.split('\n').find((l) => l.includes('no skill may be judged by')) ?? '';
    assert.ok(under.includes('no skill may be judged by "unverified-edit" today, so no number of sessions would settle it - measured 9 of 10, lower bound 60%, under 75%; no skill is judged by it'), 'the reason is the measurement, not the count: ' + r.out);
    assert.ok(!under.includes('needs 8 sessions') && !r.out.includes('IN TRIAL'), 'more sessions would change nothing: ' + r.out);
    assert.ok(!r.out.includes('promoted to active'), r.out);
    // it left the slot for the draft: that is something done, so the line carries the mark
    const leaves = r.out.split('\n').find((l) => l.includes('leaves the canary slot')) ?? '';
    assert.ok(leaves.includes('✓') && leaves.includes('trial over (unjudged): verify-after-edit leaves the canary slot for the draft - no skill may be judged by "unverified-edit" today'), r.out);
    assert.deepEqual((await listCanary(home)).map((s) => s.name), []);
    assert.ok((await readFile(join(home, 'skills', 'draft', 'verify-after-edit', 'SKILL.md'), 'utf8')).includes('verify-after-edit'), 'nothing deleted');
    const again = await cli(['bench', '--impact'], home);
    assert.ok(again.out.includes('no canary skills under evaluation'), again.out);
  } finally {
    await rm(home, { recursive: true, force: true, maxRetries: 5 });
  }
});

test('hmh bench --impact: a pinned skill is "PROMOTE" and marked as not moved; unpinned, it is promoted with its line', async () => {
  const home = await mkdtemp(join(tmpdir(), 'hmh-impact-pinned-'));
  try {
    await seat(home, 'read-before-edit');
    assert.equal(await pinSkill(home, 'read-before-edit'), true);
    await writeRecords(home, 'read-before-edit', 30, 1, 30, 15);
    const r = await cli(['bench', '--impact'], home);
    assert.equal(r.code, 0, r.err);
    assert.ok(lineWith(plain(r.out), 'read-before-edit').includes('PROMOTE'), r.out);
    const why = 'the failure mode is rarer with it, one-sided p = <0.001 at look 1 of 5: "edit-target-miss" exposed 1/30 (3%), control 15/30 (50%)';
    const stays = lineWith(plain(r.out), 'stays where the user put it');
    assert.ok(stays.includes('• pinned, not moved: read-before-edit stays where the user put it (' + why + ')'), 'what was decided, not what was done: ' + r.out);
    assert.ok(!r.out.includes('✓'), 'nothing was done: ' + r.out);
    assert.equal((await listCanary(home)).length, 1, 'still a canary');
    assert.equal(await unpinSkill(home, 'read-before-edit'), true);
    const again = await cli(['bench', '--impact'], home);
    assert.ok(lineWith(plain(again.out), 'promoted to active').includes(`✓ promoted to active: read-before-edit (${why})`), again.out);
    assert.deepEqual((await listCanary(home)).map((s) => s.name), []);
  } finally {
    await rm(home, { recursive: true, force: true, maxRetries: 5 });
  }
});

test('hmh bench --impact: "IN TRIAL" at four looks, then "NO EFFECT" at the fifth - the trial is over and the skill left its slot', async () => {
  const home = await mkdtemp(join(tmpdir(), 'hmh-impact-keep-'));
  try {
    await seat(home, 'read-before-edit');
    for (const [i, n] of LOOKS.entries()) {
      await writeRecords(home, 'read-before-edit', n, Math.round(n * 0.3), n * 4, Math.round(n * 4 * 0.3));
      const r = await cli(['bench', '--impact'], home);
      assert.equal(r.code, 0, r.err);
      const row = lineWith(plain(r.out), 'read-before-edit');
      if (i < LOOKS.length - 1) {
        assert.ok(row.includes('IN TRIAL'), `look ${i + 1}: ${r.out}`);
        assert.ok(lineWith(plain(r.out), `nothing crossed at look ${i + 1} of 5`).length > 0, r.out);
        assert.equal((await listCanary(home)).length, 1, 'still a canary');
      } else {
        assert.ok(row.includes('NO EFFECT'), `look ${i + 1}: ${r.out}`);
        assert.ok(lineWith(plain(r.out), 'leaves the canary slot').includes('✓ trial over (keep): read-before-edit leaves the canary slot for the draft - no effect on the failure mode was shown within the trial'), r.out);
        assert.deepEqual((await listCanary(home)).map((s) => s.name), []);
      }
    }
    const after = await cli(['bench', '--impact'], home);
    assert.ok(after.out.includes('no canary skills under evaluation'), after.out);
  } finally {
    await rm(home, { recursive: true, force: true, maxRetries: 5 });
  }
});
