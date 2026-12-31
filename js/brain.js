// EV's brain, router v3. Fixes the v3 "API key failed" problems:
//  - models are discovered per key (retired model names were the main failure), cached a day, healed on 404s;
//  - one request at a time by default, per-key rate limits, daily-limit detection: free tiers last far longer;
//  - providers that block browsers (NVIDIA, OpenCode) and local servers go through a relay (companion or Vercel);
//  - every failure is classified and shown, and EV always answers: local model -> keyless -> web summary.
import { settings, splitKeys } from './settings.js';
import { ProviderBandit } from './core/bandit.js';
import { summarize } from './core/summarize.js';
import { canRace, state as power } from './power.js';
import { at, cancel } from './scheduler.js';
import { REG, KEYED, LOCAL_SERVERS, pickModels, classifyError, ERROR_HELP } from './llm/registry.js';
import { companion, apiBase } from './companion.js';

const bandit = new ProviderBandit(JSON.parse(localStorage.getItem('ev.bandit') || '{}'));
const saveBandit = () => localStorage.setItem('ev.bandit', JSON.stringify(bandit.toJSON()));
const models = JSON.parse(localStorage.getItem('ev.models') || '{}');
const saveModels = () => localStorage.setItem('ev.models', JSON.stringify(models));
const health = JSON.parse(localStorage.getItem('ev.health') || '{}'); // arm -> {cls, msg, at, until, day, count}
const saveHealth = () => localStorage.setItem('ev.health', JSON.stringify(health));
const recent = new Map(); // arm -> timestamps in the last minute
let chromeAI = 'unknown', pollinationsAt = 0, localFound = { at: 0, list: [] };
const today = () => new Date().toDateString();
const PRIOR = { groq: 350, cerebras: 300, gemini: 800, openrouter: 1500, nvidia: 900, huggingface: 1500, opencode: 1500, mistral: 800, anthropic: 1100, custom: 1000, local: 1200, chromeai: 700, mine: 500, pollinations: 4000 };

export async function probeLocal() {
  try { chromeAI = self.LanguageModel ? await self.LanguageModel.availability() : 'unavailable'; } catch { chromeAI = 'unavailable'; }
  return { chromeAI };
}
export const chromeAIStatus = () => chromeAI;

// Local OpenAI-compatible servers (Ollama, LM Studio, Jan, llama.cpp). Checked only when needed, cached 60 s.
export async function findLocal(force = false) {
  if (!force && Date.now() - localFound.at < 60e3) return localFound.list;
  let list = [];
  if (companion.ok) list = (await companion.call('local-llm', {}).catch(() => ({ servers: [] }))).servers || [];
  else {
    await Promise.all(LOCAL_SERVERS.map(async (s) => {
      try {
        const r = await fetch(`http://127.0.0.1:${s.port}/v1/models`, { signal: AbortSignal.timeout(400) });
        const j = await r.json();
        const ids = (j.data || []).map((m) => m.id).filter((id) => !/embed/i.test(id));
        if (ids.length) list.push({ ...s, base: `http://127.0.0.1:${s.port}/v1`, models: ids });
      } catch { /* not running */ }
    }));
  }
  localFound = { at: Date.now(), list };
  return list;
}

