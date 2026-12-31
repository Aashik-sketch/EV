// Data Lab: paste or drop a table and EV, like a teacher friend, points out what is unusual and what it might mean.
import { analyseTable } from './core/anomaly.js';
import { complete, hasKeyed, explainFailure } from './brain.js';
import { speak } from './voice.js';
import { h, md, openPanel, toast } from './ui.js';

const SAMPLE = `trial,mass_kg,drop_height_m,fall_time_s,efficiency_percent
1,0.50,2.0,0.64,61
2,0.50,2.0,0.63,62
3,0.50,2.0,0.65,60
4,0.50,2.0,0.64,63
5,0.50,2.0,1.92,61
6,0.50,2.0,0.64,124
7,-0.50,2.0,0.63,62
8,0.50,2.0,0.64,61`;

function spark(values, flagged) {
  const W = 220, H = 40, v = values.map((x) => (Number.isFinite(x) ? x : null));
  const ok = v.filter((x) => x !== null), lo = Math.min(...ok), hi = Math.max(...ok);
  const y = (x) => H - 4 - ((x - lo) / (hi - lo || 1)) * (H - 8);
  const NS = 'http://www.w3.org/2000/svg';
  const svg = document.createElementNS(NS, 'svg');
  svg.setAttribute('viewBox', `0 0 ${W} ${H}`);
  svg.classList.add('spark');
  const pts = v.map((x, i) => (x === null ? null : [4 + (i * (W - 8)) / Math.max(1, v.length - 1), y(x)])).filter(Boolean);
  const pl = document.createElementNS(NS, 'polyline');
  pl.setAttribute('points', pts.map((p) => p.join(',')).join(' '));
  svg.append(pl);
  v.forEach((x, i) => {
    if (x === null || !flagged.has(i + 1)) return;
    const c = document.createElementNS(NS, 'circle');
    c.setAttribute('cx', 4 + (i * (W - 8)) / Math.max(1, v.length - 1)); c.setAttribute('cy', y(x)); c.setAttribute('r', 4);
    svg.append(c);
  });
  return svg;
}

export function openDataLab(text = '') {
  const input = h('textarea', { class: 'datain', placeholder: 'Paste CSV or a table copied from a spreadsheet. First row = column names.', rows: 8 });
  input.value = text;
  const out = h('div', { class: 'dataout' });
  const run = async () => {
    let r;
    try { r = analyseTable(input.value); } catch (e) { out.replaceChildren(h('p', { class: 'warnline', text: e.message })); return; }
    const sev = ['', 'note', 'warn', 'alert'];
    out.replaceChildren(
      h('h4', { text: `${r.findings.length} finding${r.findings.length === 1 ? '' : 's'} in ${r.table.rows.length} rows` }),
      h('ul', { class: 'findings' }, r.findings.map((f) => h('li', { class: sev[Math.ceil(f.severity)] || 'note', text: f.text }))),
      h('div', { class: 'sparks' }, r.table.columns.filter((c) => c.values).map((c) => {
        const flagged = new Set(r.findings.filter((f) => f.column === c.name && f.row).map((f) => f.row));
        return h('div', { class: 'sparkcell' }, h('b', { text: c.name }), spark(c.values, flagged), h('small', { text: `median ${+c.stats.median.toFixed(3)} · range ${+c.stats.min.toFixed(3)} to ${+c.stats.max.toFixed(3)}` }));
      })));
    const top = r.findings.slice(0, 2).map((f) => f.text).join(' ');
    if (!hasKeyed()) { speak(r.findings.length ? `I found ${r.findings.length} things worth checking. ${top}` : 'Nothing unusual stands out.'); return; }
    const box = h('div', { class: 'synth' }, h('p', { class: 'dim', text: 'Thinking about what this means…' }));
    out.append(box);
    try {
      const a = await complete({
        system: 'You are E.V., a teacher friend sitting beside the student looking at their data. For the findings below: say which are probably measurement or recording errors, which might be real physics or a real effect, the single most likely explanation for each, and one experiment or check to settle it. Under 170 words.',
        user: `Columns: ${r.numeric.map((c) => `${c.name} (median ${c.stats.median}, sd ${c.stats.sd.toFixed(3)})`).join('; ')}\n\nFindings:\n${r.findings.map((f) => '- ' + f.text).join('\n') || 'none'}`, maxTokens: 450,
      });
      box.replaceChildren(md(a.text));
      speak(a.text.split(/(?<=[.!?])\s/).slice(0, 2).join(' '));
    } catch (e) { box.replaceChildren(h('p', { class: 'dim', text: 'AI explanation unavailable: ' + explainFailure(e) + ' The findings above are computed on this device.' })); }
  };
  const file = h('input', { type: 'file', accept: '.csv,.tsv,.txt', class: 'hidden' });
  file.addEventListener('change', async () => { if (file.files[0]) { input.value = await file.files[0].text(); run(); } });
  openPanel('Data detective', h('div', { class: 'datalab' }, input,
    h('div', { class: 'row' }, h('button', { class: 'primary', text: 'Find anomalies', onclick: run }), h('button', { text: 'Open CSV file', onclick: () => file.click() }), file,
      h('button', { text: 'Try sample lab data', onclick: () => { input.value = SAMPLE; run(); } })), out), true);
  if (text) run();
  else toast('Paste a table, open a CSV, or try the sample.');
}
