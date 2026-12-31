// EV 4: why keys failed (model discovery, error classes, relay), opening and closing any Windows app by voice,
// and answering with no key at all.
import test from 'node:test';
import assert from 'node:assert/strict';
import { detectProvider, pickModels, classifyError, ERROR_HELP } from '../js/llm/registry.js';
import { checkTarget } from '../api/_relay.js';
import { rankApps } from '../js/core/sites.js';
import { parseIntent } from '../js/core/intents.js';
import { desktopIntent } from '../companion/commands.mjs';

test('keys are recognised by shape, or by the provider you name', () => {
  assert.equal(detectProvider('gsk_' + 'a'.repeat(40)), 'groq');
  assert.equal(detectProvider('nvapi-' + 'b'.repeat(40)), 'nvidia');
  assert.equal(detectProvider('hf_' + 'c'.repeat(30)), 'huggingface');
  assert.equal(detectProvider('sk-or-v1-' + 'd'.repeat(40)), 'openrouter');
  assert.equal(detectProvider('AIza' + 'e'.repeat(35)), 'gemini');
  assert.equal(detectProvider('f'.repeat(32), 'mistral'), 'mistral');
  assert.equal(detectProvider('f'.repeat(32), 'hf'), 'huggingface');
  assert.equal(detectProvider('not a key'), null);
});

test('models are picked from what each key can actually use (retired names were the v3 failure)', () => {
  const or = pickModels('openrouter', { data: [
    { id: 'meta-llama/llama-3.3-70b-instruct', pricing: { prompt: '0.0000001', completion: '0.0000003' } },
    { id: 'google/gemma-4-31b-it:free', pricing: { prompt: '0', completion: '0' } },
    { id: 'nvidia/nemotron-3.5-lightning:free', pricing: { prompt: '0', completion: '0' } },
  ] });
  assert.equal(or.chat, 'google/gemma-4-31b-it:free', 'free tier: only free models');
  assert.ok(!/llama-3\.3-70b-instruct$/.test(or.chat));
  const groq = pickModels('groq', { data: ['llama-3.1-8b-instant', 'openai/gpt-oss-120b', 'whisper-large-v3', 'llama-3.3-70b-versatile'].map((id) => ({ id })) });
  assert.equal(groq.chat, 'openai/gpt-oss-120b');
  assert.equal(groq.fast, 'llama-3.1-8b-instant');
  const gm = (names) => pickModels('gemini', { models: names.map((n) => ({ name: 'models/' + n, supportedGenerationMethods: ['generateContent'] })) });
  assert.equal(gm(['gemini-2.0-flash', 'gemini-flash-latest', 'gemini-flash-lite-latest']).chat, 'gemini-flash-latest');
  assert.equal(gm(['gemini-2.0-flash', 'gemini-3.1-flash', 'gemini-3.5-flash-preview']).chat, 'gemini-3.1-flash', 'newest stable flash');
  assert.equal(gm(['gemini-2.5-flash-image', 'gemini-embedding-001']), null);
  assert.equal(pickModels('nvidia', { data: [{ id: 'nvidia/nv-embed-v2' }] }), null, 'embedding-only lists give no chat model');
});

test('every provider failure gets a cause and a plain-words fix', () => {
  const cases = [
    [401, 'Invalid API Key', 'auth'], [404, 'The model `llama-3.3-70b:free` has been decommissioned', 'model'],
    [429, 'Rate limit reached for requests per day (RPD)', 'daily'], [429, 'Too many requests', 'rate'],
    [402, 'Insufficient credits', 'credits'], [401, 'Free models require OpenCode client', 'client-only'],
    [413, 'Request too large for model', 'too-long'],
  ];
  for (const [st, msg, cls] of cases) { assert.equal(classifyError(st, msg), cls, msg); assert.ok(ERROR_HELP[cls], 'help for ' + cls); }
});