export function arms({ vision = false, all = false } = {}) {
  const s = settings.get();
  const list = [];
  for (const id of KEYED) {
    const p = REG[id];
    if (id === 'custom' && !s.customBase) continue;
    splitKeys(s.keys[id]).forEach((key, i) => list.push({ arm: `${id}#${i}`, id, name: p.name, api: p.api, key, base: id === 'custom' ? s.customBase.replace(/\/+$/, '') : p.base, relay: !p.cors, tier: p.paid ? 'Your key (paid)' : 'Free key' }));
  }
  if (s.useLocal !== 'off') for (const l of localFound.list) list.push({ arm: 'local:' + l.id, id: 'local', name: l.name, api: 'openai', base: l.base, relay: companion.ok, local: true, keyless: true, tier: 'Local', localModels: l.models });
  if (s.useChromeAI && chromeAI === 'available' && !vision) list.push({ arm: 'chromeai', id: 'chromeai', name: 'Chrome on-device', api: 'chromeai', local: true, keyless: true, tier: 'Local' });
  if (s.useOwnModel && !vision) list.push({ arm: 'mine', id: 'mine', name: 'EV-Me', api: 'mine', local: true, keyless: true, tier: 'Local (your model)' });
  if (s.usePollinations && Date.now() - pollinationsAt > 46e3 && !vision) list.push({ arm: 'pollinations', id: 'pollinations', name: 'Pollinations', api: 'openai', base: 'https://text.pollinations.ai', path: '/openai', keyless: true, tier: 'Free (keyless)' });
  for (const a of list) { const st = bandit.stat(a.arm); if (!st.n) st.lat = PRIOR[a.id] || 1000; }
  const usable = all ? list : list.filter((a) => !(health[a.arm]?.until > Date.now()));
  return power.online === false ? usable.filter((a) => a.local) : vision ? usable.filter((a) => a.id === 'gemini' || a.id === 'anthropic' || models[a.arm]?.vision || a.local && /vl|vision|llava|gemma-?3|qwen2\.5-?vl/i.test((a.localModels || []).join(' '))) : usable;
}
export const hasKeyed = () => arms().some((a) => !a.keyless) || localFound.list.length > 0;
// True when any route can answer right now (keys, local servers, Chrome on-device, keyless cloud).
export const canThink = (opts) => arms(opts).length > 0;
export const providers = arms;
export const visionProvider = () => arms({ vision: true })[0] || null;
export const banditStats = () => bandit.toJSON();
export const routeHealth = () => ({ health, models });

export function warmUp() {
  findLocal().catch(() => {});
  for (const h of new Set(arms().filter((a) => !a.relay && a.base).map((a) => new URL(a.base).origin))) {
    if (document.querySelector(`link[rel=preconnect][href="${h}"]`)) continue;
    document.head.append(Object.assign(document.createElement('link'), { rel: 'preconnect', href: h, crossOrigin: 'anonymous' }));
  }
}

// ---------- transport ----------
async function relayFetch(url, init) {
  const payload = JSON.stringify({ target: url, method: init.method || 'GET', headers: init.headers || {}, body: init.body });
  if (companion.ok) return fetch(companion.base() + '/bridge/llm', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: payload, signal: init.signal });
  const base = apiBase();
  if (/^https:$/.test(location.protocol) || base === '') return fetch(base + '/api/llm', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: payload, signal: init.signal });
  throw Object.assign(new Error('needs the EV companion (run EV.cmd) or the Vercel app'), { status: 0 });
}
async function send(a, url, init) {
  if (a.relay) return relayFetch(url, init);
  try { return await fetch(url, init); } catch (e) {
    if (init.signal?.aborted) throw e;
    a.relay = true; // browser blocked (CORS) or network glitch: retry through the relay once
    return relayFetch(url, init);
  }
}
const authHeaders = (a) => (a.api === 'gemini' ? { 'x-goog-api-key': a.key } : a.api === 'anthropic' ? { 'x-api-key': a.key, 'anthropic-version': '2023-06-01', 'anthropic-dangerous-direct-browser-access': 'true' } : a.key ? { Authorization: 'Bearer ' + a.key } : {});

class ProviderError extends Error {
  constructor(a, status, msg, retryAfter) { super(`${a.name}: ${msg}`); this.status = status; this.cls = classifyError(status, msg); this.retryAfter = retryAfter; this.arm = a.arm; }
}
async function errorOf(a, r) {
  let msg = '';
  try { const t = await r.text(); try { const j = JSON.parse(t); msg = j.error?.message || j.message || j.detail || t; } catch { msg = t; } } catch { /* ignore */ }
  return new ProviderError(a, r.status, String(msg).slice(0, 220) || 'HTTP ' + r.status, r.headers.get('retry-after'));
}

