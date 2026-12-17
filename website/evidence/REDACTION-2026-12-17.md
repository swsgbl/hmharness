# REDACTION — the account's own folder out of the evidence, and the stray files out of the tree (2026-12-17)

## Why

The note of 2026-12-05 ended with a line saying what it had not done: the local Windows username still
occurred in 33 other tracked files (204 places - the raw evolution logs, the five generated evidence
pages, and one-off scripts with hard-coded paths). "That is a separate cleanup." This is that cleanup.

A check of the working tree on 2026-12-17 found more beside. At the root of the repository, swept in by
`git add -A` between 2026-09-25 and 2026-11-01, stood two full-screen desktop captures (2026-11-01,
18:16 and 18:21: a browser on a page of the extension store, the panel of the tool that drove it, a
session identifier), the automation scripts that took them, temporary homes, a downloaded package of
2.5 MB, and four files a mis-typed redirect had named. None of them held a credential: each one was
scanned against the credentials configured on the maintainer's machine, and against every key shape.
They were public for six weeks.

The evidence tree is append-only by rule. Taking a person's own folder name out of the paths of raw
records is the one exception the note of 2026-12-05 already made; this note is the record of the rest
of it.

## What changed in the evidence

Only profile paths inside records, in seventeen files. Every folder name standing after `Users\` or
`Users/` that is not a made-up sample became `<user>`: 172 places on 108 lines in sixteen files, and -
a second look, below - a name that had lost its separators, 18 places on 18 lines in one more. Three
names in the sixteen: the local Windows account (143 places) and two other folders the raw logs
carried (29 places - one of two characters, one of six). Bytes moved only where a name was not six
characters long: 8 more per file, in ten files. Line counts, JSON validity and every other byte are
unchanged; no event time moved, so no freshness classification changed.

| file | lines with a profile folder (places) | bytes before → after | sha256 before | sha256 after |
|---|---|---|---|---|
| `website/evidence/index.html` | 8 (13) | 429256 → 429264 | `ff3dcce3e6a27bf1b1a88e346fe393148b3d6f9a4d5cec72359b71f039738a1c` | `4f3c1f72e9f8e6befe62b4bea085e1c34652a7b9ddb26bb71ed11e1a3e2d0c42` |
| `website/evidence/raw/log.jsonl` | 8 (13) | 418351 → 418359 | `2c5d355d89c48546616de7947e4524c423c34e8a2fc31f821078e86506a74bdc` | `090983f5e4ba5cf25e98d04928949eee8222de9fb2c608ad26308fdae43edbed` |
| `website/evidence/raw/insights.jsonl` | 1 (1) | 267497 → 267497 | `296718186817d97730bbaa274b5b499737dfde7fbfa11751cc00b34727d29228` | `c57767c5e5e67caf2c4c4a8a3f958be16df4df68a0bd6288ecfb4e5f1b94fc54` |
| `website/evidence-ds-2026-09/index.html` | 8 (13) | 429767 → 429775 | `6b2254373f20aef6cdf50582fa3ff691292f5f91b478cc987da6d4e7365c1af3` | `a9d301c5ab459b201602c509ada2f29d81ddc42846d388ce53a40cc8dcdd9535` |
| `website/evidence-ds-2026-09/raw/log.jsonl` | 11 (17) | 501485 → 501493 | `6e6609013c651904d4c9aeb532582bc46383dc60ada7bf5b8a18d3d2f14b01fe` | `a4e34d7e09486b10c7b2c8e8a31c7a5dfc61b7365b3763ccf6a2cab82178226a` |
| `website/evidence-ds-2026-09/raw/insights.jsonl` | 2 (2) | 348732 → 348732 | `b5f2d441c3eb901e0116ae1df8fe2e1f83190ca1144c91fdd358ff32c916bbfb` | `134991209393a2a7561e17ea7a1054a249d1582d936c83a68dff14f3a2d34375` |
| `website/evidence-ds-2026-10/index.html` | 8 (13) | 429021 → 429029 | `38f9d0443b365729a8dd02c42f5838907669323754fd67a35b86ed13d79d968c` | `1380f88cb768963af9ed0826f4e5ac8e9f55a916f6f4f22229471f4ccd2c4b09` |
| `website/evidence-ds-2026-10/raw/log.jsonl` | 11 (17) | 503864 → 503872 | `421de7362e6dccc3428a641b5d948ea2f0d4cf5b0ec54ad583651e1ada19e326` | `004e35a0a67efb6726366d034506433e78a3e5d4ce78132286e19b6e37a21c56` |
| `website/evidence-ds-2026-10/raw/insights.jsonl` | 2 (2) | 384291 → 384291 | `b6e26cefbb118c6611151aadf79ef0e08aac15d2527a6f99d6341ab469724377` | `8d3b35ff930b26b5f337c42df5e3d3e570572607c1d5bf9ee178f40b23474c31` |
| `website/evidence-ds-2026-11/index.html` | 8 (13) | 429420 → 429428 | `be3c52336ce2de0281573c91d0207405ab190370a61ab93f4cc239fe9f01363c` | `6c0f7d9cf4175ed39fd41db930e38e4596fd3e9d0bac0d0398ca64f814f69a10` |
| `website/evidence-ds-2026-11/raw/log.jsonl` | 12 (21) | 523931 → 523939 | `7084ecbc43c9d92529a4b6b3f738c1703a2c7fb827a537db0edafbb8de30bc6e` | `706e239a2cd6fd0977397801a5a22ee4fcd8f3ed164ceabaea1059badeba56bd` |
| `website/evidence-ds-2026-11/raw/insights.jsonl` | 2 (2) | 389771 → 389771 | `4ece7ab957ad8a2df92dc6d7f514f3778579aa5339a9287f75f7286f5702cb71` | `df9b7506868db143cd20e8c803ab3e1a5d42e499c2dce0e2589090c3eecb1955` |
| `website/evidence-new/index.html` | 9 (14) | 427736 → 427744 | `1e318dfe7ce40a6d171a229dd5bde5436adb89e3a36e5df1d6f5381e116b3f0e` | `9a8769aaac16270aab80ff593297c7af1abf0121285601a4e437dfe6f37d3a4a` |
| `website/evidence-new/raw/log.jsonl` | 15 (28) | 788632 → 788640 | `489d495fdc4a60904bfdfa0c47bee907550ae3bed7cb90a90c1768bbcee6cece` | `bfc96c3e01d02a3d2d325973df057c3e1e2062586642af21b6d94bf268856e71` |
| `website/evidence-new/raw/insights.jsonl` | 2 (2) | 2096834 → 2096834 | `bcfb660206379d01a2895a2d8b506bae147855444ec808079dcfbfdab6d01e8d` | `1650eb85b64242504dcd167f0e4c4a711a5c038f6d7bf8e1683a2a66e3fd7abd` |
| `docs/SELFFEED-month2-midpoint.md` | 1 (1) | 4184 → 4184 | `ac892c67f4f97da98b36f95aa57ce9b78145b9c13047c1429dc4bc8b6891378f` | `c850cf262317c5d8d43abb85d537e973395a5fc7d18f6e6edbcc07d8cd6c2136` |

### A second look: a name that had lost its separators

After the first pass had been pushed as a branch, the tree was searched once more, and one file still
answered: the corpus a reproduction pack had frozen on 2026-10-28
(`website/repro-packs/skill-gen-p1-2-2026-10-28/hmh-home/cognitive/trajectories/corpus.jsonl`, 467
trajectories). The pack reduces every goal description to its words, lower-cased and split at every
character that is not a letter or a digit - so a path in a goal came out `users <name> hmharness`,
`users <name> desktop`, and the name stood bare in 18 descriptions. No rule about paths sees that,
and the pass above had not.

| file | lines with the name (places) | bytes before → after | sha256 before | sha256 after |
|---|---|---|---|---|
| `…/hmh-home/cognitive/trajectories/corpus.jsonl` | 18 (18) | 1150077 → 1150077 | `0cb4776bdfb38ea07138b240daf0c4fcbd9c862432ef3f4dedefcae0c870eb60` | `6b60c1591b78dacb68f7821fd2cc28b0422144850f78551ea938369a29579e61` |

The hashes in this row are on the pack's own basis (CRLF normalized), the ones its `manifest.json`
keeps. Each name became `<user>` - six characters for six - so no byte moved. The pack's own
`reproduce.cjs`, run on the corpus as it stands, says `RESULT: IDENTICAL`: the run, the analysis and
the machine verdict come out as the frozen copies under `published/` have them (WEAK-POSITIVE). The
`fileIndex` in the pack's `manifest.json` carries the corpus's new hash, and the README of the pack
the new hash of itself (a dated section was added to it).

The maker of the packs, `scripts/make-repro-pack.mts`, took secret-shaped words out of a goal and
nothing else. It now writes the account's name as `<user>` too (`scripts/repro-pack-goal.cjs`); the
name is read from the machine at run time and is written nowhere.

The `provenance-manifest.json` of the three monthly datasets was regenerated for the new bytes with
`node scripts/audit-evidence-provenance.cjs website --write`; their `datasetFingerprint` moved:

| dataset | before | after |
|---|---|---|
| `evidence-ds-2026-09` | `71ab22e5205f5587` | `f24106b477195e62` |
| `evidence-ds-2026-10` | `1f943f5c69ba3923` | `7849769cfcc88b0f` |
| `evidence-ds-2026-11` | `6a27c0adb41719dc` | `fdbddf4a418d9b6d` |

A number quoted anywhere before this date against one of the "before" hashes or fingerprints was true
of the pre-redaction bytes and stays true of them, in git history.

## What changed outside the evidence

- `docs/SELFFEED-month2-midpoint.md`: the one path in it became `<user>`.
- Twenty one-off scripts under `scripts/` left the tree. Each had the account's folder hard-coded in a
  path, each was the tool of one afternoon on one machine, and none is named by any other file:
  `add-icons.cjs`, `batch-trajectories.cjs`, `ci-repro.mjs`, `clean-stray-reupload.ps1`,
  `cleanup-stale.cjs`, `inspect-repro.mjs`, `install-global-direct.cjs`, `make-junction.cjs`,
  `memory-round58.cjs`, `npmrc-hunt.cjs`, `patch-all-launchers.cjs`, `pi-log.cjs`, `pi-log2.cjs`,
  `read-bg.cjs`, `rollback-junction.cjs`, `round63.cjs`, `round64.cjs`, `sync-stable-extension.cjs`,
  `tabbit-adapter.cjs`, `trace-res.mjs`. `scripts/reward-correlation.cjs`, which an ADR names, stays
  and reads the home from the environment now.
- `scripts/make-repro-pack.mts` writes the account's name as `<user>` when it reduces a goal to its
  words (`scripts/repro-pack-goal.cjs`, new). The gate's tests grew from 11 to 12, the repro-pack
  tests from 13 to 14.
- At the root, 23 files in 19 entries (3,374,920 bytes with the scripts above): `.hm-tmp/` (three
  scripts, 2026-10-27), `.pty/` (a package and its lock file, 2026-10-04), `.tmp-bridge-home/config.json`
  (a home with placeholder keys, 2026-09-25), `.tmp/` (a desktop capture and the script that took it),
  `cu_firefox.png` (a desktop capture, 393,828 bytes), `click_continue.ps1`, `screenshot.ps1`,
  `uia_doc.ps1`, `uia_doc2.ps1`, `uia_dump.ps1`, `uia_tree.ps1`, `console.log('ERR'` and
  `m.runWatchdogLoop(7789` (two outputs a shell wrote into a file name, 2026-10-29), four files named
  `G：hmharnessuia_*.txt` (a full-width colon: a redirect typed with the wrong keyboard), and
  `zed-industries-agent-client-protocol-0.4.4.tgz` (a downloaded package of 2026-10-04; its unpacked
  contents are `acp-pkg/`, which stays). The two captures, their scripts and the four mis-named files
  came in with one commit on 2026-11-01 (`7d024a5`), with ten of the twenty scripts; the rest came
  in one by one between 2026-09-25 and 2026-10-29. `.research-repo.md` (2026-09-25), a copy of another
  repository's README, went too.

## The guard

`scripts/secret-gate.cjs`, which runs in CI, in the publish preflight, in the unit suite and from the
pre-push hook, fails on three more things from this change:

- a profile folder in a path that is not one of the made-up samples named in it (`SAMPLE_PROFILES`) -
  in any text file, data included;
- the same name after its path lost the separators - `users <name> hmharness` - judged by the folder
  that follows it (`FLAT_PROFILE`). Prose is not: "users can request" has no folder after the word,
  and `home <name> …` is not judged at all, since "the home of hmharness" is how prose speaks;
- an entry at the root of the repository that is not in `ROOT_ENTRIES`, read from the index: a file is
  judged once it is staged, before a push.

Two small things beside: a made-up name that prose closes in brackets is the name, not the bracket
(`(C:\Users\alice)` was reported as a name of seven characters), and `public` - the folder every
Windows has - is one of the samples now.

Run against the tree as it was, the gate reports 19 stray entries at the root, 67 profile paths in 32
files (at most three per name and file), and the frozen corpus by its flattened names. Run against the
tree after, it passes.

## What this does not fix

- **History.** Every commit before this change still carries the bytes, the two captures among them.
  They stay reachable by commit hash, in existing clones and in forks, until the history is rewritten
  and the hosting side purges its caches. That is a decision for the repository owner.
- **The published pages.** The five generated evidence pages are published from a branch built out of
  this tree; until that build has run again, the published copies still carry the names.
- **Scripts with no path in them.** Other one-off scripts may stand under `scripts/` with nothing in
  them the gate looks for. That folder was not swept here.
- **A name with nothing around it.** A name that is neither in a path nor followed by one of the
  folders the gate knows is prose to the gate. On the machine the name belongs to, the pre-push hook
  looks for it in the files a push changes; nothing looks for it in files that are already in the tree.

## Verification

- The gate passes on the tree after the change (4,034 text files scanned on the maintainer's machine,
  with the credentials configured there known to it), and fails on the tree before it as described.
- The frozen corpus: 467 lines before and after, every line a JSON object; the pack's `reproduce.cjs`
  says `PACK-INTEGRITY-OK` (47 files) and `RESULT: IDENTICAL` on it as it stands.
- The account's name occurs nowhere in the index after the change (a `git grep` over the index, its
  options before the pattern), and no profile path that is not a made-up sample does either.
- `node scripts/audit-evidence-provenance.cjs website --strict`: the three datasets intact - hashes,
  times and labels consistent.
- For each of the ten record files: the line count before and after is the same, and every line still
  parses as JSON.
- Seven mutants of the new rules, each run against its test file: the flattened shape not judged, a
  sample judged in it, the folder every Windows has taken for a name, a closing bracket kept in a
  name, the name kept as it was, a word kept as often as it occurs, a secret-shaped word kept - seven
  of seven fail.

## The published site: the third look (2026-12-17, evening)

"What this does not fix" above said the published pages carry the names until the site is built again from this tree. The site was not built again by the next sync, and would not have been: the tool that copies this tree to the site branch (`ghpages-sync-site.cjs`, on the machine the site is published from) copied a written list of eighteen paths. The dataset pages and their logs, the evidence index and its log, and the repro pack were not on the list. The tree was cleaned; the site kept the bytes it had.

**What stopped it.** The same sync tool runs this repository's gate on the site tree before it pushes. With the three rules added on 2026-12-17 (the flattened shape, a folder that is no sample, a path that lost its separators) the gate refused the tree for the first time: 27 findings in 9 files, three per file at the most. The first sync after the release (19:07, after the download facts were merged) was stopped before it pushed; what follows is what was found and done about it.

**What the site held**, at its tip `6f5e6bd` (2026-12-16), paths in which the folder is the account's own:

| Path on the site | First on the site | Paths of the folder |
| --- | --- | --- |
| `evidence/index.html` | 2026-09-09 | 10 |
| `evidence/raw/log.jsonl` | 2026-09-09 | 10 |
| `evidence/ds-2026-09/index.html` | 2026-09-14 | 10 |
| `evidence/ds-2026-09/raw/log.jsonl` | 2026-09-14 | 14 |
| `evidence/ds-2026-10/index.html` | 2026-09-15 | 10 |
| `evidence/ds-2026-10/raw/log.jsonl` | 2026-09-15 | 14 |
| `evidence/ds-2026-11/index.html` | 2026-09-16 | 10 |
| `evidence/ds-2026-11/raw/log.jsonl` | 2026-09-16 | 18 |
| `repro-packs/skill-gen-p1-2-2026-10-28/hmh-home/cognitive/trajectories/corpus.jsonl` | 2026-10-29 | 17 |

113 paths, in files that had been served for three months (the two evidence files) and seven weeks (the corpus). The mirror in China (`ndtool.cn`) is a copy of the site branch, replaced from it since 2026-12-13; it held the same nine.

**What was done.** The sync tool now copies every file the merged `main` tracks under `website/` - the dataset folders at their address on the site (`evidence/ds-YYYY-MM/`) - leaves out tracked files inside a folder `.gitignore` names as a whole (`website/evidence-new/`, the staging folder of the October redaction), keeps the eleven files that exist on the site only (the two cheat sheets, two videos, seven screenshots of a community post) on a written list, and removes anything else the site holds and the tree does not. The site branch commit `c06acba` (2026-12-17 19:22): 22 files updated, 97 added, 0 removed. The GitHub Pages build of that commit is `built`; the mirror was replaced from the same commit.

**Verification.**

- The gate on the new site tree: ok (2,952 text files).
- A scan of the site tree for profile paths: none of the account's folder. The 40 that remain in 16 files are made-up samples, the same bytes the tree holds.
- The nine files, read from both live sites after the build: 200 each, 0 paths of the folder.
- Twelve files (the homepage, the FAQ, `llms.txt`, `llms-full.txt`, the evidence index and its log, a dataset page and two dataset logs, this note as it stood, the corpus, a cleanroom file) are byte for byte the committed bytes on both sites; the corpus is `6b60c159…` again, the hash in the pack's manifest.
- The two sites in a real browser (the tool that opens every page, copies, switches theme and language, asks for the unknown address): 26 of 26.
- A second run of the sync stages nothing: the site is the tree.

**What this does not fix.**

- **The site branch's history.** Every commit of that branch before `c06acba` carries the nine files as they were, reachable by commit hash, like the history of this branch. That is the same decision for the repository owner.
- **Copies outside.** A cache of GitHub Pages, a search engine's or an archive's copy, holds what it held; nothing here reaches them.
- **The staging folder.** `website/evidence-new/` holds three tracked files that `.gitignore` names. They are left out of the site and still in the tree.
