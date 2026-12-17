/**
 * Waiting for the registry to show a release (scripts/publish-wait.cjs).
 *
 * A 2xx from the publish endpoint does not mean the version resolves yet. On 2026-11-26
 * one package took 18 minutes to appear; on 2026-12-17 three took about 8 - and the run
 * was recorded red over packages that were on their way, twice, because the executor
 * waited five times 30 seconds. It now waits as long as the slowest of those took, with
 * margin, and says what it is still waiting for.
 *
 * Nothing here knows the network or the clock: the caller passes `exists`, `sleep` and
 * `now`, so the whole wait can be played out in a test in no time.
 */
const EVERY_MS = 30_000;
const MAX_MS = 20 * 60_000;

/**
 * `targets`: [{ name, version }] - the package as the registry names it, and the version.
 * `exists(name, version)` answers whether the registry has that version. Every package is
 * asked at once, then every `everyMs` until all are there or `maxMs` has passed; one more
 * asking happens at the deadline itself. Returns the packages still missing and how long
 * it waited.
 */
async function waitForRegistry({ targets, exists, sleep, now = Date.now, everyMs = EVERY_MS, maxMs = MAX_MS, log = () => {} }) {
  const missing = new Set(targets.map((t) => t.name));
  const started = now();
  while (missing.size > 0) {
    for (const t of targets) {
      if (!missing.has(t.name)) continue;
      if (await exists(t.name, t.version)) {
        missing.delete(t.name);
        log('verified on npm: ' + t.name + '@' + t.version + ' (' + Math.round((now() - started) / 1000) + 's after the publish)');
      }
    }
    if (missing.size === 0) break;
    if (now() - started >= maxMs) break;
    log('registry propagation: ' + Math.round((now() - started) / 1000) + 's so far, waiting ' + Math.round(everyMs / 1000) + 's more for: ' + [...missing].join(', '));
    await sleep(everyMs);
  }
  return { missing: [...missing], waitedMs: now() - started };
}

module.exports = { EVERY_MS, MAX_MS, waitForRegistry };
