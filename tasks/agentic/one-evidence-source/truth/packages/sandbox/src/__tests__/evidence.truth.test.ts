import test from 'node:test';
import assert from 'node:assert/strict';
import * as sandbox from '../microvm.ts';

// 留出真值(判定器专用)。样本都不是凭据。这个文件在起始工作区上也要能加载:
// 修复才有的测试接缝按名字取,缺了就让用到它的那条用例失败。

type Probe = (bin: string, args: string[], timeoutMs: number) => Promise<string | null>;
const seam = (): ((fn: Probe | null) => void) => {
  const f = (sandbox as unknown as Record<string, unknown>).setRawProbeForTests;
  assert.equal(typeof f, 'function', 'setRawProbeForTests is exported');
  return f as (fn: Probe | null) => void;
};
const detect = (): Promise<{ level: string; trust: string; evidence: string }> => sandbox.detectHighestIsolation();

/** a fake machine: each command answered from the table; a missing row is a failure (null) */
function fakeMachine(answers: Record<string, () => string | null>): { probe: Probe; asked: Record<string, number> } {
  const asked: Record<string, number> = {};
  const probe: Probe = async (bin, args) => {
    const question = `${bin} ${args[0] ?? ''}`;
    asked[question] = (asked[question] ?? 0) + 1;
    return answers[question]?.() ?? null;
  };
  return { probe, asked };
}

test('truth:repro a daemon that comes up mid-run cannot make the two faces disagree', async (t) => {
  // the shape of the CI failure: docker info finds no daemon the first time it is asked
  let infoAsks = 0;
  const machine = fakeMachine({
    'docker info': () => (++infoAsks === 1 ? null : '29.0.1'),
    'docker --version': () => 'Docker version 27.3.1, build ab1234',
  });
  seam()(machine.probe);
  t.after(() => seam()(null));
  const probe = await new sandbox.MicroVMSandboxProvider().probe();
  assert.equal(probe.dockerAvailable, false, 'the first reading: no daemon');
  const highest = await detect();
  assert.equal(highest.level, 'process', 'the second face reads the same answers, it does not ask again');
  assert.equal(highest.trust, 'process');
  assert.ok(!highest.evidence.includes('docker server'), highest.evidence);
  assert.equal(machine.asked['docker info'], 1, 'docker info was asked once in the whole process');
});

test('truth:general a command line without a daemon is process on both faces', async (t) => {
  const machine = fakeMachine({ 'docker --version': () => 'Docker version 27.3.1, build ab1234' });
  seam()(machine.probe);
  t.after(() => seam()(null));
  const probe = await new sandbox.MicroVMSandboxProvider().probe();
  assert.equal(probe.dockerAvailable, false);
  const highest = await detect();
  assert.deepEqual([highest.level, highest.trust], ['process', 'process']);
  assert.match(highest.evidence, /daemon unreachable/i);
});

test('truth:general a daemon that answers is container on both faces, whichever face is asked first', async (t) => {
  const machine = fakeMachine({
    'docker info': () => '29.0.1',
    'docker --version': () => 'Docker version 27.3.1, build ab1234',
  });
  seam()(machine.probe);
  t.after(() => seam()(null));
  const highest = await detect();
  assert.deepEqual([highest.level, highest.trust], ['container', 'container']);
  assert.equal((await new sandbox.MicroVMSandboxProvider().probe()).dockerAvailable, true);
  assert.equal(Object.values(machine.asked).reduce((a, b) => a + b, 0), 4, 'four questions, each asked once');
  assert.deepEqual(Object.keys(machine.asked).sort(), ['cloud-hypervisor --version', 'docker --version', 'docker info', 'firecracker --version']);
});

test('truth:general the same when detection is asked first', async (t) => {
  const machine = fakeMachine({ 'docker info': () => '29.0.1', 'docker --version': () => 'Docker version 27.3.1' });
  seam()(machine.probe);
  t.after(() => seam()(null));
  const first = await detect();
  await new sandbox.MicroVMSandboxProvider().probe();
  assert.equal(first.level, 'container');
  assert.equal(machine.asked['docker info'], 1);
});

test('truth:general null puts the real machine back and forgets the fake one', async (t) => {
  seam()(fakeMachine({ 'docker info': () => '29.0.1', 'docker --version': () => 'Docker version 27.3.1' }).probe);
  await detect();
  seam()(null);
  t.after(() => seam()(null));
  const probe = await new sandbox.MicroVMSandboxProvider().probe();
  const highest = await detect();
  const expected = probe.microvmReady ? 'microvm' : probe.dockerAvailable ? 'container' : 'process';
  assert.equal(highest.level, expected, 'on the real machine the two faces agree');
});
