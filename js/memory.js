// Long-term memory in IndexedDB: every message, learned facts, notes, reminders, aliases and an answer cache.
import { BM25 } from './core/bm25.js';

const DB = 'ev';
const MAX_MESSAGES = 6000; // about 2 MB: old messages are pruned so storage stays small
const STORES = ['messages', 'facts', 'notes', 'reminders', 'kv', 'cache'];
let db = null;
const index = new BM25();
const session = [];

function open() {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB, 1);
    req.onupgradeneeded = () => {
      for (const s of STORES) if (!req.result.objectStoreNames.contains(s)) req.result.createObjectStore(s, { keyPath: 'id', autoIncrement: s !== 'kv' && s !== 'cache' });
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

function tx(store, mode, fn) {
  return new Promise((resolve, reject) => {
    const t = db.transaction(store, mode);
    const s = t.objectStore(store);
    let result;
    Promise.resolve(fn(s)).then((r) => { result = r; });
    t.oncomplete = () => resolve(result);
    t.onerror = () => reject(t.error);
  });
}
const req2p = (r) => new Promise((res, rej) => { r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error); });
const all = (store) => tx(store, 'readonly', (s) => req2p(s.getAll()));
const put = (store, v) => tx(store, 'readwrite', (s) => req2p(s.put(v)));
const del = (store, id) => tx(store, 'readwrite', (s) => req2p(s.delete(id)));
const normQ = (q) => String(q).toLowerCase().replace(/[^a-z0-9 ]/g, '').replace(/\s+/g, ' ').trim();

