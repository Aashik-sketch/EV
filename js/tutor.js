// Tutor: tough conceptual questions with a clue ladder (like a friend who won't just tell you), concept bridges,
// and a daily training set. Every answer updates concept mastery (BKT) and the study log.
import { complete, canThink } from './brain.js';
import { sentences } from './core/summarize.js';
import { tokenize } from './core/bm25.js';
import { NETS, findNet, findNode, gradeAnswer } from './core/conceptnets.js';
import { recommend, newState } from './core/bkt.js';
import { record, states as courseStates, courses } from './mastery-store.js';
import { ERROR_LABEL, ERROR_FIX } from './mastery/errordna.js';
import { memory } from './memory.js';
import { logEvent } from './study.js';
import { h, md, openPanel } from './ui.js';

let active = null;
export const quizActive = () => !!active;

const PUZZLES = [
  { text: 'A man pushes his car to a hotel and tells the owner he is bankrupt. Why?', clues: ['He is not in real trouble.', 'Think of a board game with hotels and money.'], keys: ['monopoly', 'game'] },
  { text: 'You have two ropes; each takes exactly 60 minutes to burn but burns unevenly. Measure 45 minutes.', clues: ['Lighting both ends halves the time.', 'Light rope A at both ends and rope B at one end together.'], keys: ['both ends', '30', 'second rope', 'other end'] },
  { text: 'How can you drop a raw egg onto a concrete floor without cracking the floor?', clues: ['Read the question again, carefully.', 'What is being protected?'], keys: ['floor', 'concrete', 'egg breaks', 'not crack'] },
  { text: 'Why are manhole covers round?', clues: ['What must a cover never do?', 'Which shape cannot fall through its own hole?'], keys: ['fall', 'through', 'any orientation', 'width'] },
  { text: '100 lockers are closed. Student k toggles every k-th locker, for k = 1 to 100. Which stay open?', clues: ['A locker is toggled once per divisor.', 'Which numbers have an odd number of divisors?'], keys: ['square', 'perfect square', '1, 4, 9'] },
  { text: 'Estimate how many piano tuners work in Chennai. Show your chain of reasoning.', clues: ['Start from population and households.', 'How many pianos, tunings per year, tunings per tuner?'], keys: ['population', 'households', 'per year', 'per day'] },
  { text: 'A bat and ball cost ₹110. The bat costs ₹100 more than the ball. What does the ball cost, and why does almost everyone say ₹10?', clues: ['Check ₹10: what does the bat cost then?', 'ball + (ball + 100) = 110.'], keys: ['5', 'five', 'intuition', 'system 1'] },
  { text: 'You are in a room with three switches outside; one controls a bulb inside. You may enter once. How do you find it?', clues: ['A bulb tells you more than on or off.', 'Heat.'], keys: ['warm', 'heat', 'hot'] },
  { text: 'Why does a spinning top stay up but fall over when it slows down?', clues: ['Gravity makes a torque.', 'Torque changes angular momentum; a big L only turns slowly (precession).'], keys: ['angular momentum', 'torque', 'precess'] },
  { text: 'With a 3-litre and a 5-litre jug, measure exactly 4 litres.', clues: ['Fill the 5, pour into the 3.', 'You are left with 2; empty the 3, pour the 2 in, refill the 5 and top up.'], keys: ['fill', 'pour', '2', 'top'] },
];
const FIRST_PRINCIPLES = [
  'Why does a phone charger get warm? Explain from what current and resistance do.',
  'Why does ice float when most solids sink in their own liquid?',
  'Why is a binary search O(log n)? Explain without the word "logarithm".',
  'Why does a bicycle stay upright when moving but not when still?',
  'Why do hash maps get slower if they get too full?',
  'Why does the sky look blue but sunsets look red?',
  'Why does a recursive function need a base case? What physically happens without one?',
];

async function aiQuestion(topic) {
  const r = await complete({
    system: 'Write ONE tough conceptual question that tests real understanding (not recall) of the topic, as JSON only: {"text": string, "clues": ["gentle clue", "stronger clue", "almost the answer"], "keys": ["3-6 keywords a correct answer must contain"], "answer": "model answer in 2 sentences"}',
    user: `Topic: ${topic}`, maxTokens: 350, temperature: 0.7,
  });
  const j = JSON.parse(r.text.slice(r.text.indexOf('{'), r.text.lastIndexOf('}') + 1));
  if (!j.text) throw new Error('bad question');
  return { text: String(j.text), clues: (j.clues || []).map(String).slice(0, 3), keys: (j.keys || []).map((k) => String(k).toLowerCase()), answer: String(j.answer || '') };
}