// ---------- model discovery ----------
export async function discover(a, force = false) {
  if (a.local) return { chat: a.localModels?.[0], fast: a.localModels?.[0] };
  if (a.id === 'pollinations') return { chat: null, fast: null };
  if (a.id === 'custom') return { chat: settings.get().customModel, fast: settings.get().customModel };
  const c = models[a.arm];
  if (c && !force && Date.now() - c.at < 864e5 && c.chat) return c;
  const p = REG[a.id];
  let url = p.modelsUrl || `${a.base}/models`;
  if (a.api === 'gemini') url = `${a.base}/models?pageSize=200`;
  if (a.api === 'anthropic') return (models[a.arm] = { chat: settings.get().models?.anthropic || 'claude-sonnet-4-5', fast: settings.get().models?.anthropic || 'claude-sonnet-4-5', at: Date.now() });
  const headers = p.publicModels ? {} : authHeaders(a);
  const r = await send(a, url, { headers, signal: AbortSignal.timeout(8000) });
  if (!r.ok) throw await errorOf(a, r);
  const pick = pickModels(a.id, await r.json());
  if (!pick) throw new ProviderError(a, 404, 'no usable free chat model found for this key');
  models[a.arm] = { ...pick, at: Date.now() };
  saveModels();
  return models[a.arm];
}

// ---------- calls ----------
async function* sse(resp) {
  const reader = resp.body.getReader(), dec = new TextDecoder();
  let buf = '';
  for (;;) {
    const { value, done } = await reader.read();
    if (done) break;
    buf += dec.decode(value, { stream: true });
    let i;
    while ((i = buf.indexOf('\n')) >= 0) { const line = buf.slice(0, i).trim(); buf = buf.slice(i + 1); if (line.startsWith('data:')) yield line.slice(5).trim(); }
  }
}
// Hides <think>…</think> blocks that some reasoning models put in the visible text.
function thinkFilter(onToken) {
  let buf = '', inThink = false, decided = false;
  return (t) => {
    buf += t;
    for (;;) {
      if (inThink) { const e = buf.indexOf('</think>'); if (e < 0) return; buf = buf.slice(e + 8).replace(/^\s+/, ''); inThink = false; decided = true; continue; }
      if (!decided) { if (buf.trimStart().startsWith('<think>')) { buf = buf.slice(buf.indexOf('<think>') + 7); inThink = true; continue; } if (buf.trimStart().length < 7 && '<think>'.startsWith(buf.trimStart())) return; decided = true; }
      if (buf) { onToken(buf); buf = ''; }
      return;
    }
  };
}
const imgPart = (m) => [{ type: 'text', text: m.content }, { type: 'image_url', image_url: { url: `data:${m.image.mime};base64,${m.image.data}` } }];

