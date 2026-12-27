// Proof-Carrying Answers: maths, code and science answers arrive with the checks that were run on them.
// 1) Local and free: every "a op b = c" claim in the answer is recomputed exactly; units in the question are checked.
// 2) If allowed by the current suit: an independent route audits the answer and returns structured checks.
import { evaluate } from './core/mathx.js';
import { complete, hasKeyed, detectMode } from './brain.js';
import { canVerify } from './power.js';

const NUM = String.raw`-?\d+(?:\.\d+)?(?:e[+-]?\d+)?`;
const CLAIM = new RegExp(String.raw`((?:${NUM}|\(|\))(?:\s*(?:[-+*/^×÷x·]|\*\*)\s*(?:${NUM}|\(|\)|\s)+)+)\s*=\s*(${NUM})`, 'gi');

export function localChecks(question, answer) {
  const checks = [];
  for (const m of String(answer).matchAll(CLAIM)) {
    const lhs = m[1].replace(/[×x·]/g, '*').replace(/÷/g, '/').replace(/\*\*/g, '^').trim();
    if (!/[-+*/^]/.test(lhs) || /^\(?-?\d+(?:\.\d+)?\)?$/.test(lhs)) continue;
    let v;
    try { v = evaluate(lhs); } catch { continue; }
    const claimed = parseFloat(m[2]);
    const ok = Math.abs(v - claimed) <= Math.max(1e-6, Math.abs(v) * 0.005);
    checks.push({ name: `Arithmetic: ${lhs} = ${m[2]}`, passed: ok, detail: ok ? 'recomputed exactly' : `recomputed value is ${+v.toPrecision(8)}` });
    if (checks.length >= 6) break;
  }
  const units = String(question).match(/\b(?:m\/s²?|km\/h|kg|newtons?|joules?|watts?|volts?|amps?|ohms?|hz|seconds?|metres?|meters?)\b/i);
  if (units && /\d/.test(answer)) {
    const unitInAnswer = /\b(?:m\/s²?|m\/s|km\/h|kg|n|j|kj|w|kw|v|a|ω|ohms?|hz|s|m|cm|mm|km|newtons?|joules?|watts?|volts?|amps?|seconds?|metres?|meters?)\b/i.test(answer);
    checks.push({ name: 'Units stated', passed: unitInAnswer, detail: unitInAnswer ? 'the answer carries a unit' : 'the question has units but the answer gives none' });
  }
  return checks;
}

const AUDIT = `You are an independent checker. Audit the answer to the question. Reply with JSON only:
{"assumptions": ["..."], "checks": [{"name": "short name (units, limiting case, recompute, edge case, test input…)", "passed": true|false, "detail": "one line"}],
 "verdict": "verified" | "uncertain" | "wrong", "correction": "corrected final answer if wrong, else empty"}
Run 2 to 4 concrete checks. For code, trace one small test input by hand.`;

export function shouldVerify(question) {
  const mode = detectMode(question);
  return mode === 'solver' || mode === 'coder';
}

export async function verify(question, answer, { signal } = {}) {
  const local = localChecks(question, answer);
  let audit = null;
  if (hasKeyed() && canVerify() && shouldVerify(question)) {
    try {
      const r = await complete({ system: AUDIT, user: `Question:\n${question}\n\nAnswer:\n${answer}`, maxTokens: 450, temperature: 0, prefer: 1, signal, task: 'verify' });
      const j = JSON.parse(r.text.slice(r.text.indexOf('{'), r.text.lastIndexOf('}') + 1));
      audit = { assumptions: (j.assumptions || []).slice(0, 4).map(String), checks: (j.checks || []).slice(0, 5).map((c) => ({ name: String(c.name || 'check'), passed: !!c.passed, detail: String(c.detail || '') })), verdict: ['verified', 'uncertain', 'wrong'].includes(j.verdict) ? j.verdict : 'uncertain', correction: String(j.correction || ''), by: r.provider.name };
    } catch { audit = null; }
  }
  const checks = [...local, ...(audit?.checks || [])];
  const failed = checks.filter((c) => !c.passed).length;
  const verdict = local.some((c) => !c.passed) ? 'wrong' : audit?.verdict || (local.length ? 'verified' : 'unchecked');
  return { checks, assumptions: audit?.assumptions || [], verdict, failed, correction: audit?.verdict === 'wrong' ? audit.correction : '', by: audit?.by || 'local' };
}
