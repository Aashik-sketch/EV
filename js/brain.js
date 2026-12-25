// The brain: provider racing, streaming, instant answers, deep-think mode and the ACTION protocol.
import { settings } from './settings.js';

const PROVIDERS = {
  groq: { name: 'Groq', kind: 'openai', url: 'https://api.groq.com/openai/v1/chat/completions', host: 'https://api.groq.com', speed: 1 },
  gemini: { name: 'Gemini', kind: 'gemini', url: 'https://generativelanguage.googleapis.com/v1beta/models/', host: 'https://generativelanguage.googleapis.com', speed: 2 },
  openrouter: { name: 'OpenRouter', kind: 'openai', url: 'https://openrouter.ai/api/v1/chat/completions', host: 'https://openrouter.ai', speed: 3 },
  ollama: { name: 'Ollama (local)', kind: 'openai', url: 'http://localhost:11434/v1/chat/completions', host: 'http://localhost:11434', speed: 4, keyless: true },
  pollinations: { name: 'Pollinations (free)', kind: 'openai', url: 'https://text.pollinations.ai/openai', host: 'https://text.pollinations.ai', speed: 5, keyless: true },
};

// The keyless provider allows one request per ~45 s per IP. Skip it during the cooldown instead of waiting for a 429.
let pollinationsAt = 0;
export const pollinationsReady = () => Date.now() - pollinationsAt > 46e3;

export function providers() {
  const s = settings.get();
  const list = [];
  for (const id of ['groq', 'gemini', 'openrouter']) if (s.keys[id]) list.push({ id, ...PROVIDERS[id], key: s.keys[id], model: s.models[id] });
  if (s.useOllama) list.push({ id: 'ollama', ...PROVIDERS.ollama, model: s.models.ollama });
  if (s.usePollinations && pollinationsReady()) list.push({ id: 'pollinations', ...PROVIDERS.pollinations, model: null });
  return list;
}
export const hasKeyed = () => providers().some((p) => !p.keyless);
export const visionProvider = () => providers().find((p) => p.id === 'gemini' || p.id === 'groq') || null;

// Open TCP+TLS connections early (e.g. while the user is still speaking) so the first token comes sooner.
export function warmUp() {
  for (const p of providers()) {
    document.querySelector(`link[data-warm="${p.id}"]`)?.remove();
    const l = document.createElement('link');
    l.rel = 'preconnect'; l.href = p.host; l.crossOrigin = 'anonymous'; l.dataset.warm = p.id;
    document.head.append(l);
  }
}

class HttpError extends Error {
  constructor(provider, status, msg, retryAfter) { super(`${provider}: ${msg || 'HTTP ' + status}`); this.status = status; this.retryAfter = retryAfter; }
}
async function httpError(p, r) {
  let msg = '';
  try { const t = await r.text(); msg = (JSON.parse(t).error?.message) || t.slice(0, 160); } catch { /* ignore */ }
  if (r.status === 401 || r.status === 403) msg = 'the API key was rejected';
  if (r.status === 402 || r.status === 429) msg = 'rate limit reached' + (r.headers.get('retry-after') ? `, retry in ${r.headers.get('retry-after')} s` : '');
  return new HttpError(p.name, r.status, msg, r.headers.get('retry-after'));
}

async function* sse(resp) {
  const reader = resp.body.getReader();
  const dec = new TextDecoder();
  let buf = '';
  for (;;) {
    const { value, done } = await reader.read();
    if (done) break;
    buf += dec.decode(value, { stream: true });
    let i;
    while ((i = buf.indexOf('\n')) >= 0) {
      const line = buf.slice(0, i).trim();
      buf = buf.slice(i + 1);
      if (line.startsWith('data:')) yield line.slice(5).trim();
    }
  }
  if (buf.trim().startsWith('data:')) yield buf.trim().slice(5).trim();
}

function toOpenAIContent(m) {
  if (!m.image) return m.content;
  return [{ type: 'text', text: m.content }, { type: 'image_url', image_url: { url: `data:${m.image.mime};base64,${m.image.data}` } }];
}

