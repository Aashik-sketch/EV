// A small, dependency-free multilayer perceptron with backpropagation and Adam.
export function rng(seed = 42) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6D2B79F5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// Derivatives are written in terms of the activation's output y.
export const ACT = {
  tanh: { f: (x) => Math.tanh(x), d: (y) => 1 - y * y },
  relu: { f: (x) => (x > 0 ? x : 0), d: (y) => (y > 0 ? 1 : 0) },
  leaky: { f: (x) => (x > 0 ? x : 0.01 * x), d: (y) => (y > 0 ? 1 : 0.01) },
  sigmoid: { f: (x) => 1 / (1 + Math.exp(-x)), d: (y) => y * (1 - y) },
  linear: { f: (x) => x, d: () => 1 },
};

export class MLP {
  // sizes: [inputs, hidden..., outputs]; output: 'softmax' | 'sigmoid' | 'linear'
  constructor(sizes, { activation = 'tanh', output = 'softmax', seed = 7, l2 = 0 } = {}) {
    this.sizes = sizes;
    this.activation = ACT[activation] ? activation : 'tanh';
    this.output = output;
    this.l2 = l2;
    this.rand = rng(seed);
    this.W = []; this.b = [];
    for (let l = 0; l < sizes.length - 1; l++) {
      const nin = sizes[l], nout = sizes[l + 1];
      const relu = this.activation === 'relu' || this.activation === 'leaky';
      const limit = Math.sqrt((relu ? 6 : 3) / nin);
      const w = new Float64Array(nin * nout);
      for (let i = 0; i < w.length; i++) w[i] = (this.rand() * 2 - 1) * limit;
      this.W.push(w);
      this.b.push(new Float64Array(nout));
    }
    this.t = 0;
    const zeros = (arr) => arr.map((x) => new Float64Array(x.length));
    this.mW = zeros(this.W); this.vW = zeros(this.W); this.mb = zeros(this.b); this.vb = zeros(this.b);
  }

  get params() {
    return this.W.reduce((s, w) => s + w.length, 0) + this.b.reduce((s, b) => s + b.length, 0);
  }

  forward(x) {
    const acts = [Float64Array.from(x)];
    const last = this.W.length - 1;
    const f = ACT[this.activation].f;
    for (let l = 0; l <= last; l++) {
      const nin = this.sizes[l], nout = this.sizes[l + 1], W = this.W[l], b = this.b[l], a = acts[l];
      const z = new Float64Array(nout);
      for (let j = 0; j < nout; j++) {
        let s = b[j];
        const off = j * nin;
        for (let i = 0; i < nin; i++) s += W[off + i] * a[i];
        z[j] = s;
      }
      if (l < last) for (let j = 0; j < nout; j++) z[j] = f(z[j]);
      else if (this.output === 'softmax') {
        let mx = -Infinity;
        for (let j = 0; j < nout; j++) if (z[j] > mx) mx = z[j];
        let sum = 0;
        for (let j = 0; j < nout; j++) { z[j] = Math.exp(z[j] - mx); sum += z[j]; }
        for (let j = 0; j < nout; j++) z[j] /= sum;
      } else if (this.output === 'sigmoid') {
        for (let j = 0; j < nout; j++) z[j] = 1 / (1 + Math.exp(-z[j]));
      }
      acts.push(z);
    }
    return acts;
  }

  predict(x) {
    const a = this.forward(x);
    return a[a.length - 1];
  }

  loss(out, y) {
    let L = 0;
    if (this.output === 'softmax') for (let j = 0; j < out.length; j++) { if (y[j] > 0) L -= y[j] * Math.log(out[j] + 1e-12); }
    else if (this.output === 'sigmoid') for (let j = 0; j < out.length; j++) L -= y[j] * Math.log(out[j] + 1e-12) + (1 - y[j]) * Math.log(1 - out[j] + 1e-12);
    else for (let j = 0; j < out.length; j++) { const d = out[j] - y[j]; L += 0.5 * d * d; }
    return L;
  }