// Keyless tough question for any topic: built from the Wikipedia article, graded on the article's own key terms.
const STOP = new Set(['which', 'their', 'there', 'these', 'those', 'about', 'other', 'being', 'where', 'while', 'within', 'between', 'using', 'often', 'known', 'called', 'also', 'such', 'many', 'used', 'more', 'most', 'into', 'from', 'that', 'this', 'with', 'they', 'have', 'been', 'were', 'than', 'then', 'when', 'what', 'some', 'each', 'only', 'very']);
export async function wikiQuestion(topic) {
  const signal = AbortSignal.timeout(6000);
  const s = await fetch(`https://en.wikipedia.org/w/api.php?action=query&list=search&srsearch=${encodeURIComponent(topic)}&srlimit=1&format=json&origin=*`, { signal }).then((r) => r.json());
  const title = s?.query?.search?.[0]?.title;
  if (!title) throw new Error('no article');
  const sum = await fetch(`https://en.wikipedia.org/api/rest_v1/page/summary/${encodeURIComponent(title.replace(/ /g, '_'))}`, { signal }).then((r) => r.json());
  return questionFromText(title, sum.extract || '');
}
export function questionFromText(title, text) {
  const S = sentences(text);
  if (!S.length) throw new Error('no text');
  const own = new Set(tokenize(title));
  const counts = new Map();
  for (const t of tokenize(S.slice(0, 4).join(' '))) if (t.length > 4 && !own.has(t) && !STOP.has(t) && !/^\d+$/.test(t)) counts.set(t, (counts.get(t) || 0) + 1);
  const keys = [...counts].sort((a, b) => b[1] - a[1] || b[0].length - a[0].length).slice(0, 5).map(([w]) => w);
  const mask = (x) => x.replace(new RegExp(title.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'gi'), 'it');
  return {
    text: `Explain ${title} from first principles: what is it, how does it work, and why does it matter? Use your own words.`,
    clues: [mask(S[0]).slice(0, 220), `A strong answer uses ideas like: ${keys.slice(0, 3).join(', ')}.`],
    keys, answer: S.slice(0, 2).join(' '), source: 'Wikipedia',
  };
}
async function pickFromNet(netId) {
  const net = NETS[netId] || (await courses())[netId];
  const states = await courseStates(netId);
  const id = recommend(net, states) || Object.keys(net.nodes)[0];
  return { ...net.nodes[id].q, node: { net: netId, id, label: net.nodes[id].label } };
}

// Start a question. Returns the text to speak.
export async function startQuiz(topic = '', { node = null, question = null } = {}) {
  let q = question;
  if (!q && node) q = { ...NETS[node.net]?.nodes[node.id]?.q, node };
  const named = !q && topic ? findNode(topic) : null;
  if (named && NETS[named.net].nodes[named.id].q) q = { ...NETS[named.net].nodes[named.id].q, node: named };
  if (!q) {
    const netId = findNet(topic) || (!topic ? (await weakestNet()) : null);
    // Built-in nets first (no AI needed), then an AI question, then a Wikipedia question, then a puzzle.
    if (netId && (!topic || /^(?:arrays?|graphs?|dp|dynamic programming)$/i.test(topic.trim()))) q = await pickFromNet(netId);
    if (!q && topic && canThink()) q = await aiQuestion(topic).catch(() => null);
    if (!q && topic) q = await wikiQuestion(topic).catch(() => null);
    if (!q && netId) q = await pickFromNet(netId);
    if (!q) q = PUZZLES[Math.floor(Math.random() * PUZZLES.length)];
  }
  active = { ...q, topic: topic || q.node?.label || 'general', clue: 0, t0: Date.now(), kind: q.kind || 'recall', confidence: q.confidence ?? null };
  return `${q.node ? q.node.label + '. ' : ''}${q.text}  Take your time. Say "clue" if you want a hint.`;
}

// Training Wheels Protocol: each clue costs a quarter of the independent-recall credit.
export function hint() {
  if (!active) return 'No question is open. Say "quiz me on" and a topic.';
  if (active.clue < active.clues.length) return `Training wheels, clue ${active.clue + 1}: ${active.clues[active.clue++]}`;
  const ans = active.answer || `The key ideas are: ${active.keys.join(', ')}.`;
  finish(0);
  return `Here's the answer: ${ans} Spider-sense will bring this one back soon.`;
}

export const activeQuestion = () => active;
export function setConfidence(c) { if (active) active.confidence = Math.max(0, Math.min(1, c)); }

