// Error DNA: names the cause of a wrong answer (not just "wrong"), and finds patterns that repeat across subjects.
import { ErrorClass, Evidence } from './types.js';

const num = (s: string) => (String(s).match(/-?\d+(?:\.\d+)?/g) || []).map(Number);
const UNIT = /\b(?:m\/s²?|m\/s|km\/h|kg|g|mg|m|cm|mm|km|s|ms|min|h|hz|khz|mhz|n|j|kj|w|kw|v|mv|a|ma|ω|ohm|ohms|°c|k|pa|kpa|mol|c|f|h|t|rad|db|bits?|bytes?|kb|mb|gb)\b/i;

export interface ErrorInput { answer: string; expected?: string; keys?: string[]; secs?: number; feedback?: string }

export function classify({ answer, expected = '', keys = [], secs = 0, feedback = '' }: ErrorInput): ErrorClass {
  const a = String(answer).trim().toLowerCase();
  const fb = feedback.toLowerCase();
  if (!a || /^(?:i don'?t know|no idea|idk|skip|not sure|forgot)\b/.test(a)) return 'recall';
  if (/\bsign\b|negative|opposite direction/.test(fb)) return 'sign';
  if (/\bunits?\b|dimension/.test(fb)) return 'unit';
  if (/\bformula|equation|wrong expression|misapplied/.test(fb)) return 'formula';
  if (/\bcondition|assum|only (?:if|when)|edge case|constraint/.test(fb)) return 'condition';
  if (/\barithmetic|calculation|computed|miscalculat/.test(fb)) return 'arithmetic';
  if (/\bmisread|different question|didn'?t answer|off[- ]topic/.test(fb)) return 'reading';
  const na = num(a), ne = num(expected);
  if (na.length && ne.length) {
    const x = na[na.length - 1], y = ne[ne.length - 1];
    if (x === -y && x !== 0) return 'sign';
    if (y !== 0 && Math.abs(x - y) / Math.abs(y) < 0.12) return 'arithmetic';
    if (y !== 0 && [10, 100, 1000, 0.1, 0.01, 0.001].some((k) => Math.abs(x - y * k) / Math.abs(y * k) < 0.02)) return 'unit';
  }
  if (UNIT.test(expected) && !UNIT.test(a) && na.length) return 'unit';
  if (secs > 0 && secs < 8 && a.split(/\s+/).length < 5) return 'rushed';
  const words = new Set(a.split(/\W+/).filter((w) => w.length > 3));
  const overlap = keys.filter((k) => words.has(k) || a.includes(k)).length;
  if (keys.length >= 3 && overlap === 0 && words.size > 8) return 'reading';
  return 'concept';
}

export const ERROR_LABEL: Record<ErrorClass, string> = {
  concept: 'Wrong mental model', formula: 'Wrong formula or method', sign: 'Sign or direction slip', unit: 'Units or scale',
  condition: 'Skipped a condition or edge case', arithmetic: 'Arithmetic slip', recall: 'Could not recall', reading: 'Misread the question', rushed: 'Rushed answer',
};

export const ERROR_FIX: Record<ErrorClass, string> = {
  concept: 'Rebuild the idea from first principles, then explain it back in your own words.',
  formula: 'Before calculating, write which law applies and why it applies here.',
  sign: 'Draw the direction first and fix a positive axis before writing any equation.',
  unit: 'Carry units through every line; check the final unit before the number.',
  condition: 'List the conditions and edge cases (empty, zero, negative, maximum) before solving.',
  arithmetic: 'Estimate the answer first; recompute the last two steps slowly.',
  recall: 'Do two 90-second retrieval drills on this today and one tomorrow.',
  reading: 'Underline what is asked and the givens before you start.',
  rushed: 'Pause for ten seconds and plan before answering.',
};

// Misconception Map: error classes per course, and the classes that recur in two or more courses (a hidden habit).
export function misconceptionMap(evidence: Evidence[]) {
  const byCourse: Record<string, Partial<Record<ErrorClass, number>>> = {};
  for (const e of evidence) {
    if (!e.error) continue;
    const c = (byCourse[e.course] ||= {});
    c[e.error] = (c[e.error] || 0) + 1;
  }
  const totals: Partial<Record<ErrorClass, number>> = {};
  const courses: Partial<Record<ErrorClass, Set<string>>> = {};
  for (const [course, counts] of Object.entries(byCourse)) for (const [k, n] of Object.entries(counts) as [ErrorClass, number][]) {
    totals[k] = (totals[k] || 0) + n;
    (courses[k] ||= new Set()).add(course);
  }
  const crossCutting = (Object.keys(totals) as ErrorClass[]).filter((k) => (courses[k]?.size || 0) >= 2 && (totals[k] || 0) >= 3)
    .sort((a, b) => (totals[b] || 0) - (totals[a] || 0));
  const nemesis = (Object.keys(totals) as ErrorClass[]).sort((a, b) => (totals[b] || 0) - (totals[a] || 0))[0] || null;
  return { byCourse, totals, crossCutting, nemesis };
}
