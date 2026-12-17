# Contributing

- Node >= 22, zero runtime dependencies in `@hmharness/kernel` - keep it that way.
- Before opening a PR: `npm run typecheck && npm test && npm run build` must be green (CI enforces it).
- PRs open as **draft** with a plan card (what / why / how to test).
- Red lines (see docs/ROADMAP.md): kernel stays dependency-free; HMH_HOME isolation; evolution changes must pass the bench gate; the evolution loop writes `skills/`, `memory/`, and may propose **code patches** that (1) only modify `packages/*/src/*.ts` (never kernel loop/provider/config/security), (2) run on an isolated git branch (sandbox), (3) must pass the bench double-sample gate, and (4) are reverted via `git checkout main + branch delete` on regression.
- No secrets in the repo - keys live only in `~/.hmharness/config.json`.

## Releasing to npm

Published under the **@hmharness** org (npmjs.com/org/hmharness), by **trusted
publishing** since 2026-12-17: no token is stored anywhere. `.github/workflows/publish.yml`
asks GitHub for an OIDC token, and the npm CLI exchanges it, package by package, with the
registry. What allows that is the trusted publisher each of the 16 packages carries on
npmjs.com (the package's Settings -> Trusted publishing: GitHub Actions, `swsgbl` /
`hmharness` / `publish.yml`, allowed action **npm publish** - a publisher made afresh
allows staging only until that is chosen). The packages are an **ordered set** - each
installs its workspace deps on publish: `ORDER` in `scripts/publish.cjs`, kernel first and
codexhost-bridge last.

A trusted publisher created on npm has to complete its first successful publish **within 2
days**, or it expires and has to be deleted and made again. Hence the routine:

1. Bump `version` in the packages that changed, add the `CHANGELOG.md` entry, sync the
   lockfile (`npm install --package-lock-only`), and let `node scripts/version-consistency.cjs`
   agree; merge.
2. Make sure every package's trusted publisher exists and allows `npm publish` (recreate the
   expired ones), then dispatch the `publish` workflow with `probe=true`. It runs
   `scripts/npm-oidc-probe.cjs`: for every package whose version is already on npm, an
   `npm publish --dry-run`, and nothing is published. `16 ok` means the exchange works; the
   probe cannot see whether a publisher may publish directly or only stage.
3. On the merged release commit: the full suite once more, then `git tag v<version>` and
   push the tag. The workflow first checks that the run can prove itself (before its
   preflight, not after ten minutes of it), runs its own preflight (build + typecheck +
   tests + pack), publishes the ordered set (`--access public`, registry pinned to
   npmjs.org), then checks that the registry shows every package. A package already on npm
   is skipped when its content matches what is there.
4. Brand-new versions may take minutes to appear (registry propagation pipeline). The org's
   package list on npmjs.com is the immediate source of truth - do not re-publish on a
   transient 404.

A manual publish still works - `npm login`, or `NODE_AUTH_TOKEN` with a granular token made
with bypass 2FA, then `node scripts/publish.cjs` - and is the only way a token is used at all.

## Remotes: GitHub (origin) + AtomGit mirror

`origin` is GitHub (swsgbl/hmharness); `atomgit` is the AtomGit mirror
(maintainer/hmharness, SSH key `~/.ssh/DEPLOY_KEY`). After pushes that matter
(releases, evidence updates), sync both:

```
git push origin main && git push atomgit main
```
