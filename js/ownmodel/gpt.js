// Browser runtime for "EV-Me", the small GPT trained on your own conversations (trainer/tiny_gpt_tf.py).
// Same arithmetic as the TensorFlow model; incremental decoding with a key/value cache. No dependencies.
function halfToFloat(h) {
  const s = (h & 0x8000) >> 15, e = (h & 0x7c00) >> 10, f = h & 0x03ff;
  if (e === 0) return (s ? -1 : 1) * Math.pow(2, -14) * (f / 1024);
  if (e === 31) return f ? NaN : (s ? -Infinity : Infinity);
  return (s ? -1 : 1) * Math.pow(2, e - 15) * (1 + f / 1024);
}

export function loadGPT(manifest, buffer) {
  if (manifest.format !== 'ev-me/1') throw new Error('Not an EV-Me model');
  const half = new Uint16Array(buffer);
  const W = {};
  for (const [name, t] of Object.entries(manifest.tensors)) {
    const n = t.shape.reduce((a, b) => a * b, 1);
    const a = new Float32Array(n);
    for (let i = 0; i < n; i++) a[i] = halfToFloat(half[t.offset + i]);
    W[name] = a;
  }
  return { cfg: manifest.config, special: manifest.special, W };
}

function layerNorm(x, g, b, eps) {
  const n = x.length;
  let m = 0;
  for (let i = 0; i < n; i++) m += x[i];
  m /= n;
  let v = 0;
  for (let i = 0; i < n; i++) v += (x[i] - m) ** 2;
  const inv = 1 / Math.sqrt(v / n + eps);
  const out = new Float32Array(n);
  for (let i = 0; i < n; i++) out[i] = (x[i] - m) * inv * g[i] + b[i];
  return out;
}

// y = x · W + b, with W stored row-major as [in, out].
function matvec(x, W, b, nin, nout) {
  const y = new Float32Array(nout);
  if (b) y.set(b);
  for (let i = 0; i < nin; i++) {
    const xi = x[i];
    if (!xi) continue;
    const off = i * nout;
    for (let j = 0; j < nout; j++) y[j] += xi * W[off + j];
  }
  return y;
}

const gelu = (x) => 0.5 * x * (1 + Math.tanh(0.7978845608028654 * (x + 0.044715 * x * x * x)));

export function newCache(model) {
  return { t: 0, k: model.cfg.layers ? Array.from({ length: model.cfg.layers }, () => []) : [], v: Array.from({ length: model.cfg.layers }, () => []) };
}

// Feeds one token; returns logits for the next token.
export function step(model, cache, id) {
  const { d, heads, layers, ffn, eps, vocab, ctx } = model.cfg;
  const W = model.W, dh = d / heads, scale = 1 / Math.sqrt(dh);
  if (cache.t >= ctx) throw new Error('context full');
  let x = new Float32Array(d);
  for (let i = 0; i < d; i++) x[i] = W.tok[id * d + i] + W.pos[cache.t * d + i];
  for (let l = 0; l < layers; l++) {
    const p = `h${l}.`;
    const h = layerNorm(x, W[p + 'ln1_g'], W[p + 'ln1_b'], eps);
    const q = matvec(h, W[p + 'wq'], W[p + 'bq'], d, d);
    cache.k[l].push(matvec(h, W[p + 'wk'], W[p + 'bk'], d, d));
    cache.v[l].push(matvec(h, W[p + 'wv'], W[p + 'bv'], d, d));
    const T = cache.k[l].length, o = new Float32Array(d);
    for (let hd = 0; hd < heads; hd++) {
      const base = hd * dh, sc = new Float32Array(T);
      let mx = -Infinity;
      for (let t = 0; t < T; t++) {
        let s = 0;
        const kt = cache.k[l][t];
        for (let i = 0; i < dh; i++) s += q[base + i] * kt[base + i];
        sc[t] = s * scale;
        if (sc[t] > mx) mx = sc[t];
      }
      let sum = 0;
      for (let t = 0; t < T; t++) { sc[t] = Math.exp(sc[t] - mx); sum += sc[t]; }
      for (let t = 0; t < T; t++) {
        const w = sc[t] / sum, vt = cache.v[l][t];
        for (let i = 0; i < dh; i++) o[base + i] += w * vt[base + i];
      }
    }
    const ao = matvec(o, W[p + 'wo'], W[p + 'bo'], d, d);
    for (let i = 0; i < d; i++) x[i] += ao[i];
    const h2 = layerNorm(x, W[p + 'ln2_g'], W[p + 'ln2_b'], eps);
    const m = matvec(h2, W[p + 'w1'], W[p + 'b1'], d, ffn);
    for (let i = 0; i < ffn; i++) m[i] = gelu(m[i]);
    const m2 = matvec(m, W[p + 'w2'], W[p + 'b2'], ffn, d);
    for (let i = 0; i < d; i++) x[i] += m2[i];
  }
  x = layerNorm(x, W.lnf_g, W.lnf_b, eps);
  const logits = new Float32Array(vocab);
  for (let v = 0; v < vocab; v++) { let s = 0; const off = v * d; for (let i = 0; i < d; i++) s += x[i] * W.tok[off + i]; logits[v] = s; }
  cache.t++;
  return logits;
}

function sample(logits, temperature, topK, rand) {
  const idx = [...logits.keys()].sort((a, b) => logits[b] - logits[a]).slice(0, topK);
  const mx = logits[idx[0]];
  const ps = idx.map((i) => Math.exp((logits[i] - mx) / temperature));
  const sum = ps.reduce((a, b) => a + b, 0);
  let r = rand() * sum;
  for (let k = 0; k < idx.length; k++) { r -= ps[k]; if (r <= 0) return idx[k]; }
  return idx[0];
}

// Generates a reply to `prompt`. onText receives the growing text.
export function generate(model, prompt, { maxTokens = 160, temperature = 0.7, topK = 30, rand = Math.random, onText } = {}) {
  const { user, ev, end } = model.special;
  const enc = new TextEncoder().encode(String(prompt).slice(-80));
  const ids = [user, ...enc, ev];
  const cache = newCache(model);
  let logits;
  for (const id of ids.slice(-model.cfg.ctx + maxTokens > 0 ? -(model.cfg.ctx - Math.min(maxTokens, 100)) : 0)) logits = step(model, cache, id);
  const out = [];
  const dec = new TextDecoder();
  for (let i = 0; i < maxTokens && cache.t < model.cfg.ctx; i++) {
    const next = sample(logits, temperature, topK, rand);
    if (next === end || next === user) break;
    if (next < 256) { out.push(next); onText?.(dec.decode(new Uint8Array(out))); }
    logits = step(model, cache, next);
  }
  return dec.decode(new Uint8Array(out));
}
