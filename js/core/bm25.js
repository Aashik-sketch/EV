// Tiny BM25 search index used for long-term conversational memory.
const STOP = new Set(('a an the is are was were be been being to of and or in on at for with by from it its this that these those '
  + 'what which who whom how why when where do does did i you me my mine your yours we our us he she they them his her their '
  + 'can could would should will shall may might must please jarvis ev tell about just so very really also then than there here '
  + 'am not no yes ok okay hey hi hello want need like get got make made let lets give show').split(' '));

function stem(w) {
  if (w.length > 4) {
    if (w.endsWith('ies')) return w.slice(0, -3) + 'y';
    if (w.endsWith('ing')) return w.slice(0, -3);
    if (w.endsWith('ed')) return w.slice(0, -2);
    if (w.endsWith('es')) return w.slice(0, -2);
    if (w.endsWith('s')) return w.slice(0, -1);
  }
  return w;
}

export function tokenize(text) {
  return (String(text).toLowerCase().match(/[a-z0-9]+/g) || [])
    .filter((w) => w.length > 1 && !STOP.has(w))
    .map(stem);
}

export class BM25 {
  constructor(k1 = 1.4, b = 0.75) {
    this.k1 = k1;
    this.b = b;
    this.docs = new Map();
    this.df = new Map();
    this.totalLen = 0;
  }

  get size() { return this.docs.size; }

  add(id, text, meta = {}) {
    if (this.docs.has(id)) this.remove(id);
    const toks = tokenize(text);
    const tf = new Map();
    for (const t of toks) tf.set(t, (tf.get(t) || 0) + 1);
    this.docs.set(id, { tf, len: toks.length, text, meta });
    this.totalLen += toks.length;
    for (const t of tf.keys()) this.df.set(t, (this.df.get(t) || 0) + 1);
  }

  remove(id) {
    const d = this.docs.get(id);
    if (!d) return;
    this.totalLen -= d.len;
    for (const t of d.tf.keys()) {
      const n = (this.df.get(t) || 1) - 1;
      if (n <= 0) this.df.delete(t); else this.df.set(t, n);
    }
    this.docs.delete(id);
  }

  search(query, k = 5, filter = null) {
    const qt = [...new Set(tokenize(query))];
    if (!qt.length || !this.docs.size) return [];
    const N = this.docs.size;
    const avg = this.totalLen / N || 1;
    const out = [];
    for (const [id, d] of this.docs) {
      if (filter && !filter(id, d.meta)) continue;
      let s = 0;
      for (const t of qt) {
        const f = d.tf.get(t);
        if (!f) continue;
        const df = this.df.get(t) || 0;
        const idf = Math.log(1 + (N - df + 0.5) / (df + 0.5));
        s += idf * (f * (this.k1 + 1)) / (f + this.k1 * (1 - this.b + this.b * d.len / avg));
      }
      if (s > 0) out.push({ id, score: s, text: d.text, meta: d.meta });
    }
    out.sort((a, b) => b.score - a.score);
    return out.slice(0, k);
  }
}
