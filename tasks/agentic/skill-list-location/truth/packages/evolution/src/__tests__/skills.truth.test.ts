import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { listCanary, listSkills, skillsToPrompt } from '../skills.ts';

// 留出真值(判定器专用)。只走公开 API(listSkills / listCanary / skillsToPrompt),不规定怎么实现。

type Entries = Awaited<ReturnType<typeof listSkills>>;
const by = (entries: Entries, name: string) => {
  const e = entries.find((x) => x.name === name);
  assert.ok(e, `${name} is in the list`);
  return e!;
};
const lineFor = (listing: string, name: string) => {
  const line = listing.split('\n').find((l) => l.startsWith(`- ${name}`));
  assert.ok(line, `${name} has a line:\n${listing}`);
  return line!;
};

async function withSkills(run: (home: string) => Promise<void>): Promise<void> {
  const home = await mkdtemp(join(tmpdir(), 'hmh-truth-'));
  const put = async (rel: string, text: string) => {
    await mkdir(join(home, 'skills', rel), { recursive: true });
    await writeFile(join(home, 'skills', rel, 'SKILL.md'), text, 'utf8');
  };
  try {
    await put('alpha', ['---', 'name: alpha', 'description: Reads the tail of a log without flooding the context', '---', '# Alpha', '', 'Body of alpha.'].join('\r\n'));
    await put(join('active', 'beta'), '---\nname: beta\ndescription: >\n  Runs the unit tests\n  of one package only\n---\n# Beta\n');
    await put(join('canary', 'gamma'), '---\nname: gamma\n---\n# Gamma\n\nUse this when a file path contains spaces.\n');
    await put('delta', '# Delta\n\nFirst body line says what it is for.\n');
    await put('epsilon', '---\r\nname: epsilon\r\ndescription: "Quoted one-liner for epsilon"\r\n---\r\n');
    await put('zeta', '---\nname: zeta\ndescription: |\n  Literal block line one\n  line two\n---\n');
    await put(join('canary', 'eta'), '---\nname: eta\n---\n# Eta\n');
    await run(home);
  } finally {
    await rm(home, { recursive: true, force: true, maxRetries: 5 });
  }
}

test('truth:repro a frontmatter written with Windows line breaks: the description is read, not the name', async () => {
  await withSkills(async (home) => {
    const skills = await listSkills(home);
    assert.equal(by(skills, 'alpha').description, 'Reads the tail of a log without flooding the context');
    assert.equal(by(skills, 'epsilon').description, 'Quoted one-liner for epsilon');
  });
});

test('truth:general a description written as an indented block is read whole', async () => {
  await withSkills(async (home) => {
    const skills = await listSkills(home);
    assert.equal(by(skills, 'beta').description, 'Runs the unit tests of one package only');
    const zeta = by(skills, 'zeta').description;
    assert.ok(zeta.includes('Literal block line one') && zeta.includes('line two') && !zeta.includes('|'), zeta);
  });
});

test('truth:general no description in the frontmatter: the first sentence of the body, never another frontmatter field', async () => {
  await withSkills(async (home) => {
    const skills = await listSkills(home);
    const canary = await listCanary(home);
    assert.equal(by(canary, 'gamma').description, 'Use this when a file path contains spaces.');
    assert.equal(by(skills, 'delta').description, 'First body line says what it is for.');
  });
});

test('truth:general a skill that says nothing about itself is listed as having no description', async () => {
  await withSkills(async (home) => {
    const line = lineFor(skillsToPrompt(await listCanary(home)), 'eta');
    assert.ok(line.endsWith('(no description)'), line);
  });
});

test('truth:general each line of the list says which sub-folder the skill lives in', async () => {
  await withSkills(async (home) => {
    const skills = await listSkills(home);
    const canary = await listCanary(home);
    assert.deepEqual(skills.map((s) => s.name).sort(), ['alpha', 'beta', 'delta', 'epsilon', 'zeta']);
    assert.deepEqual(canary.map((s) => s.name).sort(), ['eta', 'gamma']);
    const gamma = lineFor(skillsToPrompt(canary), 'gamma');
    assert.ok(/\bcanary\b/.test(gamma) && gamma.includes('Use this when a file path contains spaces.'), gamma);
    const beta = lineFor(skillsToPrompt(skills), 'beta');
    assert.ok(/\bactive\b/.test(beta) && beta.includes('Runs the unit tests of one package only'), beta);
    const alpha = lineFor(skillsToPrompt(skills), 'alpha');
    assert.ok(!/\bactive\b|\bcanary\b/.test(alpha) && alpha.includes('Reads the tail of a log'), alpha);
    assert.equal(skillsToPrompt([]), '');
  });
});
