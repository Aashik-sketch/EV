// Neural Studio: describe a concept -> spec in milliseconds (or via AI) -> train in a worker -> watch it learn.
import { localSpec, fromBuiltin, validateSpec, parseSpecJSON, SPEC_PROMPT, archSizes, exportPyTorch } from './spec.js';
import { BUILTIN } from './datasets.js';
import { complete, canThink, explainFailure } from '../brain.js';
import { speak } from '../voice.js';
import { h, openPanel, toast } from '../ui.js';

const COLORS = ['#3ee8ff', '#ffb347', '#a98bff', '#5dff9e', '#ff5d7a'];
let worker = null, spec = null, last = null, losses = [];

function canvas(w, hgt, cls) {
  const c = h('canvas', { class: cls, width: w * 2, height: hgt * 2 });
  c.style.width = '100%';
  c.style.aspectRatio = `${w} / ${hgt}`;
  return c;
}

function hex(c, a) {
  const n = parseInt(c.slice(1), 16);
  return `rgba(${n >> 16},${(n >> 8) & 255},${n & 255},${a})`;
}

function drawNetwork(cv, sizes, W) {
  const g = cv.getContext('2d'), w = cv.width, ht = cv.height;
  g.clearRect(0, 0, w, ht);
  const pos = sizes.map((n, l) => Array.from({ length: Math.min(n, 18) }, (_, i) => [40 + (l * (w - 80)) / (sizes.length - 1), ht / 2 + (i - (Math.min(n, 18) - 1) / 2) * Math.min(42, (ht - 40) / Math.min(n, 18))]));
  if (W) {
    let mx = 1e-9;
    for (const wl of W) for (const v of wl) mx = Math.max(mx, Math.abs(v));
    for (let l = 0; l < sizes.length - 1; l++) {
      const nin = sizes[l];
      pos[l + 1].forEach((p2, j) => pos[l].forEach((p1, i) => {
        const v = W[l][j * nin + i];
        g.strokeStyle = v >= 0 ? hex('#3ee8ff', 0.15 + 0.75 * Math.abs(v) / mx) : hex('#ff8a3d', 0.15 + 0.75 * Math.abs(v) / mx);
        g.lineWidth = 0.6 + 4 * Math.abs(v) / mx;
        g.beginPath(); g.moveTo(p1[0], p1[1]); g.lineTo(p2[0], p2[1]); g.stroke();
      }));
    }
  }
  pos.forEach((layer, l) => layer.forEach(([x, y]) => {
    g.fillStyle = l === 0 ? '#ffb347' : l === sizes.length - 1 ? '#5dff9e' : '#0b1824';
    g.strokeStyle = '#3ee8ff'; g.lineWidth = 2.5;
    g.beginPath(); g.arc(x, y, 11, 0, Math.PI * 2); g.fill(); g.stroke();
  }));
  g.fillStyle = '#7fa8ba'; g.font = '22px ui-monospace, Menlo, monospace'; g.textAlign = 'center';
  sizes.forEach((n, l) => g.fillText(l === 0 ? `in ${n}` : l === sizes.length - 1 ? `out ${n}` : `h${l} ${n}`, pos[l][0][0], ht - 8));
}

function drawField(cv, data, msg) {
  const g = cv.getContext('2d'), w = cv.width, ht = cv.height;
  const [lo, hi] = data.domain;
  const sx = (x) => ((x - lo) / (hi - lo)) * w, sy = (y) => ht - ((y - lo) / (hi - lo)) * ht;
  g.fillStyle = '#060b12'; g.fillRect(0, 0, w, ht);
  if (msg?.grid) {
    const { res, cls, conf } = msg.grid;
    const cw = w / res, ch = ht / res;
    for (let r = 0; r < res; r++) for (let c = 0; c < res; c++) {
      const k = r * res + c;
      g.fillStyle = hex(COLORS[cls[k] % COLORS.length], 0.12 + 0.45 * Math.max(0, (conf[k] - 0.5) * 2));
      g.fillRect(c * cw, r * ch, cw + 1, ch + 1);
    }
  }
  if (data.kind === '1d') {
    g.strokeStyle = 'rgba(127,168,186,.25)'; g.beginPath(); g.moveTo(0, sy(0)); g.lineTo(w, sy(0)); g.stroke();
    for (let i = 0; i < data.X.length; i++) { g.fillStyle = '#ffb347'; g.beginPath(); g.arc(sx(data.X[i][0]), sy(data.Y[i][0]), 5, 0, Math.PI * 2); g.fill(); }
    if (msg?.curve) { g.strokeStyle = '#3ee8ff'; g.lineWidth = 5; g.beginPath(); msg.curve.forEach(([x, y], i) => (i ? g.lineTo(sx(x), sy(y)) : g.moveTo(sx(x), sy(y)))); g.stroke(); }
    return;
  }
  for (let i = 0; i < data.X.length; i++) {
    const k = data.Y[i].indexOf(1);
    g.fillStyle = COLORS[k % COLORS.length]; g.strokeStyle = '#020407'; g.lineWidth = 2;
    g.beginPath(); g.arc(sx(data.X[i][0]), sy(data.X[i][1]), 6, 0, Math.PI * 2); g.fill(); g.stroke();
  }
}

