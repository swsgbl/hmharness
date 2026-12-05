'use strict';
// The evidence exporters copy the home's records into the repository and
// repeat them on the page. They copied verbatim until 2026-12-05, which is how
// keys pasted into task text reached the public repository. Samples are built
// at runtime - this file is scanned by the gate it exercises.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { createHash } = require('node:crypto');
const gate = require('../secret-gate.cjs');

const SCRIPTS = path.join(__dirname, '..');
const mix = 'a1B2c3D4e5F6g7H8';
const odd = 'ws_' + mix.repeat(2); // a configured key of a shape no pattern knows
const shape = ['sk', mix.repeat(3)].join('-'); // a key shape, configured nowhere
const INSIGHTS = [
  { time: '2026-09-07T18:18:08.155Z', session: 's1', task: 'please add ' + odd + ' to hmharness', outcome: 'ok', turns: 3, toolUses: 4, toolsUsed: ['run_command'] },
  { time: '2026-09-10T08:11:33.623Z', session: 's2', task: 'DeepSeek: ' + shape, outcome: 'ok', turns: 5, toolUses: 5, toolsUsed: ['read_file'] },
];

/** a home whose records were written before redaction knew the configured keys */
function home() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hmh-export-home-'));
  const put = (rel, text) => {
    const p = path.join(dir, rel);
    fs.mkdirSync(path.dirname(p), { recursive: true });
    fs.writeFileSync(p, text);
  };
  put('config.json', JSON.stringify({ providers: { x: { apiKey: odd } } }));
  put('insights/insights.jsonl', INSIGHTS.map((r) => JSON.stringify(r)).join('\n') + '\n');
  put('evolution/log.jsonl', JSON.stringify({ time: '2026-09-08T00:00:00.000Z', outcomes: [{ name: 'a-skill', action: 'promoted', reason: 'a task mentioned ' + odd }] }) + '\n');
  return { dir, put };
}

for (const script of ['export-evidence.cjs', 'export-evidence-new.cjs']) {
  test(script + ' leaves every credential in the home - out of the copies and off the page', () => {
    const h = home();
    const out = fs.mkdtempSync(path.join(os.tmpdir(), 'hmh-export-out-'));
    try {
      const r = spawnSync(process.execPath, [path.join(SCRIPTS, script)], { encoding: 'utf8', env: { ...process.env, HMH_HOME: h.dir, HMH_EVIDENCE_OUT: out } });
      assert.equal(r.status, 0, r.stderr);
      // the control: the home still carries both - an export never edits the home
      const source = fs.readFileSync(path.join(h.dir, 'insights', 'insights.jsonl'), 'utf8');
      assert.ok(source.includes(odd) && source.includes(shape));

      const copies = fs.readdirSync(path.join(out, 'raw')).sort();
      for (const name of copies) {
        const text = fs.readFileSync(path.join(out, 'raw', name), 'utf8');
        assert.ok(!text.includes(odd) && !text.includes(shape), name + ' carries a credential out of the home');
        for (const line of text.split('\n').filter(Boolean)) JSON.parse(line); // every copy is still valid JSONL
      }
      assert.ok(copies.includes('insights.jsonl') && copies.includes('log.jsonl'), 'the files that were exported before are still exported: ' + copies);
      const insightsCopy = fs.readFileSync(path.join(out, 'raw', 'insights.jsonl'), 'utf8').trim().split('\n').map((l) => JSON.parse(l));
      assert.equal(insightsCopy.length, INSIGHTS.length, 'the record count is not preserved');
      assert.deepEqual(insightsCopy.map((r) => [r.time, r.session, r.outcome, r.turns, r.toolsUsed]), INSIGHTS.map((r) => [r.time, r.session, r.outcome, r.turns, r.toolsUsed]), 'anything but the credential must survive');
      assert.equal(insightsCopy[1].task, 'DeepSeek: sk-[REDACTED]');
      assert.ok(insightsCopy[0].task.includes('[REDACTED:key]'));

      // the page repeats the records in its tables and in the embedded log
      const page = fs.readFileSync(path.join(out, 'index.html'), 'utf8');
      assert.ok(!page.includes(odd) && !page.includes(shape) && !page.includes(odd.slice(3)), 'the page carries a credential');
      assert.ok(page.includes('[REDACTED:key]'), 'the redacted record should still be shown');
      // the gate agrees, with the key known and with shapes alone
      const everything = [page, ...copies.map((n) => fs.readFileSync(path.join(out, 'raw', n), 'utf8'))].join('\n');
      assert.equal(gate.scanText(everything, [odd], false).length, 0);
      assert.equal(gate.scanText(everything, [], false).length, 0);

      if (script === 'export-evidence.cjs') {
        // the manifest describes the redacted bytes, not the home's
        const manifest = JSON.parse(fs.readFileSync(path.join(out, 'provenance-manifest.json'), 'utf8'));
        const entry = manifest.files.find((f) => f.path === 'raw/insights.jsonl');
        assert.equal(entry.sha256, createHash('sha256').update(fs.readFileSync(path.join(out, 'raw', 'insights.jsonl'))).digest('hex'));
        assert.equal(entry.nonEmptyLines, INSIGHTS.length);
      }
    } finally {
      fs.rmSync(h.dir, { recursive: true, force: true, maxRetries: 5 });
      fs.rmSync(out, { recursive: true, force: true, maxRetries: 5 });
    }
  });
}
