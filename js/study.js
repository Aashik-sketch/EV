// Study tracker: focused vs idle time, distractions (via the companion's front-app sampling), questions, quiz speed and
// accuracy, and how fast you learn. Writes one compact record per session; costs nothing while no session runs.
import { memory } from './memory.js';
import { companion } from './companion.js';
import { settings } from './settings.js';

let sess = null, sampler = null, lastInput = Date.now();
const IDLE_MS = 3 * 60e3;
['pointerdown', 'keydown'].forEach((e) => addEventListener(e, () => { lastInput = Date.now(); }, { passive: true }));

export const studyActive = () => !!sess;

export function logEvent(type, data = {}) {
  if (!sess) return;
  sess.events.push({ type, t: Date.now(), ...data });
  if (type === 'ask' || type === 'command') lastInput = Date.now();
}

export function startStudy(topic = '') {
  if (sess) return `Already tracking your session${sess.topic ? ' on ' + sess.topic : ''}.`;
  sess = { topic, start: Date.now(), events: [], apps: {}, focusMs: 0, idleMs: 0, lastTick: Date.now(), distractions: 0 };
  const distract = settings.get().distractions.toLowerCase().split(/\s*,\s*/).filter(Boolean);
  // One sample every 20 s: which app is in front, and whether you've been idle.
  sampler = setInterval(async () => {
    const now = Date.now(), dt = now - sess.lastTick;
    sess.lastTick = now;
    const idle = now - lastInput > IDLE_MS && document.hidden;
    let app = document.hidden ? 'elsewhere' : 'EV';
    if (companion.ok && settings.get().trackApps) app = (await companion.call('frontmost').catch(() => ({}))).app || app;
    sess.apps[app] = (sess.apps[app] || 0) + dt;
    const isDistraction = distract.some((d) => app.toLowerCase().includes(d));
    if (isDistraction) sess.distractions += dt; else if (idle) sess.idleMs += dt; else sess.focusMs += dt;
    if (isDistraction && sess.distractions > 5 * 60e3 && !sess.warned) { sess.warned = true; document.dispatchEvent(new CustomEvent('ev-nudge', { detail: `Five minutes on ${app}. Back to ${sess.topic || 'it'}?` })); }
  }, 20e3);
  return `Study session started${topic ? ' on ' + topic : ''}. I'll track focus and how fast you're learning. Say "stop study session" when done.`;
}

export async function stopStudy() {
  if (!sess) return { say: 'No study session is running.' };
  clearInterval(sampler);
  const s = sess;
  sess = null;
  const total = Date.now() - s.start;
  const quizzes = s.events.filter((e) => e.type === 'quiz');
  const rec = {
    topic: s.topic, start: s.start, minutes: Math.round(total / 60e3), focus: Math.round(s.focusMs / 60e3), idle: Math.round(s.idleMs / 60e3),
    distracted: Math.round(s.distractions / 60e3), questions: s.events.filter((e) => e.type === 'ask').length, quizzes: quizzes.length,
    correct: quizzes.filter((q) => q.credit >= 0.5).length, avgSecs: quizzes.length ? Math.round(quizzes.reduce((a, q) => a + q.secs, 0) / quizzes.length) : null,
    clues: quizzes.reduce((a, q) => a + q.clues, 0), topApps: Object.entries(s.apps).sort((a, b) => b[1] - a[1]).slice(0, 4).map(([a, ms]) => [a, Math.round(ms / 60e3)]),
  };
  const log = await memory.get('studylog', []);
  log.push(rec);
  await memory.set('studylog', log.slice(-200));
  return { say: sessionSummary(rec), record: rec };
}

function sessionSummary(r) {
  const pct = r.minutes ? Math.round((r.focus / Math.max(1, r.minutes)) * 100) : 0;
  const parts = [`${r.minutes} minutes, ${pct}% focused.`];
  if (r.quizzes) parts.push(`${r.correct} of ${r.quizzes} questions right${r.avgSecs ? `, about ${r.avgSecs} seconds each` : ''}${r.clues ? `, ${r.clues} clues used` : ''}.`);
  if (r.distracted) parts.push(`${r.distracted} minutes went to distractions.`);
  return parts.join(' ');
}

// Trends across sessions: focus ratio, accuracy, speed, and concrete advice.
export async function report() {
  const log = await memory.get('studylog', []);
  if (!log.length) return { say: 'No study sessions yet. Say "start study session on" and a topic.', rows: [] };
  const recent = log.slice(-7), older = log.slice(-14, -7);
  const agg = (L) => {
    const m = L.reduce((a, r) => a + r.minutes, 0) || 1;
    const q = L.reduce((a, r) => a + r.quizzes, 0), c = L.reduce((a, r) => a + r.correct, 0);
    const secs = L.filter((r) => r.avgSecs).map((r) => r.avgSecs);
    return { minutes: m, focus: L.reduce((a, r) => a + r.focus, 0) / m, acc: q ? c / q : null, speed: secs.length ? secs.reduce((a, b) => a + b, 0) / secs.length : null, clues: q ? L.reduce((a, r) => a + r.clues, 0) / q : null, distracted: L.reduce((a, r) => a + r.distracted, 0) };
  };
  const a = agg(recent), b = older.length ? agg(older) : null;
  const tips = [];
  if (a.focus < 0.7) tips.push('Focus is under 70%: put the phone in another room and use 25-minute blocks.');
  if (a.acc !== null && a.acc < 0.6) tips.push('Accuracy is low: slow down, explain the idea aloud before answering, and revisit prerequisites.');
  if (a.clues !== null && a.clues > 1) tips.push('You lean on clues: try for two full minutes before asking for one.');
  if (a.acc !== null && a.acc > 0.9) tips.push('You are getting almost everything right: raise the difficulty to stay in the stretch zone.');
  if (a.distracted > 20) tips.push(`${a.distracted} minutes of distractions this week. Block those apps during sessions.`);
  if (!tips.length) tips.push('Solid week. Keep the daily training streak going.');
  const trend = (x, y, better) => (x == null || y == null ? '' : (better === 'up' ? x > y : x < y) ? ' (improving)' : ' (slipping)');
  const say = `Last ${recent.length} sessions: ${Math.round(a.minutes)} minutes, ${Math.round(a.focus * 100)}% focused${trend(a.focus, b?.focus, 'up')}`
    + (a.acc != null ? `, ${Math.round(a.acc * 100)}% of questions right${trend(a.acc, b?.acc, 'up')}` : '')
    + (a.speed != null ? `, ${Math.round(a.speed)} seconds per answer${trend(a.speed, b?.speed, 'down')}` : '') + `. ${tips[0]}`;
  return { say, tips, rows: recent };
}