function drawLoss(cv) {
  const g = cv.getContext('2d'), w = cv.width, ht = cv.height;
  g.clearRect(0, 0, w, ht);
  if (losses.length < 2) return;
  const mx = Math.max(...losses), mn = Math.min(...losses);
  g.strokeStyle = '#ffb347'; g.lineWidth = 4; g.beginPath();
  losses.forEach((v, i) => { const x = (i / (losses.length - 1)) * w, y = ht - 8 - ((v - mn) / (mx - mn || 1)) * (ht - 16); i ? g.lineTo(x, y) : g.moveTo(x, y); });
  g.stroke();
}

async function makeSpec(concept, status) {
  const local = localSpec(concept);
  if (local) { status('Matched a built-in pattern instantly.'); return local; }
  if (!canThink()) { status('No AI route right now: training the closest built-in network. A free Groq or Gemini key, or EV Brain, designs custom ones.'); return fromBuiltin(closestBuiltin(concept), concept); }
  status('Designing a dataset and architecture with AI…');
  try {
    const r = await complete({ system: SPEC_PROMPT, user: `Concept: ${concept}`, maxTokens: 2200, temperature: 0.4 });
    return validateSpec(parseSpecJSON(r.text), concept);
  } catch (e) {
    const why = Array.isArray(e) || e?.cls || e?.status != null ? explainFailure(e) : 'the AI design was not valid';
    status(`AI design failed (${why.replace(/\.$/, '')}). Training the closest built-in network instead.`);
    return fromBuiltin(closestBuiltin(concept), concept);
  }
}
// Picks the built-in dataset whose shape best fits a free-text concept (used when no AI can design one).
export function closestBuiltin(concept) {
  const s = String(concept).toLowerCase();
  const rules = [
    [/\b(?:wave|periodic|oscillat|season|cycle|sin)/, 'sine'], [/\b(?:bell|normal|gaussian|peak)/, 'gauss'], [/\b(?:threshold|step|on.?off|switch)/, 'step'],
    [/\b(?:predict|fit|regress|price|score|marks|temperature|curve|trend|how much|how many)/, 'parabola'],
    [/\b(?:ring|inside|outside|radius|circle|distance)/, 'circle'], [/\b(?:grid|chess|checker|tile)/, 'checker'], [/\b(?:xor|opposite|either)/, 'xor'],
    [/\b(?:and gate|both)/, 'and'], [/\b(?:cluster|group|segment|categor|types|kinds|species)/, 'blobs'], [/\b(?:pass|fail|spam|yes or no|binary|two classes|fraud|disease)/, 'moons'],
  ];
  return (rules.find(([re]) => re.test(s)) || [null, 'blobs'])[1];
}