// Returns the spoken reply; details (score, error class) are kept on lastResult for the Recall Arena.
export let lastResult = null;
export async function answer(text, { confidence } = {}) {
  if (!active) return null;
  if (confidence != null) setConfidence(confidence);
  if (/^(?:i don'?t know|no idea|skip|reveal|tell me|give up|answer)$/i.test(text.trim())) { active.clue = active.clues.length; return hint(); }
  let score = gradeAnswer(text, active.keys), feedback = '';
  if (canThink()) {
    try {
      const r = await complete({
        system: 'You grade a student answer like a kind but honest friend. JSON only: {"score": 0 to 1, "feedback": "1-2 sentences: what was right, the exact gap if any", "misconception": "short or empty"}',
        user: `Question: ${active.text}\nKey ideas: ${active.keys.join(', ')}\nStudent answer: ${text}`, maxTokens: 200, temperature: 0,
      });
      const j = JSON.parse(r.text.slice(r.text.indexOf('{'), r.text.lastIndexOf('}') + 1));
      score = Math.max(0, Math.min(1, +j.score || 0));
      feedback = [j.feedback, j.misconception ? `Watch out for: ${j.misconception}.` : ''].filter(Boolean).join(' ');
    } catch { /* keyword grade stands */ }
  }
  const secs = Math.round((Date.now() - active.t0) / 1000);
  if (score >= 0.7) {
    const credit = Math.max(0.5, 1 - active.clue * 0.25);
    const r = await finish(score, { answer: text, feedback });
    const calib = active === null && r?.confidenceNote ? ' ' + r.confidenceNote : '';
    return `${feedback || 'Exactly right.'} Solved in ${secs} seconds${credit < 1 ? ' with clues' : ', no clues'}.${calib}${r?.stageUp ? ` ${r.label} is now ${r.stage}.` : ''} Want another?`;
  }
  if (active.clue < active.clues.length) {
    active.wrong = { answer: text, feedback };
    return `${feedback || 'Not quite.'} Here's a clue: ${active.clues[active.clue++]}`;
  }
  const ans = active.answer || `The key ideas are: ${active.keys.join(', ')}.`;
  const r = await finish(score, { answer: text, feedback });
  return `${feedback || 'Not yet.'} Here's the answer: ${ans}${r?.error ? ` Villain file: ${ERROR_LABEL[r.error]}. ${ERROR_FIX[r.error]}` : ''}`;
}

async function finish(score, { answer: given = '', feedback = '' } = {}) {
  const q = active;
  active = null;
  const secs = (Date.now() - q.t0) / 1000;
  logEvent('quiz', { topic: q.topic, credit: score >= 0.7 ? Math.max(0.5, 1 - q.clue * 0.25) : 0, secs, clues: q.clue });
  if (!q.node) { lastResult = { score, error: null }; return null; }
  const before = (await courseStates(q.node.net))[q.node.id];
  const r = await record({ course: q.node.net, concept: q.node.id, kind: q.kind, correct: score, confidence: q.confidence, hints: q.clue, secs,
    answer: given || q.wrong?.answer || '', expected: q.answer || '', keys: q.keys || [], feedback: feedback || q.wrong?.feedback || '' });
  const { stage: stageOf, upgrade } = await import('./mastery/learner.js');
  const prevStage = stageOf(upgrade(before));
  let confidenceNote = '';
  if (q.confidence != null) {
    if (q.confidence >= 0.8 && score < 0.5) confidenceNote = 'You were sure and it was wrong: that is the most valuable mistake to fix.';
    else if (q.confidence <= 0.3 && score >= 0.7) confidenceNote = 'You knew more than you thought.';
  }
  lastResult = { score, error: r.error, stage: r.stage, prevStage, label: q.node.label };
  return { ...r, stageUp: r.stage !== prevStage && score >= 0.7, label: q.node.label, confidenceNote };
}

async function weakestNet() {
  let worst = 'arrays', low = Infinity;
  for (const id of Object.keys(NETS)) {
    const st = await memory.get('mastery.' + id, {});
    const vals = Object.keys(NETS[id].nodes).map((n) => (st[n] || newState()).p);
    const m = vals.reduce((a, b) => a + b, 0) / vals.length;
    if (m < low) { low = m; worst = id; }
  }
  return worst;
}

// ---------- daily training ----------
export async function daily() {
  const day = new Date().toDateString();
  const log = await memory.get('daily', { last: '', streak: 0 });
  const streak = log.last === new Date(Date.now() - 864e5).toDateString() ? log.streak + 1 : log.last === day ? log.streak : 1;
  await memory.set('daily', { last: day, streak });
  const seed = Math.floor(Date.now() / 864e5);
  const puzzle = PUZZLES[seed % PUZZLES.length];
  const fp = FIRST_PRINCIPLES[seed % FIRST_PRINCIPLES.length];
  const first = await startQuiz('');
  openPanel(`Daily training · day ${streak} streak`, h('div', { class: 'daily' },
    h('div', { class: 'dcard' }, h('b', { text: '1 · Strengthen your weakest concept' }), h('p', { text: first.replace(/\s+Take your time.*$/, '') }), h('small', { class: 'dim', text: 'Answer by voice or in the command bar. Say "clue" for help.' })),
    h('div', { class: 'dcard' }, h('b', { text: '2 · Out-of-the-box puzzle' }), h('p', { text: puzzle.text }), h('button', { text: 'Try this one', onclick: () => { startQuiz('puzzle', { question: puzzle }).then((t) => document.dispatchEvent(new CustomEvent('ev-say', { detail: t }))); } })),
    h('div', { class: 'dcard' }, h('b', { text: '3 · From first principles' }), h('p', { text: fp }), h('small', { class: 'dim', text: 'Explain it aloud to me in under a minute without jargon. Then say "check my explanation".' }))));
  return `Day ${streak} of your streak. Three things today. First: ${first}`;
}

// ---------- connect two concepts ----------
const JUNK = /identifier|^ISBN|^Bibcode|^ArXiv|^Doi|^PMID|^S2CID|^JSTOR|^Wayback|^Wikidata|^OCLC|^ISSN|^Help:|^List of|^Outline of/i;
async function wikiBridges(a, b) {
  const j = await fetch(`https://en.wikipedia.org/w/api.php?action=query&list=search&srsearch=${encodeURIComponent(`"${a}" "${b}"`)}&srlimit=8&format=json&origin=*`, { signal: AbortSignal.timeout(6000) }).then((r) => r.json());
  const lo = (x) => x.toLowerCase();
  return (j.query?.search || []).map((r) => r.title).filter((t) => !JUNK.test(t) && lo(t) !== lo(a) && lo(t) !== lo(b));
}
async function wikiLinks(title) {
  const j = await fetch(`https://en.wikipedia.org/w/api.php?action=query&titles=${encodeURIComponent(title)}&prop=links&pllimit=max&plnamespace=0&redirects=1&format=json&origin=*`, { signal: AbortSignal.timeout(6000) }).then((r) => r.json());
  return new Set(Object.values(j.query?.pages || {}).flatMap((p) => (p.links || []).map((l) => l.title)));
}

export async function connect(a, b) {
  let chain, insight;
  if (canThink()) {
    try {
      const r = await complete({
        system: 'Find the most illuminating chain of 2 to 4 intermediate ideas that connects concept A to concept B. JSON only: {"chain":[{"concept":"A"},{"concept":"…","link":"how it connects to the previous one, 8 words"},…,{"concept":"B","link":"…"}],"insight":"the surprising shared principle, one sentence"}',
        user: `A: ${a}\nB: ${b}`, maxTokens: 400, temperature: 0.5,
      });
      const j = JSON.parse(r.text.slice(r.text.indexOf('{'), r.text.lastIndexOf('}') + 1));
      if (Array.isArray(j.chain) && j.chain.length >= 2) { chain = j.chain; insight = j.insight; }
    } catch { /* offline bridge below */ }
  }
  if (!chain) {
    // Offline: articles that discuss both ideas are the best bridges; shared links are the fallback.
    const [bridges, la, lb] = await Promise.all([wikiBridges(a, b).catch(() => []), wikiLinks(a).catch(() => new Set()), wikiLinks(b).catch(() => new Set())]);
    const shared = [...la].filter((x) => lb.has(x) && !JUNK.test(x) && !/^\d|^[A-Z][a-z]+ [A-Z][a-z]+$/.test(x));
    const mids = [...new Set([...bridges.slice(0, 2), ...shared])].slice(0, 3);
    chain = [{ concept: a }, ...mids.map((c, i) => ({ concept: c, link: i < bridges.slice(0, 2).length ? 'an article about both' : 'linked from both' })), { concept: b, link: mids.length ? 'shared idea' : 'no direct bridge found' }];
    insight = mids.length ? `${mids[0]} is where ${a} and ${b} meet. Ask yourself what plays the same role in both.` : 'No bridge found offline; save a free key for a reasoned connection.';
  }
  openPanel(`Connecting ${a} ↔ ${b}`, h('div', {}, webPath(chain), h('div', { class: 'synth' }, md(insight || ''))), true);
  return `${insight} The path: ${chain.map((c) => c.concept).join(', then ')}.`;
}

function webPath(chain) {
  const W = 960, H = 260, n = chain.length, NS = 'http://www.w3.org/2000/svg';
  const svg = document.createElementNS(NS, 'svg');
  svg.setAttribute('viewBox', `0 0 ${W} ${H}`);
  svg.classList.add('webpath');
  const pts = chain.map((_, i) => [70 + (i * (W - 140)) / Math.max(1, n - 1), H / 2 + (i % 2 ? -50 : 50) * (i && i < n - 1 ? 1 : 0)]);
  const el = (tag, attrs, text) => { const e = document.createElementNS(NS, tag); for (const [k, v] of Object.entries(attrs)) e.setAttribute(k, v); if (text) e.textContent = text; svg.append(e); return e; };
  for (let r = 1; r <= 3; r++) el('path', { d: `M${pts[0][0]},${pts[0][1]} ` + pts.slice(1).map(([x, y]) => `L${x},${y + (r - 2) * 18}`).join(' '), class: 'thread', opacity: 0.25 });
  pts.forEach(([x, y], i) => {
    if (i) {
      const [px, py] = pts[i - 1];
      el('line', { x1: px, y1: py, x2: x, y2: y, class: 'strand' });
      if (chain[i].link) el('text', { x: (px + x) / 2, y: (py + y) / 2 - 10, class: 'linklabel', 'text-anchor': 'middle' }, chain[i].link);
    }
    el('circle', { cx: x, cy: y, r: i === 0 || i === n - 1 ? 30 : 22, class: i === 0 || i === n - 1 ? 'end' : 'mid' });
    el('text', { x, y: y + (i % 2 && i < n - 1 ? -40 : 52), class: 'nodelabel', 'text-anchor': 'middle' }, chain[i].concept);
  });
  return svg;
}

// ---------- Oral viva simulator: an examiner who grades reasoning, asks "why", and never grades accent ----------
let viva = null;
export const vivaActive = () => !!viva;
export async function startViva(topic) {
  const r = canThink() ? await complete({ system: 'You are a fair, sharp oral examiner for first-year engineering. Ask ONE opening conceptual question about the topic. Reply with the question only.', user: `Topic: ${topic}`, maxTokens: 120, temperature: 0.6 }).catch(() => null) : null;
  if (!r) {
    // Keyless viva: a first-principles question graded on key terms, through the normal quiz flow.
    const t = await startQuiz(topic);
    return `The AI examiner is not reachable right now (no working key), so here is a keyword-graded question instead. ${t}`;
  }
  viva = { topic, round: 1, transcript: [{ q: r.text.trim() }], t0: Date.now() };
  return `Viva on ${topic}. Four questions; I grade your reasoning, not your accent. First: ${r.text.trim()}`;
}
export async function vivaAnswer(text) {
  const v = viva;
  v.transcript[v.transcript.length - 1].a = text;
  const r = await complete({
    system: 'You are the examiner. Grade the last answer for reasoning quality. JSON only: {"score": 0-1, "feedback": "one sentence", "next": "a follow-up question that probes WHY or a harder case, or empty if this was round 4"}',
    user: `Topic: ${v.topic}\nRound ${v.round} of 4\n` + v.transcript.map((t, i) => `Q${i + 1}: ${t.q}\nA${i + 1}: ${t.a || ''}`).join('\n'), maxTokens: 220, temperature: 0.2,
  }).catch(() => null);
  if (!r) { viva = null; return 'I lost the AI examiner (a key failed or hit its free limit), so the viva has stopped. Say "quiz me on ' + v.topic + '" for keyword-graded questions.'; }
  let j;
  try { j = JSON.parse(r.text.slice(r.text.indexOf('{'), r.text.lastIndexOf('}') + 1)); } catch { j = { score: 0.5, feedback: '', next: '' }; }
  v.transcript[v.transcript.length - 1].score = +j.score || 0;
  const node = findNode(v.topic);
  if (node) await record({ course: node.net, concept: node.id, kind: 'viva', correct: +j.score || 0, hints: 0, secs: (Date.now() - v.t0) / 1000, answer: text, feedback: j.feedback || '' });
  if (v.round >= 4 || !j.next) {
    const avg = v.transcript.reduce((a, t) => a + (t.score || 0), 0) / v.transcript.length;
    viva = null;
    return `${j.feedback || ''} Viva complete: ${Math.round(avg * 100)} out of 100 for reasoning.`;
  }
  v.round++;
  v.transcript.push({ q: j.next });
  v.t0 = Date.now();
  return `${j.feedback || ''} Next: ${j.next}`;
}
