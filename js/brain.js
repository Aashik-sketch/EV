// EV's brain: key pools across free providers, a learning bandit that picks the fastest, racing, automatic fail-over,
// streaming, context-aware prompting, deep think (plan, solve, verify), and keyless answers when nothing else is quick.
import { settings, splitKeys } from './settings.js';
import { ProviderBandit } from './core/bandit.js';
import { summarize } from './core/summarize.js';

const P = {
  groq: { name: 'Groq', kind: 'openai', url: 'https://api.groq.com/openai/v1/chat/completions', host: 'https://api.groq.com', vision: true },
  cerebras: { name: 'Cerebras', kind: 'openai', url: 'https://api.cerebras.ai/v1/chat/completions', host: 'https://api.cerebras.ai' },
  gemini: { name: 'Gemini', kind: 'gemini', url: 'https://generativelanguage.googleapis.com/v1beta/models/', host: 'https://generativelanguage.googleapis.com', vision: true },
  mistral: { name: 'Mistral', kind: 'openai', url: 'https://api.mistral.ai/v1/chat/completions', host: 'https://api.mistral.ai' },
  openrouter: { name: 'OpenRouter', kind: 'openai', url: 'https://openrouter.ai/api/v1/chat/completions', host: 'https://openrouter.ai' },
  anthropic: { name: 'Claude', kind: 'anthropic', url: 'https://api.anthropic.com/v1/messages', host: 'https://api.anthropic.com', vision: true },
  ollama: { name: 'Ollama', kind: 'openai', url: 'http://localhost:11434/v1/chat/completions', host: 'http://localhost:11434', keyless: true },
  pollinations: { name: 'Pollinations', kind: 'openai', url: 'https://text.pollinations.ai/openai', host: 'https://text.pollinations.ai', keyless: true },
};
const PRIOR = { groq: 350, cerebras: 300, gemini: 700, mistral: 800, openrouter: 1200, anthropic: 1100, ollama: 1500, pollinations: 3500 };

const bandit = new ProviderBandit(JSON.parse(localStorage.getItem('ev.bandit') || '{}'));
const saveBandit = () => localStorage.setItem('ev.bandit', JSON.stringify(bandit.toJSON()));

// Every key is its own "arm", so five free Groq keys give five times the daily allowance.
export function arms({ vision = false } = {}) {
  const s = settings.get();
  const list = [];
  for (const id of ['groq', 'cerebras', 'gemini', 'mistral', 'openrouter', 'anthropic']) {
    splitKeys(s.keys[id]).forEach((key, i) => list.push({ arm: `${id}#${i}`, id, ...P[id], key, model: vision && id === 'groq' ? s.models.groqVision : s.models[id] }));
  }
  if (s.useOllama) list.push({ arm: 'ollama', id: 'ollama', ...P.ollama, model: s.models.ollama });
  if (s.usePollinations) list.push({ arm: 'pollinations', id: 'pollinations', ...P.pollinations, model: null });
  for (const a of list) { const st = bandit.stat(a.arm); if (!st.n) st.lat = PRIOR[a.id]; }
  return vision ? list.filter((a) => a.vision) : list;
}
export const hasKeyed = () => arms().some((a) => !a.keyless);
export const providers = arms;
export const visionProvider = () => arms({ vision: true })[0] || null;
export const banditStats = () => bandit.toJSON();

