/**
 * Is a scratch root clear of what is installed above it (agentic-isolation.ts).
 * One task of the first set passed its controls under the repository and read
 * 127/131 outside it (stale-dedup, 2026-12-14), so the place a workspace is put
 * is part of what a reading rests on. The walk is tested on file systems that
 * are only what a test says: the machine the tests run on is not asked what it
 * keeps above its temporary directory (one of them keeps a node_modules there).
 */
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import test from 'node:test';
import { gitRootAbove, isolationOf, nodeModulesAbove, type Probe } from '../agentic-isolation.ts';

/** A file system that holds exactly the paths given. Paths are built with the same joins as the walk's. */
const made = (...paths: string[]): Probe => {
  const held = new Set(paths);
  return (p) => held.has(p);
};
const R = resolve('isolation-fixture');
const P = (...parts: string[]): string => join(R, ...parts);

test('the nearest directory at or above that holds a node_modules, or a git root; null when there is none', () => {
  const nothing = made();
  assert.equal(nodeModulesAbove(P('not', 'there', 'yet'), nothing), null, 'the place need not exist');
  assert.equal(gitRootAbove(P('not', 'there', 'yet'), nothing), null);
  const fs = made(P('checkout', 'node_modules'), P('checkout', 'a', 'out', 'node_modules'), P('wt', '.git'));
  assert.equal(nodeModulesAbove(P('checkout', 'a', 'out', 'x', 'y'), fs), P('checkout', 'a', 'out'), 'the nearest one, three directories below the other');
  assert.equal(nodeModulesAbove(P('checkout', 'a'), fs), P('checkout'));
  assert.equal(nodeModulesAbove(P('checkout', 'a', 'out'), fs), P('checkout', 'a', 'out'), 'the place itself counts');
  assert.equal(nodeModulesAbove(P('elsewhere'), fs), null, 'one deeper than the place asked about is not above it');
  assert.equal(gitRootAbove(P('wt', 'deep', 'out'), fs), P('wt'), 'a .git file or directory marks the root, as a work tree has');
  assert.equal(gitRootAbove(P('checkout', 'out'), fs), null);
});

test('clear: nothing installed above the place', () => {
  assert.deepEqual(isolationOf(P('clear', 'out'), made(), made()), { clear: true });
});

test('refused: inside a git checkout that holds a node_modules - at its root or deeper', () => {
  const place = P('checkout', 'out');
  const r = isolationOf(place, made(P('checkout', 'node_modules')), made(P('checkout', '.git')));
  assert.ok('refused' in r, JSON.stringify(r));
  assert.ok(r.refused.startsWith(`${place} is inside the checkout ${P('checkout')}, and a node_modules sits above it (${P('checkout')}): `), r.refused);
  assert.ok(r.refused.endsWith('Give the out directory a place outside every checkout.'), r.refused);
  // a monorepo: the packages are installed below the root, the checkout is still the root
  const deep = P('repo', 'packages', 'app', 'out');
  const r2 = isolationOf(deep, made(P('repo', 'packages', 'node_modules')), made(P('repo', '.git')));
  assert.ok('refused' in r2 && r2.refused.startsWith(`${deep} is inside the checkout ${P('repo')}, and a node_modules sits above it (${P('repo', 'packages')})`), JSON.stringify(r2));
});

test('said, not refused: a node_modules above the place with no git checkout around it', () => {
  const place = P('plain', 'out');
  const r = isolationOf(place, made(P('plain', 'node_modules')), made());
  assert.ok('caveat' in r, JSON.stringify(r));
  assert.equal(r.above, P('plain'));
  assert.ok(r.caveat.startsWith(`${place} is under ${P('plain')}, which holds a node_modules: `), r.caveat);
  assert.ok(r.caveat.endsWith('An out directory with no node_modules above it reads it where it counts.'), r.caveat);
  // a repository checked out under a directory that holds a node_modules: what could be borrowed is not that repository's own
  const under = isolationOf(P('proj', 'out'), made(P('node_modules')), made(P('proj', '.git')));
  assert.ok('caveat' in under && under.above === R, JSON.stringify(under));
});

test('the real file system, on directories made for the test', () => {
  const root = mkdtempSync(join(tmpdir(), 'hmh-isolation-'));
  try {
    const checkout = join(root, 'checkout');
    mkdirSync(join(checkout, 'node_modules'), { recursive: true });
    writeFileSync(join(checkout, '.git'), 'gitdir: nowhere\n');
    mkdirSync(join(checkout, 'out'));
    const refused = isolationOf(join(checkout, 'out'));
    assert.ok('refused' in refused && refused.refused.startsWith(`${join(checkout, 'out')} is inside the checkout ${checkout}`), JSON.stringify(refused));
    mkdirSync(join(root, 'plain', 'node_modules'), { recursive: true });
    const said = isolationOf(join(root, 'plain', 'out'));
    assert.ok('caveat' in said && said.above === join(root, 'plain'), JSON.stringify(said));
    // a file called node_modules is no holder: nothing resolves through it
    mkdirSync(join(root, 'file'), { recursive: true });
    writeFileSync(join(root, 'file', 'node_modules'), '');
    assert.deepEqual(nodeModulesAbove(join(root, 'file', 'out')), nodeModulesAbove(root), 'a file called node_modules is no holder: what is really above decides');
  } finally { rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 }); }
});
