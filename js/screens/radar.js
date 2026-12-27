// Mastery Radar: seven evidence dimensions, stages, Spider-Sense (what is fading), Villain Files (Error DNA across
// subjects), Knowledge Debt, Prerequisite X-ray, Study Compiler and the Mastery Passport.
import { courses, allStates, spiderSense, radarModelLoaded } from '../mastery-store.js';
import { courseSummary, stage, upgrade, mastery, calibrationLabel } from '../mastery/learner.js';
import { DIMS, STAGES } from '../mastery/types.js';
import { misconceptionMap, ERROR_LABEL, ERROR_FIX } from '../mastery/errordna.js';
import { compileBlock, prerequisiteXray, knowledgeDebt, passport } from '../mastery/compiler.js';
import { memory } from '../memory.js';
import { settings } from '../settings.js';
import { speak } from '../voice.js';
import { at, cancel } from '../scheduler.js';
import { h, openPanel, toast } from '../ui.js';

const NS = 'http://www.w3.org/2000/svg';
const svgEl = (tag, attrs = {}, text) => { const e = document.createElementNS(NS, tag); for (const [k, v] of Object.entries(attrs)) e.setAttribute(k, v); if (text != null) e.textContent = text; return e; };

function radarSVG(dims) {
  const W = 360, c = 180, R = 130, n = DIMS.length;
  const svg = svgEl('svg', { viewBox: `-50 -10 ${W + 100} ${W + 20}`, class: 'radar' });
  const pt = (i, r) => [c + r * Math.sin((2 * Math.PI * i) / n), c - r * Math.cos((2 * Math.PI * i) / n)];
  for (const f of [0.25, 0.5, 0.75, 1]) svg.append(svgEl('polygon', { class: 'ring', points: DIMS.map((_, i) => pt(i, R * f).join(',')).join(' ') }));
  DIMS.forEach((d, i) => { const [x, y] = pt(i, R); svg.append(svgEl('line', { class: 'axis', x1: c, y1: c, x2: x, y2: y })); const [lx, ly] = pt(i, R + 26); svg.append(svgEl('text', { x: lx, y: ly + 4, 'text-anchor': 'middle', class: 'rlabel' }, d)); });
  svg.append(svgEl('polygon', { class: 'shape', points: DIMS.map((d, i) => pt(i, R * Math.max(0.03, dims[d] || 0)).join(',')).join(' ') }));
  DIMS.forEach((d, i) => { const [x, y] = pt(i, R * Math.max(0.03, dims[d] || 0)); svg.append(svgEl('circle', { cx: x, cy: y, r: 4, class: 'dot' })); });
  return svg;
}

