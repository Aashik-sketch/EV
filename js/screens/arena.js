// Recall Arena: one question at a time. Say how sure you are first, then answer; clues cost credit (Training Wheels);
// mistakes get a cause (Error DNA). "Multiverse" mutates the question; Exam Rehearsal adds a timer once you're stable.
import * as tutor from '../tutor.js';
import { courses, states as courseStates, spiderSense } from '../mastery-store.js';
import { recommend } from '../core/bkt.js';
import { stage, upgrade } from '../mastery/learner.js';
import { ERROR_LABEL, ERROR_FIX } from '../mastery/errordna.js';
import { mutate, saveExplanation } from '../features.js';
import { canThink } from '../brain.js';
import { speak } from '../voice.js';
import { memory } from '../memory.js';
import { h, openPanel, toast } from '../ui.js';

let timer = 0;

async function nextItem(cid, { rehearsal = false } = {}) {
  const all = await courses();
  const net = all[cid];
  const st = await courseStates(cid);
  const due = (await spiderSense()).find((a) => a.course === cid && net.nodes[a.concept]?.q);
  let id = due?.concept;
  if (!id && rehearsal) id = Object.keys(net.nodes).filter((k) => net.nodes[k].q && ['stable', 'transfer-ready', 'durable'].includes(stage(upgrade(st[k])))).sort(() => Math.random() - 0.5)[0];
  if (!id) id = recommend(net, st);
  if (!id || !net.nodes[id]?.q) id = Object.keys(net.nodes).find((k) => net.nodes[k].q);
  return id ? { id, node: net.nodes[id], net, due: !!due } : null;
}

export async function openArena(courseId = null, { rehearsal = false } = {}) {
  const all = await courses();
  const cid = courseId && all[courseId] ? courseId : (await memory.get('lastCourse')) || Object.keys(all)[0];
  const item = await nextItem(cid, { rehearsal });
  if (!item) { toast(rehearsal ? 'Exam rehearsal unlocks once a concept is stable (two unaided successes on different days).' : 'This course has no questions yet.', 'warn'); return ''; }
  const { id, node, due } = item;
  const intro = await tutor.startQuiz(node.label, { node: { net: cid, id, label: node.label }, question: { ...node.q, node: { net: cid, id, label: node.label } } });
  const conf = h('input', { type: 'range', min: 0, max: 100, value: 50, class: 'conf' });
  const confOut = h('b', { text: '50%' });
  conf.addEventListener('input', () => { confOut.textContent = conf.value + '%'; });
  const ans = h('textarea', { class: 'datain', rows: 4, placeholder: 'Your answer. Explain the why, not only the what.' });
  const feedback = h('div', { class: 'arena-feedback' });
  const clueBtn = h('button', { text: 'Clue (training wheels)', onclick: () => { const t = tutor.hint(); feedback.append(h('p', { class: 'clue', text: t })); speak(t); } });
  const submit = h('button', { class: 'primary', text: 'Submit', onclick: async () => {
    if (!ans.value.trim()) { ans.focus(); return; }
    clearInterval(timer);
    submit.disabled = true;
    const say = await tutor.answer(ans.value, { confidence: conf.value / 100 });
    if (/^Kn|explain/i.test(node.q?.text || '')) saveExplanation(node.label, ans.value);
    feedback.append(h('p', { text: say }));
    const r = tutor.lastResult;
    if (r?.error) feedback.append(h('p', { class: 'villain' }, h('b', { text: 'Villain file: ' + ERROR_LABEL[r.error] + '. ' }), ERROR_FIX[r.error]));
    if (r?.stage && r.stage !== r.prevStage) feedback.append(h('p', { class: 'milestone', text: `${node.label}: ${r.prevStage} → ${r.stage}` }));
    speak(say);
    if (!tutor.activeQuestion()) next.hidden = false; else submit.disabled = false;
  } });
  const next = h('button', { text: 'Next question', hidden: true, onclick: () => openArena(cid, { rehearsal }) });
  const multi = h('button', { text: 'Multiverse variant', onclick: async () => {
    if (!canThink()) { toast('Multiverse variants need an AI route: a free key, EV Brain, or wait a minute for the keyless AI.', 'warn'); return; }
    multi.disabled = true;
    try {
      const v = (await mutate(node.q.text, node.label))[0];
      await tutor.startQuiz(node.label, { question: { ...v, kind: 'mutation', node: { net: cid, id, label: node.label } } });
      qText.textContent = `Multiverse (${v.kind}): ${v.text}`;
      speak(v.text);
    } catch (e) { toast(e.message, 'warn'); } finally { multi.disabled = false; }
  } });
  const qText = h('p', { class: 'arena-q', text: node.q.text });
  const clock = h('span', { class: 'arena-clock' });
  if (rehearsal) {
    let left = 90;
    clock.textContent = '1:30';
    clearInterval(timer);
    timer = setInterval(() => { left--; clock.textContent = `${Math.floor(left / 60)}:${String(left % 60).padStart(2, '0')}`; if (left <= 0) { clearInterval(timer); submit.click(); } }, 1000);
  }
  openPanel(rehearsal ? 'Exam rehearsal' : 'Recall Arena', h('div', { class: 'arena' },
    h('div', { class: 'row' }, h('span', { class: 'stg ' + stage(upgrade((await courseStates(cid))[id])), text: node.label }), due ? h('span', { class: 'sense', text: 'Spider-Sense: fading' }) : null, clock),
    qText,
    h('label', { class: 'conf-row' }, 'How sure are you, before answering? ', conf, confOut),
    ans, h('div', { class: 'row' }, submit, clueBtn, multi, next), feedback), true);
  speak(intro.replace(/\s+Take your time.*$/, ''));
  ans.focus();
  return '';
}
