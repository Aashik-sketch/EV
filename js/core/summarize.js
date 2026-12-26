// Offline extractive summariser (TextRank-style), used when no AI key is available.
import { tokenize } from './bm25.js';

export function sentences(text) {
  return (String(text).replace(/\s+/g, ' ').match(/[^.!?]+[.!?]+(?=\s|$)|[^.!?]+$/g) || [])
    .map((s) => s.trim()).filter((s) => s.length > 25 && s.length < 400);
}

export function summarize(text, { k = 3, query = '' } = {}) {
  const S = sentences(text);
  if (S.length <= k) return S;
  const toks = S.map((s) => new Set(tokenize(s)));
  const q = new Set(tokenize(query));
  const n = S.length;
  const W = Array.from({ length: n }, () => new Float64Array(n));
  for (let i = 0; i < n; i++) for (let j = i + 1; j < n; j++) {
    let inter = 0;
    for (const t of toks[i]) if (toks[j].has(t)) inter++;
    const w = inter / (Math.log(toks[i].size + 1) + Math.log(toks[j].size + 1) + 1e-9);
    W[i][j] = W[j][i] = w;
  }
  const out = W.map((row) => row.reduce((a, b) => a + b, 0) || 1);
  let r = new Float64Array(n).fill(1 / n);
  for (let it = 0; it < 30; it++) {
    const next = new Float64Array(n).fill(0.15 / n);
    for (let i = 0; i < n; i++) for (let j = 0; j < n; j++) if (W[j][i]) next[i] += 0.85 * r[j] * W[j][i] / out[j];
    r = next;
  }
  const scored = S.map((s, i) => {
    let qs = 0;
    for (const t of toks[i]) if (q.has(t)) qs++;
    return { s, i, score: r[i] * (1 + qs) * (i === 0 ? 1.2 : 1) };
  });
  return scored.sort((a, b) => b.score - a.score).slice(0, k).sort((a, b) => a.i - b.i).map((x) => x.s);
}