async function callOpenAI(p, { messages, maxTokens, temperature, signal, onToken, model }) {
  const headers = { 'Content-Type': 'application/json' };
  if (p.key) headers.Authorization = 'Bearer ' + p.key;
  if (p.id === 'openrouter') { headers['HTTP-Referer'] = location.origin; headers['X-Title'] = 'JARVIS'; }
  const body = { messages: messages.map((m) => ({ role: m.role, content: toOpenAIContent(m) })), stream: true, max_tokens: maxTokens, temperature };
  if (model || p.model) body.model = model || p.model;
  const r = await fetch(p.url, { method: 'POST', headers, body: JSON.stringify(body), signal });
  if (!r.ok) throw await httpError(p, r);
  const ct = r.headers.get('content-type') || '';
  if (!ct.includes('event-stream')) {
    const raw = await r.text();
    let t = raw;
    try { t = JSON.parse(raw).choices?.[0]?.message?.content ?? raw; } catch { /* plain text */ }
    if (t) onToken(t);
    return t;
  }
  let text = '';
  for await (const data of sse(r)) {
    if (data === '[DONE]') break;
    try {
      const t = JSON.parse(data).choices?.[0]?.delta?.content || '';
      if (t) { text += t; onToken(t); }
    } catch { /* keep-alive or partial line */ }
  }
  return text;
}

async function callGemini(p, { messages, maxTokens, temperature, signal, onToken, model, deep }) {
  const sys = messages.filter((m) => m.role === 'system').map((m) => m.content).join('\n\n');
  const contents = messages.filter((m) => m.role !== 'system').map((m) => ({
    role: m.role === 'assistant' ? 'model' : 'user',
    parts: m.image ? [{ text: m.content }, { inline_data: { mime_type: m.image.mime, data: m.image.data } }] : [{ text: m.content }],
  }));
  const mdl = model || p.model;
  const gen = { maxOutputTokens: maxTokens + (deep ? 2048 : 0), temperature };
  if (/flash/.test(mdl)) gen.thinkingConfig = { thinkingBudget: deep ? 2048 : 0 }; // zero thinking = fastest first token
  const body = { contents, generationConfig: gen };
  if (sys) body.systemInstruction = { parts: [{ text: sys }] };
  const r = await fetch(`${p.url}${encodeURIComponent(mdl)}:streamGenerateContent?alt=sse`, {
    method: 'POST', headers: { 'Content-Type': 'application/json', 'x-goog-api-key': p.key }, body: JSON.stringify(body), signal,
  });
  if (!r.ok) throw await httpError(p, r);
  let text = '';
  for await (const data of sse(r)) {
    try {
      const t = (JSON.parse(data).candidates?.[0]?.content?.parts || []).map((x) => x.text || '').join('');
      if (t) { text += t; onToken(t); }
    } catch { /* ignore */ }
  }
  return text;
}

function call(p, args) {
  if (p.id === 'pollinations') pollinationsAt = Date.now();
  return p.kind === 'gemini' ? callGemini(p, args) : callOpenAI(p, args);
}

// Run several providers at once; the first one to produce a token wins and the rest are cancelled.
function race(cands, args) {
  return new Promise((resolve, reject) => {
    let winner = -1, failed = 0;
    const errors = [];
    const ctrls = cands.map(() => new AbortController());
    cands.forEach((p, i) => {
      const t0 = performance.now();
      const signal = args.signal ? AbortSignal.any([args.signal, ctrls[i].signal]) : ctrls[i].signal;
      call(p, {
        ...args, signal,
        onToken: (tok) => {
          if (winner === -1) {
            winner = i;
            ctrls.forEach((c, j) => { if (j !== i) c.abort(); });
            args.onFirst?.(p, Math.round(performance.now() - t0));
          }
          if (winner === i) args.onToken(tok);
        },
      }).then((text) => {
        if (winner === i) resolve({ provider: p, text });
        else if (winner === -1) { errors.push(new Error(p.name + ': empty reply')); if (++failed === cands.length) reject(errors); }
      }).catch((err) => {
        if (winner === i) reject([err]);
        else if (winner === -1 && err.name !== 'AbortError') { errors.push(err); if (++failed === cands.length) reject(errors); }
        else if (winner === -1 && ++failed === cands.length) reject(errors);
      });
    });
  });
}

