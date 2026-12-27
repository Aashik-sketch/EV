// EV's brain, router v2. Least expensive adequate intelligence first:
//   L0 rules (in app.js) -> L1 memory/cache -> L2 on-device (Chrome AI, Ollama, your EV-Me model)
//   -> L3 free-quota keys (rotated, learned per task) -> L4 your paid key -> keyless cloud.
// Races two routes only when that saves time, recovers mid-stream failures without repeating text,
// and labels every answer with the route it took.
import { settings, splitKeys } from './settings.js';
import { ProviderBandit } from './core/bandit.js';
import { summarize } from './core/summarize.js';
import { canRace, state as power } from './power.js';
import { at, cancel } from './scheduler.js';

const P = {
  groq: { name: 'Groq', kind: 'openai', url: 'https://api.groq.com/openai/v1/chat/completions', host: 'https://api.groq.com', vision: true, tier: 'Free key' },
  cerebras: { name: 'Cerebras', kind: 'openai', url: 'https://api.cerebras.ai/v1/chat/completions', host: 'https://api.cerebras.ai', tier: 'Free key' },
  gemini: { name: 'Gemini', kind: 'gemini', url: 'https://generativelanguage.googleapis.com/v1beta/models/', host: 'https://generativelanguage.googleapis.com', vision: true, tier: 'Free key' },
  mistral: { name: 'Mistral', kind: 'openai', url: 'https://api.mistral.ai/v1/chat/completions', host: 'https://api.mistral.ai', tier: 'Free key' },
  openrouter: { name: 'OpenRouter', kind: 'openai', url: 'https://openrouter.ai/api/v1/chat/completions', host: 'https://openrouter.ai', tier: 'Free key' },
  anthropic: { name: 'Claude', kind: 'anthropic', url: 'https://api.anthropic.com/v1/messages', host: 'https://api.anthropic.com', vision: true, tier: 'Your key (paid)' },
  chromeai: { name: 'Chrome on-device', kind: 'chromeai', keyless: true, local: true, tier: 'Local' },
  ollama: { name: 'Ollama', kind: 'openai', url: 'http://localhost:11434/v1/chat/completions', host: 'http://localhost:11434', keyless: true, local: true, tier: 'Local' },
  mine: { name: 'EV-Me', kind: 'mine', keyless: true, local: true, tier: 'Local (your model)' },
  pollinations: { name: 'Pollinations', kind: 'openai', url: 'https://text.pollinations.ai/openai', host: 'https://text.pollinations.ai', keyless: true, tier: 'Free (keyless)' },
};
const PRIOR = { groq: 350, cerebras: 300, gemini: 700, mistral: 800, openrouter: 1200, anthropic: 1100, chromeai: 600, ollama: 1500, mine: 400, pollinations: 3500 };

const bandit = new ProviderBandit(JSON.parse(localStorage.getItem('ev.bandit') || '{}'));
const saveBandit = () => localStorage.setItem('ev.bandit', JSON.stringify(bandit.toJSON()));
let chromeAI = 'unknown', pollinationsAt = 0;

export async function probeLocal() {
  try { chromeAI = self.LanguageModel ? await self.LanguageModel.availability() : 'unavailable'; } catch { chromeAI = 'unavailable'; }
  return { chromeAI };
}
export const chromeAIStatus = () => chromeAI;

export function arms({ vision = false } = {}) {
  const s = settings.get();
  const list = [];
  for (const id of ['groq', 'cerebras', 'gemini', 'mistral', 'openrouter', 'anthropic']) {
    splitKeys(s.keys[id]).forEach((key, i) => list.push({ arm: `${id}#${i}`, id, ...P[id], key, model: vision && id === 'groq' ? s.models.groqVision : s.models[id] }));
  }
  if (s.useChromeAI && chromeAI === 'available' && !vision) list.push({ arm: 'chromeai', id: 'chromeai', ...P.chromeai });
  if (s.useOllama) list.push({ arm: 'ollama', id: 'ollama', ...P.ollama, model: s.models.ollama });
  if (s.useOwnModel && !vision) list.push({ arm: 'mine', id: 'mine', ...P.mine });
  if (s.usePollinations && Date.now() - pollinationsAt > 46e3) list.push({ arm: 'pollinations', id: 'pollinations', ...P.pollinations, model: null });
  for (const a of list) { const st = bandit.stat(a.arm); if (!st.n) st.lat = PRIOR[a.id]; }
  return power.online === false ? list.filter((a) => a.local) : vision ? list.filter((a) => a.vision) : list;
}
export const hasKeyed = () => arms().some((a) => !a.keyless);
export const providers = arms;
export const visionProvider = () => arms({ vision: true })[0] || null;
export const banditStats = () => bandit.toJSON();

