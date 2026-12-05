# REDACTION — credentials removed from raw insight records (2026-12-05)

## Why

`insights/insights.jsonl` keeps the text of every finished task. Keys that were
pasted into task prompts when providers were added went into that file, and the
evidence exporters copied the file into the repository verbatim. Eight distinct
credentials reached the public repository this way; the first on 2026-09-07.

An outside report on 2026-12-05 pointed at one of them (a DeepSeek key, line 318
of `evidence/raw/insights.jsonl` on the `gh-pages` branch). A scan of every blob
on every ref, plus a comparison against the credentials configured on the
maintainer's machine, found the other seven. Three of them have shapes no
pattern-based scan knew, which is why earlier checks missed them.

The evidence tree is append-only by rule. Removing a live credential is the one
exception, and this note is the record of it. The provenance page says the same.

## What changed

Only `raw/insights.jsonl`, in five places. Two kinds of replacement, nothing else:

- every removed credential became the literal text `[REDACTED:key]`;
- the local Windows username inside task paths became `<user>`, which every
  other published export already does (`packages/evolution/src/sanitize.ts`).

Line counts, JSON validity and every other byte are unchanged; no event time
moved, so no freshness classification changed.

| file | lines with a credential | lines with the username | bytes before → after | sha256 before | sha256 after |
|---|---|---|---|---|---|
| `website/evidence/raw/insights.jsonl` | 14 | 9 | 268057 → 267497 | `214fd8403d8a283ac15b7d20bedf957020773e5aab5104514d3518171141247e` | `296718186817d97730bbaa274b5b499737dfde7fbfa11751cc00b34727d29228` |
| `website/evidence-ds-2026-09/raw/insights.jsonl` | 10 | 12 | 349160 → 348732 | `077dda2c689b1c6f265aca255d3a817b5d6c9043641ce083f4280e2152d38bd6` | `b5f2d441c3eb901e0116ae1df8fe2e1f83190ca1144c91fdd358ff32c916bbfb` |
| `website/evidence-ds-2026-10/raw/insights.jsonl` | 10 | 14 | 384719 → 384291 | `b17425d1489b1d3b9454357ecd420e821ea1bc4558dfc180091800b61d53a06` | `b6e26cefbb118c6611151aadf79ef0e08aac15d2527a6f99d6341ab469724377` |
| `website/evidence-ds-2026-11/raw/insights.jsonl` | 10 | 15 | 390199 → 389771 | `96639049ea81386cb69805832ce87ec70a00b37df867eed5e2a601d65a474daf` | `4ece7ab957ad8a2df92dc6d7f514f3778579aa5339a9287f75f7286f5702cb71` |
| `website/evidence-new/raw/insights.jsonl` | 10 | 712 | 2097262 → 2096834 | `bdcbaf4da53d9cdbafe511d4926611d3632ea07fdf27933bc6e5b8ac0d310351` | `bcfb660206379d01a2895a2d8b506bae147855444ec808079dcfbfdab6d01e8d` |

54 credential replacements (the `sk-` key on lines 79, 81 and 84 of the live
file was pasted three times) and 767 username replacements. The
`provenance-manifest.json` of the three monthly datasets was regenerated for
the new bytes with `node scripts/audit-evidence-provenance.cjs website --write`;
their `datasetFingerprint` moved accordingly:

| dataset | before | after |
|---|---|---|
| `evidence-ds-2026-09` | `d05dc189c09d9fbe` | `71ab22e5205f5587` |
| `evidence-ds-2026-10` | `c75e660375dfc7d1` | `1f943f5c69ba3923` |
| `evidence-ds-2026-11` | `6a169efdf5dfb8e3` | `6a27c0adb41719dc` |

A number quoted anywhere before this date against one of the "before" hashes or
fingerprints was true of the pre-redaction bytes and stays true of them, in git
history.

## What was removed

Identified by service and by the first 12 hex digits of the key's sha256. The
keys themselves are not in this repository's tree any more and are not repeated
here.

| service | fingerprint | length | where | first public |
|---|---|---|---|---|
| tokenrouter relay key (`sk-` form) | `d94ff1e9c4c1` | 51 | `evidence/raw` ×3; also assembled from parts in a test file | 2026-09-07 (`da6df60`) |
| AnySearch key | `43a1c61cb7cc` | 38 | all five files | 2026-09-07 (`da6df60`) |
| freeLLMApi key | `6bb29ad79dbc` | 59 | all five files, 7 lines each | 2026-09-07 (`da6df60`) |
| Zhipu BigModel key | `bd42f6b53bf9` | 49 | all five files | 2026-09-09 (`bdc83d0`) |
| OmniFusion key | `e1f9fe2c49a6` | 68 | all five files | 2026-09-09 (`bdc83d0`) |
| DeepSeek key | `cf1254ffccde` | 35 | `evidence/raw`, line 318 | 2026-09-11 (`37d5bc5`) |
| VolcEngine Ark key | `b8ab7f828e8e` | 46 | a test file only, assembled from parts | 2026-09-13 (`5dfa31e`) |
| npm publishing token | `cd809a8dcbb8` | 40 | a test file only, assembled from parts | 2026-09-13 (`5dfa31e`) |

`packages/evolution/src/__tests__/insights-redact.test.ts` held its samples as
literals joined at runtime so that no complete key appeared in the source. Four
of those samples were real credentials. They are replaced by synthetic ones in
the same change; the test still builds its samples at runtime.

## What this does not fix

- **History.** Every commit before this change still carries the bytes. They
  stay reachable by commit hash, in existing clones and in a third-party fork
  made on 2026-09-21, until the history is rewritten and the hosting side
  purges its caches. This is a decision for the repository owner.
- **The keys themselves.** Removing text from a repository does not invalidate
  a key. Each one has to be revoked at its provider.
- **The username elsewhere.** It still occurs in 33 other tracked files (204
  places: the raw evolution logs, the five generated evidence pages, a
  repro-pack corpus, and one-off scripts with hard-coded paths). That is a
  separate cleanup; it is named here so that it is not mistaken for done.

## Verification

`node scripts/secret-gate.cjs` fails on any key shape, on any credential
configured on the machine it runs on, and on a literal assembled from parts
that spells such a credential. It runs in CI, in the publish preflight and in
the unit suite. `node scripts/audit-evidence-provenance.cjs website --strict`
verifies that each manifest describes the committed bytes.
