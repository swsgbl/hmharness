/**
 * `hmh bench --impact` for a canary skill that names the failure mode it was
 * proposed for (2026-12-13, stage 2 of the self-evolution plan): the line
 * under the row says how that mode fared on each side. A temporary home, the
 * real `main.ts` in a child process.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promoteSkill, writeDraft, writeSkillTarget } from '@hmharness/evolution';

const MAIN = fileURLToPath(new URL('../main.ts', import.meta.url));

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

test('hmh bench --impact: a skill that names its failure mode shows how that mode fared on each side', async () => {
  const home = await mkdtemp(join(tmpdir(), 'hmh-impact-target-'));
  try {
    await writeDraft(home, 'read-before-edit', '---\nname: read-before-edit\ndescription: d\n---\nsteps');
    await writeSkillTarget(home, 'read-before-edit', 'edit-target-miss');
    await promoteSkill(home, 'read-before-edit', { canary: true });
    const base = { time: '2026-12-13T00:00:00.000Z', outcome: 'ok', turns: 1, toolUses: 0, toolsUsed: [] };
    const line = (n: number, injected: string[], failureModes: Record<string, number>) => JSON.stringify({ ...base, session: `s${n}`, task: `task ${n}`, skillsInjected: injected, failureModes });
    await mkdir(join(home, 'insights'), { recursive: true });
    await writeFile(join(home, 'insights', 'insights.jsonl'), [
      line(0, ['read-before-edit'], { 'edit-target-miss': 1 }), line(1, ['read-before-edit'], {}),
      line(2, [], { 'edit-target-miss': 1 }), line(3, [], { 'edit-target-miss': 1 }),
    ].join('\n') + '\n', 'utf8');
    const r = await cli(['bench', '--impact'], home);
    assert.equal(r.code, 0, r.err);
    const row = r.out.split('\n').find((l) => l.includes('read-before-edit')) ?? '';
    assert.ok(row.includes('read-before-edit') && row.includes('needs data'), r.out);
    const under = r.out.split('\n').find((l) => l.includes('edit-target-miss: exposed')) ?? '';
    assert.ok(under.includes('edit-target-miss: exposed 1/2 (50%), control 2/2 (100%)'), r.out);
    assert.ok(under.includes('needs 8 sessions with a trajectory on each side'), 'why nothing was decided is said: ' + r.out);
  } finally {
    await rm(home, { recursive: true, force: true, maxRetries: 5 });
  }
});