async function callOpenAI(a, model, { messages, maxTokens, temperature, signal, onToken }) {
  const headers = { 'Content-Type': 'application/json', ...authHeaders(a) };
  if (a.id === 'openrouter') { headers['HTTP-Referer'] = location.origin; headers['X-Title'] = 'EV'; }
  if (a.id === 'pollinations') pollinationsAt = Date.now();
  const body = { messages: messages.map((m) => ({ role: m.role, content: m.image ? imgPart(m) : m.content })), stream: true, max_tokens: maxTokens, temperature };
  if (model) body.model = model;
  if (a.id === 'groq' && /gpt-oss/.test(model || '')) body.reasoning_effort = 'low';
  const r = await send(a, `${a.base}${a.path || '/chat/completions'}`, { method: 'POST', headers, body: JSON.stringify(body), signal });
  if (!r.ok) throw await errorOf(a, r);
  const out = thinkFilter(onToken);
  if (!(r.headers.get('content-type') || '').includes('event-stream')) {
    const raw = await r.text();
    let t = raw;
    try { t = JSON.parse(raw).choices?.[0]?.message?.content ?? raw; } catch { /* plain text */ }
    if (t) out(t);
    return;
  }
  for await (const d of sse(r)) {
    if (d === '[DONE]') break;
    let j;
    try { j = JSON.parse(d); } catch { continue; }
    if (j.error) throw new ProviderError(a, j.error.code || 500, j.error.message || 'stream error');
    const t = j.choices?.[0]?.delta?.content || '';
    if (t) out(t);
  }
}
async function callGemini(a, model, { messages, maxTokens, temperature, signal, onToken }) {
  const sys = messages.filter((m) => m.role === 'system').map((m) => m.content).join('\n\n');
  const contents = messages.filter((m) => m.role !== 'system').map((m) => ({ role: m.role === 'assistant' ? 'model' : 'user', parts: m.image ? [{ text: m.content }, { inline_data: { mime_type: m.image.mime, data: m.image.data } }] : [{ text: m.content }] }));
  const gen = { maxOutputTokens: maxTokens, temperature };
  // Flash models think by default (slower, and thinking eats the output budget, so short replies came back empty).
  if (/flash/.test(model) && !/(?:1\.5|2\.0)-flash/.test(model)) gen.thinkingConfig = { thinkingBudget: 0 };
  const go = () => send(a, `${a.base}/models/${encodeURIComponent(model)}:streamGenerateContent?alt=sse`, { method: 'POST', signal, headers: { 'Content-Type': 'application/json', ...authHeaders(a) }, body: JSON.stringify({ contents, generationConfig: gen, ...(sys ? { systemInstruction: { parts: [{ text: sys }] } } : {}) }) });
  let r = await go();
  if (r.status === 400 && gen.thinkingConfig) { const t = await r.clone().text().catch(() => ''); if (/thinking/i.test(t)) { delete gen.thinkingConfig; r = await go(); } }
  if (!r.ok) throw await errorOf(a, r);
  for await (const d of sse(r)) { try { const t = (JSON.parse(d).candidates?.[0]?.content?.parts || []).filter((x) => !x.thought).map((x) => x.text || '').join(''); if (t) onToken(t); } catch { /* ignore */ } }
}
async function callAnthropic(a, model, { messages, maxTokens, temperature, signal, onToken }) {
  const system = messages.filter((m) => m.role === 'system').map((m) => m.content).join('\n\n');
  const msgs = messages.filter((m) => m.role !== 'system').map((m) => ({ role: m.role, content: m.image ? [{ type: 'image', source: { type: 'base64', media_type: m.image.mime, data: m.image.data } }, { type: 'text', text: m.content }] : m.content }));
  const r = await send(a, `${a.base}/messages`, { method: 'POST', signal, headers: { 'Content-Type': 'application/json', ...authHeaders(a) }, body: JSON.stringify({ model, max_tokens: maxTokens, temperature, system: system || undefined, messages: msgs, stream: true }) });
  if (!r.ok) throw await errorOf(a, r);
  for await (const d of sse(r)) { try { const j = JSON.parse(d); if (j.type === 'content_block_delta' && j.delta?.text) onToken(j.delta.text); } catch { /* ignore */ } }
}
async function callChromeAI(a, model, { messages, signal, onToken }) {
  const sys = messages.filter((m) => m.role === 'system').map((m) => m.content).join('\n\n').slice(0, 3000);
  const hist = messages.filter((m) => m.role !== 'system');
  const last = hist.pop();
  const session = await self.LanguageModel.create({ initialPrompts: [{ role: 'system', content: sys }, ...hist.slice(-4).map((m) => ({ role: m.role, content: m.content.slice(0, 600) }))], signal });
  try { let text = ''; for await (const chunk of session.promptStreaming(last.content, { signal })) { const t = chunk.startsWith(text) && text ? chunk.slice(text.length) : chunk; if (t) { text += t; onToken(t); } } } finally { session.destroy(); }
}
let mineWorker = null;
function callMine(a, model, { messages, signal, onToken }) {
  mineWorker ||= new Worker(new URL('./ownmodel/worker.js', import.meta.url), { type: 'module' });
  cancel('mine-unload');
  const prompt = messages.filter((m) => m.role === 'user').pop()?.content || '';
  return new Promise((resolve, reject) => {
    let sent = '';
    const onMsg = (e) => {
      const m = e.data;
      if (m.type === 'text') { const t = m.text.slice(sent.length); sent = m.text; if (t) onToken(t); }
      if (m.type === 'done') { mineWorker.removeEventListener('message', onMsg); at('mine-unload', Date.now() + 120e3, () => { mineWorker?.terminate(); mineWorker = null; }); resolve(); }
      if (m.type === 'error') { mineWorker.removeEventListener('message', onMsg); reject(new Error('EV-Me: ' + m.error)); }
    };
    mineWorker.addEventListener('message', onMsg);
    signal?.addEventListener('abort', () => { mineWorker?.terminate(); mineWorker = null; reject(new DOMException('aborted', 'AbortError')); });
    mineWorker.postMessage({ cmd: 'generate', prompt, base: new URL('../models/', import.meta.url).href });
  });
}
const CALL = { openai: callOpenAI, gemini: callGemini, anthropic: callAnthropic, chromeai: callChromeAI, mine: callMine };

