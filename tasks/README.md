# tasks/agentic — the task set of the pre-registered evaluation

Twenty-four tasks for the evaluation protocol in
[`docs/research/prereg-eval-protocol-2026-12-14.md`](../docs/research/prereg-eval-protocol-2026-12-14.md),
section 3: each one is a real defect of this repository, with the workspace as it
was before the fix. An agent is given the workspace, the visible tests and
`task.md`; tests it never sees decide whether it fixed the defect. Fifteen were
frozen on 2026-12-14. Nine were added on 2026-12-15 under the protocol's second
version
([`prereg-eval-protocol-v2-2026-12-15.md`](../docs/research/prereg-eval-protocol-v2-2026-12-15.md)),
after the first stage 0 failed both gates of protocol section 4: 22.3 points of
room above the null arm, where thirty are needed, and fewer than ten tasks
(seven) that the null arm neither always passes nor always fails.

The set fingerprints as `ee84756262be32ff` (every file's path and bytes under
`tasks/agentic`; `plan.json` of a run keeps it, and a changed set is a new
evaluation). As first committed on 2026-12-14 it fingerprints as
`d07d3fd02e247aa6`; it changed once, before any run of the protocol, and only in
`stale-dedup` - "Adding a task" below says why - to `d84943c8f1348249`, the fifteen
the stage 0 of 2026-12-15 ran on. It changed a second time on 2026-12-15, when the
nine tasks were added - no byte of the fifteen changed, and the guard still reads
every one of them against the history - to `e23162e964e4ae89`, the twenty-four the
stage 0 of 2026-12-15/16 ran on. It changed a third time on 2026-12-16, in
`lock-being-rewritten` alone - its held-out tests and its alternate; no byte under
`ws/` or `reference/` changed, and the guard still reads those against the history.
Why is under "Adding a task" (a clock wound by hand). It changed a fourth time on
2026-12-16, again in `lock-being-rewritten` alone - one sentence of its text: the
clause that asked for the gap to be verifiable with `mock.timers` is gone, and the
text says that a synchronous and an asynchronous read both count (why is under
"Adding a task": a text that prescribes how to verify prescribes the
implementation). This file sits one level up on purpose: it is not part of the
fingerprint.

## The tasks

| id | the defect | fixed by |
|---|---|---|
| `archive-readers` | the general reader of the insight archive handed back an older row with a configured key still in it | `0df9575`, PR #53 |
| `config-bom` | a `config.json` with a UTF-8 byte order mark read as empty, and one change then wrote over it | `3ce7ba2`, PR #46 |
| `extension-icons` | the manifest named icons and the built directory never carried them | `9d4060c`, PR #40 |
| `first-provider-route` | on a fresh install the first provider a user saved never became the chat route | `62cb446`, PR #60 |
| `fossil-provider` | the legacy top-level provider kept a key that had been rotated away; callers that read it directly failed with 401 | `5515994`, main line directly |
| `object-arguments-only` | a tool call whose arguments were valid JSON but not an object ran with undefined fields | `cdc2a45`, main line directly |
| `one-evidence-source` | the sandbox's probe and its isolation detection asked the machine the same questions twice and could disagree | `1714cd0`, PR #24 |
| `redact-before-cut` | a task was shortened before it was redacted, so the start of a key that straddled the cut reached the archive | `710f7c7`, PR #56 |
| `refuse-missing-argument` | a tool call that left out a required argument went through the gate, the approval card and into the tool | `53d4619`, PR #57 |
| `regex-delimiter` | the bench's regex assertion dropped JS slash delimiters | `8677927`, PR #41 |
| `report-second-count` | the report's second count skipped every pair whose control side was written first | `a31422d`, PR #69 |
| `session-order` | two session files written back to back tied on the clock and the older one came first; "load more" skipped a row | `ba37b39`, PR #47 |
| `skill-list-location` | the skill list in the system prompt broke on CRLF frontmatter and said nothing about where a `SKILL.md` lives | `819c65f`, PR #43 |
| `stale-dedup` | a repeated tool call came back with the result of an earlier call to the same command after what it read had changed | `5b9cb67`, PR #42 |
| `unfinished-run` | a run that was never finished read back as a run with an empty task, and a brand-new run could not be read at all | `0c0932b`, main line directly |

Three of the fixes were committed to the main line directly; no pull request
brought them in, and their `source` says so rather than naming the next pull
request that happened to be merged.

The nine added on 2026-12-15:

| id | the defect | fixed by |
|---|---|---|
| `baseline-outage-stop` | a bench run is no measurement when the provider fails mid-run: a baseline that lost cases to a thrown runner, or collapsed more than 25 points below the median of its earlier baselines, was still judged against | `6056204`, PR #55 |
| `canary-trial` | a canary had no verdict rule and sat in its slot for good; the old rule looked after every record, with no error rate | `d0d055f`, PR #64 |
| `console-code-page` | a child process's output was always read as UTF-8: on a Chinese Windows console (code page 936) what the native tools printed in GBK came back as replacement characters | `5aba3ed`, PR #55 |
| `finetune-gate-decisions` | the fine-tune step went on as before after the provider had switched its service off: a 150 MB read and three requests every cycle, a failure at the upload, exit code 0, nothing recorded | `63189e3`, PR #49 |
| `lock-being-rewritten` | a home lock read while it was being rewritten came back as "nobody owns this home" | `e6ffc87`, PR #55 |
| `paired-exact-tail` | a candidate was rejected the moment one case that passed under the baseline failed under it - 111 of 111 real candidates since 2026-11-25 | `48a2c99`, PR #62 |
| `rollback-reaches-canary` | a promotion the gate rejected stayed in the canary slot: the rollback looked in `skills/active` only and could restore a rejected snapshot | `6056204`, PR #55 |
| `sanitize-username` | experiment exports carried the local username inside absolute paths and bare mentions, and the pre-push hook stopped the push every time | `daaf102`, PR #27 |
| `tunnel-retry-policy` | a tunnel that could not come up was retried every three seconds without end, and a session that dropped at once counted as a success | `c054f4d`, PR #37 |

They were chosen after the first stage 0 had been read, towards tasks with several
edge cases - the protocol's second version says so in its own words (section 2).

## What a task holds

```
tasks/agentic/<id>/
  task.json         id, source ("... fixed by commit <sha> ..."), visibleTests,
                    truthTests, maxTurns, timeoutMs, and provenance when a file
                    came from somewhere else
  task.md           what the agent is told
  ws/               the starting workspace, the defect included
  truth/            the tests the agent never sees; every test in them is "truth: ..."
  reference/        the fix that was really made, laid over ws/ (a control)
  reference-alt/    another correct implementation (a control)
```

`ws/` and `reference/` are the repository's own bytes: every file under `ws/` is
the file the fix commit's parent holds on the same path, and every file under
`reference/` is the file of the fix commit. A file that came from another path
says so in `provenance` (`regex-delimiter`'s 35 bench cases are the bytes of the
commit that froze them). The truth, the alternate and the task text are the task's
own writing; a review reads those, and the controls below run them.

## Checking a task set — no model is called

```sh
# 1. shape and provenance against this repository's history (about six seconds)
node --import tsx scripts/check-agentic-tasks.mts tasks/agentic

# 2. the three controls of every task, through the real command line, with the
#    copies of the workspaces under --out: give it a directory outside every checkout
npm run hmh -- bench --agentic=tasks/agentic --out=<a directory outside the repository>
```

The first reads three things and names every problem it finds (`SHAPE`,
`PROVENANCE`, `SOURCE`; exit 1), and says so and stops (exit 2) when the clone
does not hold a commit the set names — it needs the whole history, never a
shallow clone. The second runs, for each task: the starting workspace must fail
the truth tests and the truth tests must really run; the reference must pass; the
alternate must pass. `24 of 24 tasks valid` is the line to look for.

Where the copies of the workspaces go matters. Node resolves a bare package name
upward, so under a directory that holds a `node_modules` a test can load what was
installed there, and a task that passes may fail anywhere else (`stale-dedup`
did; "Adding a task" below). So nothing is run inside a git checkout that holds
a `node_modules`: the command refuses, names the directory and says to give
another. Under `--out` - or under the hmh home when it is not given - any other
`node_modules` above the scratch directory is said in a line,
`WHERE THE WORKSPACES SAT`; a stage run keeps it in its report (`under`).

CI runs the guard and its test on every push - the first of the two, not the
controls.

## Adding a task

- A real defect of this repository, with its fix commit: the workspace is the
  bytes of the commit before the fix. Never copy from a working tree — with
  `core.autocrlf` its bytes are not the history's.
- The truth tests fail on the starting workspace and pass for the reference; an
  alternate implementation, written independently, passes too. A task without an
  alternate cannot back a claim (protocol section 3).
- `source` names the fix commit. A pull request number is read against the merges
  of the main line: name the one whose merge brought the fix in, or say the fix
  went to the main line directly.
- `tasks/agentic/**` is `-text` in `.gitattributes`, so the bytes are the same in
  every checkout; the guard reads them against the history.
- A workspace may not carry what the repository's credential gates refuse. One
  test file of `stale-dedup`'s commit is left out of its workspace for that
  reason (it holds a private network address).
- A workspace must pass its controls outside every checkout. `stale-dedup`'s
  commit also held `provider-transport.test.ts`, which starts a child process
  with the bare name `tsx`; that name resolves only when a `node_modules` sits
  above the workspace (the judge itself loads `tsx` by absolute path - the
  child did not). In a checkout the controls passed and said nothing; with the
  scratch directory outside one, four of the file's seven tests failed and the
  set was refused. A dry run before stage 0 found it. The file and its driver
  are left out of the workspace since 2026-12-14 and `visibleTests` is shorter
  to match (21 files, 124 tests; the reference and the alternate pass); no
  other byte of the set changed, and the model selection sample had not run
  this task.
- The same commit's `qrcode.test.ts` is not in the workspace either, and stays
  out for the same reason: measured on this workspace, 3 of 3 pass inside a
  checkout and 0 of 3 outside one.