export function warmUp() {
  for (const h of new Set(arms().map((a) => a.host).filter(Boolean))) {
    if (document.querySelector(`link[rel=preconnect][href="${h}"]`)) continue;
    document.head.append(Object.assign(document.createElement('link'), { rel: 'preconnect', href: h, crossOrigin: 'anonymous' }));
  }
}

class HttpError extends Error { constructor(name, status, msg, retryAfter) { super(`${name}: ${msg}`); this.status = status; this.retryAfter = retryAfter; } }
async function httpError(a, r) {
  let msg = '';
  try { const t = await r.text(); msg = JSON.parse(t).error?.message || t.slice(0, 140); } catch { /* ignore */ }
  if (r.status === 401 || r.status === 403) msg = 'key rejected';
  if (r.status === 402 || r.status === 429) msg = 'rate limited';
  return new HttpError(a.name, r.status, msg || 'HTTP ' + r.status, r.headers.get('retry-after'));
}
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
const imgPart = (m) => [{ type: 'text', text: m.content }, { type: 'image_url', image_url: { url: `data:${m.image.mime};base64,${m.image.data}` } }];

async function callOpenAI(a, { messages, maxTokens, temperature, signal, onToken }) {
  const headers = { 'Content-Type': 'application/json' };
  if (a.key) headers.Authorization = 'Bearer ' + a.key;
  if (a.id === 'openrouter') { headers['HTTP-Referer'] = location.origin; headers['X-Title'] = 'EV'; }
  if (a.id === 'pollinations') pollinationsAt = Date.now();
  const body = { messages: messages.map((m) => ({ role: m.role, content: m.image ? imgPart(m) : m.content })), stream: true, max_tokens: maxTokens, temperature };
  if (a.model) body.model = a.model;
  const r = await fetch(a.url, { method: 'POST', headers, body: JSON.stringify(body), signal });
  if (!r.ok) throw await httpError(a, r);
  if (!(r.headers.get('content-type') || '').includes('event-stream')) {
    const raw = await r.text();
    let t = raw;
    try { t = JSON.parse(raw).choices?.[0]?.message?.content ?? raw; } catch { /* plain text */ }
    if (t) onToken(t);
    return t;
  }
  let text = '';
  for await (const d of sse(r)) {
    if (d === '[DONE]') break;
    try { const t = JSON.parse(d).choices?.[0]?.delta?.content || ''; if (t) { text += t; onToken(t); } } catch { /* keep-alive */ }
  }
  return text;
}
async function callGemini(a, { messages, maxTokens, temperature, signal, onToken, deep }) {
  const sys = messages.filter((m) => m.role === 'system').map((m) => m.content).join('\n\n');
  const contents = messages.filter((m) => m.role !== 'system').map((m) => ({ role: m.role === 'assistant' ? 'model' : 'user', parts: m.image ? [{ text: m.content }, { inline_data: { mime_type: m.image.mime, data: m.image.data } }] : [{ text: m.content }] }));
  const gen = { maxOutputTokens: maxTokens + (deep ? 2048 : 0), temperature };
  if (/flash/.test(a.model)) gen.thinkingConfig = { thinkingBudget: deep ? 2048 : 0 };
  const r = await fetch(`${a.url}${encodeURIComponent(a.model)}:streamGenerateContent?alt=sse`, { method: 'POST', signal, headers: { 'Content-Type': 'application/json', 'x-goog-api-key': a.key }, body: JSON.stringify({ contents, generationConfig: gen, ...(sys ? { systemInstruction: { parts: [{ text: sys }] } } : {}) }) });
  if (!r.ok) throw await httpError(a, r);
  let text = '';
  for await (const d of sse(r)) { try { const t = (JSON.parse(d).candidates?.[0]?.content?.parts || []).map((x) => x.text || '').join(''); if (t) { text += t; onToken(t); } } catch { /* ignore */ } }
  return text;
}
async function callAnthropic(a, { messages, maxTokens, temperature, signal, onToken }) {
  const system = messages.filter((m) => m.role === 'system').map((m) => m.content).join('\n\n');
  const msgs = messages.filter((m) => m.role !== 'system').map((m) => ({ role: m.role, content: m.image ? [{ type: 'image', source: { type: 'base64', media_type: m.image.mime, data: m.image.data } }, { type: 'text', text: m.content }] : m.content }));
  const r = await fetch(a.url, { method: 'POST', signal, headers: { 'Content-Type': 'application/json', 'x-api-key': a.key, 'anthropic-version': '2023-06-01', 'anthropic-dangerous-direct-browser-access': 'true' }, body: JSON.stringify({ model: a.model, max_tokens: maxTokens, temperature, system: system || undefined, messages: msgs, stream: true }) });
  if (!r.ok) throw await httpError(a, r);
  let text = '';
  for await (const d of sse(r)) { try { const j = JSON.parse(d); const t = j.type === 'content_block_delta' ? j.delta?.text || '' : ''; if (t) { text += t; onToken(t); } } catch { /* ignore */ } }
  return text;
}
// Chrome's built-in model (Gemini Nano): on-device, free, no network. The session is released after each answer.
async function callChromeAI(a, { messages, signal, onToken }) {
  const sys = messages.filter((m) => m.role === 'system').map((m) => m.content).join('\n\n').slice(0, 3500);
  const hist = messages.filter((m) => m.role !== 'system');
  const last = hist.pop();
  const session = await self.LanguageModel.create({ initialPrompts: [{ role: 'system', content: sys }, ...hist.slice(-6).map((m) => ({ role: m.role, content: m.content.slice(0, 800) }))], signal });
  try {
    let text = '';
    for await (const chunk of session.promptStreaming(last.content, { signal })) {
      const t = chunk.startsWith(text) && text ? chunk.slice(text.length) : chunk;
      if (t) { text += t; onToken(t); }
    }
    return text;
  } finally { session.destroy(); }
}
// Your EV-Me model runs in a worker; the worker is shut down 2 minutes after the last answer to free memory.
let mineWorker = null;
function callMine(a, { messages, signal, onToken }) {
  mineWorker ||= new Worker(new URL('./ownmodel/worker.js', import.meta.url), { type: 'module' });
  cancel('mine-unload');
  const prompt = messages.filter((m) => m.role === 'user').pop()?.content || '';
  return new Promise((resolve, reject) => {
    let sent = '';
    const onMsg = (e) => {
      const m = e.data;
      if (m.type === 'text') { const t = m.text.slice(sent.length); sent = m.text; if (t) onToken(t); }
      if (m.type === 'done') { mineWorker.removeEventListener('message', onMsg); at('mine-unload', Date.now() + 120e3, () => { mineWorker?.terminate(); mineWorker = null; }); resolve(sent); }
      if (m.type === 'error') { mineWorker.removeEventListener('message', onMsg); reject(new Error('EV-Me: ' + m.error)); }
    };
    mineWorker.addEventListener('message', onMsg);
    signal?.addEventListener('abort', () => { mineWorker?.terminate(); mineWorker = null; reject(new DOMException('aborted', 'AbortError')); });
    mineWorker.postMessage({ cmd: 'generate', prompt, base: new URL('../models/', import.meta.url).href });
  });
}
const CALL = { openai: callOpenAI, gemini: callGemini, anthropic: callAnthropic, chromeai: callChromeAI, mine: callMine };