test('the AI relay only reaches fixed provider hosts, and local model servers only through the companion', () => {
  assert.equal(checkTarget('https://integrate.api.nvidia.com/v1/chat/completions'), null);
  assert.equal(checkTarget('https://opencode.ai/inference/openai/v1/chat/completions'), null);
  assert.match(checkTarget('https://evil.example.com/x'), /not an allowed/);
  assert.match(checkTarget('http://api.groq.com/openai/v1/models'), /not an allowed/);
  assert.match(checkTarget('https://api.groq.com:8443/x'), /not an allowed/);
  assert.match(checkTarget('https://user:pw@api.groq.com/x'), /credentials/);
  assert.match(checkTarget('http://127.0.0.1:11434/v1/models'), /companion/);
  assert.equal(checkTarget('http://127.0.0.1:8090/v1/chat/completions', { allowLocal: true }), null);
  assert.match(checkTarget('http://127.0.0.1:7777/bridge/type', { allowLocal: true }), /not an allowed/, 'cannot reach the desktop bridge');
  assert.match(checkTarget('http://169.254.169.254/latest/meta-data', { allowLocal: true }), /not an allowed/);
});

test('apps are found the way people say them on Windows', () => {
  const apps = ['Google Chrome', 'Word', 'Excel', 'Spotify', 'File Explorer', 'Calculator', 'Zoom Workplace', 'Visual Studio Code', 'WhatsApp', 'Settings', 'Microsoft Edge', 'Photos'];
  const top = (t) => rankApps(t, apps)[0]?.app;
  assert.equal(top('chrome'), 'Google Chrome');
  assert.equal(top('word'), 'Word');
  assert.equal(top('microsoft word'), 'Word');
  assert.equal(top('spotfy'), 'Spotify');
  assert.equal(top('the calculator app'), 'Calculator');
  assert.equal(top('zoom'), 'Zoom Workplace');
  assert.equal(top('vs code'), 'Visual Studio Code');
  assert.equal(top('explorer'), 'File Explorer');
  assert.ok(rankApps('spotfy', apps)[0].score >= 45, 'fuzzy match passes the open threshold');
  assert.deepEqual(rankApps('photoshop', apps), [], 'never open Photos when you asked for Photoshop');
});

test('desktop commands are understood without AI, including force close', () => {
  assert.deepEqual(parseIntent('force close spotify'), { type: 'close', target: 'spotify', force: true });
  assert.equal(parseIntent('close spotify').force, undefined);
  assert.equal(parseIntent('kill chrome').force, true);
  assert.equal(desktopIntent('force quit Discord').force, true);
  assert.equal(desktopIntent('open Spotify and WhatsApp').type, 'open');
  assert.equal(desktopIntent('open bluetooth settings').type, 'settings');
  assert.equal(desktopIntent('what is entropy'), null, 'questions go to EV, not the desktop');
});

test('Windows: long-running scripts load Windows Forms; the host loop and wake scripts exist', async () => {
  process.env.EV_PS_DUMP = '1';
  const W = await import('../companion/platform/win.mjs?v4');
  W.notify('EV', 'hello');
  assert.ok(W.dumped.at(-1).script.includes('System.Windows.Forms'), 'notify needs Forms in its own process');
  for (const k of ['HOST_LOOP', 'CSHARP', 'WAKE', 'SCAN', 'PROCS']) assert.ok(W._scripts[k]?.length > 50, k);
  assert.ok(!/\$env:EV_A1\s*\+\s*['"]/.test(W._scripts.HOST_LOOP));
  delete process.env.EV_PS_DUMP;
});

test('sub-agents answer with no key at all (research mode) instead of failing', async () => {
  globalThis.localStorage ??= { getItem: () => null, setItem() {}, removeItem() {} };
  globalThis.document ??= { addEventListener() {}, hidden: false, querySelector: () => null, head: { append() {} }, body: { dataset: {}, classList: { toggle() {} } } };
  globalThis.matchMedia ??= () => ({ matches: false });
  if (!globalThis.navigator) globalThis.navigator = { onLine: true };
  const { runAgents } = await import('../js/agents.js');
  const seen = [];
  const r = await runAgents('compare BFS and DFS for shortest paths', { withResearch: false, onAgent: (i, a) => seen.push(a.status) });
  assert.equal(r.offline, true);
  assert.match(r.text, /key|EV Brain/);
  assert.ok(seen.includes('done'));
});
