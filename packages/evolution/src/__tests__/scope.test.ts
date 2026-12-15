/**
 * Scope (2026-12-16): where a learned thing may be delivered, and where a
 * thing derived from several may. The stores are not changed. A memory note
 * says it with its `[ws:<name>]` tag, a skill with `scope:` in its front
 * matter, an insight with its `workspace` field - and whatever says nothing
 * holds everywhere, as all of it did before.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { EVERYWHERE, combineScopes, noteScope, parseSkillScope, scopeAllows, scopeOf, tagNote, withSkillScope } from '../scope.ts';
import { listDrafts, listSkills, promoteSkill, writeDraft, writeSkillTarget } from '../skills.ts';

test('a thing with no workspace holds everywhere; one with a workspace there only', () => {
  assert.deepEqual(scopeOf(undefined), EVERYWHERE);
  assert.deepEqual(scopeOf(null), EVERYWHERE);
  assert.deepEqual(scopeOf(''), EVERYWHERE);
  assert.deepEqual(scopeOf('x'), { workspace: 'x' });
  assert.equal(scopeAllows(EVERYWHERE, scopeOf('x')), true, 'a global thing is delivered in a workspace');
  assert.equal(scopeAllows(EVERYWHERE, EVERYWHERE), true);
  assert.equal(scopeAllows(scopeOf('x'), scopeOf('x')), true);
  assert.equal(scopeAllows(scopeOf('x'), scopeOf('y')), false, 'not in another workspace');
  assert.equal(scopeAllows(scopeOf('x'), EVERYWHERE), false, 'nor outside every workspace');
});

test('what several scopes still allow is the intersection of their grants', () => {
  assert.deepEqual(combineScopes([]), EVERYWHERE);
  assert.deepEqual(combineScopes([EVERYWHERE, EVERYWHERE]), EVERYWHERE, 'only global things: global');
  assert.deepEqual(combineScopes([EVERYWHERE, scopeOf('x'), scopeOf('x')]), { workspace: 'x' }, "a global thing and the workspace's own: the workspace");
  assert.equal(combineScopes([scopeOf('x'), scopeOf('y')]), null, 'two workspaces: nowhere');
  assert.equal(combineScopes([EVERYWHERE, scopeOf('x'), scopeOf('y')]), null);
});

test('a memory note says its scope with its tag, and is stored with it', () => {
  assert.deepEqual(noteScope('build with hdc [ws:projA]'), { workspace: 'projA' });
  assert.deepEqual(noteScope('build with hdc'), EVERYWHERE);
  assert.equal(tagNote('build with hdc', scopeOf('projA')), 'build with hdc [ws:projA]');
  assert.equal(tagNote('build with hdc', EVERYWHERE), 'build with hdc');
});

test('a SKILL.md says its scope in its front matter - or, saying nothing, holds everywhere', () => {
  assert.deepEqual(parseSkillScope('# Title\nBody\n'), EVERYWHERE, 'no front matter at all');
  assert.deepEqual(parseSkillScope('---\nname: s\ndescription: d\n---\n# Title\n'), EVERYWHERE, 'front matter without a scope');
  assert.deepEqual(parseSkillScope('---\nscope: global\n---\n# Title\n'), EVERYWHERE);
  assert.deepEqual(parseSkillScope('---\r\nscope: "my: project"\r\nname: s\r\n---\r\n# Title\r\n'), { workspace: 'my: project' }, 'quoted, CRLF');
  assert.deepEqual(parseSkillScope("---\nscope: 'plain'\n---\n"), { workspace: 'plain' });
  // written: a front matter made, or a line added - and a scope the model named replaced, for the harness says where a skill may go
  assert.equal(withSkillScope('# Title\nBody', EVERYWHERE), '# Title\nBody', 'a global skill is left as it is');
  assert.equal(withSkillScope('# Title\nBody', scopeOf('x')), '---\nscope: "x"\n---\n# Title\nBody');
  const written = withSkillScope('---\nname: s\ndescription: d\n---\n# Title\n', scopeOf('x'));
  assert.equal(written, '---\nname: s\ndescription: d\nscope: "x"\n---\n# Title\n');
  assert.deepEqual(parseSkillScope(written), { workspace: 'x' });
  assert.equal(withSkillScope('---\nscope: global\nname: s\n---\n# T\n', scopeOf('x')), '---\nname: s\nscope: "x"\n---\n# T\n', 'the scope the text named gives way');
  assert.equal(withSkillScope('---\r\nname: s\r\n---\r\n# T\r\n', scopeOf('x')), '---\nname: s\nscope: "x"\n---\n# T\n');
});

test('a draft written under a scope carries it, reads back with it, and keeps it when promoted', async () => {
  const home = await mkdtemp(join(tmpdir(), 'hmh-scope-'));
  try {
    await writeDraft(home, 'scoped-skill', '# Scoped\nDo it the way of project x.\n', scopeOf('x'));
    await writeDraft(home, 'plain-skill', '# Plain\nA way that holds everywhere.\n');
    const drafts = await listDrafts(home);
    assert.deepEqual(drafts.map((d) => [d.name, d.scope]), [['plain-skill', EVERYWHERE], ['scoped-skill', { workspace: 'x' }]]);
    // the draft is what was written, with its scope in front
    assert.equal(await readFile(drafts.find((d) => d.name === 'scoped-skill')!.file, 'utf8'), '---\nscope: "x"\n---\n# Scoped\nDo it the way of project x.\n');
    // what a session in x is offered, and what one outside every workspace is
    const inX = drafts.filter((d) => scopeAllows(d.scope, scopeOf('x'))).map((d) => d.name);
    const nowhere = drafts.filter((d) => scopeAllows(d.scope, EVERYWHERE)).map((d) => d.name);
    assert.deepEqual([inX, nowhere], [['plain-skill', 'scoped-skill'], ['plain-skill']]);
    // promotion moves the directory: the scope goes with it
    await writeSkillTarget(home, 'scoped-skill', 'edit-target-miss');
    const { file } = await promoteSkill(home, 'scoped-skill', { canary: false });
    assert.deepEqual(parseSkillScope(await readFile(file, 'utf8')), { workspace: 'x' });
    assert.deepEqual((await listSkills(home)).map((s) => [s.name, s.scope]), [['scoped-skill', { workspace: 'x' }]]);
  } finally {
    await rm(home, { recursive: true, force: true });
  }
});
