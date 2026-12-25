// Built-in datasets. 2D sets live in [-1, 1] so they can be drawn as a decision boundary.
import { rng } from './engine.js';

const oneHot = (k, n) => { const v = new Array(n).fill(0); v[k] = 1; return v; };
const gauss = (R) => { let u = 0, v = 0; while (!u) u = R(); while (!v) v = R(); return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * v); };

function cls2d(n, R, classes, labelFn, sample) {
  const X = [], Y = [];
  for (let i = 0; i < n; i++) {
    const p = sample ? sample(i, R) : [R() * 2 - 1, R() * 2 - 1];
    const c = sample && p.length === 3 ? p[2] : labelFn(p[0], p[1]);
    X.push([p[0], p[1]]);
    Y.push(oneHot(c, classes));
  }
  return { X, Y };
}

export const BUILTIN = {
  xor: { title: 'XOR: opposite corners share a class', kind: '2d', task: 'classification', classes: ['same sign', 'opposite sign'],
    gen: (n, R) => cls2d(n, R, 2, (x, y) => (x * y < 0 ? 1 : 0)) },
  circle: { title: 'Circle: inside or outside a ring', kind: '2d', task: 'classification', classes: ['inside', 'outside'],
    gen: (n, R) => cls2d(n, R, 2, (x, y) => (x * x + y * y < 0.42 ? 0 : 1)) },
  spiral: { title: 'Two interleaved spirals', kind: '2d', task: 'classification', classes: ['arm A', 'arm B'],
    gen: (n, R) => cls2d(n, R, 2, null, (i) => {
      const c = i % 2, t = (i / n) * 3.2 * Math.PI / 1 + 0.3, r = 0.08 + 0.85 * (i / n);
      const a = t + c * Math.PI;
      return [r * Math.cos(a) + gauss(R) * 0.02, r * Math.sin(a) + gauss(R) * 0.02, c];
    }) },
  moons: { title: 'Two half-moons', kind: '2d', task: 'classification', classes: ['upper moon', 'lower moon'],
    gen: (n, R) => cls2d(n, R, 2, null, (i) => {
      const c = i % 2, t = R() * Math.PI;
      const x = c ? 1 - Math.cos(t) : Math.cos(t), y = c ? 0.5 - Math.sin(t) : Math.sin(t);
      return [(x - 0.5) * 0.85 + gauss(R) * 0.05, (y - 0.25) * 1.1 + gauss(R) * 0.05, c];
    }) },
  blobs: { title: 'Three clusters', kind: '2d', task: 'classification', classes: ['cluster 1', 'cluster 2', 'cluster 3'],
    gen: (n, R) => cls2d(n, R, 3, null, (i) => {
      const c = i % 3, centres = [[-0.5, -0.4], [0.5, -0.35], [0, 0.55]];
      return [centres[c][0] + gauss(R) * 0.17, centres[c][1] + gauss(R) * 0.17, c];
    }) },
  checker: { title: 'Checkerboard (4 × 4)', kind: '2d', task: 'classification', classes: ['dark', 'light'],
    gen: (n, R) => cls2d(n, R, 2, (x, y) => ((Math.floor((x + 1) * 2) + Math.floor((y + 1) * 2)) % 2)) },
  sine: { title: 'Fit a sine wave', kind: '1d', task: 'regression', fn: (x) => Math.sin(Math.PI * x) },
  parabola: { title: 'Fit a parabola y = x²', kind: '1d', task: 'regression', fn: (x) => x * x * 1.6 - 0.8 },
  step: { title: 'Fit a step function', kind: '1d', task: 'regression', fn: (x) => (x > 0 ? 0.8 : -0.8) },
  gauss: { title: 'Fit a bell curve', kind: '1d', task: 'regression', fn: (x) => 1.6 * Math.exp(-x * x * 6) - 0.8 },
  and: { title: 'Logic gate: AND', kind: 'gate', task: 'classification', classes: ['0', '1'], fn: (a, b) => a & b },
  or: { title: 'Logic gate: OR', kind: 'gate', task: 'classification', classes: ['0', '1'], fn: (a, b) => a | b },
  nand: { title: 'Logic gate: NAND', kind: 'gate', task: 'classification', classes: ['0', '1'], fn: (a, b) => 1 - (a & b) },
};

export function makeDataset(name, n = 300, seed = 3) {
  const def = BUILTIN[name];
  if (!def) throw new Error('unknown dataset ' + name);
  const R = rng(seed);
  if (def.kind === '1d') {
    const X = [], Y = [];
    for (let i = 0; i < 120; i++) {
      const x = R() * 2 - 1;
      X.push([x]);
      Y.push([def.fn(x) + gauss(R) * 0.04]);
    }
    return { name, title: def.title, kind: '1d', task: 'regression', X, Y, features: ['x'], classes: null, domain: [-1, 1] };
  }
  if (def.kind === 'gate') {
    const X = [], Y = [];
    for (let r = 0; r < 40; r++) for (const [a, b] of [[0, 0], [0, 1], [1, 0], [1, 1]]) {
      X.push([a * 1.6 - 0.8 + gauss(R) * 0.05, b * 1.6 - 0.8 + gauss(R) * 0.05]);
      Y.push(oneHot(def.fn(a, b), 2));
    }
    return { name, title: def.title, kind: '2d', task: 'classification', X, Y, features: ['input A', 'input B'], classes: def.classes, domain: [-1.2, 1.2] };
  }
  const { X, Y } = def.gen(n, R);
  return { name, title: def.title, kind: '2d', task: 'classification', X, Y, features: ['x₁', 'x₂'], classes: def.classes, domain: [-1.2, 1.2] };
}
