// Concept neural network: a topic drawn as layers of concept-neurons (fundamentals -> techniques -> advanced).
// Brightness = your mastery (Bayesian Knowledge Tracing). Click a neuron for its idea, materials and a strengthening question.
import { NETS, findNet, NET_PROMPT, validateNet } from './core/conceptnets.js';
import { mastery, newState, recommend, summary } from './core/bkt.js';
import { states as courseStates, addCourse, courses as allCourses } from './mastery-store.js';
import { stage, upgrade } from './mastery/learner.js';
import { complete, canThink, explainFailure } from './brain.js';
import { memory } from './memory.js';
import { startQuiz } from './tutor.js';
import { h, openPanel, toast } from './ui.js';

const NS = 'http://www.w3.org/2000/svg';

async function loadNet(topic) {
  const id = findNet(topic);
  if (id) return { id, net: NETS[id] };
  const all = await allCourses();
  const byName = Object.entries(all).find(([k, v]) => k === topic || (v.title || '').toLowerCase() === String(topic).toLowerCase());
  if (byName) return { id: byName[0], net: byName[1] };
  const key = 'net.' + topic.toLowerCase().replace(/[^a-z0-9]+/g, '-').slice(0, 40);
  const cached = all[key] || (await memory.get(key));
  if (cached) return { id: key, net: cached };
  const builtin = (why) => ({ id: 'arrays', net: NETS.arrays, note: `${why}: showing the built-in Arrays network. A free Groq or Gemini key, or EV Brain, builds one for "${topic}".` });
  if (!canThink()) return builtin('No AI route right now');
  let net;
  try {
    const r = await complete({ system: NET_PROMPT, user: `Topic: ${topic}`, maxTokens: 2200, temperature: 0.4 });
    net = validateNet(JSON.parse(r.text.slice(r.text.indexOf('{'), r.text.lastIndexOf('}') + 1)));
  } catch (e) { return builtin(Array.isArray(e) || e?.cls ? 'AI unavailable (' + explainFailure(e).replace(/\.$/, '') + ')' : 'The AI network was not valid'); }
  await addCourse(key, net);
  return { id: key, net };
}

function layout(net, W, H) {
  const layers = {};
  for (const [id, n] of Object.entries(net.nodes)) (layers[n.layer] ||= []).push(id);
  const keys = Object.keys(layers).map(Number).sort((a, b) => a - b);
  const pos = {};
  keys.forEach((L, li) => layers[L].forEach((id, i) => {
    pos[id] = [80 + (li * (W - 160)) / Math.max(1, keys.length - 1), (H * (i + 1)) / (layers[L].length + 1)];
  }));
  return pos;
}

export async function openConceptNet(topic = 'arrays') {
  let loaded;
  try { loaded = await loadNet(topic); } catch (e) { toast('Could not build that network: ' + (e.message || e[0]?.message), 'warn'); return ''; }
  const { id: netId, net } = loaded;
  const W = 980, H = 440;
  const states = await courseStates(netId);
  const svg = document.createElementNS(NS, 'svg');
  svg.setAttribute('viewBox', `0 0 ${W} ${H}`);
  svg.classList.add('cnet');
  const pos = layout(net, W, H);
  const side = h('div', { class: 'cnet-side' }, h('p', { class: 'dim', text: 'Click a neuron to see its core idea, materials and a question that strengthens it.' }));
  const el = (tag, attrs, text) => { const e = document.createElementNS(NS, tag); for (const [k, v] of Object.entries(attrs)) e.setAttribute(k, v); if (text) e.textContent = text; return e; };
  const next = recommend(net, states);

  for (const [id, n] of Object.entries(net.nodes)) for (const p of n.prereq || []) {
    if (!pos[p]) continue;
    const m = Math.min(mastery(states[p] || newState()), mastery(states[id] || newState()));
    svg.append(el('line', { x1: pos[p][0], y1: pos[p][1], x2: pos[id][0], y2: pos[id][1], class: 'syn', 'stroke-opacity': (0.25 + 0.7 * m).toFixed(2), 'stroke-width': (1 + 4 * m).toFixed(1) }));
  }
  for (const [id, n] of Object.entries(net.nodes)) {
    const m = mastery(states[id] || newState());
    const g = el('g', { class: 'neuron' + (id === next ? ' next' : ''), tabindex: 0 });
    g.append(el('circle', { cx: pos[id][0], cy: pos[id][1], r: 26, class: 'halo', opacity: m.toFixed(2) }));
    g.append(el('circle', { cx: pos[id][0], cy: pos[id][1], r: 18, class: 'core', 'fill-opacity': (0.15 + 0.85 * m).toFixed(2) }));
    g.append(el('text', { x: pos[id][0], y: pos[id][1] + 40, 'text-anchor': 'middle', class: 'nlabel' }, n.label));
    g.append(el('text', { x: pos[id][0], y: pos[id][1] + 5, 'text-anchor': 'middle', class: 'npct' }, Math.round(m * 100) + '%'));
    g.addEventListener('click', () => showNode(netId, id, n, states, side));
    svg.append(g);
  }
  const sum = summary(net, states);
  openPanel(`Concept network · ${net.title}`, h('div', { class: 'cnet-wrap' },
    h('p', { class: 'dim', text: `${sum.mastered} of ${sum.total} concepts mastered · average ${Math.round(sum.avg * 100)}% · brighter neurons are stronger${next ? ` · next to train: ${net.nodes[next].label}` : ''}` }),
    loaded.note ? h('p', { class: 'warnline', text: loaded.note }) : null,
    h('div', { class: 'cnet-grid' }, svg, side)), true);
  if (next) showNode(netId, next, net.nodes[next], states, side);
  return `Here's your ${net.title} network: ${sum.mastered} of ${sum.total} concepts are strong. ${next ? `I suggest strengthening ${net.nodes[next].label} next.` : ''}`;
}

function showNode(netId, id, n, states, side) {
  const s = states[id] || newState();
  side.replaceChildren(
    h('h4', { text: n.label }),
    h('p', { text: n.idea }),
    h('p', { class: 'dim', text: `Mastery ${Math.round(mastery(s) * 100)}% · stage: ${stage(upgrade(s))} · ${s.attempts || 0} attempts · ${n.prereq?.length ? 'builds on ' + n.prereq.join(', ') : 'a foundation'}` }),
    h('h5', { text: 'Materials' }),
    h('ul', { class: 'mats' }, (n.materials || []).map((m) => h('li', {}, h('span', { class: 'mtype', text: m.type }), h('a', { href: m.url, text: m.title })))),
    n.q ? h('button', { class: 'primary', text: 'Strengthen this neuron', onclick: async () => {
      const t = await startQuiz(n.label, { node: { net: netId, id, label: n.label }, question: { ...n.q, node: { net: netId, id, label: n.label } } });
      document.dispatchEvent(new CustomEvent('ev-say', { detail: t }));
    } }) : null);
}