export const memory = {
  facts: [],
  async init() {
    db = await open();
    const msgs = await all('messages');
    if (msgs.length > MAX_MESSAGES) {
      const drop = msgs.slice(0, msgs.length - MAX_MESSAGES);
      await tx('messages', 'readwrite', (st) => Promise.all(drop.map((m) => req2p(st.delete(m.id)))));
      msgs.splice(0, drop.length);
    }
    for (const m of msgs.slice(-4000)) index.add('m' + m.id, m.text, { kind: 'msg', role: m.role, ts: m.ts });
    this.facts = await all('facts');
    for (const f of this.facts) index.add('f' + f.id, f.text, { kind: 'fact', ts: f.ts });
    this.count = msgs.length;
  },

  async addMessage(role, text, extra = {}) {
    const rec = { role, text: String(text).slice(0, 8000), ts: Date.now(), ...extra };
    const id = await put('messages', rec);
    session.push({ role, content: rec.text });
    if (session.length > 24) session.shift();
    index.add('m' + id, rec.text, { kind: 'msg', role, ts: rec.ts });
    this.count = (this.count || 0) + 1;
    return id;
  },
  history(n = 8) { return session.slice(-n - 1, -1); },

  // Retrieve older snippets relevant to the query, skipping the current session's last few turns.
  relevant(query, k = 4) {
    const since = Date.now() - 90e3;
    return index.search(query, k + 4, (_, m) => m.kind === 'fact' || m.ts < since)
      .filter((r) => r.score > 1.2)
      .slice(0, k)
      .map((r) => (r.meta.kind === 'fact' ? 'Fact: ' : (r.meta.role === 'user' ? 'User said: ' : 'You said: ')) + r.text.slice(0, 220));
  },

  async addFact(text, source = 'user') {
    const t = String(text).trim().replace(/\s+/g, ' ').slice(0, 300);
    if (!t || this.facts.some((f) => normQ(f.text) === normQ(t))) return null;
    const rec = { text: t, source, ts: Date.now() };
    rec.id = await put('facts', rec);
    this.facts.push(rec);
    index.add('f' + rec.id, rec.text, { kind: 'fact', ts: rec.ts });
    if (this.facts.length > 300) await this.removeFact(this.facts[0].id);
    return rec;
  },
  async removeFact(id) {
    await del('facts', id);
    this.facts = this.facts.filter((f) => f.id !== id);
    index.remove('f' + id);
  },
  async forget(query) {
    const hits = index.search(query, 20, (_, m) => m.kind === 'fact').filter((r) => r.score > 0.8);
    for (const h of hits) await this.removeFact(+h.id.slice(1));
    return hits.length;
  },

  // Cheap, instant fact learning from what the user says.
  async learnFrom(text) {
    const s = String(text).trim();
    if (/^(?:remember|forget)\b/i.test(s)) return [];
    const pats = [
      [/\bmy name is ([a-z][a-z .'-]{1,40})$/i, (m) => `The user's name is ${m[1]}.`],
      [/\bcall me ([a-z][a-z .'-]{1,30})$/i, (m) => `The user wants to be called ${m[1]}.`],
      [/\bi (?:study|am studying) (.{3,80})$/i, (m) => `The user studies ${m[1]}.`],
      [/\bi(?: am|'m) (?:a|an) (.{3,80})$/i, (m) => `The user is a ${m[1]}.`],
      [/\bi (?:really )?(?:like|love|enjoy|prefer) (.{3,80})$/i, (m) => `The user likes ${m[1]}.`],
      [/\bi (?:hate|dislike|don't like) (.{3,80})$/i, (m) => `The user dislikes ${m[1]}.`],
      [/\bmy favou?rite (.{2,30}) is (.{2,60})$/i, (m) => `The user's favourite ${m[1]} is ${m[2]}.`],
      [/\bmy (birthday|exam|deadline|goal) is (.{2,80})$/i, (m) => `The user's ${m[1]} is ${m[2]}.`],
    ];
    const added = [];
    for (const [re, fn] of pats) {
      const m = s.match(re);
      if (m) { const f = await this.addFact(fn(m).replace(/[.!?]+\.$/, '.'), 'auto'); if (f) added.push(f); }
    }
    if (/\b(?:be|keep it|answers?)\s+(?:shorter|brief|concise)\b/i.test(s)) await this.set('style', 'concise');
    if (/\b(?:more detail|explain more|longer answers|in detail)\b/i.test(s)) await this.set('style', 'detailed');
    return added;
  },

  async get(key, dflt = null) {
    const r = await tx('kv', 'readonly', (s) => req2p(s.get(key)));
    return r ? r.value : dflt;
  },
  set(key, value) { return put('kv', { id: key, value }); },

  async alias(phrase) {
    const a = await this.get('aliases', {});
    return a[normQ(phrase)] || null;
  },
  async setAlias(phrase, command) {
    const a = await this.get('aliases', {});
    a[normQ(phrase)] = command;
    return this.set('aliases', a);
  },
  async bumpUsage(app) {
    const u = await this.get('usage', {});
    u[app] = (u[app] || 0) + 1;
    this.usage = u;
    return this.set('usage', u);
  },

  async cacheGet(q) {
    const r = await tx('cache', 'readonly', (s) => req2p(s.get(normQ(q))));
    return r && Date.now() - r.ts < 864e5 ? r : null;
  },
  cachePut(q, answer, provider) { return put('cache', { id: normQ(q), answer, provider, ts: Date.now() }); },

  // Your own phrasings, used to retrain the intent network.
  async addExample(text, intent) {
    const ex = await this.get('examples', []);
    const t = String(text).toLowerCase().trim().slice(0, 120);
    if (!t || ex.some((e) => e.text === t && e.intent === intent)) return ex.length;
    ex.push({ text: t, intent, weight: 3, ts: Date.now() });
    await this.set('examples', ex.slice(-500));
    return ex.length;
  },

  notes: () => all('notes'),
  addNote: (text) => put('notes', { text, ts: Date.now() }),
  reminders: () => all('reminders'),
  addReminder: (r) => put('reminders', { ...r, done: false, created: Date.now() }),
  updateReminder: (r) => put('reminders', r),

  async exportAll() {
    const out = { version: 1, exported: new Date().toISOString() };
    for (const s of STORES) out[s] = await all(s);
    return out;
  },
  async importAll(data) {
    for (const s of STORES) for (const rec of data?.[s] || []) await put(s, rec);
    index.docs.clear(); index.df.clear(); index.totalLen = 0;
    await this.init();
  },
  async clearAll() {
    for (const s of STORES) await tx(s, 'readwrite', (st) => req2p(st.clear()));
    index.docs.clear(); index.df.clear(); index.totalLen = 0;
    this.facts = []; session.length = 0; this.count = 0;
  },
};
