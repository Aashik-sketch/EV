// Turns a spoken concept into a trainable network spec, validates AI-generated specs, and exports PyTorch code.
import { makeDataset } from './datasets.js';

const KEYWORDS = [
  [/spiral|galaxy|swirl/, 'spiral'], [/\bxor\b|exclusive or/, 'xor'], [/\bnand\b/, 'nand'],
  [/\band gate\b|logical and|\band\b logic/, 'and'], [/\bor gate\b|logical or/, 'or'],
  [/circle|ring|donut|doughnut|inside (?:or|vs) outside|radius/, 'circle'], [/moon|crescent|banana/, 'moons'],
  [/cluster|blob|group(?:s|ing)?\b|k-?means|three classes/, 'blobs'], [/checker|chess ?board|grid pattern|tiles/, 'checker'],
  [/\bsine?\b|sin\(|wave|oscillat|periodic|pendulum|alternating current|\bac\b/, 'sine'],
  [/parabola|quadratic|x\s*\^?\s*2|x squared|projectile/, 'parabola'], [/step function|threshold|switch on|sign function/, 'step'],
  [/bell curve|gaussian|normal distribution|bump/, 'gauss'],
];

const DEFAULTS = {
  spiral: { hidden: [16, 16], activation: 'tanh', lr: 0.03, epochs: 500 },
  xor: { hidden: [8], activation: 'tanh', lr: 0.03, epochs: 250 },
  circle: { hidden: [8, 8], activation: 'tanh', lr: 0.02, epochs: 250 },
  moons: { hidden: [12, 12], activation: 'tanh', lr: 0.02, epochs: 300 },
  blobs: { hidden: [8], activation: 'relu', lr: 0.02, epochs: 150 },
  checker: { hidden: [24, 24, 12], activation: 'tanh', lr: 0.01, epochs: 600 },
  sine: { hidden: [16, 16], activation: 'tanh', lr: 0.01, epochs: 600 },
  parabola: { hidden: [12], activation: 'tanh', lr: 0.01, epochs: 400 },
  step: { hidden: [12, 12], activation: 'tanh', lr: 0.01, epochs: 400 },
  gauss: { hidden: [16], activation: 'tanh', lr: 0.01, epochs: 500 },
  and: { hidden: [2], activation: 'tanh', lr: 0.05, epochs: 120 },
  or: { hidden: [2], activation: 'tanh', lr: 0.05, epochs: 120 },
  nand: { hidden: [2], activation: 'tanh', lr: 0.05, epochs: 120 },
};

export function localSpec(concept) {
  const c = String(concept).toLowerCase();
  for (const [re, name] of KEYWORDS) {
    if (re.test(c)) return fromBuiltin(name, concept);
  }
  return null;
}

export function fromBuiltin(name, concept = name) {
  const data = makeDataset(name);
  const d = DEFAULTS[name];
  return {
    source: 'builtin', concept, title: data.title, task: data.task, kind: data.kind, data,
    hidden: d.hidden, activation: d.activation, lr: d.lr, epochs: d.epochs,
    explanation: data.task === 'regression'
      ? 'Each hidden neuron learns a bend; adding them together approximates the curve.'
      : 'Each hidden neuron draws one straight boundary; later layers combine them into curved regions.',
  };
}

export const SPEC_PROMPT = `You design tiny neural-network demos. Reply with ONE JSON object only, no prose, using this schema:
{"title": string, "explanation": string (2 sentences: what the network learns and why this architecture),
 "task": "classification" | "regression",
 "features": [1 to 6 short feature names],
 "classes": [2 to 5 class names] (classification only),
 "rows": [[feature values..., label]] (40 to 90 rows of realistic numbers; label is a class name or a number),
 "hidden": [1 to 3 layer sizes, each 2 to 32], "activation": "relu" | "tanh", "learningRate": 0.001 to 0.1, "epochs": 100 to 800}
Make the data follow a learnable real-world pattern with some noise.`;

const clamp = (v, lo, hi, dflt) => (Number.isFinite(+v) ? Math.min(hi, Math.max(lo, +v)) : dflt);

export function parseSpecJSON(text) {
  const s = String(text);
  const a = s.indexOf('{'), b = s.lastIndexOf('}');
  if (a < 0 || b <= a) throw new Error('No JSON found in the AI reply');
  return JSON.parse(s.slice(a, b + 1));
}

// Validate and normalise an AI-generated spec into a trainable dataset.
export function validateSpec(raw, concept) {
  if (!raw || typeof raw !== 'object') throw new Error('Spec is not an object');
  const features = (Array.isArray(raw.features) ? raw.features : []).slice(0, 6).map((f) => String(f).slice(0, 40));
  if (!features.length) throw new Error('Spec has no features');
  const task = raw.task === 'regression' ? 'regression' : 'classification';
  const rowsIn = Array.isArray(raw.rows) ? raw.rows.slice(0, 400) : [];
  let classes = task === 'classification' ? (Array.isArray(raw.classes) ? raw.classes.map(String).slice(0, 8) : []) : null;
  const rows = [];
  for (const r of rowsIn) {
    if (!Array.isArray(r) || r.length !== features.length + 1) continue;
    const x = r.slice(0, -1).map(Number);
    if (!x.every(Number.isFinite)) continue;
    let label = r[r.length - 1];
    if (task === 'regression') { label = Number(label); if (!Number.isFinite(label)) continue; }
    else { label = String(label); if (!classes.includes(label)) { if (classes.length >= 8) continue; classes.push(label); } }
    rows.push([x, label]);
  }
  if (rows.length < 8) throw new Error('Spec has too few valid rows');
  if (task === 'classification' && classes.length < 2) throw new Error('Spec needs at least two classes');
  const mean = features.map((_, j) => rows.reduce((s, r) => s + r[0][j], 0) / rows.length);
  const std = features.map((_, j) => Math.sqrt(rows.reduce((s, r) => s + (r[0][j] - mean[j]) ** 2, 0) / rows.length) || 1);
  const X = rows.map((r) => r[0].map((v, j) => (v - mean[j]) / std[j]));
  let Y, target = null;
  if (task === 'regression') {
    const ys = rows.map((r) => r[1]);
    const ym = ys.reduce((s, v) => s + v, 0) / ys.length;
    const ysd = Math.sqrt(ys.reduce((s, v) => s + (v - ym) ** 2, 0) / ys.length) || 1;
    target = { mean: ym, std: ysd };
    Y = ys.map((v) => [(v - ym) / ysd]);
  } else {
    Y = rows.map((r) => classes.map((c) => (c === r[1] ? 1 : 0)));
  }
  const hidden = (Array.isArray(raw.hidden) ? raw.hidden : [8]).slice(0, 4).map((h) => Math.round(clamp(h, 2, 64, 8)));
  const kind = features.length === 1 ? '1d' : features.length === 2 ? '2d' : 'table';
  const data = { name: 'custom', title: String(raw.title || concept).slice(0, 80), kind, task, X, Y, features, classes, domain: [-2.6, 2.6], norm: { mean, std }, target, raw: rows };
  return {
    source: 'ai', concept, title: data.title, task, kind, data, hidden,
    activation: raw.activation === 'relu' ? 'relu' : 'tanh',
    lr: clamp(raw.learningRate ?? raw.lr, 0.0005, 0.2, 0.01),
    epochs: Math.round(clamp(raw.epochs, 20, 3000, 300)),
    explanation: String(raw.explanation || '').slice(0, 400),
  };
}

export function archSizes(spec) {
  const out = spec.task === 'regression' ? 1 : spec.data.classes.length;
  return [spec.data.features.length, ...spec.hidden, out];
}

export function exportPyTorch(spec) {
  const sizes = archSizes(spec);
  const act = spec.activation === 'relu' ? 'nn.ReLU()' : 'nn.Tanh()';
  const layers = [];
  for (let i = 0; i < sizes.length - 1; i++) {
    layers.push(`    nn.Linear(${sizes[i]}, ${sizes[i + 1]}),`);
    if (i < sizes.length - 2) layers.push(`    ${act},`);
  }
  const cls = spec.task === 'classification';
  const X = JSON.stringify(spec.data.X.map((r) => r.map((v) => +v.toFixed(4))));
  const Y = cls ? JSON.stringify(spec.data.Y.map((r) => r.indexOf(1))) : JSON.stringify(spec.data.Y.map((r) => +r[0].toFixed(4)));
  return `# ${spec.title}
# Generated by J.A.R.V.I.S. Neural Studio. Features are already normalised.
import torch
from torch import nn

X = torch.tensor(${X}, dtype=torch.float32)
y = torch.tensor(${Y}, dtype=torch.${cls ? 'long' : 'float32'})${cls ? '' : '.unsqueeze(1)'}

model = nn.Sequential(
${layers.join('\n')}
)
loss_fn = nn.${cls ? 'CrossEntropyLoss' : 'MSELoss'}()
opt = torch.optim.Adam(model.parameters(), lr=${spec.lr})

for epoch in range(${spec.epochs}):
    perm = torch.randperm(len(X))
    for i in range(0, len(X), 16):
        idx = perm[i:i + 16]
        opt.zero_grad()
        loss = loss_fn(model(X[idx]), y[idx])
        loss.backward()
        opt.step()
    if epoch % 50 == 0:
        print(epoch, loss.item())
${cls ? `
with torch.no_grad():
    acc = (model(X).argmax(1) == y).float().mean().item()
print("accuracy", acc)` : ''}
`;
}
