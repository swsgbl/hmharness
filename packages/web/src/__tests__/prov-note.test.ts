/**
 * The line under the provider list that says a save made the provider the
 * current model (2026-12-13). The kernel gives the chat route to the first
 * provider that can serve; the server's answer says whether this save moved
 * it; the page is the only place that can tell the user. The REAL function is
 * cut out of the page template and run against a fake document, the way
 * setlabels-resilience.test.ts does it.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { BODY } from '../page/body.ts';
import { CORE } from '../page/core.ts';
import { HEAD } from '../page/head.ts';
import { SETTINGS } from '../page/settings.ts';

const lf = (s: string): string => s.replace(/\r\n/g, '\n');
const src = lf(SETTINGS);
const from = src.indexOf('  var provMsgTimer = 0;');
const to = src.indexOf('\n  function renderSettings()', from);
assert.ok(from >= 0 && to > from, 'the note function is found in the settings page');
const noteSrc = src.slice(from, to);

/** noteRoute as the page has it, with the timers under the test's hand. */
function noteRouteFor(hasLine: boolean) {
  const line = { textContent: '' };
  const pending: Array<() => void> = [];
  let cleared = 0;
  const document = { getElementById: (id: string) => (hasLine && id === 'prov-msg' ? line : null) };
  const setTimeout = (fn: () => void): number => { pending.push(fn); return pending.length; };
  const clearTimeout = (): void => { cleared++; pending.pop(); };
  const make = new Function('document', 'setTimeout', 'clearTimeout', 'var L = { provNowCurrent: "NOW THE CURRENT MODEL" };\n' + noteSrc + '\nreturn noteRoute;');
  const noteRoute = make(document, setTimeout, clearTimeout) as (d: unknown) => void;
  return { line, noteRoute, pending, cleared: () => cleared, flush: () => pending.splice(0).forEach((f) => f()) };
}

test('a save that moved the route puts the words on the line, and the line goes by itself', () => {
  const n = noteRouteFor(true);
  n.noteRoute({ ok: true, routed: true });
  assert.equal(n.line.textContent, 'NOW THE CURRENT MODEL');
  assert.equal(n.pending.length, 1, 'one timer to clear it');
  n.flush();
  assert.equal(n.line.textContent, '', 'gone after a few seconds');
});

test('a save that did not move the route leaves no line and sets no timer', () => {
  for (const answer of [{ ok: true, routed: false }, { ok: true }, undefined, { error: 'bad' }]) {
    const n = noteRouteFor(true);
    n.line.textContent = 'left over from an earlier save';
    n.noteRoute(answer);
    assert.equal(n.line.textContent, '', `answer ${JSON.stringify(answer)}: an old line does not stay`);
    assert.equal(n.pending.length, 0, `answer ${JSON.stringify(answer)}: nothing to clear later`);
  }
});

test('a second note before the first one cleared keeps its own timer', () => {
  const n = noteRouteFor(true);
  n.noteRoute({ routed: true });
  n.noteRoute({ routed: true });
  assert.equal(n.cleared(), 1, 'the first timer is cancelled');
  assert.equal(n.pending.length, 1, 'only the second one is left');
  n.flush();
  assert.equal(n.line.textContent, '');
});

test('a page without the line still saves: the note is skipped, nothing throws', () => {
  const n = noteRouteFor(false);
  assert.doesNotThrow(() => n.noteRoute({ routed: true }));
  assert.equal(n.pending.length, 0, 'no timer for a line that is not there');
});

test('both ways of saving a provider hand the answer to the note', () => {
  const count = (needle: string): number => src.split(needle).length - 1;
  assert.equal(count("noteRoute(res.d2);"), 1, 'the preset button');
  assert.equal(count("noteRoute(res.d);"), 1, 'the provider form');
  // and every fetch to the save route ends in the note: nothing saves without it
  const saves = src.split("fetch('/api/providers',").length - 1;
  assert.equal(saves, 2, 'two save paths in the page');
});

test('the line exists on the page, is styled, and has its words in both languages', () => {
  assert.equal(lf(BODY).split('id="prov-msg" role="status"').length - 1, 1, 'one status line in the markup');
  assert.ok(lf(HEAD).includes('#prov-msg {'), 'styled like the other status line');
  assert.equal(lf(CORE).split('provNowCurrent:').length - 1, 2, 'the words in both languages');
  // that the language pass clears it is checked by running that pass: setlabels-resilience.test.ts
});