function pickRacers(kind = 'text') {
  let list = providers();
  if (kind === 'vision') { const v = visionProvider(); return v ? [{ ...v, model: v.id === 'groq' ? settings.get().models.groqVision : v.model }] : []; }
  if (list.some((p) => !p.keyless)) list = list.filter((p) => !p.keyless || p.id === 'ollama');
  list.sort((a, b) => a.speed - b.speed);
  return settings.get().race ? list.slice(0, 2) : list.slice(0, 1);
}

export function systemPrompt({ facts = [], memories = [], style = null, extra = '' } = {}) {
  const s = settings.get();
  const who = s.name ? `${s.name}'s` : "the user's";
  return [
    `You are J.A.R.V.I.S., ${who} personal AI assistant, modelled on Tony Stark's JARVIS: calm, precise, quietly witty, always useful. Address the user as ${s.name || 'sir'} occasionally, not in every reply.`,
    `Your replies are read aloud. Lead with the answer. Default to one to three short sentences${style === 'detailed' ? '; this user prefers more detail when it helps' : ''}. No preamble, no filler, no markdown unless the user asks for code, steps or a list.`,
    `Current local time: ${new Date().toString()}.`,
    facts.length ? `Facts you have learned about the user (use them when relevant, never list them unprompted):\n- ${facts.join('\n- ')}` : '',
    memories.length ? `Possibly relevant snippets from earlier conversations:\n- ${memories.join('\n- ')}` : '',
    'When the user asks you to do something on the device, you may end with ONE line: ACTION {"type":"open","target":"Spotify"}. Allowed types: open {target}, search {engine: google|youtube|github, query}, play {query, on: youtube|spotify}, remind {text, minutes}, research {query}, nn {concept}. Never use ACTION for anything else.',
    'If you are unsure of a fact, say so in a few words instead of guessing.',
    extra,
  ].filter(Boolean).join('\n\n');
}

export function splitAction(text) {
  const m = String(text).match(/(?:^|\n)\s*ACTION\s*(\{[\s\S]*?\})\s*$/);
  if (!m) return { text: String(text).replace(/(?:^|\n)\s*ACTION\b[\s\S]*$/, '').trim(), action: null };
  let action = null;
  try {
    const a = JSON.parse(m[1]);
    const ok = { open: ['target'], search: ['query'], play: ['query'], remind: ['text'], research: ['query'], nn: ['concept'] }[a.type];
    if (ok && ok.every((k) => typeof a[k] === 'string' && a[k].length < 300)) action = a;
  } catch { /* ignore malformed */ }
  return { text: String(text).slice(0, m.index).trim(), action };
}

export async function stream({ messages, maxTokens = 350, temperature = 0.5, onToken, onFirst, signal, deep = false, kind = 'text' }) {
  const racers = pickRacers(kind);
  if (!racers.length) throw [new Error('No AI provider is configured')];
  return race(racers, { messages, maxTokens, temperature, onToken, onFirst, signal, deep });
}

export async function complete({ system, user, maxTokens = 400, temperature = 0.3, image = null, signal }) {
  let text = '';
  const messages = [...(system ? [{ role: 'system', content: system }] : []), { role: 'user', content: user, image }];
  const r = await stream({ messages, maxTokens, temperature, signal, kind: image ? 'vision' : 'text', onToken: (t) => { text += t; } });
  return { text: r.text || text, provider: r.provider };
}