function race(cands, args) {
  return new Promise((resolve, reject) => {
    let winner = -1, settled = 0;
    const errors = [], ctrls = cands.map(() => new AbortController());
    cands.forEach((a, i) => {
      const t0 = performance.now();
      const signal = args.signal ? AbortSignal.any([args.signal, ctrls[i].signal]) : ctrls[i].signal;
      CALL[a.kind](a, { ...args, signal, onToken: (tok) => {
        if (winner === -1) {
          winner = i;
          const ms = Math.round(performance.now() - t0);
          bandit.successFor(args.task, a.arm, ms); saveBandit();
          ctrls.forEach((c, j) => { if (j !== i) c.abort(); });
          args.onFirst?.(a, ms);
        }
        if (winner === i) args.onToken(tok);
      } }).then((text) => {
        if (winner === i) resolve({ provider: a, text });
        else if (winner === -1 && ++settled === cands.length) reject(errors.concat(new Error(a.name + ': empty reply')));
      }).catch((err) => {
        if (err.name !== 'AbortError') { bandit.failureFor(args.task, a.arm, err); saveBandit(); errors.push(err); }
        if (winner === i) reject([err]);
        else if (winner === -1 && ++settled === cands.length) reject(errors);
      });
    });
  });
}

function order(task, vision) {
  const list = arms({ vision });
  const byArm = new Map(list.map((a) => [a.arm, a]));
  const ranked = bandit.rankFor(task, list.map((a) => a.arm)).map((id) => byArm.get(id));
  const keyed = ranked.filter((a) => !a.keyless), local = ranked.filter((a) => a.local && a.id !== 'mine');
  const tail = [...ranked.filter((a) => a.id === 'pollinations'), ...ranked.filter((a) => a.id === 'mine')];
  return keyed.length ? [...keyed, ...local, ...tail] : [...local, ...tail];
}

