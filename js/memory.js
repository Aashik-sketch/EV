// Memory in IndexedDB, governed by the trust kernel: redaction before storage, a memory mode the user picks,
// automatic expiry, consented facts only, compact learning evidence, and complete erasure including derived data.
import { BM25 } from './core/bm25.js';
import { redact, keepsMessages, keepsEvidence, retentionMs, mayInfer } from './privacy.js';

const DB = 'ev';
const STORES = ['messages', 'facts', 'notes', 'reminders', 'kv', 'cache', 'evidence'];
let db = null;
const index = new BM25();
const session = [];
let seq = 0;

function open() {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB, 2);
    req.onupgradeneeded = () => {
      for (const s of STORES) if (!req.result.objectStoreNames.contains(s)) req.result.createObjectStore(s, { keyPath: 'id', autoIncrement: !['kv', 'cache', 'evidence'].includes(s) });
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}
const req2p = (r) => new Promise((res, rej) => { r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error); });
function tx(store, mode, fn) {
  return new Promise((resolve, reject) => {
    const t = db.transaction(store, mode);
    let result;
    Promise.resolve(fn(t.objectStore(store))).then((r) => { result = r; });
    t.oncomplete = () => resolve(result);
    t.onerror = () => reject(t.error);
  });
}
const all = (store) => tx(store, 'readonly', (s) => req2p(s.getAll()));
const put = (store, v) => tx(store, 'readwrite', (s) => req2p(s.put(v)));
const del = (store, id) => tx(store, 'readwrite', (s) => req2p(s.delete(id)));
const count = (store) => tx(store, 'readonly', (s) => req2p(s.count()));
const normQ = (q) => String(q).toLowerCase().replace(/[^a-z0-9\u0B80-\u0BFF ]/g, '').replace(/\s+/g, ' ').trim();