// Plan -> solve -> verify. Three fast calls instead of one slow one.
export async function deepThink({ q, baseMessages, onStage, onToken, signal }) {
  onStage?.('Planning');
  const plan = await complete({ user: `Question: ${q}\n\nWrite brief private notes for yourself: the real goal, key facts or formulas, likely pitfalls, and a step-by-step plan. At most 150 words. Do not answer yet.`, maxTokens: 300, signal });
  onStage?.('Solving');
  const msgs = baseMessages.map((m, i) => (i === 0 ? { ...m, content: m.content + `\n\nThink carefully. You may use up to 250 words for this answer. Private notes from your planning step (do not mention them):\n${plan.text}` } : m));
  let draft = '';
  const r = await stream({ messages: msgs, maxTokens: 700, temperature: 0.3, signal, deep: true, onToken: (t) => { draft += t; } });
  draft = r.text || draft;
  onStage?.('Verifying');
  const check = await complete({ user: `Question: ${q}\n\nDraft answer:\n${draft}\n\nCheck the draft for factual, logical or arithmetic mistakes. If it is fully correct reply with exactly: OK\nOtherwise reply with the corrected complete answer only.`, maxTokens: 700, signal });
  const final = /^\s*OK\b/.test(check.text) ? draft : check.text;
  onToken?.(final);
  return { text: final, provider: r.provider, revised: final !== draft };
}

// Free, keyless, fast facts: DuckDuckGo Instant Answer and Wikipedia, raced in parallel.
export async function instantAnswer(q, timeout = 2500) {
  const signal = AbortSignal.timeout(timeout);
  const topic = q.replace(/^(?:who|what|where|when|which)(?:'s| is| are| was| were)?\s+(?:the\s+|a\s+|an\s+)?|^(?:tell me about|define|meaning of|explain)\s+/i, '').replace(/\?$/, '').trim();
  const ddg = fetch(`https://api.duckduckgo.com/?q=${encodeURIComponent(q)}&format=json&no_html=1&skip_disambig=1&t=jarvis`, { signal })
    .then((r) => r.json()).then((j) => {
      const t = j.Answer || j.AbstractText || j.Definition;
      return t ? { text: String(t), source: j.AbstractSource || 'DuckDuckGo', url: j.AbstractURL || j.DefinitionURL || `https://duckduckgo.com/?q=${encodeURIComponent(q)}` } : null;
    }).catch(() => null);
  const wiki = (async () => {
    const s = await fetch(`https://en.wikipedia.org/w/api.php?action=query&list=search&srsearch=${encodeURIComponent(q.replace(/\?$/, ''))}&srlimit=1&format=json&origin=*`, { signal }).then((r) => r.json());
    const title = s?.query?.search?.[0]?.title;
    if (!title) return null;
    const sum = await fetch(`https://en.wikipedia.org/api/rest_v1/page/summary/${encodeURIComponent(title.replace(/ /g, '_'))}`, { signal }).then((r) => r.json());
    if (!sum?.extract) return null;
    // Pick the sentences that share the most words with the question, keeping the article's first sentence as context.
    const sentences = sum.extract.match(/[^.!?]+[.!?]+(?:\s|$)/g) || [sum.extract];
    const words = new Set(topic.toLowerCase().match(/[a-z0-9]{3,}/g) || []);
    const score = (t) => (t.toLowerCase().match(/[a-z0-9]{3,}/g) || []).filter((w) => words.has(w) || [...words].some((x) => x.length > 5 && w.startsWith(x.slice(0, 5)))).length;
    const best = sentences.slice(1).map((t, i) => ({ t, i, s: score(t) })).sort((a, b) => b.s - a.s)[0];
    const text = best && best.s > score(sentences[0]) ? best.t : sentences.slice(0, 2).join(' ');
    return { text: text.trim(), source: 'Wikipedia', url: sum.content_urls?.desktop?.page, title };
  })().catch(() => null);
  const first = await Promise.race([ddg, wiki].map((p) => p.then((v) => v || new Promise(() => {}))).concat(new Promise((r) => setTimeout(() => r(null), timeout))));
  return first;
}