// Streams an answer. If the answering route fails mid-stream, the next route continues from where it stopped.
export async function stream({ messages, maxTokens = 380, temperature = 0.5, onToken, onFirst, signal, deep = false, vision = false, prefer = 0, width, task = 'general' }) {
  let queue = order(task, vision);
  if (prefer && queue.length > 1) { const k = prefer % queue.length; queue = [...queue.slice(k), ...queue.slice(0, k)]; }
  let W = width ?? (settings.get().race && canRace() && queue[0] && bandit.shouldRace(queue[0].arm) ? 2 : 1);
  let emitted = '', resumed = 0;
  const errors = [];
  while (queue.length) {
    const racers = queue.splice(0, W);
    const msgs = emitted ? [...messages, { role: 'assistant', content: emitted }, { role: 'user', content: 'Your reply was cut off. Continue exactly where it stopped. Do not repeat anything.' }] : messages;
    try {
      const r = await race(racers, { messages: msgs, maxTokens, temperature, signal, deep, task, onFirst: emitted ? undefined : onFirst, onToken: (t) => { emitted += t; onToken(t); } });
      return { provider: r.provider, text: emitted, resumed };
    } catch (e) {
      if (signal?.aborted) throw e;
      errors.push(...(Array.isArray(e) ? e : [e]));
      if (emitted) resumed++;
      W = 1;
    }
  }
  throw errors.length ? errors : [new Error('No AI route is available')];
}

export async function complete({ system, user, maxTokens = 400, temperature = 0.3, image = null, signal, prefer = 0, width = 1, task = 'json' }) {
  let text = '';
  const messages = [...(system ? [{ role: 'system', content: system }] : []), { role: 'user', content: user, image }];
  const r = await stream({ messages, maxTokens, temperature, signal, vision: !!image, prefer, width, task: image ? 'vision' : task, onToken: (t) => { text += t; } });
  return { text: r.text || text, provider: r.provider };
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
  coder: 'Coding: state the key insight first, then minimal correct code, then time and space complexity. Name one edge case and how the code handles it.',
  solver: 'Problem solving: list assumptions in one line, show the key steps briefly with units, check the result (units, a special or limiting case), then state the final answer on its own line starting "Answer:".',
  teacher: 'Teaching: intuition first with a vivid everyday or Spider-Man analogy, then the precise statement, then the most common misconception, then ONE short question that checks understanding.',
  friend: 'Friend: acknowledge the feeling in one line, then one small concrete next step. No lectures.',
  creative: 'Creative: three distinct ideas, boldest last, one line each.',
  general: '',
};
const PERSONA = {
  buddy: "You are E.V., the user's AI partner, modelled on the suit AI in a Spider-Man film: quick, warm, a little witty, fiercely on their side. You think with them like a smart friend.",
  coach: "You are E.V., the user's performance coach: direct, demanding, encouraging.",
  professor: 'You are E.V., a brilliant, patient professor who teaches from first principles.',
};

