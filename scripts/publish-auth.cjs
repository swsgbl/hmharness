/**
 * How a release proves itself to the registry (scripts/publish-auth.cjs).
 *
 * Since 2026-12-17 the release is published by trusted publishing: the workflow
 * (.github/workflows/publish.yml) asks GitHub for an OIDC token, and the npm CLI
 * exchanges it, package by package, for a short-lived registry token. No token is
 * stored anywhere; what allows it is the trusted publisher each package carries on
 * npmjs.com, naming this repository and that workflow file.
 *
 * The facts below were read from npm's documentation (docs.npmjs.com/trusted-publishers)
 * and from the CLI's own source (lib/utils/oidc.js and lib/commands/publish.js of npm
 * 11.21.3, the line the workflow installs) on 2026-12-17:
 *   - npm CLI 11.5.1 or later, on Node 22.14.0 or later;
 *   - the workflow needs `permissions: id-token: write`. Without it GitHub sets neither
 *     ACTIONS_ID_TOKEN_REQUEST_URL nor ACTIONS_ID_TOKEN_REQUEST_TOKEN, the CLI skips the
 *     exchange in silence, and the run dies as "not logged in", one package at a time;
 *   - the CLI asks GitHub for an ID token with the audience npm:registry.npmjs.org;
 *   - in an OIDC environment the CLI tries the exchange first and falls back to a token
 *     found in the environment. A release run removes the token from the environment,
 *     so that a broken trusted publisher cannot hide behind one;
 *   - a trusted publisher created on npm has to complete its first successful publish
 *     within 2 days; after that it expires, and is deleted and made again.
 *
 * `npm whoami` says nothing about any of this (the same documentation), so the check
 * here is: the npm on the path is new enough, and GitHub hands out a token.
 */
const MIN_NPM = '11.5.1';
const AUDIENCE = 'npm:registry.npmjs.org';
const TOKEN_VARS = ['NODE_AUTH_TOKEN', 'NPM_TOKEN'];

const parseVersion = (v) => {
  const m = /^v?(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?/.exec(String(v).trim());
  return m ? { major: Number(m[1]), minor: Number(m[2]), patch: Number(m[3]), pre: m[4] || '' } : null;
};
const compare = (a, b) => a.major - b.major || a.minor - b.minor || a.patch - b.patch
  || (a.pre && !b.pre ? -1 : !a.pre && b.pre ? 1 : 0);

/** Can this npm use trusted publishing? `version` is what `npm --version` prints. */
function npmIsNewEnough(version, min = MIN_NPM) {
  const a = parseVersion(version), b = parseVersion(min);
  return !!(a && b) && compare(a, b) >= 0;
}

/**
 * 'oidc' when GitHub gave this run what the CLI needs for the exchange - the CLI tries
 * that before any token, so a token next to it changes nothing; 'token' when a token is
 * in the environment (a manual run); 'login' when only an `npm login` session could do.
 */
function authMode(env = process.env) {
  if (env.ACTIONS_ID_TOKEN_REQUEST_URL && env.ACTIONS_ID_TOKEN_REQUEST_TOKEN) return 'oidc';
  if (env.NODE_AUTH_TOKEN) return 'token';
  return 'login';
}

/** The environment a publish command runs in when the release goes by trusted publishing:
 *  no token in it, whatever the job was given. Returns the names it took out. */
function withoutTokens(env = process.env) {
  const out = { ...env }, taken = [];
  for (const name of TOKEN_VARS) if (out[name]) { delete out[name]; taken.push(name); }
  return { env: out, taken };
}

/** Ask GitHub for the ID token the way the CLI does (same URL, same audience). The token
 *  itself is never returned to a caller that prints: only whether there is one. */
async function githubIdToken(fetchImpl, env = process.env) {
  const url = new URL(env.ACTIONS_ID_TOKEN_REQUEST_URL);
  url.searchParams.append('audience', AUDIENCE);
  try {
    const r = await fetchImpl(url.href, { headers: { Accept: 'application/json', Authorization: 'Bearer ' + env.ACTIONS_ID_TOKEN_REQUEST_TOKEN } });
    if (!r.ok) return { ok: false, why: 'HTTP ' + r.status };
    const j = await r.json();
    return typeof j.value === 'string' && j.value ? { ok: true } : { ok: false, why: 'the answer carries no token' };
  } catch (e) {
    return { ok: false, why: String((e && e.message) || e).slice(0, 120) };
  }
}

/**
 * Everything that must hold before a release spends minutes on its preflight.
 * Returns the problems, each one sentence; an empty list means the exchange can be tried.
 */
async function checkTrustedPublishing({ env = process.env, fetchImpl = globalThis.fetch, npmVersion } = {}) {
  const problems = [];
  if (env.GITHUB_ACTIONS === 'true' && !(env.ACTIONS_ID_TOKEN_REQUEST_URL && env.ACTIONS_ID_TOKEN_REQUEST_TOKEN)) {
    problems.push('this is a GitHub Actions run without the id-token: write permission - publish.yml must grant it under permissions, or the npm CLI cannot ask GitHub for a token');
  } else if (authMode(env) !== 'oidc') {
    problems.push('this run has no ACTIONS_ID_TOKEN_REQUEST_URL: trusted publishing works in a GitHub Actions run only');
  }
  if (!npmIsNewEnough(npmVersion)) {
    problems.push(`npm ${npmVersion || '(not found)'} cannot use trusted publishing: npm ${MIN_NPM} or later is needed (the workflow installs it before this step)`);
  }
  if (problems.length) return problems;
  const id = await githubIdToken(fetchImpl, env);
  if (!id.ok) problems.push('GitHub did not hand out an ID token for the audience ' + AUDIENCE + ' (' + id.why + ')');
  return problems;
}

// What `npm publish --dry-run` prints for a version that is already on the registry
// (npm 11.21.3, lib/commands/publish.js): with some credential - the exchanged token or
// one from the environment - the CLI goes on and refuses to publish over it; with none it
// warns first that the run is not logged in (a dry run does not stop for that).
const LOGGED_OUT = /This command requires you to be logged in/;
const ALREADY_THERE = /You cannot publish over the previously published versions/;

/** Read that output: 'ok' (a credential was there), 'no-credentials', or 'unknown'. */
function classifyProbe(output) {
  const text = String(output);
  if (LOGGED_OUT.test(text)) return 'no-credentials';
  return ALREADY_THERE.test(text) ? 'ok' : 'unknown';
}

/** Anything that looks like a signed token (three base64url parts), out of a line that is about to be printed. */
const redactTokens = (text) => String(text).replace(/[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}/g, '<token>');

module.exports = { MIN_NPM, AUDIENCE, TOKEN_VARS, parseVersion, compare, npmIsNewEnough, authMode, withoutTokens, githubIdToken, checkTrustedPublishing, classifyProbe, redactTokens };