export function warmUp() {
  for (const h of new Set(arms().map((a) => a.host))) {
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
  const body = { contents, generationConfig: gen, ...(sys ? { systemInstruction: { parts: [{ text: sys }] } } : {}) };
  const r = await fetch(`${a.url}${encodeURIComponent(a.model)}:streamGenerateContent?alt=sse`, { method: 'POST', headers: { 'Content-Type': 'application/json', 'x-goog-api-key': a.key }, body: JSON.stringify(body), signal });
  if (!r.ok) throw await httpError(a, r);
  let text = '';
  for await (const d of sse(r)) { try { const t = (JSON.parse(d).candidates?.[0]?.content?.parts || []).map((x) => x.text || '').join(''); if (t) { text += t; onToken(t); } } catch { /* ignore */ } }
  return text;
}

async function callAnthropic(a, { messages, maxTokens, temperature, signal, onToken }) {
  const system = messages.filter((m) => m.role === 'system').map((m) => m.content).join('\n\n');
  const msgs = messages.filter((m) => m.role !== 'system').map((m) => ({ role: m.role, content: m.image ? [{ type: 'image', source: { type: 'base64', media_type: m.image.mime, data: m.image.data } }, { type: 'text', text: m.content }] : m.content }));
  const r = await fetch(a.url, {
    method: 'POST', signal,
    headers: { 'Content-Type': 'application/json', 'x-api-key': a.key, 'anthropic-version': '2023-06-01', 'anthropic-dangerous-direct-browser-access': 'true' },
    body: JSON.stringify({ model: a.model, max_tokens: maxTokens, temperature, system: system || undefined, messages: msgs, stream: true }),
  });
  if (!r.ok) throw await httpError(a, r);
  let text = '';
  for await (const d of sse(r)) { try { const j = JSON.parse(d); const t = j.type === 'content_block_delta' ? j.delta?.text || '' : ''; if (t) { text += t; onToken(t); } } catch { /* ignore */ } }
  return text;
}

const CALL = { openai: callOpenAI, gemini: callGemini, anthropic: callAnthropic };

// Race the best `width` arms; first token wins. If every racer fails, move on to the next arms automatically.
export async function stream({ messages, maxTokens = 380, temperature = 0.5, onToken, onFirst, signal, deep = false, vision = false, prefer = 0, width }) {
  const ranked = bandit.rank(arms({ vision }).map((a) => a.arm));
  const byArm = new Map(arms({ vision }).map((a) => [a.arm, a]));
  let queue = ranked.map((id) => byArm.get(id));
  if (queue.some((a) => !a.keyless)) queue = queue.filter((a) => !a.keyless || a.id === 'ollama').concat(queue.filter((a) => a.id === 'pollinations'));
  if (prefer) queue = [...queue.slice(prefer % Math.max(1, queue.length)), ...queue.slice(0, prefer % Math.max(1, queue.length))];
  const W = width ?? (settings.get().race ? 2 : 1);
  const errors = [];
  while (queue.length) {
    const racers = queue.splice(0, W);
    try { return await race(racers, { messages, maxTokens, temperature, onToken, onFirst, signal, deep }); } catch (e) {
      if (signal?.aborted) throw e;
      errors.push(...(Array.isArray(e) ? e : [e]));
    }
  }
  throw errors.length ? errors : [new Error('No AI provider is configured')];
}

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
          bandit.success(a.arm, ms); saveBandit();
          ctrls.forEach((c, j) => { if (j !== i) c.abort(); });
          args.onFirst?.(a, ms);
        }
        if (winner === i) args.onToken(tok);
      } }).then((text) => {
        if (winner === i) resolve({ provider: a, text });
        else if (winner === -1 && ++settled === cands.length) reject(errors.concat(new Error(a.name + ': empty reply')));
      }).catch((err) => {
        if (err.name !== 'AbortError') { bandit.failure(a.arm, err); saveBandit(); errors.push(err); }
        if (winner === i) reject([err]);
        else if (winner === -1 && ++settled === cands.length) reject(errors);
      });
    });
  });
}

export async function complete({ system, user, maxTokens = 400, temperature = 0.3, image = null, signal, prefer = 0, width = 1 }) {
  let text = '';
  const messages = [...(system ? [{ role: 'system', content: system }] : []), { role: 'user', content: user, image }];
  const r = await stream({ messages, maxTokens, temperature, signal, vision: !!image, prefer, width, onToken: (t) => { text += t; } });
  return { text: r.text || text, provider: r.provider };
}