export async function openRadar(courseId = null) {
  const all = await courses();
  const ids = Object.keys(all);
  const cid = courseId && all[courseId] ? courseId : (await memory.get('lastCourse')) || ids[0];
  await memory.set('lastCourse', cid);
  const net = all[cid];
  const st = (await allStates())[cid] || {};
  const evidence = await memory.evidence();
  const sum = courseSummary(st, Object.keys(net.nodes));
  const sense = (await spiderSense()).filter((a) => a.course === cid);
  const mm = misconceptionMap(evidence);
  const debt = knowledgeDebt(net, evidence, cid).slice(0, 5);
  const pick = h('select', { class: 'nn-input' }, ids.map((id) => h('option', { value: id, text: all[id].title || id })));
  pick.value = cid;
  pick.addEventListener('change', () => openRadar(pick.value));
  const label = (id) => net.nodes[id]?.label || id;
  const xrayOut = h('div', {});
  const xraySel = h('select', { class: 'nn-input' }, Object.entries(net.nodes).map(([id, n]) => h('option', { value: id, text: n.label })));
  const blockOut = h('div', {});
  const minutes = h('input', { type: 'number', class: 'nn-input mini', value: 30, min: 6, max: 120 });

  const body = h('div', { class: 'radar-screen' },
    h('div', { class: 'row' }, h('b', { text: 'Course ' }), pick, h('span', { class: 'dim', text: `${evidence.filter((e) => e.course === cid).length} learning events recorded · Forgetting model: ${radarModelLoaded() ? 'your XGBoost' : 'built-in curve'}` })),
    h('div', { class: 'radar-grid' },
      h('section', {}, h('h4', { text: 'Mastery dimensions' }), radarSVG(sum.dims),
        h('div', { class: 'stages' }, STAGES.map((s) => h('div', { class: 'stage-bar' }, h('span', { text: s }), h('i', { style: `--w:${Math.round((sum.stages[s] / Math.max(1, Object.keys(net.nodes).length)) * 100)}%` }), h('b', { text: String(sum.stages[s]) }))))),
      h('section', {},
        h('h4', { text: `Spider-Sense · ${sense.length} fading` }),
        sense.length ? h('ul', { class: 'facts' }, sense.slice(0, 6).map((a) => h('li', {}, h('b', { text: label(a.concept) }), ` · recall ${Math.round(a.recall * 100)}%`))) : h('p', { class: 'dim', text: 'Nothing is fading. Practise something new.' }),
        h('h4', { text: 'Villain files (Error DNA)' }),
        mm.nemesis ? h('p', {}, h('b', { text: 'Nemesis: ' + ERROR_LABEL[mm.nemesis] }), ` (${mm.totals[mm.nemesis]} times). ${ERROR_FIX[mm.nemesis]}`) : h('p', { class: 'dim', text: 'No mistakes recorded yet.' }),
        mm.crossCutting.length ? h('p', { class: 'warnline', text: `Across subjects: ${mm.crossCutting.map((k) => ERROR_LABEL[k]).join(', ')}. This is a habit, not a gap in one topic.` }) : null,
        h('h4', { text: 'Knowledge debt' }),
        debt.length ? h('ul', { class: 'facts' }, debt.map((d) => h('li', {}, h('b', { text: d.label }), ` · ${d.guesses} guesses, ${d.hinted} heavy-hint, ${d.failed} wrong · ${d.atRisk} later topics at risk`))) : h('p', { class: 'dim', text: 'No debt. Guessed or heavily hinted concepts appear here.' }))),
    h('h4', { text: 'Prerequisite X-ray' }),
    h('div', { class: 'row' }, xraySel, h('button', { text: 'Find the root gap', onclick: () => {
      const weak = prerequisiteXray(net, st, xraySel.value);
      xrayOut.replaceChildren(h('p', { text: weak.length ? `Fix these first, from the bottom up: ${weak.map(label).join(' → ')}.` : `All prerequisites of ${label(xraySel.value)} look solid. Work on it directly.` }));
    } })), xrayOut,
    h('h4', { text: 'Study Compiler' }),
    h('div', { class: 'row' }, minutes, h('span', { class: 'dim', text: 'minutes' }), h('button', { class: 'primary', text: 'Compile my session', onclick: () => {
      const bursts = compileBlock(net, st, { minutes: +minutes.value || 30, due: sense.map((a) => a.concept) });
      blockOut.replaceChildren(h('ol', { class: 'bursts' }, bursts.map((b) => h('li', { class: 'burst ' + b.kind }, h('b', { text: `${b.minute}′` }), ` ${b.label} `, h('small', { text: `${b.minutes} min` })))),
        h('button', { text: 'Run it with voice cues', onclick: () => runBlock(bursts) }));
    } })), blockOut,
    h('h4', { text: 'Concepts' }),
    h('table', { class: 'ctable' }, h('tr', {}, ['Concept', 'Stage', 'Mastery', 'Recall', 'Calibration'].map((t) => h('th', { text: t }))),
      Object.entries(net.nodes).map(([id, n]) => { const s = upgrade(st[id]); return h('tr', {}, h('td', { text: n.label }), h('td', {}, h('span', { class: 'stg ' + stage(s), text: stage(s) })), h('td', { text: Math.round(mastery(s) * 100) + '%' }), h('td', { text: Math.round(s.dims.recall * 100) + '%' }), h('td', { text: calibrationLabel(s) })); })),
    h('div', { class: 'row' },
      h('button', { text: 'Mastery Passport (JSON)', onclick: () => exportPassport('json') }),
      h('button', { text: 'Mastery Passport (print)', onclick: () => exportPassport('html') })));
  openPanel('Mastery Radar', body, true);
  return sense.length ? `${sense.length} concept${sense.length > 1 ? 's are' : ' is'} fading in ${net.title}. Spider-sense says: ${label(sense[0].concept)} first.` : `${net.title}: ${sum.stages.stable + sum.stages['transfer-ready'] + sum.stages.durable} concepts stable or better.`;
}

// Speaks each burst at its start time. Uses the single scheduler; cancelled with "stop study".
export function runBlock(bursts) {
  const t0 = Date.now();
  bursts.forEach((b, i) => at('burst-' + i, t0 + b.minute * 60e3 + 500, () => { speak(b.label); toast(`${b.minute}′ · ${b.label}`, 'alert'); }));
  at('burst-end', t0 + (bursts.at(-1).minute + bursts.at(-1).minutes) * 60e3, () => speak('Session complete. Tell me the one idea you will remember tomorrow.'));
  toast(`Session of ${bursts.length} bursts started.`);
}
export function cancelBlock() { for (let i = 0; i < 40; i++) cancel('burst-' + i); cancel('burst-end'); }

async function exportPassport(kind) {
  const p = await passport(settings.get().name, await courses(), await allStates(), await memory.evidence());
  if (kind === 'json') {
    const a = h('a', { download: 'ev-mastery-passport.json' });
    a.href = URL.createObjectURL(new Blob([JSON.stringify(p, null, 1)], { type: 'application/json' }));
    a.click();
    return;
  }
  const w = window.open('', '_blank', 'noopener');
  if (!w) { toast('Allow pop-ups to print the passport.', 'warn'); return; }
  const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
  w.document.write(`<!doctype html><meta charset="utf-8"><title>Mastery Passport</title><style>body{font:14px system-ui;margin:32px;color:#111}h1{margin:0}table{border-collapse:collapse;width:100%;margin-top:16px}td,th{border:1px solid #ccc;padding:6px 8px;text-align:left}small{color:#666}</style>
<h1>Mastery Passport</h1><p>${esc(p.student)} · issued ${esc(p.issued.slice(0, 10))} · ${p.evidenceCount} learning events</p>
<table><tr><th>Course</th><th>Concept</th><th>Stage</th><th>Mastery</th><th>Evidence</th><th>Last practised</th></tr>${p.skills.map((s) => `<tr><td>${esc(s.course)}</td><td>${esc(s.label)}</td><td>${esc(s.stage)}</td><td>${Math.round(s.mastery * 100)}%</td><td>${s.evidence}</td><td>${esc(s.last || '')}</td></tr>`).join('')}</table>
<p><small>Evidence fingerprint (SHA-256): ${p.evidenceSha256}</small></p><script>print()</script>`);
  w.document.close();
}
