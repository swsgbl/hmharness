'use strict';
/** The goal description of a trajectory as a repro pack freezes it (audit 03, P2-1).
 *  The frozen analyzer reads a goal as words: lower-cased, 3 characters or more, each
 *  once, in first-seen order. Two kinds of word are taken out on the way:
 *   - a secret-shaped word (12 characters or more, 4 digits or more, a letter: a commit
 *     hash, a registration number, a key-shaped string) is dropped;
 *   - the name of the account the pack is made on is written <user>. A path in a goal
 *     loses its separators here - "C:\Users\<name>\.hmharness" comes out "users <name>
 *     hmharness" - so the name stands bare, where no rule about paths sees it
 *     (2026-12-17: 18 descriptions of the first pack's corpus). The name is passed in
 *     by the caller, and is never printed.
 */

const PLACEHOLDER = '<user>';

const tokenize = (text) => text.toLowerCase().split(/[^\p{L}\p{N}]+/u).filter((w) => w.length >= 3);
const isSecretShaped = (w) => w.length >= 12 && (w.match(/\d/g) ?? []).length >= 4 && /\p{L}/u.test(w);

/** { words, dropped, renamed } - the words to keep, the ones dropped, how many were written <user>.
 *  A name shorter than three characters is never a word, so it is never found: nothing to guard. */
function projectGoal(text, account = '') {
  const named = account.toLowerCase();
  const dropped = [];
  const words = [];
  let renamed = 0;
  for (const w of new Set(tokenize(text))) {
    if (isSecretShaped(w)) dropped.push(w);
    else if (w === named) { words.push(PLACEHOLDER); renamed++; }
    else words.push(w);
  }
  return { words, dropped, renamed };
}

module.exports = { PLACEHOLDER, tokenize, isSecretShaped, projectGoal };
