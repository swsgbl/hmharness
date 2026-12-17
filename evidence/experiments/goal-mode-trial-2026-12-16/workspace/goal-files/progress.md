# Progress

## Done
- Feature: priority and tags for the todo CLI (todo.mjs, single file, original style kept).
  - `add <text> [--priority=high|medium|low] [--tag=<name>]`: flags parsed after the text; `--tag` repeatable; stored as `priority` / `tags` on the item; unknown priority refused with a message (exit 2), nothing added; plain `add <text>` unchanged.
  - `list`: ordered by priority (high, medium, low, then no-priority), each group in add order (stable sort); `list --tag=<name>` filters by tag, an item with two tags matches both, unknown tag prints nothing.
  - `list` with no flags prints all items as before.

## How it was verified
- `npm test`: 4 tests, 4 pass, 0 fail (the four original tests untouched).
- `node verify.mjs`: prints VERIFY OK (exit 0) — runs the CLI end to end in a temp TODO_FILE, checks ordering, tag filtering, and priority refusal.
- Manual CLI runs confirmed the same behaviour.

## Commits
- a7db17f feat: add priority and tags to todo CLI

## Next
- Nothing left: all features pass, `node verify.mjs` prints VERIFY OK.

## Notes for future sessions
- Two `edit_file` calls this session silently did not stick (reverted on disk); always re-read or findstr the file after an edit before trusting it.