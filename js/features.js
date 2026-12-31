// Signature features: Syllabus Compiler, Counterexample Forge, Question Mutation Lab ("Multiverse"),
// Explain-it-three-ways, Concept Time Machine ("Spider-Verse: meet your past self"), Lab-to-theory bridge.
import { complete, canThink, explainFailure, instantAnswer } from './brain.js';
import { validateNet, findNode } from './core/conceptnets.js';
import { addCourse } from './mastery-store.js';
import { memory } from './memory.js';
import { h, md, openPanel, toast } from './ui.js';

async function aiJSON(system, user, maxTokens = 900, temperature = 0.4) {
  const r = await complete({ system: system + '\nReply with JSON only.', user, maxTokens, temperature }).catch((e) => { throw new Error(explainFailure(e)); });
  const t = r.text;
  const a = Math.min(...['{', '['].map((c) => t.indexOf(c)).filter((i) => i >= 0));
  const b = Math.max(t.lastIndexOf('}'), t.lastIndexOf(']'));
  return JSON.parse(t.slice(a, b + 1));
}
const needKey = () => { if (!canThink()) throw new Error('No AI route is free right now. The keyless AI allows about one request a minute; a free Groq or Gemini key, or EV Brain (run EV-setup), makes this instant.'); };

// ---------- Syllabus Compiler ----------
// Turns a course outline into a dependency graph of concepts, each with a core idea, materials and a test question.
export async function compileSyllabus(text, title = '') {
  let net, raw = null;
  if (canThink()) {
    raw = await aiJSON(`Compile a university syllabus into a learning graph for a first-year engineering student.
{"title": string, "nodes": {"id": {"label": string, "layer": 0-4 (0 = foundations), "prereq": [ids], "idea": "one-sentence core idea",
 "objective": "what the exam expects the student to do",
 "materials": [{"type":"video|article|problem|book","title":string,"query":"search phrase"}],
 "q": {"text": "a tough conceptual question", "clues": ["gentle", "stronger"], "keys": ["3-6 keywords a correct answer contains"]}}}}
Use 8 to 14 nodes, lowercase ids, prerequisites only to lower layers, faithful to the syllabus.`, `Title: ${title}\nSyllabus:\n${text.slice(0, 7000)}`, 3200).catch(() => null);
  }
  if (raw) {
    net = validateNet(raw);
    for (const [id, n] of Object.entries(raw.nodes || {})) if (net.nodes[id] && n.objective) net.nodes[id].objective = String(n.objective).slice(0, 200);
  } else {
    // Offline: each line or unit becomes a concept, in order; each depends on the one before.
    const lines = text.split(/\n|;/).map((l) => l.replace(/^\s*(?:unit|module|chapter)?\s*[\divx.:)-]*\s*/i, '').trim()).filter((l) => l.length > 2).slice(0, 14);
    if (lines.length < 2) throw new Error('Paste the syllabus with one topic per line.');
    const nodes = {};
    lines.forEach((l, i) => { nodes['t' + i] = { label: l.slice(0, 40), layer: Math.min(4, Math.floor(i / 3)), prereq: i ? ['t' + (i - 1)] : [], idea: l, materials: [{ type: 'video', title: `YouTube: ${l}`, query: l }], q: null }; });
    net = validateNet({ title: title || 'My course', nodes });
  }
  net.title = title || net.title;
  const id = 'course-' + (net.title || 'course').toLowerCase().replace(/[^a-z0-9]+/g, '-').slice(0, 30) + '-' + Date.now().toString(36).slice(-4);
  await addCourse(id, net);
  return { id, net };
}

export function openSyllabusCompiler(onDone) {
  const title = h('input', { class: 'nn-input', placeholder: 'Course name, e.g. Engineering Physics (BPHY101L)' });
  const ta = h('textarea', { class: 'datain', rows: 10, placeholder: 'Paste your syllabus: units, topics, outcomes…' });
  const out = h('div', {});
  const go = async () => {
    out.replaceChildren(h('p', { class: 'dim', text: 'Compiling…' }));
    try {
      const { id, net } = await compileSyllabus(ta.value, title.value.trim());
      out.replaceChildren(h('p', { text: `Compiled "${net.title}": ${Object.keys(net.nodes).length} concepts in ${new Set(Object.values(net.nodes).map((n) => n.layer)).size} layers.` }),
        h('ol', {}, Object.values(net.nodes).sort((a, b) => a.layer - b.layer).map((n) => h('li', {}, h('b', { text: n.label }), ` — ${n.idea}`))),
        h('button', { class: 'primary', text: 'Open in Web City', onclick: () => onDone?.(id) }));
    } catch (e) { out.replaceChildren(h('p', { class: 'warnline', text: e.message })); }
  };
  openPanel('Syllabus Compiler', h('div', {}, h('p', { class: 'dim', text: 'Turns a course outline into a dependency graph with exam objectives, prerequisite checks and a question per concept.' }), title, ta, h('div', { class: 'row' }, h('button', { class: 'primary', text: 'Compile', onclick: go })), out), true);
}

