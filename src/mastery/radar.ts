// Forgetting Radar ("Spider-Sense"): predicts which concepts are about to fade, and when to review each one.
import { ConceptState } from './types.js';
import { mastery, upgrade } from './learner.js';
import { XgbModel, predict } from './xgb.js';

const DAY = 864e5;

// Feature order shared with trainer/mastery_xgb.py. Keep both in sync.
export const FEATURES = ['days_since_last', 'stability', 'attempts', 'success_rate', 'last_hints', 'last_confidence', 'p_known', 'hour', 'last_secs'];

export function features(s: ConceptState, now = Date.now()): number[] {
  const st = upgrade(s);
  return [st.last ? (now - st.last) / DAY : 30, st.stability, st.attempts, st.attempts ? st.correct / st.attempts : 0, st.lastHints, st.lastConfidence, st.p, new Date(now).getHours(), Math.min(600, st.lastSecs)];
}

// Probability of recalling the concept right now. Uses your trained XGBoost model when present.
export function recallProb(s: ConceptState, now = Date.now(), model: XgbModel | null = null): number {
  const st = upgrade(s);
  if (!st.attempts) return 0;
  if (model) return predict(model, features(st, now));
  return mastery(st, now);
}

// When retention is expected to fall to `target` (default 85%): the moment to review. R(t) = exp(-t / S).
export function nextReview(s: ConceptState, target = 0.85): number {
  const st = upgrade(s);
  if (!st.last) return Date.now();
  return st.last + -st.stability * Math.log(target) * DAY;
}

export interface Alert { course: string; concept: string; recall: number; dueAt: number; urgency: number }

// Concepts that were learned (attempted) and are now fading, most urgent first.
export function scan(courses: Record<string, Record<string, ConceptState>>, now = Date.now(), model: XgbModel | null = null, threshold = 0.7): Alert[] {
  const out: Alert[] = [];
  for (const [course, states] of Object.entries(courses)) {
    for (const [concept, raw] of Object.entries(states)) {
      const s = upgrade(raw);
      if (!s.attempts || !s.correct || now - s.last < 6 * 3600e3) continue; // practised this session: not fading
      const r = recallProb(s, now, model);
      const dueAt = nextReview(s);
      if (r < threshold || dueAt <= now) out.push({ course, concept, recall: r, dueAt, urgency: (1 - r) * (1 + Math.min(10, (now - dueAt) / DAY)) });
    }
  }
  return out.sort((a, b) => b.urgency - a.urgency);
}
