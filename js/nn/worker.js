// Trains in a background thread so the interface stays smooth. Sends ~60 progress frames per run.
import { MLP, accuracy } from './engine.js';

let stopFlag = false;

function grid(net, res, [lo, hi]) {
  const cls = new Uint8Array(res * res), conf = new Float32Array(res * res);
  for (let r = 0; r < res; r++) {
    for (let c = 0; c < res; c++) {
      const x = lo + ((c + 0.5) / res) * (hi - lo), y = hi - ((r + 0.5) / res) * (hi - lo);
      const p = net.predict([x, y]);
      let k = 0;
      for (let j = 1; j < p.length; j++) if (p[j] > p[k]) k = j;
      cls[r * res + c] = net.output === 'linear' ? 0 : k;
      conf[r * res + c] = net.output === 'linear' ? p[0] : p[k];
    }
  }
  return { res, cls, conf };
}

function curve(net, n, [lo, hi]) {
  const pts = [];
  for (let i = 0; i <= n; i++) { const x = lo + (i / n) * (hi - lo); pts.push([x, net.predict([x])[0]]); }
  return pts;
}

self.onmessage = async (e) => {
  const m = e.data;
  if (m.cmd === 'stop') { stopFlag = true; return; }
  if (m.cmd !== 'train') return;
  stopFlag = false;
  const net = new MLP(m.sizes, { activation: m.activation, output: m.output, seed: m.seed || 7 });
  const every = Math.max(1, Math.floor(m.epochs / 60));
  const t0 = performance.now();
  let loss = 0;
  for (let ep = 1; ep <= m.epochs && !stopFlag; ep++) {
    loss = net.trainEpoch(m.X, m.Y, { lr: m.lr, batch: m.batch || 16 });
    if (ep % every === 0 || ep === m.epochs) {
      const msg = { type: 'progress', epoch: ep, epochs: m.epochs, loss, acc: accuracy(net, m.X, m.Y), weights: net.W.map((w) => Array.from(w)), ms: performance.now() - t0 };
      if (m.features === 2) msg.grid = grid(net, 40, m.domain);
      if (m.features === 1) msg.curve = curve(net, 120, m.domain);
      self.postMessage(msg);
      await new Promise((r) => setTimeout(r, 0));
    }
  }
  self.postMessage({ type: 'done', model: net.toJSON(), loss, stopped: stopFlag, ms: performance.now() - t0 });
};
