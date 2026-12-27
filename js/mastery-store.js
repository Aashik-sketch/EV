// Connects the Mastery 2.0 engine (TypeScript, js/mastery/) to EV's storage: courses, learner states and the
// Cognitive Flight Recorder. Also loads your trained XGBoost Forgetting Radar model when present.
import { applyEvidence, upgrade, mastery, stage } from './mastery/learner.js';
import { scan } from './mastery/radar.js';
import { loadXgb } from './mastery/xgb.js';
import { classify } from './mastery/errordna.js';
import { NETS } from './core/conceptnets.js';
import { memory } from './memory.js';

let xgb = undefined;
export async function radarModel() {
  if (xgb !== undefined) return xgb;
  try {
    const r = await fetch(new URL('../models/xgb-recall.json', import.meta.url), { cache: 'force-cache' });
    xgb = r.ok ? loadXgb(await r.json()) : null;
  } catch { xgb = null; }
  return xgb;
}
export const radarModelLoaded = () => !!xgb;

export async function courses() {
  const custom = await memory.get('courses', {});
  return { ...Object.fromEntries(Object.entries(NETS).map(([k, v]) => [k, { ...v, builtin: true }])), ...custom };
}
export async function addCourse(id, net) {
  const c = await memory.get('courses', {});
  c[id] = { ...net, created: Date.now() };
  await memory.set('courses', c);
}
export async function removeCourse(id) {
  const c = await memory.get('courses', {});
  delete c[id];
  await memory.set('courses', c);
  await memory.remove('mastery3.' + id);
  await memory.deleteEvidence(id);
}

// Learner states for a course. EV 2 states (BKT only) are upgraded the first time.
export async function states(course) {
  let s = await memory.get('mastery3.' + course);
  if (!s) {
    const old = await memory.get('mastery.' + course, {});
    s = Object.fromEntries(Object.entries(old).map(([k, v]) => [k, upgrade(v)]));
  }
  return s;
}
export async function allStates() {
  const out = {};
  for (const id of Object.keys(await courses())) out[id] = await states(id);
  return out;
}

let seq = 0;
// Records one learning event and updates the learner model. Returns the new state, its stage and the error class.
export async function record({ course, concept, kind = 'recall', correct, confidence = null, hints = 0, secs = 0, answer = '', expected = '', keys = [], feedback = '' }) {
  const error = correct >= 0.7 ? null : classify({ answer, expected, keys, secs, feedback });
  const ev = { id: `${Date.now().toString(36)}-${(++seq).toString(36)}`, course, concept, kind, correct: +Math.max(0, Math.min(1, correct)).toFixed(2), confidence, hints, secs: Math.round(secs), error, at: Date.now() };
  await memory.addEvidence(ev);
  const st = await states(course);
  st[concept] = applyEvidence(st[concept], ev);
  await memory.set('mastery3.' + course, st);
  return { state: st[concept], stage: stage(st[concept]), error, evidence: ev };
}

export async function spiderSense(threshold = 0.7) {
  return scan(await allStates(), Date.now(), await radarModel(), threshold);
}
export { mastery, stage, upgrade };