// ---------- health, limits ----------
function allowed(a) {
  const rpm = REG[a.id]?.rpm || 30;
  const ts = (recent.get(a.arm) || []).filter((t) => Date.now() - t < 60e3);
  recent.set(a.arm, ts);
  return ts.length < rpm;
}
function used(a) {
  (recent.get(a.arm) || recent.set(a.arm, []).get(a.arm)).push(Date.now());
  const h = (health[a.arm] ||= {});
  if (h.day !== today()) { h.day = today(); h.count = 0; }
  h.count = (h.count || 0) + 1;
}
function markFailure(a, err) {
  const h = (health[a.arm] ||= {});
  const cls = err.cls || classifyError(err.status || 0, err.message);
  const now = Date.now();
  const midnight = new Date(); midnight.setHours(24, 5, 0, 0);
  const ra = Number(err.retryAfter) * 1000 || 0;
  const until = { auth: now + 6 * 3600e3, 'client-only': now + 7 * 864e5, credits: now + 12 * 3600e3, daily: Math.max(midnight.getTime(), now + ra), rate: now + Math.max(15e3, Math.min(120e3, ra || 20e3)), server: now + 30e3, network: now + 20e3 }[cls] || 0;
  Object.assign(h, { cls, msg: String(err.message || '').slice(0, 200), at: now, until });
  saveHealth();
  bandit.failure(a.arm, err);
  saveBandit();
}
function markOk(a, ms, task) {
  const h = (health[a.arm] ||= {});
  Object.assign(h, { cls: 'ok', msg: '', at: Date.now(), until: 0 });
  saveHealth();
  bandit.successFor(task, a.arm, ms);
  saveBandit();
}

// One attempt on one route, healing retired models and over-long prompts once.
async function attempt(a, args) {
  let healed = false, trimmed = false, msgs = args.messages;
  for (;;) {
    const m = await discover(a);
    const model = args.small ? m.fast || m.chat : args.vision ? m.vision || m.chat : m.chat;
    used(a);
    const t0 = performance.now();
    let first = false;
    try {
      await CALL[a.api](a, model, { ...args, messages: msgs, onToken: (t) => { if (!first) { first = true; markOk(a, Math.round(performance.now() - t0), args.task); args.onFirst?.(a, Math.round(performance.now() - t0)); } args.onToken(t); } });
      if (!first) throw new ProviderError(a, 502, 'empty reply');
      return { provider: { ...a, model } };
    } catch (e) {
      if (e.name === 'AbortError' || args.signal?.aborted) throw e;
      if (first) { e.partial = true; throw e; }
      const cls = e.cls || classifyError(e.status || 0, e.message);
      if (cls === 'model' && !healed) { healed = true; delete models[a.arm]; saveModels(); await discover(a, true); continue; }
      if (cls === 'too-long' && !trimmed) { trimmed = true; msgs = [{ role: 'system', content: (msgs[0]?.content || '').slice(0, 1200) }, msgs[msgs.length - 1]]; continue; }
      throw e;
    }
  }
}

function order(task, vision) {
  const list = arms({ vision });
  const by = new Map(list.map((a) => [a.arm, a]));
  const ranked = bandit.rankFor(task, list.map((a) => a.arm)).map((id) => by.get(id)).filter(Boolean);
  const tier = (a) => (a.keyless ? (a.local ? (a.id === 'mine' ? 3 : 1) : 2) : 0);
  return ranked.sort((x, y) => tier(x) - tier(y));
}