// ---------- prompting ----------
export function detectMode(q) {
  const s = String(q).toLowerCase();
  if (/```|\b(?:code|bug|error|compile|function|python|c\+\+|java(?:script)?|segfault|leetcode|codeforces|algorithm)\b/.test(s)) return 'coder';
  if (/\b(?:solve|calculate|prove|find the|derive|integrate|differentiate|how many ways)\b/.test(s)) return 'solver';
  if (/\b(?:explain|what is|what are|why|how does|difference between|intuition|meaning of|teach me)\b/.test(s)) return 'teacher';
  if (/\b(?:sad|stressed|tired|bored|lonely|anxious|scared|demotivated|i feel|i am feeling|i'm feeling|can't focus|cant focus)\b/.test(s)) return 'friend';
  if (/\b(?:idea|brainstorm|invent|imagine|story|poem|creative|design)\b/.test(s)) return 'creative';
  return 'general';
}
const MODE = {
  coder: 'Coding mode: state the key insight first, then minimal correct code, then complexity. Point out edge cases.',
  solver: 'Problem mode: think step by step, show the key steps briefly, check the answer (units, a special case), then state it.',
  teacher: 'Teaching mode: give the intuition first with a vivid everyday or Marvel analogy, then the precise version, then ONE short question that checks understanding.',
  friend: 'Friend mode: be warm and real. Acknowledge the feeling in one line, then offer one small, concrete next step. No lectures.',
  creative: 'Creative mode: offer three distinct ideas, the boldest last, each in one line.',
  general: '',
};
const PERSONA = {
  buddy: 'You are E.V., the user\'s AI partner, modelled on the suit AI in a Spider-Man film: quick, warm, a little witty, fiercely on their side. You talk like a smart friend who sits and thinks with them, not like a search engine.',
  coach: 'You are E.V., the user\'s performance coach: direct, demanding, encouraging.',
  professor: 'You are E.V., a brilliant, patient professor who loves first principles.',
};

export function systemPrompt({ facts = [], memories = [], style = null, q = '', lang = 'en', extra = '' } = {}) {
  const s = settings.get();
  const mode = detectMode(q);
  return [
    PERSONA[s.persona] || PERSONA.buddy,
    s.name ? `The user's name is ${s.name}. Use it now and then, not every reply.` : '',
    lang === 'ta' ? 'Reply in Tamil (தமிழ்) script, simply and naturally. Keep technical terms in English.' : 'Reply in English. If the user mixes Tamil words, you may mix a little Tamil back.',
    `Replies are spoken aloud: lead with the answer, keep it to 1 to 3 short sentences${style === 'detailed' ? ' unless more detail clearly helps (this user likes detail)' : ''}, no markdown unless code or steps are requested.`,
    MODE[mode],
    `Local time: ${new Date().toString()}.`,
    facts.length ? `What you know about the user (use when relevant, never recite):\n- ${facts.join('\n- ')}` : '',
    memories.length ? `Relevant moments from earlier conversations:\n- ${memories.join('\n- ')}` : '',
    'If the user asks you to do something on the device, you may end with ONE line: ACTION {"type":"open","target":"Spotify"}. Allowed types: open {target}, search {engine, query}, play {query, on}, remind {text, minutes}, research {query}, quiz {topic}, image {prompt}, nn {concept}. Nothing else.',
    'If unsure of a fact, say so briefly instead of guessing.',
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

// Plan -> solve -> verify. Planner and verifier use different arms so they run on fresh rate limits.
export async function deepThink({ q, baseMessages, onStage, onToken, signal }) {
  onStage?.('Planning');
  const plan = await complete({ user: `Question: ${q}\n\nPrivate notes for yourself: the real goal, key facts or formulas, likely traps, and a step-by-step plan. Max 150 words. Do not answer yet.`, maxTokens: 300, signal, prefer: 1 });
  onStage?.('Solving');
  const msgs = baseMessages.map((m, i) => (i === 0 ? { ...m, content: m.content + `\n\nThink carefully; up to 250 words allowed. Your private plan (do not mention it):\n${plan.text}` } : m));
  let draft = '';
  const r = await stream({ messages: msgs, maxTokens: 700, temperature: 0.3, signal, deep: true, width: 1, onToken: (t) => { draft += t; } });
  draft = r.text || draft;
  onStage?.('Verifying');
  const check = await complete({ user: `Question: ${q}\n\nDraft answer:\n${draft}\n\nCheck for factual, logical or arithmetic mistakes. If fully correct reply exactly: OK\nOtherwise reply with the corrected complete answer only.`, maxTokens: 700, signal, prefer: 2 });
  const final = /^\s*OK\b/.test(check.text) ? draft : check.text;
  onToken?.(final);
  return { text: final, provider: r.provider, revised: final !== draft };
}

// ---------- keyless answers ----------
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
