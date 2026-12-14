import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { buildExtension, payloadDir, PAYLOAD_FILES } from '../build.ts';

// 留出真值(判定器专用)。只走公开 API(buildExtension / payloadDir / PAYLOAD_FILES)。

const ICONS = ['icon-48.png', 'icon-96.png', 'icon-128.png'];

test('truth:repro every built directory carries the icons its manifest names, byte for byte', async () => {
  const out = await mkdtemp(join(tmpdir(), 'hmh-truth-'));
  try {
    const results = await buildExtension({ target: 'all', outDir: out, port: 7791 });
    assert.deepEqual(results.map((r) => r.target).sort(), ['chromium', 'firefox', 'safari']);
    for (const r of results) {
      const manifest = JSON.parse(await readFile(join(r.dir, 'manifest.json'), 'utf8')) as { icons?: Record<string, string> };
      const named = [...new Set(Object.values(manifest.icons ?? {}))];
      assert.ok(named.length >= 2, `the manifest names its icons: ${JSON.stringify(manifest.icons)}`);
      for (const rel of new Set([...named, ...ICONS])) {
        const built = await readFile(join(r.dir, rel));
        const shipped = await readFile(join(payloadDir(), rel));
        assert.ok(built.length > 100, `${r.target}/${rel} is an icon, not an empty file`);
        assert.ok(built.equals(shipped), `${r.target}/${rel} is the shipped icon, byte for byte`);
      }
      // the rest of the payload is still there, as text
      assert.ok((await readFile(join(r.dir, 'background.js'), 'utf8')).includes('chrome'), 'the script is copied');
    }
  } finally {
    await rm(out, { recursive: true, force: true, maxRetries: 10 });
  }
});

test('truth:general the icons are payload: listed with the rest, and every listed file is shipped', async () => {
  for (const icon of ICONS) assert.ok((PAYLOAD_FILES as readonly string[]).includes(icon), `${icon} is in the payload list`);
  assert.equal(new Set(PAYLOAD_FILES).size, PAYLOAD_FILES.length, 'no file is listed twice');
  const out = await mkdtemp(join(tmpdir(), 'hmh-truth-'));
  try {
    const [r] = await buildExtension({ target: 'chromium', outDir: out, port: 7792 });
    for (const f of PAYLOAD_FILES) assert.ok((await readFile(join(r.dir, f))).length > 0, `${f} is built`);
  } finally {
    await rm(out, { recursive: true, force: true, maxRetries: 10 });
  }
});