// Streams an answer through the best healthy route; on failure moves to the next, continuing mid-answer if needed.
export async function stream({ messages, maxTokens = 380, temperature = 0.5, onToken, onFirst, signal, vision = false, prefer = 0, task = 'general', small = false }) {
  if (settings.get().useLocal !== 'off') await findLocal().catch(() => {});
  let queue = order(task, vision).filter(allowed);
  if (!queue.length) queue = order(task, vision);
  if (prefer && queue.length > 1) { const k = prefer % queue.length; queue = [...queue.slice(k), ...queue.slice(0, k)]; }
  const width = settings.get().race && canRace() ? 2 : 1;
  let emitted = '';
  const errors = [];
  const emit = (t) => { emitted += t; onToken(t); };
  while (queue.length) {
    const batch = queue.splice(0, emitted ? 1 : width);
    const msgs = emitted ? [...messages, { role: 'assistant', content: emitted }, { role: 'user', content: 'Your reply was cut off. Continue exactly where it stopped without repeating.' }] : messages;
    try {
      if (batch.length === 1) return { ...(await attempt(batch[0], { messages: msgs, maxTokens, temperature, signal, vision, task, small, onToken: emit, onFirst: emitted ? undefined : onFirst })), text: emitted };
      return { ...(await raceTwo(batch, { messages: msgs, maxTokens, temperature, signal, vision, task, small, onToken: emit, onFirst })), text: emitted };
    } catch (e) {
      if (signal?.aborted) throw e;
      for (const err of Array.isArray(e) ? e : [e]) { const a = batch.find((b) => b.arm === err.arm) || batch[0]; if (!err.partial || err.cls) markFailure(a, err); errors.push(err); }
    }
  }
  throw errors.length ? errors : [new Error('No AI route is available')];
}
function raceTwo(batch, args) {
  return new Promise((resolve, reject) => {
    let winner = -1, done = 0;
    const errs = [], ctrls = batch.map(() => new AbortController());
    batch.forEach((a, i) => {
      const signal = args.signal ? AbortSignal.any([args.signal, ctrls[i].signal]) : ctrls[i].signal;
      attempt(a, { ...args, signal, onFirst: (p, ms) => { if (winner === -1) { winner = i; ctrls.forEach((c, j) => j !== i && c.abort()); args.onFirst?.(p, ms); } }, onToken: (t) => { if (winner === -1 || winner === i) args.onToken(t); } })
        .then((r) => { if (winner === i) resolve(r); }).catch((e) => { if (e.name !== 'AbortError') errs.push(e); if (++done === batch.length && winner === -1) reject(errs); else if (winner === i) reject([e]); });
    });
  });
}

export async function complete({ system, user, maxTokens = 400, temperature = 0.3, image = null, signal, prefer = 0, task = 'json', small = false }) {
  let text = '';
  const messages = [...(system ? [{ role: 'system', content: system }] : []), { role: 'user', content: user, image }];
  const r = await stream({ messages, maxTokens, temperature, signal, vision: !!image, prefer, task: image ? 'vision' : task, small, onToken: (t) => { text += t; } });
  return { text, provider: r.provider };
}

// Tests every key with the cheapest possible call and reports, in plain words, what is wrong.
export async function testRoutes() {
  await findLocal(true).catch(() => {});
  const out = [];
  for (const a of arms({ all: true })) { // includes keys that are resting after a failure: you want to see those
    if (a.id === 'chromeai' || a.id === 'mine') continue;
    const row = { arm: a.arm, name: a.name, tier: a.tier };
    try {
      const m = await discover(a, true);
      let text = '';
      await attempt(a, { messages: [{ role: 'user', content: 'Reply with the single word: ready' }], maxTokens: 48, temperature: 0, small: true, task: 'test', onToken: (t) => { text += t; } });
      Object.assign(row, { ok: true, model: m.chat, reply: text.trim().slice(0, 20) });
    } catch (e) {
      if (/empty reply/.test(e.message || '')) { Object.assign(row, { ok: true, model: models[a.arm]?.chat, reply: '(thinking model)' }); out.push(row); continue; }
      const cls = e.cls || classifyError(e.status || 0, e.message);
      markFailure(a, e);
      Object.assign(row, { ok: false, cls, help: ERROR_HELP[cls], detail: String(e.message || '').slice(0, 160) });
    }
    out.push(row);
  }
  return out;
}