export function systemPrompt({ facts = [], memories = [], profile = '', style = null, q = '', lang = 'en', extra = '' } = {}) {
  const s = settings.get();
  return [
    PERSONA[s.persona] || PERSONA.buddy,
    s.name ? `The user's name is ${s.name}. Use it now and then.` : '',
    lang === 'ta' ? 'Reply in Tamil (தமிழ்) script, simply and naturally. Keep technical terms in English.' : 'Reply in English. If the user mixes in Tamil words, you may mix a little Tamil back.',
    `Replies are spoken aloud: lead with the answer, 1 to 3 short sentences${style === 'detailed' ? ' unless more detail clearly helps' : ''}; no markdown unless code or steps are requested.`,
    MODE[detectMode(q)],
    `Local time: ${new Date().toString()}.`,
    profile ? `Learning profile (adapt difficulty and examples to it):\n${profile}` : '',
    facts.length ? `What you know about the user (use when relevant, never recite):\n- ${facts.join('\n- ')}` : '',
    memories.length ? `Relevant earlier moments:\n- ${memories.join('\n- ')}` : '',
    'If the user asks you to do something on the device, you may end with ONE line: ACTION {"type":"open","target":"Spotify"}. Allowed types: open {target}, search {engine, query}, play {query, on}, remind {text, minutes}, research {query}, quiz {topic}, image {prompt}, nn {concept}. Nothing else.',
    'Never invent facts, numbers, citations or links. If unsure, say so in a few words.',
    extra,
  ].filter(Boolean).join('\n\n');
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

// Plan -> solve -> verify, each step on a different route so they draw on separate quotas.
export async function deepThink({ q, baseMessages, onStage, onToken, signal }) {
  onStage?.('Planning');
  const plan = await complete({ user: `Question: ${q}\n\nPrivate notes: the real goal, key facts or formulas, likely traps, and a step-by-step plan. Max 150 words. Do not answer yet.`, maxTokens: 300, signal, prefer: 1, task: detectMode(q) });
  onStage?.('Solving');
  const msgs = baseMessages.map((m, i) => (i === 0 ? { ...m, content: m.content + `\n\nThink carefully; up to 250 words. Your private plan (do not mention it):\n${plan.text}` } : m));
  let draft = '';
  const r = await stream({ messages: msgs, maxTokens: 700, temperature: 0.3, signal, deep: true, width: 1, task: detectMode(q), onToken: (t) => { draft += t; } });
  draft = r.text || draft;
  onStage?.('Verifying');
  const check = await complete({ user: `Question: ${q}\n\nDraft answer:\n${draft}\n\nCheck for factual, logical or arithmetic mistakes. If fully correct reply exactly: OK\nOtherwise reply with the corrected complete answer only.`, maxTokens: 700, signal, prefer: 2, task: detectMode(q) });
  const final = /^\s*OK\b/.test(check.text) ? draft : check.text;
  onToken?.(final);
  return { text: final, provider: r.provider, revised: final !== draft };
}

// ---------- keyless instant answers ----------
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
    const best = summarize(sum.extract, { k: 2, query: topic || q });
    return { text: (best.join(' ') || sum.extract).trim(), source: 'Wikipedia', url: sum.content_urls?.desktop?.page, title };
  })().catch(() => null);
  return Promise.race([ddg, wiki].map((p) => p.then((v) => v || new Promise(() => {}))).concat(new Promise((r) => setTimeout(() => r(null), timeout))));
}