  // One pass over the data. Returns the mean loss.
  trainEpoch(X, Y, { lr = 0.01, batch = 16, optimizer = 'adam' } = {}) {
    const n = X.length;
    const idx = Array.from({ length: n }, (_, i) => i);
    for (let i = n - 1; i > 0; i--) { const j = Math.floor(this.rand() * (i + 1)); [idx[i], idx[j]] = [idx[j], idx[i]]; }
    const gW = this.W.map((w) => new Float64Array(w.length));
    const gb = this.b.map((b) => new Float64Array(b.length));
    const d = ACT[this.activation].d;
    let total = 0;
    for (let s = 0; s < n; s += batch) {
      for (const g of gW) g.fill(0);
      for (const g of gb) g.fill(0);
      const end = Math.min(n, s + batch);
      for (let k = s; k < end; k++) {
        const acts = this.forward(X[idx[k]]);
        const y = Y[idx[k]];
        const out = acts[acts.length - 1];
        total += this.loss(out, y);
        // softmax+cross-entropy, sigmoid+binary cross-entropy and linear+MSE all give delta = out - y
        let delta = new Float64Array(out.length);
        for (let j = 0; j < out.length; j++) delta[j] = out[j] - y[j];
        for (let l = this.W.length - 1; l >= 0; l--) {
          const nin = this.sizes[l], nout = this.sizes[l + 1], a = acts[l], W = this.W[l], gw = gW[l], g_b = gb[l];
          for (let j = 0; j < nout; j++) {
            const dj = delta[j];
            g_b[j] += dj;
            const off = j * nin;
            for (let i = 0; i < nin; i++) gw[off + i] += dj * a[i];
          }
          if (l > 0) {
            const prev = new Float64Array(nin);
            for (let i = 0; i < nin; i++) {
              let sum = 0;
              for (let j = 0; j < nout; j++) sum += W[j * nin + i] * delta[j];
              prev[i] = sum * d(a[i]);
            }
            delta = prev;
          }
        }
      }
      this.step(gW, gb, end - s, lr, optimizer);
    }
    return total / n;
  }

  step(gW, gb, m, lr, optimizer) {
    this.t++;
    const b1 = 0.9, b2 = 0.999, eps = 1e-8;
    const c1 = 1 - Math.pow(b1, this.t), c2 = 1 - Math.pow(b2, this.t);
    const upd = (P, G, M, V, decay) => {
      for (let l = 0; l < P.length; l++) {
        const p = P[l], g = G[l], mm = M[l], vv = V[l];
        for (let i = 0; i < p.length; i++) {
          const gi = g[i] / m + (decay ? this.l2 * p[i] : 0);
          if (optimizer === 'sgd') { p[i] -= lr * gi; continue; }
          mm[i] = b1 * mm[i] + (1 - b1) * gi;
          vv[i] = b2 * vv[i] + (1 - b2) * gi * gi;
          p[i] -= lr * (mm[i] / c1) / (Math.sqrt(vv[i] / c2) + eps);
        }
      }
    };
    upd(this.W, gW, this.mW, this.vW, true);
    upd(this.b, gb, this.mb, this.vb, false);
  }

  toJSON() {
    return { sizes: this.sizes, activation: this.activation, output: this.output, W: this.W.map((w) => Array.from(w)), b: this.b.map((b) => Array.from(b)) };
  }
}

export function accuracy(net, X, Y) {
  if (net.output === 'linear') return null;
  let ok = 0;
  for (let i = 0; i < X.length; i++) {
    const p = net.predict(X[i]);
    if (p.length === 1) { if ((p[0] >= 0.5 ? 1 : 0) === Y[i][0]) ok++; continue; }
    let a = 0, b = 0;
    for (let j = 1; j < p.length; j++) { if (p[j] > p[a]) a = j; if (Y[i][j] > Y[i][b]) b = j; }
    if (a === b) ok++;
  }
  return ok / X.length;
}
