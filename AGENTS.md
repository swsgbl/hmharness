# AGENTS.md

Guidance for AI coding agents (and human contributors) working in this repository.

## What this is

hmharness — an open-source (MIT) self-evolving agent framework for HarmonyOS/OpenHarmony development. npm package: `@hmharness/cli`. The repo is a single npm workspace of 16 first-party packages under `packages/`, each with zero third-party runtime dependencies.

## Essential commands

```bash
npm install                # workspace bootstrap
npm run typecheck          # tsc -p tsconfig.json --noEmit
npm test                   # full unit suite (CI gate; 1899 tests at time of writing, 2026-12-18)
npm run build              # topological per-package build; scripts/fix-dts.mjs runs after each package
npm run hmh -- <cmd>       # run CLI from source, in the isolated .hmh-dev home (set HMH_HOME, or HMH_REAL_HOME=1, to aim elsewhere)
npm run test:one -- <file> # one test file, with the isolation `npm test` uses - never a bare `node --test`
```

Every test has a time limit of five minutes (`--test-timeout` in the scripts above): a test that does not end fails instead of holding the run, and the run ends when the last test is done (`--test-force-exit`), whatever a test left running. A test that needs longer says so with `{ timeout }`.

Publishing is CI-driven (`publish.yml`), not manual, and goes by trusted publishing since 2026-12-17: no token anywhere - each of the 16 packages carries a trusted publisher on npm (`swsgbl` / `hmharness` / `publish.yml`), and one created on npm expires unless its first successful publish comes within 2 days. To check the exchange without a release, dispatch the workflow with `probe=true` (`scripts/npm-oidc-probe.cjs`) - from a tree whose version is already on npm: before the bump is merged, or from a branch at the commit before it (on a bumped main the probe skips every package and proves nothing). After a publish, the website's download facts and the four anchors of `scripts/check-website.mutants.cjs` move with it; nothing is synced to the public site before the packages are on npm. Version consistency across CHANGELOG / facade / briefing note / website files is machine-checked before publish. `CONTRIBUTING.md` has the routine.

## Repo map

- `packages/kernel` — the agent loop core (tools, approvals, budgets)
- `packages/cli` — `hmh` command line, TUI, web frontend wiring
- `packages/cognitive` — Cognitive OS: world model, five-layer memory, calibration, exploration
- `packages/environments` — environment adapters (terminal / harmonyos via hdc / browser via CDP / desktop / ARC-AGI-3)
- `packages/lsp`, `packages/browser`, `packages/extension` — code intelligence, browser automation, browser-extension bridge
- `packages/sandbox`, `packages/evolution`, `packages/evaluation` — sandbox runtime, self-evolution, benchmarking
- `docs/` — ARCHITECTURE.md, DEVLOG.md (case-by-case build log), SELFFEED.md, KAIHONGOS.md (board install), ROADMAP.md
- `website/` — source of the GitHub Pages site (llms.txt / llms-full.txt / faq.html); gh-pages branch is the deploy target (legacy branch build — Contents API pushes trigger builds)

## Conventions that matter

- **Facts must be traceable.** Numbers quoted anywhere (test counts, symbols indexed, experiment results) must match CHANGELOG / DEVLOG / the evidence site. When in doubt, cite the source file.
- **Honesty over polish.** Unknowns are reported as unknowns ("查不到即诚实拒绝" applies to the codebase too — e.g., the API knowledge graph refuses rather than guesses).
- Node >= 22 required; CI runs on Node 22 (`.github/workflows/ci.yml`), the oldest this package takes - a development machine on a newer node passes things CI does not. Windows-first development; CI has one leg, `windows-latest`, and no other system is run there.
- Internal cross-package deps use `*` (workspace resolution), not pinned versions.
- Self-evolution artifacts and monthly datasets live under `website/evidence/` — never rewrite history there; append only. Removing a leaked credential, or a person's own folder name out of the paths of raw records, is the one exception, and it is recorded in a `REDACTION-*.md` note next to the data.
- **Credentials never enter the repository.** `node scripts/secret-gate.cjs` runs in CI, in the publish preflight and in `npm test`: it fails on any key shape, on any credential configured on the machine (as plain bytes or spelled out from parts) and on a literal assembled from parts; and, since 2026-12-17, on a profile folder in a path that is not one of the made-up samples named in it (`SAMPLE_PROFILES` - a test that needs a path under a profile writes a made-up one; a path that lost its separators, `users <name> hmharness`, counts as a path), and on an entry at the root of the repository that is not in `ROOT_ENTRIES` (staged, so before a push: never stage the root wholesale). Never get past a scanner by splitting a real key or switching the scanner off - build samples from pieces that are not credentials. A run from the source works in `.hmh-dev/`, never in the real home (`npm run test:e2e` is the one deliberate exception, it checks the real setup). The same holds for tests: `npm test` and `npm run test:one` give every test process a home of its own, a bare `node --test` does not - on 2026-12-05 one wrote two throwaway tasks into the real `~/.hmharness` (run records, sessions, the insight archive) and then hung. Task text that leaves the machine is redacted against the configured keys. How eight credentials reached the public repository for three months: `website/evidence/REDACTION-2026-12-05.md`. How the account's folder and two desktop captures stayed in the tree for six weeks: `website/evidence/REDACTION-2026-12-17.md`.

## Where to look for context

- Architecture and package boundaries: `docs/ARCHITECTURE.md`
- Why things are the way they are: `docs/DEVLOG.md` (dated, case-by-case)
- Board / embedded installs: `docs/KAIHONGOS.md`
- Public evidence of self-evolution decisions: `website/evidence/`

## Independence note

This is an independent community project (clean-room). It has no affiliation with Huawei or OpenAtom. Don't add claims to the contrary anywhere.