export async function openStudio(concept = '') {
  const input = h('input', { class: 'nn-input', placeholder: 'Describe a concept: spiral, XOR, "predict exam pass from study hours and sleep"…', value: concept });
  const status = h('p', { class: 'dim nn-status', text: 'Neural networks learn patterns from examples. Describe one and press Build.' });
  const info = h('div', { class: 'nn-info' });
  const net = canvas(560, 300, 'nn-net'), field = canvas(300, 300, 'nn-field'), loss = canvas(300, 90, 'nn-loss');
  const predict = h('div', { class: 'nn-predict' });
  const presets = h('div', { class: 'chips' }, Object.entries(BUILTIN).map(([k, v]) => h('button', { class: 'chipbtn', text: k, title: v.title, onclick: () => { input.value = k; build(); } })));
  const btnBuild = h('button', { class: 'primary', text: 'Build & train', onclick: () => build() });
  const btnStop = h('button', { text: 'Stop', onclick: () => worker?.postMessage({ cmd: 'stop' }) });
  const btnCode = h('button', { text: 'Export PyTorch', onclick: () => { if (!spec) return; navigator.clipboard.writeText(exportPyTorch(spec)); toast('PyTorch code copied to clipboard.'); } });
  const btnJson = h('button', { text: 'Download weights', onclick: () => { if (!last) return; const a = h('a', { download: 'ev-network.json' }); a.href = URL.createObjectURL(new Blob([JSON.stringify({ spec: { title: spec.title, features: spec.data.features, classes: spec.data.classes, norm: spec.data.norm }, model: last })], { type: 'application/json' })); a.click(); } });
  input.addEventListener('keydown', (e) => { if (e.key === 'Enter') build(); });
  const body = h('div', { class: 'studio' },
    h('div', { class: 'row' }, input, btnBuild, btnStop), presets, status,
    h('div', { class: 'nn-grid' }, h('div', { class: 'nn-left' }, net, info), h('div', { class: 'nn-right' }, field, h('small', { class: 'dim', text: 'Loss' }), loss)),
    predict, h('div', { class: 'row' }, btnCode, btnJson));
  openPanel('Neural Studio', body, true);
  drawNetwork(net, [2, 6, 6, 2], null);
  if (concept) setTimeout(build, 0);

  async function build() {
    const c = input.value.trim();
    if (!c) { input.focus(); return; }
    const t0 = performance.now();
    try { spec = await makeSpec(c, (t) => { status.textContent = t; }); } catch (e) { status.textContent = 'Could not design that network: ' + (e.message || e[0]?.message) + '. Pick a preset above.'; return; }
    const sizes = archSizes(spec);
    const designMs = Math.round(performance.now() - t0);
    status.textContent = `${spec.title}. ${spec.explanation || ''}`;
    losses = [];
    drawNetwork(net, sizes, null);
    drawField(field, spec.data, null);
    worker?.terminate();
    worker = new Worker(new URL('./worker.js', import.meta.url), { type: 'module' });
    const params = sizes.slice(1).reduce((s, n, i) => s + n * sizes[i] + n, 0);
    worker.onmessage = (e) => {
      const m = e.data;
      if (m.type === 'progress') {
        losses.push(m.loss);
        drawNetwork(net, sizes, m.weights);
        if (spec.data.features.length <= 2) drawField(field, spec.data, m);
        drawLoss(loss);
        info.replaceChildren(
          h('span', {}, h('b', { text: `${m.epoch}/${m.epochs}` }), ' epochs'), h('span', {}, h('b', { text: m.loss.toFixed(4) }), ' loss'),
          m.acc != null ? h('span', {}, h('b', { text: (m.acc * 100).toFixed(1) + '%' }), ' accuracy') : null,
          h('span', {}, h('b', { text: params.toLocaleString() }), ' parameters'), h('span', {}, h('b', { text: `${designMs + Math.round(m.ms)} ms` }), ' total'));
      } else if (m.type === 'done') {
        last = m.model;
        const acc = spec.task === 'classification' ? info.querySelector('span:nth-child(3) b')?.textContent : null;
        speak(`Network trained${acc ? ` to ${acc.replace('%', ' percent')} accuracy` : ''} in ${(m.ms / 1000).toFixed(1)} seconds.`);
        renderPredict();
      }
    };
    worker.postMessage({ cmd: 'train', X: spec.data.X, Y: spec.data.Y, sizes, activation: spec.activation, output: spec.task === 'regression' ? 'linear' : 'softmax', lr: spec.lr, epochs: spec.epochs, features: spec.data.features.length, domain: spec.data.domain });
  }

  function renderPredict() {
    if (spec.source !== 'ai' || !last) { predict.replaceChildren(); return; }
    const fields = spec.data.features.map((f, j) => h('label', {}, f, h('input', { type: 'number', step: 'any', value: spec.data.norm.mean[j].toFixed(2), 'data-j': j })));
    const out = h('b', { class: 'nn-out' });
    const run = () => {
      const x = fields.map((l, j) => (Number(l.querySelector('input').value) - spec.data.norm.mean[j]) / spec.data.norm.std[j]);
      const p = forward(last, x);
      out.textContent = spec.task === 'regression' ? `≈ ${(p[0] * spec.data.target.std + spec.data.target.mean).toFixed(3)}` : spec.data.classes.map((c, i) => `${c} ${(p[i] * 100).toFixed(0)}%`).join(' · ');
    };
    fields.forEach((f) => f.addEventListener('input', run));
    predict.replaceChildren(h('h4', { text: 'Try it' }), h('div', { class: 'row' }, fields), out);
    run();
  }
}

function forward(model, x) {
  let a = x;
  const act = { tanh: Math.tanh, relu: (v) => Math.max(0, v), leaky: (v) => (v > 0 ? v : 0.01 * v), sigmoid: (v) => 1 / (1 + Math.exp(-v)), linear: (v) => v }[model.activation];
  for (let l = 0; l < model.W.length; l++) {
    const nin = model.sizes[l], nout = model.sizes[l + 1], z = [];
    for (let j = 0; j < nout; j++) { let s = model.b[l][j]; for (let i = 0; i < nin; i++) s += model.W[l][j * nin + i] * a[i]; z.push(s); }
    if (l < model.W.length - 1) a = z.map(act);
    else if (model.output === 'softmax') { const mx = Math.max(...z); const e = z.map((v) => Math.exp(v - mx)); const s = e.reduce((p, q) => p + q, 0); a = e.map((v) => v / s); }
    else a = z;
  }
  return a;
}
