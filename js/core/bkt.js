// Concept mastery: Bayesian Knowledge Tracing (Corbett & Anderson 1994) + a forgetting curve + prerequisite propagation.
export const BKT = { prior: 0.2, learn: 0.15, slip: 0.1, guess: 0.2 };
const DAY = 864e5;

export function newState(prior = BKT.prior) {
  return { p: prior, stability: 1.5, last: 0, attempts: 0, correct: 0 };
}

// Probability the concept is still remembered, given time since last practice (exponential forgetting).
export function retention(s, now = Date.now()) {
  if (!s.last) return 1;
  return Math.exp(-((now - s.last) / DAY) / s.stability);
}
export const mastery = (s, now = Date.now()) => s.p * (0.35 + 0.65 * retention(s, now));

// credit: 1 = correct alone, 0.5 = correct with clues, 0 = wrong.
export function update(s, credit, now = Date.now(), P = BKT) {
  const pL = mastery(s, now);
  const right = pL * (1 - P.slip) / (pL * (1 - P.slip) + (1 - pL) * P.guess);
  const wrong = pL * P.slip / (pL * P.slip + (1 - pL) * (1 - P.guess));
  const post = credit * right + (1 - credit) * wrong;
  const p = post + (1 - post) * P.learn * credit;
  const stability = credit >= 0.5 ? Math.min(180, s.stability * (1.6 + credit)) : Math.max(0.5, s.stability * 0.5);
  return { p: Math.min(0.995, Math.max(0.005, p)), stability, last: now, attempts: s.attempts + 1, correct: s.correct + (credit >= 0.5 ? 1 : 0) };
}

// graph: {nodes: {id: {prereq: [...]}}}; states: {id: state}
export function practise(graph, states, id, credit, now = Date.now()) {
  const next = { ...states };
  next[id] = update(next[id] || newState(), credit, now);
  const node = graph.nodes[id];
  for (const pre of node?.prereq || []) {
    const s = next[pre] || newState();
    // Success on a harder concept is evidence the prerequisite is known; failure is weak evidence it is not.
    const p = credit >= 0.5 ? s.p + (1 - s.p) * 0.12 * credit : s.p * 0.97;
    next[pre] = { ...s, p };
  }
  return next;
}

// Next concept to train: prerequisites mostly mastered, own mastery lowest (the frontier of what you can learn now).
export function recommend(graph, states, now = Date.now()) {
  let best = null, bestScore = Infinity;
  for (const [id, n] of Object.entries(graph.nodes)) {
    const m = mastery(states[id] || newState(), now);
    if (m > 0.92) continue;
    const pre = (n.prereq || []).map((p) => mastery(states[p] || newState(), now));
    const ready = pre.length ? Math.min(...pre) : 1;
    const score = m + (ready < 0.55 ? 1 : 0) + (n.layer || 0) * 0.02;
    if (score < bestScore) { bestScore = score; best = id; }
  }
  return best;
}

export function summary(graph, states, now = Date.now()) {
  const ids = Object.keys(graph.nodes);
  const ms = ids.map((id) => mastery(states[id] || newState(), now));
  return { avg: ms.reduce((a, b) => a + b, 0) / (ms.length || 1), mastered: ms.filter((m) => m > 0.8).length, total: ids.length };
}