export const memory = {
  facts: [],
  count: 0,
  async init() {
    db = await open();
    const cutoff = Date.now() - retentionMs();
    const msgs = await all('messages');
    const expired = msgs.filter((m) => !keepsMessages() || m.ts < cutoff);
    if (expired.length) await tx('messages', 'readwrite', (st) => Promise.all(expired.map((m) => req2p(st.delete(m.id)))));
    const keep = msgs.filter((m) => !expired.includes(m));
    for (const m of keep.slice(-3000)) index.add('m' + m.id, m.text, { kind: 'msg', role: m.role, ts: m.ts });
    this.facts = await all('facts');
    for (const f of this.facts) index.add('f' + f.id, f.text, { kind: 'fact', ts: f.ts });
    this.count = keep.length;
  },

  // Chat turns: redacted always; stored on disk only in "full" memory mode, otherwise kept for this session.
  async addMessage(role, text, extra = {}) {
    const rec = { role, text: redact(String(text)).slice(0, 8000), ts: Date.now(), ...extra };
    session.push({ role, content: rec.text });
    if (session.length > 24) session.shift();
    let id;
    if (keepsMessages()) { id = 'm' + (await put('messages', rec)); this.count++; } else id = 's' + ++seq;
    index.add(id, rec.text, { kind: 'msg', role, ts: rec.ts });
    return id;
  },
  history(n = 8) { return session.slice(-n - 1, -1).map((m) => ({ ...m, content: m.content.slice(0, 700) })); },

  relevant(query, k = 4) {
    const since = Date.now() - 90e3;
    return index.search(query, k + 4, (_, m) => m.kind === 'fact' || m.ts < since).filter((r) => r.score > 1.2).slice(0, k)
      .map((r) => (r.meta.kind === 'fact' ? 'Fact: ' : r.meta.role === 'user' ? 'User said: ' : 'You said: ') + r.text.slice(0, 220));
  },

  async addFact(text, source = 'user') {
    const t = redact(String(text).trim().replace(/\s+/g, ' ')).slice(0, 300);
    if (!t || this.facts.some((f) => normQ(f.text) === normQ(t))) return null;
    const rec = { text: t, source, ts: Date.now() };
    rec.id = await put('facts', rec);
    this.facts.push(rec);
    index.add('f' + rec.id, rec.text, { kind: 'fact', ts: rec.ts });
    return rec;
  },
  async removeFact(id) { await del('facts', id); this.facts = this.facts.filter((f) => f.id !== id); index.remove('f' + id); },
  async forget(query) {
    const hits = index.search(query, 20, (_, m) => m.kind === 'fact').filter((r) => r.score > 0.8);
    for (const h of hits) await this.removeFact(+h.id.slice(1));
    return hits.length;
  },

  // Candidate facts from what the user says. Never saved here: EV asks first.
  candidates(text) {
    const s = String(text).trim();
    if (/^(?:remember|forget)\b/i.test(s) || !mayInfer(s)) return [];
    const pats = [
      [/\bmy name is ([a-z][a-z .'-]{1,40})$/i, (m) => `The user's name is ${m[1]}.`],
      [/\bcall me ([a-z][a-z .'-]{1,30})$/i, (m) => `The user wants to be called ${m[1]}.`],
      [/\bi (?:study|am studying) (.{3,80})$/i, (m) => `The user studies ${m[1]}.`],
      [/\bi (?:really )?(?:like|love|enjoy|prefer) (.{3,80})$/i, (m) => `The user likes ${m[1]}.`],
      [/\bmy favou?rite (.{2,30}) is (.{2,60})$/i, (m) => `The user's favourite ${m[1]} is ${m[2]}.`],
      [/\bmy (exam|deadline|goal) is (.{2,80})$/i, (m) => `The user's ${m[1]} is ${m[2]}.`],
      [/\bi (?:learn|understand) (?:best|better) (?:with|through|from) (.{3,60})$/i, (m) => `The user learns best with ${m[1]}.`],
    ];
    return pats.map(([re, fn]) => { const m = s.match(re); return m ? fn(m) : null; }).filter((f) => f && !this.facts.some((x) => normQ(x.text) === normQ(f)));
  },

  // Learning evidence (Cognitive Flight Recorder): compact events, no chat text.
  async addEvidence(ev) { if (keepsEvidence()) await put('evidence', ev); return ev; },
  evidence: () => all('evidence'),
  async deleteEvidence(course) {
    const evs = await all('evidence');
    const drop = evs.filter((e) => !course || e.course === course);
    await tx('evidence', 'readwrite', (st) => Promise.all(drop.map((e) => req2p(st.delete(e.id)))));
    return drop.length;
  },

  async get(key, dflt = null) { const r = await tx('kv', 'readonly', (s) => req2p(s.get(key))); return r ? r.value : dflt; },
  set(key, value) { return put('kv', { id: key, value }); },
  async remove(key) { return del('kv', key); },
  async keys() { return (await tx('kv', 'readonly', (s) => req2p(s.getAllKeys()))).map(String); },

  async alias(phrase) { return (await this.get('aliases', {}))[normQ(phrase)] || null; },
  async setAlias(phrase, command) { const a = await this.get('aliases', {}); a[normQ(phrase)] = command; return this.set('aliases', a); },
  async bumpUsage(app) { const u = await this.get('usage', {}); u[app] = (u[app] || 0) + 1; this.usage = u; return this.set('usage', u); },
  async addExample(text, intent) {
    const ex = await this.get('examples', []);
    const t = String(text).toLowerCase().trim().slice(0, 120);
    if (!t || ex.some((e) => e.text === t && e.intent === intent)) return ex.length;
    ex.push({ text: t, intent, weight: 3, ts: Date.now() });
    await this.set('examples', ex.slice(-500));
    return ex.length;
  },
  async removeExample(text) { const ex = await this.get('examples', []); await this.set('examples', ex.filter((e) => e.text !== String(text).toLowerCase().trim())); },

  async cacheGet(q) { const r = await tx('cache', 'readonly', (s) => req2p(s.get(normQ(q)))); return r && Date.now() - r.ts < 3 * 864e5 ? r : null; },
  cachePut(q, answer, provider) { return put('cache', { id: normQ(q), answer: redact(answer), provider, ts: Date.now() }); },

  notes: () => all('notes'),
  addNote: (text) => put('notes', { text: redact(text), ts: Date.now() }),
  reminders: () => all('reminders'),
  addReminder: (r) => put('reminders', { ...r, done: false, created: Date.now() }),
  updateReminder: (r) => put('reminders', r),

  async stats() {
    const out = {};
    for (const s of STORES) out[s] = await count(s);
    out.session = session.length;
    return out;
  },
  async deleteMessagesBefore(ts) {
    const msgs = await all('messages');
    const drop = msgs.filter((m) => m.ts < ts);
    await tx('messages', 'readwrite', (st) => Promise.all(drop.map((m) => req2p(st.delete(m.id)))));
    for (const m of drop) index.remove('m' + m.id);
    this.count -= drop.length;
    return drop.length;
  },

  // Consented training corpus: user/assistant pairs from stored chat, redacted again, with an estimated token count.
  async trainingExport(maxTokens = 1_000_000) {
    const msgs = (await all('messages')).sort((a, b) => a.ts - b.ts);
    const lines = [];
    let tokens = 0;
    for (let i = 0; i + 1 < msgs.length; i++) {
      if (msgs[i].role !== 'user' || msgs[i + 1].role !== 'assistant') continue;
      const u = redact(msgs[i].text), a = redact(msgs[i + 1].text);
      const t = Math.ceil((u.length + a.length) / 4);
      if (tokens + t > maxTokens) break;
      tokens += t;
      lines.push(JSON.stringify({ messages: [{ role: 'user', content: u }, { role: 'assistant', content: a }] }));
    }
    return { jsonl: lines.join('\n') + (lines.length ? '\n' : ''), pairs: lines.length, tokens };
  },

  async exportAll() {
    const out = { version: 3, exported: new Date().toISOString() };
    for (const s of STORES) out[s] = await all(s);
    return out;
  },
  async importAll(data) {
    for (const s of STORES) for (const rec of data?.[s] || []) await put(s, rec);
    index.docs.clear(); index.df.clear(); index.totalLen = 0;
    await this.init();
  },
  // Erases everything EV derived as well: search index, caches, learned phrasings, provider stats, models, settings flags.
  async eraseAll({ keepSettings = true } = {}) {
    for (const s of STORES) await tx(s, 'readwrite', (st) => req2p(st.clear()));
    index.docs.clear(); index.df.clear(); index.totalLen = 0;
    this.facts = []; session.length = 0; this.count = 0;
    for (const k of Object.keys(localStorage)) if (k.startsWith('ev.') && (!keepSettings || k !== 'ev.settings.v1')) localStorage.removeItem(k);
    if ('caches' in window) for (const k of await caches.keys()) if (k.startsWith('ev-models') || k.startsWith('tesseract')) await caches.delete(k);
  },
};