- Every truth test is titled `truth: …`. The judge tells a held-out test from a
  visible one by that prefix alone, and a truth test without it is not counted at
  all: the controls then say `truth 0/0`, which reads as if no truth test had run.
  `truth:repro` is the case that reproduces the report, `truth:general` any other,
  and `truth:guard` a behaviour that was right before the fix and must stay right.
- The visible tests must be green before the fix and after it, so a test that the
  fix commit changed itself cannot be the visible one. The skills module's
  lifecycle test (`skills.test.ts`) goes on from "after the rollback v1 sits in
  `skills/active`", which is what `6056204` changed; `rollback-reaches-canary`
  takes the module's other test, of the prompt line, for its visible tests.
- A module the fix created has no earlier version in the workspace. Each truth
  test then loads it by itself (`await import`), so that every case runs on the
  starting workspace and fails there; a static import would crash the whole file
  while the module is missing, and no truth test would have run on the start.
- Everything the truth tests lean on is said in the task text. The protocol lets
  a held-out test assert only behaviour the text names, so a mechanism a test
  needs is part of the text: which timer a wait goes through (the tests turn the
  clock with `mock.timers`, which reaches the global `setTimeout` and not the
  promise timer of `node:timers/promises` - measured on node 24: after
  `tick(1000)` the promise timer was still waiting and settled by real time,
  at 1007 ms), whether a variable set to an empty string counts as set, whether
  a file that is not there is an error and not an empty read, whether a
  destination that is not there yet is made. Before they were committed, the
  nine were read again against their truth tests, and four were each missing one
  such sentence: a correct solution could have failed each of them.
  Measured again on 2026-12-16, on node 24.23.0: with the global `setTimeout`
  mocked, the promise timer stood still too and moved only when the clock was
  wound. On that node the tests cannot tell the two apart by behaviour, and a
  solution that waits through `node:timers/promises` passes them.
- A held-out test that turns the clock by hand lets real time pass between
  windings. Whatever the text leaves open, a correct solution may do another
  way. `lock-being-rewritten` says nothing about how the file is read, and every
  one of five null runs read it with `await readFile` - through the thread pool,
  not on the fake clock. The tests wound the clock and yielded one `setImmediate`
  per winding; the read had not come back before the clock stood at its last
  winding, and the waiting never ended (four runs judged `timed-out`, the task
  read as a floor; `website/evidence/experiments/prereg-eval-2026-12-14/stage0-v2.md`).
  Both controls passed, because the reference and the alternate happened to read
  synchronously. The tests now let 30 ms of real time pass after each winding
  (`wind`, in the truth file); the alternate reads asynchronously; and
  `packages/evaluation/src/__tests__/lock-task-truth.test.ts` judges the
  reference with its read made asynchronous, three times, so that the clock
  cannot be wound that way again.
- An alternate is worth what differs from the reference. Wherever the text
  leaves the how open, write it the other way round: two solutions written
  alike check one implementation and call it two.
- A text names a mechanism only as far as a held-out test needs it, and never
  says how the work is to be verified. `lock-being-rewritten`'s text asked that
  each wait go through the global `setTimeout` - the tests wind the clock there,
  so the text has to say it - and then said why: "so the gap can be verified
  with `mock.timers`". That is a way of testing, and it holds only for a
  synchronous read. In the re-run of 2026-12-16 three of five null runs wrote
  tests of their own with a fake clock, read the file asynchronously (both
  readings are correct) and hung those tests on their own implementation; two
  of them lost the task's twenty minutes to it
  (`website/evidence/experiments/prereg-eval-2026-12-14/lock-rerun.md`). The
  sentence now names the timer and says that both readings count. A text that
  prescribes how to verify prescribes the implementation.
- The protocol asks for at least fifteen tasks. Whether a task leaves the null
  arm room to fail is not known until stage 0 measures it; a task every run passes
  or every run fails is left out of the main analysis (protocol section 4).

## Running the protocol on this set

`hmh bench --agentic=tasks/agentic --stage0 --config=<file> --seed=<n>` calls a
real model and spends real tokens; what must be written down first, and when a
result may be looked at, is in the protocol document. The keys live outside the
repository and are wiped from the run's home when the run ends. The workspaces
are copies under the out directory (`--out`): give it a directory with no
`node_modules` above it at all - the command refuses inside a git checkout, and
says in its report when anything else is installed above.

No attempt is taken while the provider's endpoint does not answer. Before every
attempt the orchestrator asks it - a GET of the model list under the base
address, no key sent; any status is an answer - and waits while nothing comes
back, up to thirty minutes (`--provider-wait=<seconds>`; 0: not at all). An
endpoint still down then stops the evaluation with the reason, nothing taken;
the same command goes on from its records. Each wait is a line of `waits.jsonl`
in the out directory, and is counted in the report.

A run of the tests that hangs is cut - at five minutes, and at the task's own
time limit when that comes first - together with everything the tests started;
its output is taken as it stands, and nothing is left running on the machine. A
run cut at the task's limit is a timeout on record, which the protocol counts
as a failure. Until 2026-12-15 a test run still going at the limit held the
whole run past it, and the orchestrator gave up on the run as the instrument's
fault.