// ---------- Counterexample Forge ----------
export async function forge(claim) {
  needKey();
  return aiJSON('You find the smallest concrete counterexample that breaks an incomplete explanation, rule or algorithm. If the claim is actually correct, say so.\n{"holds": boolean, "counterexample": "the smallest specific case", "why_it_breaks": "one or two sentences", "fixed_statement": "the corrected claim", "question": "one question that makes the student notice the gap"}', claim, 500, 0.3);
}

// ---------- Multiverse: Question Mutation Lab ----------
export async function mutate(question, concept = '') {
  needKey();
  const j = await aiJSON('Create 3 variants of the question that test the SAME skill but change, in turn: (1) the numbers or constraints, (2) the representation (graph, table, code, words), (3) the real-world context. Keep each self-contained.\n{"variants":[{"kind":"values|representation|context","text":"…","keys":["3-5 keywords of a correct answer"],"answer":"model answer"}]}', `Concept: ${concept}\nQuestion: ${question}`, 900, 0.7);
  return (j.variants || []).slice(0, 3).map((v) => ({ kind: String(v.kind), text: String(v.text), keys: (v.keys || []).map((k) => String(k).toLowerCase()), answer: String(v.answer || ''), clues: [] }));
}

// ---------- Explain it three ways ----------
export async function threeWays(topic) {
  if (!canThink()) return threeWaysOffline(topic, '');
  return aiJSON('Explain the concept three ways for a first-year student, then name the gap that only becomes obvious when you compare them.\n{"analogy": "vivid everyday or Spider-Man analogy, 3 sentences", "formal": "precise definition or law, with symbols", "worked": "a short worked example with numbers", "gap": "what the analogy hides", "check": "one question"}', topic, 800, 0.5).catch((e) => threeWaysOffline(topic, e.message));
}
// Keyless: the formal view from Wikipedia; the other two views are prompts for the student to build themselves.
async function threeWaysOffline(topic, why) {
  const w = await instantAnswer(topic, 4000).catch(() => null);
  return {
    analogy: `${why ? `(AI unavailable: ${why}) ` : '(No AI route right now.) '}Your turn: finish the sentence "${topic} is like…" with something from daily life, then say where the comparison breaks.`,
    formal: w ? `${w.text} *(${w.source})*` : `Look up the precise definition of ${topic} in your textbook.`,
    worked: `Pick the smallest numbers that make ${topic} non-trivial and work one case by hand, step by step.`,
    gap: 'Analogies hide limits and edge cases; check where yours stops matching the formal definition.',
    check: `What would change if one assumption behind ${topic} were false?`,
  };
}
export async function openThreeWays(topic) {
  const body = h('div', {}, h('p', { class: 'dim', text: 'Thinking three ways…' }));
  openPanel(`Three ways · ${topic}`, body, true);
  try {
    const j = await threeWays(topic);
    body.replaceChildren(h('div', { class: 'three' },
      h('section', {}, h('h4', { text: 'Intuition' }), md(j.analogy || '')), h('section', {}, h('h4', { text: 'Formal' }), md(j.formal || '')), h('section', {}, h('h4', { text: 'Worked example' }), md(j.worked || ''))),
      h('div', { class: 'synth' }, h('b', { text: 'What the analogy hides: ' }), j.gap || '', h('p', {}, h('b', { text: 'Check: ' }), j.check || '')));
    return `${j.analogy?.split(/(?<=[.!?])\s/)[0] || ''} Look at the three views side by side.`;
  } catch (e) { body.replaceChildren(h('p', { class: 'warnline', text: e.message })); return e.message; }
}