// ---------- prompting ----------
export function detectMode(q) {
  const s = String(q).toLowerCase();
  if (/```|\b(?:code|bug|error|compile|function|python|c\+\+|java(?:script)?|segfault|leetcode|codeforces|algorithm|complexity)\b/.test(s)) return 'coder';
  if (/\b(?:solve|calculate|compute|prove|find the|derive|integrate|differentiate|how many ways|probability|equation)\b|\d+\s*[-+*/^×÷]\s*\d+/.test(s)) return 'solver';
  if (/\b(?:explain|what is|what are|why|how does|difference between|intuition|meaning of|teach me)\b/.test(s)) return 'teacher';
  if (/\b(?:sad|stressed|tired|bored|lonely|anxious|scared|demotivated|i feel|i'm feeling|can'?t focus|overwhelmed)\b/.test(s)) return 'friend';
  if (/\b(?:idea|brainstorm|invent|imagine|story|poem|creative|design)\b/.test(s)) return 'creative';
  return 'general';
}
const MODE = {
  coder: 'Coding: key insight first, then minimal correct code, then complexity; name one edge case.',
  solver: 'Problem: assumptions in one line, key steps with units, a quick check, then "Answer:" on its own line.',
  teacher: 'Teaching: intuition first with an everyday or Spider-Man analogy, then the precise statement, the common misconception, and ONE check question.',
  friend: 'Friend: acknowledge the feeling in one line, then one small next step.',
  creative: 'Creative: three distinct ideas, boldest last, one line each.',
  general: '',
};
export function systemPrompt({ facts = [], memories = [], profile = '', style = null, q = '', lang = 'en', extra = '' } = {}) {
  const s = settings.get();
  const persona = { coach: 'You are E.V., a direct, demanding, encouraging coach.', professor: 'You are E.V., a patient professor who teaches from first principles.' }[s.persona] || "You are E.V., the user's AI partner, like the suit AI in a Spider-Man film: quick, warm, a little witty, on their side.";
  return [
    persona,
    s.name ? `The user's name is ${s.name}.` : '',
    lang === 'ta' ? 'Reply in Tamil script; keep technical terms in English.' : 'Reply in English.',
    `Spoken replies: answer first, 1 to 3 short sentences${style === 'detailed' ? ' unless detail clearly helps' : ''}; markdown only for code or steps.`,
    MODE[detectMode(q)],
    `Now: ${new Date().toLocaleString()}.`,
    profile ? `Learning profile: ${profile}` : '',
    facts.length ? `Known about the user: ${facts.slice(-12).join(' ')}` : '',
    memories.length ? `Earlier: ${memories.slice(0, 3).join(' | ')}` : '',
    'For device requests you may end with ONE line: ACTION {"type":"open","target":"Spotify"} (types: open, search, play, remind, research, quiz, image, nn).',
    'Never invent facts, numbers or links; say briefly when unsure.',
    extra,
  ].filter(Boolean).join('\n');
}
export function splitAction(text) {
  const m = String(text).match(/(?:^|\n)\s*ACTION\s*(\{[\s\S]*?\})\s*$/);
  if (!m) return { text: String(text).replace(/(?:^|\n)\s*ACTION\b[\s\S]*$/, '').trim(), action: null };
  let action = null;
  try {
    const a = JSON.parse(m[1]);
    const need = { open: ['target'], search: ['query'], play: ['query'], remind: ['text'], research: ['query'], quiz: ['topic'], image: ['prompt'], nn: ['concept'] }[a.type];
    if (need && need.every((k) => typeof a[k] === 'string' && a[k].length < 300)) action = a;
  } catch { /* ignore */ }
  return { text: String(text).slice(0, m.index).trim(), action };
}
export async function deepThink({ q, baseMessages, onStage, onToken, signal }) {
  onStage?.('Planning');
  const plan = await complete({ user: `Question: ${q}\nPrivate notes: goal, key facts, traps, plan. Max 120 words. Do not answer.`, maxTokens: 250, signal, task: detectMode(q) });
  onStage?.('Solving');
  const msgs = baseMessages.map((m, i) => (i === 0 ? { ...m, content: m.content + `\nThink carefully, up to 250 words. Your private plan:\n${plan.text}` } : m));
  let draft = '';
  const r = await stream({ messages: msgs, maxTokens: 650, temperature: 0.3, signal, task: detectMode(q), onToken: (t) => { draft += t; } });
  onStage?.('Verifying');
  const check = await complete({ user: `Question: ${q}\nDraft:\n${draft}\nIf fully correct reply exactly OK, else reply with the corrected complete answer.`, maxTokens: 650, signal, prefer: 1, task: detectMode(q) }).catch(() => ({ text: 'OK' }));
  const final = /^\s*OK\b/.test(check.text) ? draft : check.text;
  onToken?.(final);
  return { text: final, provider: r.provider, revised: final !== draft };
}

