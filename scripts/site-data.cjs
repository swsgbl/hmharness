/**
 * Website data (scripts/site-data.cjs)
 * The homepage carries facts that live somewhere else, so they are not typed
 * into the page by hand:
 *
 *   - the providers of the config generator (website/index.html, the block
 *     <script type="application/json" id="provider-data">) are read from
 *     docs/PROVIDERS.md, which stays the source: address, model, key variable,
 *     console link. Only the display words that the document does not have
 *     (an English name, a group) are written here, next to a slug.
 *   - the downloads of the download center (id="download-data") are the
 *     records of two release registries and two npm registries, with the
 *     date they were read.
 *
 * scripts/build-site-data.cjs writes the blocks; scripts/check-website.cjs
 * runs it with --check, so a page that drifted from the document fails.
 * scripts/check-downloads.cjs asks every download address whether it still
 * answers with the listed size and checksum.
 */
const fs = require('fs');
const path = require('path');

const DOC = path.join(__dirname, '..', 'docs', 'PROVIDERS.md');

/** One provider record of docs/PROVIDERS.md, in document order. */
function readProviders(doc) {
  const lines = doc.split(/\r?\n/);
  const out = [];
  for (let i = 0; i < lines.length; i++) {
    const h = /^## (.+)$/.exec(lines[i]);
    if (!h) continue;
    let title = h[1].trim();
    const extra = {};
    // "控制台: <url>" and "文档: <url>" sit on the heading for some providers and on
    // their own line (with or without a blank line before) for the others
    title = title.replace(/\s+(?:[^\s:]+)?文档:\s*(\S+)\s*$/, (_, u) => { extra.docs = u; return ''; });
    title = title.replace(/\s+控制台:\s*(\S+)\s*$/, (_, u) => { extra.console = u; return ''; });
    if (title.startsWith('多厂商按用途路由') || title.startsWith('本地推理')) continue;
    let block = null, inBlock = false;
    for (let j = i + 1; j < lines.length && !lines[j].startsWith('## '); j++) {
      const line = lines[j];
      if (/^控制台:\s*(\S+)\s*$/.test(line)) extra.console = /^控制台:\s*(\S+)\s*$/.exec(line)[1];
      if (line.startsWith('可选型号:')) extra.models = line.slice(5).split(',').map((s) => s.trim()).filter(Boolean);
      // the first fenced block after the heading holds the single-provider record. The
      // line of other models comes after that block, so the reading goes on past it.
      if (line.startsWith('```')) { if (inBlock) inBlock = false; else if (block === null) { inBlock = true; block = ''; } continue; }
      if (inBlock) block += line + '\n';
    }
    const note = /\((.+)\)\s*$/.exec(title);
    let provider = null;
    try { provider = JSON.parse(block).provider; } catch { /* reported as a bad record below */ }
    if (!provider || typeof provider.baseUrl !== 'string' || typeof provider.model !== 'string') {
      throw new Error(`PROVIDERS.md: the record of "${title}" has no provider.baseUrl / provider.model`);
    }
    const env = /\(env:\s*([A-Z0-9_]+)\)/.exec(provider.apiKey || '');
    out.push({
      name: (note ? title.slice(0, note.index) : title).trim(),
      note: note ? note[1] : '',
      console: extra.console || '',
      docs: extra.docs || '',
      baseUrl: provider.baseUrl,
      model: provider.model,
      envVar: env ? env[1] : '',
      models: extra.models || [],
    });
  }
  return out;
}