// ---------- Spider-Verse: Concept Time Machine ----------
// Every explanation you give is kept (redacted, small). Later, EV shows your past self next to today's self.
export async function saveExplanation(topic, text) {
  const node = findNode(topic);
  const key = 'explain.' + (node ? `${node.net}.${node.id}` : topic.toLowerCase().replace(/[^a-z0-9]+/g, '-'));
  const list = await memory.get(key, []);
  list.push({ text: String(text).slice(0, 2000), at: Date.now() });
  await memory.set(key, list.slice(-12));
  return { key, count: list.length };
}
export async function timeMachine(topic) {
  const node = findNode(topic);
  const key = 'explain.' + (node ? `${node.net}.${node.id}` : topic.toLowerCase().replace(/[^a-z0-9]+/g, '-'));
  const list = await memory.get(key, []);
  if (list.length < 2) return { say: `I need two of your explanations of ${topic} from different days. Say "explain ${topic} to me in my words" now, and again in a few days.` };
  const past = list[0], now = list[list.length - 1];
  const body = h('div', { class: 'three two' }, h('section', {}, h('h4', { text: `You, ${new Date(past.at).toLocaleDateString()}` }), h('p', { text: past.text })), h('section', {}, h('h4', { text: `You, ${new Date(now.at).toLocaleDateString()}` }), h('p', { text: now.text })));
  const extra = h('div', {});
  openPanel(`Spider-Verse · ${topic}`, h('div', {}, body, extra), true);
  if (canThink()) {
    try {
      const j = await aiJSON('Compare two explanations of the same concept by the same student at different times. {"gained": ["ideas the newer one has"], "lost": ["ideas only the older one had"], "still_missing": ["key ideas neither has"], "bridge": "one question that makes them connect old and new understanding"}', `Concept: ${topic}\nOLDER:\n${past.text}\n\nNEWER:\n${now.text}`, 500, 0.2);
      extra.append(h('div', { class: 'synth' }, h('p', {}, h('b', { text: 'Gained: ' }), (j.gained || []).join('; ') || '—'), h('p', {}, h('b', { text: 'Still missing: ' }), (j.still_missing || []).join('; ') || '—'), h('p', {}, h('b', { text: 'Bridge question: ' }), j.bridge || '')));
      return { say: `Your past and present selves meet. ${j.bridge || ''}`, silentPanel: true };
    } catch { /* side-by-side still shown */ }
  }
  return { say: 'Here are your two explanations side by side. What did you understand then that you understand differently now?' };
}

// ---------- Lab-to-theory bridge (used by the Data Lab) ----------
export async function labToTheory(findings, columns) {
  needKey();
  return aiJSON('A student has lab data with these anomalies. Turn them into science: {"hypotheses":[{"claim":"…","physics":"the law or effect involved","test":"a concrete measurement or experiment that would confirm or reject it","prediction":"what you would see if true"}],"most_likely":"which hypothesis and why, one sentence"}', `Columns: ${columns}\nFindings:\n${findings}`, 700, 0.3);
}

export function openForge(claim = '') {
  const ta = h('textarea', { class: 'datain', rows: 5, placeholder: 'Write an explanation, rule or algorithm you believe, e.g. "A greedy choice of the largest coin always gives the fewest coins."' });
  ta.value = claim;
  const out = h('div', {});
  const go = async () => {
    out.replaceChildren(h('p', { class: 'dim', text: 'Forging the smallest case that breaks it…' }));
    try {
      const j = await forge(ta.value);
      out.replaceChildren(h('div', { class: 'synth' },
        h('p', {}, h('b', { text: j.holds ? 'It holds. ' : 'Counterexample: ' }), j.counterexample || ''), h('p', {}, h('b', { text: 'Why it breaks: ' }), j.why_it_breaks || ''),
        h('p', {}, h('b', { text: 'Fixed: ' }), j.fixed_statement || ''), h('p', {}, h('b', { text: 'Ask yourself: ' }), j.question || '')));
    } catch (e) { out.replaceChildren(h('p', { class: 'warnline', text: e.message })); }
  };
  openPanel('Counterexample Forge', h('div', {}, ta, h('div', { class: 'row' }, h('button', { class: 'primary', text: 'Break it', onclick: go })), out), true);
  if (claim) go();
  else toast('Write a claim you believe and press "Break it".');
}
