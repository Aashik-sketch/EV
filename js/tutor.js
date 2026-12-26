// Tutor: tough conceptual questions with a clue ladder (like a friend who won't just tell you), concept bridges,
// and a daily training set. Every answer updates concept mastery (BKT) and the study log.
import { complete, hasKeyed } from './brain.js';
import { NETS, findNet, findNode, gradeAnswer } from './core/conceptnets.js';
import { practise, recommend, newState } from './core/bkt.js';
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

async function pickFromNet(netId) {
  const net = NETS[netId];
  const states = await memory.get('mastery.' + netId, {});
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
    if (netId && (!topic || !hasKeyed() || /^(?:arrays?|graphs?|dp|dynamic programming)$/i.test(topic.trim()))) q = await pickFromNet(netId);
    else if (hasKeyed()) q = await aiQuestion(topic || 'first-year engineering fundamentals');
    else q = await pickFromNet(netId || 'arrays');
  }
  active = { ...q, topic: topic || q.node?.label || 'general', clue: 0, t0: Date.now() };
  return `${q.node ? q.node.label + '. ' : ''}${q.text}  Take your time. Say "clue" if you want a hint.`;
}

export function hint() {
  if (!active) return 'No question is open. Say "quiz me on" and a topic.';
  if (active.clue < active.clues.length) return `Clue ${active.clue + 1}: ${active.clues[active.clue++]}`;
  const ans = active.answer || `The key ideas are: ${active.keys.join(', ')}.`;
  finish(0);
  return `Here's the answer: ${ans} We'll come back to this one soon.`;
}

export async function answer(text) {
  if (!active) return null;
  if (/^(?:i don'?t know|no idea|skip|reveal|tell me|give up|answer)$/i.test(text.trim())) { active.clue = active.clues.length; return hint(); }
  let score = gradeAnswer(text, active.keys), feedback = '';
  if (hasKeyed()) {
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
  if (score >= 0.7) {
    const credit = Math.max(0.5, 1 - active.clue * 0.25);
    const secs = Math.round((Date.now() - active.t0) / 1000);
    finish(credit);
    return `${feedback || 'Exactly right.'} Solved in ${secs} seconds${credit < 1 ? ' with clues' : ', no clues'}. Want another?`;
  }
  if (active.clue < active.clues.length) return `${feedback || 'Not quite.'} Here's a clue: ${active.clues[active.clue++]}`;
  return `${feedback || 'Not yet.'} ${hint()}`;
}

async function finish(credit) {
  const q = active;
  active = null;
  logEvent('quiz', { topic: q.topic, credit, secs: (Date.now() - q.t0) / 1000, clues: q.clue });
  if (q.node) {
    const key = 'mastery.' + q.node.net;
    const states = await memory.get(key, {});
    await memory.set(key, practise(NETS[q.node.net], states, q.node.id, credit));
  }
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
  if (hasKeyed()) {
    const r = await complete({
      system: 'Find the most illuminating chain of 2 to 4 intermediate ideas that connects concept A to concept B. JSON only: {"chain":[{"concept":"A"},{"concept":"…","link":"how it connects to the previous one, 8 words"},…,{"concept":"B","link":"…"}],"insight":"the surprising shared principle, one sentence"}',
      user: `A: ${a}\nB: ${b}`, maxTokens: 400, temperature: 0.5,
    });
    const j = JSON.parse(r.text.slice(r.text.indexOf('{'), r.text.lastIndexOf('}') + 1));
    chain = j.chain; insight = j.insight;
  } else {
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