// ---------- answers without any AI ----------
export async function instantAnswer(q, timeout = 2500) {
  const signal = AbortSignal.timeout(timeout);
  const topic = q.replace(/^(?:who|what|where|when|which)(?:'s| is| are| was| were)?\s+(?:the\s+|a\s+|an\s+)?|^(?:tell me about|define|meaning of|explain)\s+/i, '').replace(/\?$/, '').trim();
  const ddg = fetch(`https://api.duckduckgo.com/?q=${encodeURIComponent(q)}&format=json&no_html=1&skip_disambig=1&t=ev`, { signal }).then((r) => r.json()).then((j) => {
    const t = j.Answer || j.AbstractText || j.Definition;
    return t ? { text: String(t), source: j.AbstractSource || 'DuckDuckGo', url: j.AbstractURL || j.DefinitionURL } : null;
  }).catch(() => null);
  const wiki = (async () => {
    const s = await fetch(`https://en.wikipedia.org/w/api.php?action=query&list=search&srsearch=${encodeURIComponent(q.replace(/\?$/, ''))}&srlimit=1&format=json&origin=*`, { signal }).then((r) => r.json());
    const title = s?.query?.search?.[0]?.title;
    if (!title) return null;
    const sum = await fetch(`https://en.wikipedia.org/api/rest_v1/page/summary/${encodeURIComponent(title.replace(/ /g, '_'))}`, { signal }).then((r) => r.json());
    if (!sum?.extract) return null;
    return { text: (summarize(sum.extract, { k: 2, query: topic || q }).join(' ') || sum.extract).trim(), source: 'Wikipedia', url: sum.content_urls?.desktop?.page, title };
  })().catch(() => null);
  return Promise.race([ddg, wiki].map((p) => p.then((v) => v || new Promise(() => {}))).concat(new Promise((r) => setTimeout(() => r(null), timeout))));
}

// Like a classic voice assistant: search the web and summarise the top results. Works with no key at all.
export async function offlineAnswer(q) {
  const inst = await instantAnswer(q, 2500);
  if (inst) return { ...inst, mode: 'instant' };
  try {
    const j = await fetch(`${apiBase()}/api/research?source=web&q=${encodeURIComponent(q.slice(0, 180))}`, { signal: AbortSignal.timeout(7000) }).then((r) => r.json());
    const top = (j.results || []).slice(0, 5);
    if (!top.length) return null;
    const text = summarize(top.map((r) => r.snippet).join(' '), { k: 2, query: q }).join(' ') || top[0].snippet;
    return { text, source: 'Web search', url: top[0].url, title: top[0].title, sources: top, mode: 'web' };
  } catch { return null; }
}

// One-line, human explanation of why the AI routes failed.
export function explainFailure(errs) {
  const list = (Array.isArray(errs) ? errs : [errs]).filter(Boolean);
  if (!list.length) return 'No AI route is set up yet.';
  const e = list[0];
  const cls = e.cls || classifyError(e.status || 0, e.message);
  return `${(e.message || '').split(':')[0] || 'AI'}: ${ERROR_HELP[cls] || e.message}.`;
}