/** The local-inference line of the same document: name + address, no key. */
function readLocal(doc) {
  const line = doc.split(/\r?\n/).find((l) => l.startsWith('Ollama `')) || '';
  const out = [];
  for (const m of line.matchAll(/([A-Za-z0-9. -]+?)\s+`(http:\/\/[^`]+)`/g)) {
    out.push({ name: m[1].trim(), baseUrl: m[2], model: '', envVar: '', models: [] });
  }
  if (out.length === 0) throw new Error('PROVIDERS.md: the local-inference line was not found');
  return out;
}

/**
 * What the document does not carry, keyed by the name it gives the provider:
 * a stable id, a group for the picker, and the English words.
 * A provider added to the document without a line here stops the build; so does
 * a line left here for a provider the document no longer has.
 */
const EDITORIAL = {
  'Agnes AI': ['agnes', 'global', 'Agnes AI', 'OpenAI-compatible gateway'],
  '302.AI': ['302ai', 'cn', '302.AI', 'aggregator gateway'],
  'Anthropic 官方': ['anthropic', 'global', 'Anthropic (official)', 'needs access from outside mainland China'],
  '百川智能': ['baichuan', 'cn', 'Baichuan', ''],
  '阿里百炼国际版': ['bailian-intl', 'global', 'Alibaba Bailian (international)', 'DashScope overseas'],
  'Cerebras': ['cerebras', 'global', 'Cerebras', 'very fast inference'],
  '自定义任意 OpenAI 兼容端点': ['custom', 'custom', 'Custom', 'any OpenAI-compatible endpoint: copy the template and fill in three values'],
  'DeepInfra': ['deepinfra', 'global', 'DeepInfra', ''],
  'DeepSeek 官方': ['deepseek', 'cn', 'DeepSeek (official)', 'pay as you go'],
  '火山方舟豆包': ['volcark', 'cn', 'Volcengine Ark (Doubao)', 'the model id is your endpoint id (ep-xxxx) from the console'],
  'Fireworks AI': ['fireworks', 'global', 'Fireworks AI', ''],
  'GLM Coding Plan': ['glm-coding', 'cn', 'GLM Coding Plan', 'Zhipu subscription plan, recommended'],
  '智谱按量付费': ['zhipu', 'cn', 'Zhipu GLM (pay as you go)', 'open platform, general endpoint'],
  'Groq': ['groq', 'global', 'Groq', 'very low latency'],
  'Hugging Face Inference Router': ['hf-router', 'global', 'Hugging Face Inference Router', ''],
  '腾讯混元': ['hunyuan', 'cn', 'Tencent Hunyuan', 'OpenAI-compatible'],
  '月之暗面 Kimi': ['kimi', 'cn', 'Moonshot Kimi', ''],
  'MiniMax': ['minimax', 'cn', 'MiniMax', ''],
  'Mistral AI': ['mistral', 'global', 'Mistral AI', ''],
  'Nebius AI Studio': ['nebius', 'global', 'Nebius AI Studio', ''],
  'NVIDIA NIM': ['nim', 'global', 'NVIDIA NIM', 'build.nvidia.com online, or self-hosted at http://localhost:8000/v1'],
  'OpenAI 官方': ['openai', 'global', 'OpenAI (official)', 'needs access from outside mainland China'],
  'OpenRouter': ['openrouter', 'global', 'OpenRouter', 'global aggregator'],
  '阿里通义': ['qwen', 'cn', 'Alibaba Cloud Bailian (Qwen)', 'Bailian compatible mode'],
  '商汤 SenseNova 日日新': ['sensenova', 'cn', 'SenseTime SenseNova', 'Token Plan free endpoint'],
  '硅基流动': ['siliconflow', 'cn', 'SiliconFlow', 'aggregator'],
  '讯飞星火': ['spark', 'cn', 'iFlytek Spark', 'OpenAI-compatible; use your APIPassword as the key'],
  '阶跃星辰 StepFun': ['stepfun', 'cn', 'StepFun', ''],
  'Together AI': ['together', 'global', 'Together AI', ''],
  'Venice AI': ['venice', 'global', 'Venice AI', 'privacy first'],
  'xAI Grok': ['xai', 'global', 'xAI Grok', ''],
  '零一万物': ['yi', 'cn', '01.AI (Yi)', ''],
};

const LOCAL_IDS = { 'Ollama': 'ollama', 'LM Studio': 'lmstudio', 'vLLM': 'vllm', 'llama.cpp server': 'llamacpp' };

/** The records the homepage embeds: document facts + the words written here. */
function siteProviders(doc) {
  const seen = new Set();
  const of = (p, where) => {
    const e = EDITORIAL[p.name];
    if (!e) throw new Error(`${where}: "${p.name}" has no line in scripts/site-data.cjs (EDITORIAL) - give it an id, a group and an English name`);
    seen.add(p.name);
    return {
      id: e[0], region: e[1], zh: p.name, zhNote: p.note, en: e[2], enNote: e[3],
      console: p.console, docs: p.docs, baseUrl: p.baseUrl, model: p.model, envVar: p.envVar, models: p.models,
    };
  };
  const out = readProviders(doc).map((p) => of(p, 'PROVIDERS.md'));
  for (const l of readLocal(doc)) {
    out.push({
      id: LOCAL_IDS[l.name], region: 'local', zh: l.name, zhNote: '本地推理,免 Key', en: l.name, enNote: 'local inference, no key needed',
      console: '', docs: '', baseUrl: l.baseUrl, model: '', envVar: '', models: [],
    });
    if (!LOCAL_IDS[l.name]) throw new Error(`PROVIDERS.md: the local runtime "${l.name}" has no id in scripts/site-data.cjs (LOCAL_IDS)`);
  }
  for (const name of Object.keys(EDITORIAL)) {
    if (!seen.has(name)) throw new Error(`scripts/site-data.cjs: EDITORIAL still has a line for "${name}", which docs/PROVIDERS.md no longer lists`);
  }
  const ids = out.map((p) => p.id);
  if (new Set(ids).size !== ids.length) throw new Error('scripts/site-data.cjs: two providers share an id');
  return out;
}

/**
 * The download center. Read on 2026-12-13:
 *   - the npm record of @hmharness/cli (registry.npmjs.org and registry.npmmirror.com
 *     agree on version, tarball checksum and unpacked size); the page reads the
 *     version again when it opens, this is what it shows when neither answers.
 *   - the release v0.2.17-hap of swsgbl/hmh-desktop on GitHub: two attachments, each
 *     downloaded and hashed here.
 *   - the two cheat sheets, which live on the published site only.
 * `size` is bytes. `channels` are the lines a visitor may download from; the page shows
 * the choice only where a file has more than one.
 *
 * The release and the repository also exist on a mirror in China, with the same sizes
 * and SHA-256 (read on 2026-12-13). That address carries the account name of its owner,
 * and the owner's own push hook keeps that name out of this repository - so the site
 * offers one line until the owner says otherwise. A second line is one entry here: the
 * page makes its buttons from this list.
 */
const DESKTOP_TAG = 'v0.2.17-hap';
const GITHUB_ASSET = (name) => `https://github.com/swsgbl/hmh-desktop/releases/download/${DESKTOP_TAG}/${name}`;

const DOWNLOADS = {
  checkedOn: '2026-12-13',
  npm: {
    name: '@hmharness/cli', version: '0.23.61', published: '2026-12-05',
    unpackedSize: 605566,
    tarballs: {
      npm: 'https://registry.npmjs.org/@hmharness/cli/-/cli-0.23.61.tgz',
      mirror: 'https://registry.npmmirror.com/@hmharness/cli/-/cli-0.23.61.tgz',
    },
  },
  desktop: {
    repo: 'swsgbl/hmh-desktop', tag: DESKTOP_TAG,
    name: 'HMH Desktop OHOS v0.2.17 (全功能版)', published: '2026-10-31',
    releasePage: `https://github.com/swsgbl/hmh-desktop/releases/tag/${DESKTOP_TAG}`,
    files: [
      { id: 'desktop-win', name: 'HMH-Desktop-Setup-0.2.12.exe', size: 112184490,
        sha256: '5746355395b9434a4367598c3da996861fd82cc81a2934b3f9edfea1248c7a15',
        channels: [['github', GITHUB_ASSET('HMH-Desktop-Setup-0.2.12.exe')]] },
      { id: 'ohos-hap', name: 'HMH-OHOS-0.2.17.hap', size: 836434,
        sha256: '3f04792cd537b32ca3502ab7fa7ab27aaad1763a39a771a116a1e466577431b1',
        channels: [['github', GITHUB_ASSET('HMH-OHOS-0.2.17.hap')]] },
    ],
  },
  // a zip from the mirror is not offered: its address answered 200 with an archive once
  // and 403 from the object storage an hour later (2026-12-13) - a line nobody can rely on
  source: {
    zip: [['github', 'https://github.com/swsgbl/hmharness/archive/refs/heads/main.zip']],
    clone: [['github', 'https://github.com/swsgbl/hmharness.git']],
  },
  sheets: [
    { id: 'sheet-signing', name: 'signing-five-gates.pdf', size: 183413, url: 'downloads/signing-five-gates.pdf',
      sha256: '404ee26c0726699be8cccc74dda7f8619704373a8ecd39e3364038db5bd27ec0' },
    { id: 'sheet-anticheat', name: 'ai-bench-anticheat.pdf', size: 211332, url: 'downloads/ai-bench-anticheat.pdf',
      sha256: '689e25c298f9f07b51e48ddc7cc80aba6cc25e98c748e26c9d0235d75fcab414' },
  ],
};

/** A small document with known answers: every way the real one is laid out, and the
 *  cases the first version of the reader got wrong (the console link on the line after
 *  the heading, with a blank line before it; the other models, which come after the
 *  code block). Returns the lines of the report. */
function selftest() {
  const doc = [
    '# 厂商',
    '## 甲 控制台: https://a.example/  文档: https://a.example/docs',
    '',
    '控制台: https://a.example/',
    '',
    '```json',
    '{',
    '  "provider": {',
    '    "baseUrl": "https://api.a.example/v1",',
    '    "apiKey": "(env: A_API_KEY)",',
    '    "model": "a-1"',
    '  }',
    '}',
    '```',
    '可选型号: a-1, a-2',
    '',
    '## 乙(需海外网络)',
    '',
    '控制台: https://b.example/',
    '',
    '```json',
    '{ "provider": { "baseUrl": "https://api.b.example/v1", "apiKey": "k", "model": "b-1" } }',
    '```',
    '',
    '## 多厂商按用途路由',
    '',
    '```json',
    '{ "providers": {} }',
    '```',
    '',
    '## 本地推理(可选,免 Key)',
    '',
    'Ollama `http://127.0.0.1:11434/v1` · LM Studio `http://127.0.0.1:1234/v1` · vLLM `http://127.0.0.1:8000/v1` · llama.cpp server `http://127.0.0.1:8080/v1` —— 填入即可。',
    '',
  ].join('\n');
  const got = readProviders(doc);
  const local = readLocal(doc);
  const out = [];
  const same = (name, a, b) => out.push(`${JSON.stringify(a) === JSON.stringify(b) ? 'ok  ' : 'FAIL'} ${name}: ${JSON.stringify(a)}`);
  same('two providers, the routing section left out', got.length, 2);
  same('the first: console and docs from the heading, the other models read after the code block', got[0],
    { name: '甲', note: '', console: 'https://a.example/', docs: 'https://a.example/docs', baseUrl: 'https://api.a.example/v1', model: 'a-1', envVar: 'A_API_KEY', models: ['a-1', 'a-2'] });
  same('the second: a note, the console link on the line after a blank one, no key variable', got[1],
    { name: '乙', note: '需海外网络', console: 'https://b.example/', docs: '', baseUrl: 'https://api.b.example/v1', model: 'b-1', envVar: '', models: [] });
  same('the local runtimes: four, with their addresses', local.map((l) => [l.name, l.baseUrl]),
    [['Ollama', 'http://127.0.0.1:11434/v1'], ['LM Studio', 'http://127.0.0.1:1234/v1'], ['vLLM', 'http://127.0.0.1:8000/v1'], ['llama.cpp server', 'http://127.0.0.1:8080/v1']]);
  // and it must refuse: a record that is not a record
  let threw = 0;
  for (const broken of ['## 坏\n\n```json\n{ "provider": { "baseUrl": "x" } }\n```\n', '## 坏\n\n```json\nnot json\n```\n']) {
    try { readProviders(broken); } catch { threw++; }
  }
  try { readLocal('# 没有这一行\n'); } catch { threw++; }
  same('three broken documents refused', threw, 3);
  return out;
}

module.exports = { DOC, readProviders, readLocal, siteProviders, selftest, DOWNLOADS, EDITORIAL, LOCAL_IDS };

if (require.main === module) {
  if (process.argv.includes('--selftest')) {
    const lines = selftest();
    for (const l of lines) console.log(l);
    process.exit(lines.some((l) => l.startsWith('FAIL')) ? 1 : 0);
  }
  const doc = fs.readFileSync(DOC, 'utf8');
  for (const p of siteProviders(doc)) console.log([p.id, p.region, p.zh, p.en, p.baseUrl, p.model, p.envVar, p.models.join('|')].join(' | '));
}
