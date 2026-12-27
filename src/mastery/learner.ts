// Learner model: Bayesian Knowledge Tracing for "is it known", plus seven evidence dimensions and an evidence-based stage.
import { ConceptState, Dim, DIMS, Evidence, Stage } from './types.js';

const DAY = 864e5;
export const BKT = { prior: 0.2, learn: 0.15, slip: 0.1, guess: 0.2 };

export function newConcept(prior = BKT.prior): ConceptState {
  const dims = Object.fromEntries(DIMS.map((d) => [d, 0])) as Record<Dim, number>;
  return { p: prior, stability: 1.5, last: 0, attempts: 0, correct: 0, dims, independentDays: [], lastHints: 0, lastConfidence: 0.5, lastSecs: 0, brierSum: 0, brierN: 0, bestGapSuccessDays: 0 };
}

// Accepts states from EV 2 (only p/stability/last/attempts) and fills the rest.
export function upgrade(s: Partial<ConceptState> | undefined): ConceptState {
  const base = newConcept();
  if (!s) return base;
  return { ...base, ...s, dims: { ...base.dims, ...(s.dims || {}) }, independentDays: [...(s.independentDays || [])] } as ConceptState;
}

export function retention(s: ConceptState, now = Date.now()): number {
  if (!s.last) return 1;
  return Math.exp(-((now - s.last) / DAY) / s.stability);
}
export const mastery = (s: ConceptState, now = Date.now()) => s.p * (0.35 + 0.65 * retention(s, now));

const ema = (old: number, v: number, a = 0.35) => old * (1 - a) + v * a;
const clamp01 = (x: number) => Math.max(0, Math.min(1, x));

// Credit after hints: each hint removes a quarter of the credit for "independent" recall.
export const independentCredit = (ev: Pick<Evidence, 'correct' | 'hints'>) => clamp01(ev.correct * (1 - 0.25 * ev.hints));

export function applyEvidence(prev: ConceptState, ev: Evidence, P = BKT): ConceptState {
  const s = upgrade(prev);
  const now = ev.at;
  const credit = clamp01(ev.correct);
  const indep = independentCredit(ev);
  const pL = mastery(s, now);
  const right = (pL * (1 - P.slip)) / (pL * (1 - P.slip) + (1 - pL) * P.guess);
  const wrong = (pL * P.slip) / (pL * P.slip + (1 - pL) * (1 - P.guess));
  const post = credit * right + (1 - credit) * wrong;
  const p = clamp01(post + (1 - post) * P.learn * credit);
  const gapDays = s.last ? (now - s.last) / DAY : 0;
  const stability = indep >= 0.5 ? Math.min(365, s.stability * (1.6 + indep) * (gapDays > s.stability ? 1.25 : 1)) : Math.max(0.5, s.stability * (credit >= 0.5 ? 0.9 : 0.5));
  const d = { ...s.dims };
  if (ev.kind === 'recall' || ev.kind === 'mutation') d.recall = ema(d.recall, indep);
  if (ev.kind === 'explain' || ev.kind === 'viva') d.understanding = ema(d.understanding, credit);
  if (ev.kind === 'procedure') d.procedure = ema(d.procedure, credit);
  if (ev.kind === 'transfer' || ev.kind === 'mutation') d.transfer = ema(d.transfer, credit, 0.5); // rarer evidence, weighted more
  let brierSum = s.brierSum, brierN = s.brierN;
  if (ev.confidence != null) {
    brierSum += (ev.confidence - (credit >= 0.5 ? 1 : 0)) ** 2;
    brierN += 1;
    d.calibration = clamp01(1 - (brierSum / brierN) * 2);
  }
  let best = s.bestGapSuccessDays;
  if (indep >= 0.7 && gapDays >= 1) { best = Math.max(best, gapDays); d.durability = ema(d.durability, Math.min(1, gapDays / 7)); }
  else if (gapDays >= 1 && credit < 0.5) d.durability = ema(d.durability, 0);
  const speed = ev.secs > 0 ? clamp01(1 - Math.log10(1 + ev.secs / 20) / 2) : 0.5;
  d.efficiency = ema(d.efficiency, credit * speed * (1 - Math.min(1, ev.hints * 0.3)));
  const day = Math.floor(now / DAY);
  const independentDays = indep >= 0.7 && !s.independentDays.includes(day) ? [...s.independentDays, day].slice(-20) : s.independentDays;
  return { p, stability, last: now, attempts: s.attempts + 1, correct: s.correct + (credit >= 0.5 ? 1 : 0), dims: d, independentDays,
    lastHints: ev.hints, lastConfidence: ev.confidence ?? s.lastConfidence, lastSecs: ev.secs, brierSum, brierN, bestGapSuccessDays: best };
}

// Evidence-based stages: no streaks or hours, only what the student has demonstrated.
export function stage(s: ConceptState): Stage {
  if (!s.attempts) return 'new';
  if (!s.independentDays.length) return s.correct ? 'exploring' : 'new';
  if (s.independentDays.length < 2) return 'practicing';
  if (s.dims.transfer < 0.6) return 'stable';
  if (s.bestGapSuccessDays < 7) return 'transfer-ready';
  return 'durable';
}

export function calibrationLabel(s: ConceptState): string {
  if (s.brierN < 3) return 'not enough data';
  const avgConf = s.lastConfidence, acc = s.correct / Math.max(1, s.attempts);
  if (avgConf - acc > 0.25) return 'overconfident';
  if (acc - avgConf > 0.25) return 'underconfident';
  return 'well calibrated';
}

export function courseSummary(states: Record<string, ConceptState>, ids: string[], now = Date.now()) {
  const st = ids.map((id) => upgrade(states[id]));
  const dims = Object.fromEntries(DIMS.map((dm) => [dm, st.length ? st.reduce((a, s) => a + s.dims[dm], 0) / st.length : 0])) as Record<Dim, number>;
  const stages: Record<Stage, number> = { new: 0, exploring: 0, practicing: 0, stable: 0, 'transfer-ready': 0, durable: 0 };
  for (const s of st) stages[stage(s)]++;
  return { dims, stages, avgMastery: st.length ? st.reduce((a, s) => a + mastery(s, now), 0) / st.length : 0 };
}
