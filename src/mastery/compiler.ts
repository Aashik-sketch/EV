// Study Compiler, Prerequisite X-ray, Knowledge Debt detector and Mastery Passport.
import { ConceptState, Evidence, Stage } from './types.js';
import { mastery, stage, upgrade } from './learner.js';

export interface GraphNode { label: string; layer?: number; prereq?: string[] }
export interface Graph { title?: string; nodes: Record<string, GraphNode> }
export interface Burst { minute: number; minutes: number; kind: 'warmup' | 'teach' | 'retrieve' | 'interleave' | 'transfer' | 'reflect'; concept: string | null; label: string }

// Turns a time budget into short bursts: warm-up retrieval of what is fading, teach + retrieve the frontier, one transfer.
export function compileBlock(graph: Graph, states: Record<string, ConceptState>, { minutes = 30, due = [] as string[], now = Date.now() } = {}): Burst[] {
  const ids = Object.keys(graph.nodes);
  const m = (id: string) => mastery(upgrade(states[id]), now);
  const ready = (id: string) => (graph.nodes[id].prereq || []).every((p) => m(p) >= 0.55);
  const frontier = ids.filter((id) => m(id) < 0.8 && ready(id)).sort((a, b) => (graph.nodes[a].layer || 0) - (graph.nodes[b].layer || 0) || m(a) - m(b));
  const out: Burst[] = [];
  let t = 0;
  const push = (kind: Burst['kind'], dur: number, concept: string | null, label: string) => { if (t + dur <= minutes) { out.push({ minute: t, minutes: dur, kind, concept, label }); t += dur; } };
  const warm = due.filter((d) => graph.nodes[d]).slice(0, 2);
  for (const d of warm) push('warmup', 2, d, `90-second recall: ${graph.nodes[d].label}`);
  const reserve = minutes >= 15 ? 5 : 2;
  for (const id of frontier) {
    if (t + 6 + reserve > minutes) break;
    push('teach', 3, id, `Learn: ${graph.nodes[id].label}`);
    push('retrieve', 3, id, `Close notes, explain or solve: ${graph.nodes[id].label}`);
  }
  const touched = out.filter((b) => b.kind === 'teach').map((b) => b.concept as string);
  if (touched.length >= 2 && t + 3 + 2 <= minutes) push('interleave', 3, null, `Mixed questions: ${touched.map((c) => graph.nodes[c].label).join(' + ')}`);
  if (touched.length && t + 3 <= minutes) push('transfer', 3, touched[touched.length - 1], `Transfer: apply ${graph.nodes[touched[touched.length - 1]].label} to a new situation`);
  push('reflect', Math.max(1, Math.min(2, minutes - t)), null, 'Write the one idea you will remember tomorrow');
  return out;
}

// The earliest weak prerequisite under a concept: fix the root, not the symptom.
export function prerequisiteXray(graph: Graph, states: Record<string, ConceptState>, target: string, threshold = 0.6, now = Date.now()): string[] {
  const weak: string[] = [];
  const seen = new Set<string>();
  const walk = (id: string, depth: number) => {
    for (const p of graph.nodes[id]?.prereq || []) {
      if (seen.has(p)) continue;
      seen.add(p);
      walk(p, depth + 1);
      if (mastery(upgrade(states[p]), now) < threshold) weak.push(p);
    }
  };
  walk(target, 0);
  return weak.sort((a, b) => (graph.nodes[a].layer || 0) - (graph.nodes[b].layer || 0));
}

// Knowledge debt: concepts repeatedly guessed, hinted or abandoned, and how many later topics depend on them.
export function knowledgeDebt(graph: Graph, evidence: Evidence[], course: string) {
  const per: Record<string, { guesses: number; hinted: number; failed: number }> = {};
  for (const e of evidence) {
    if (e.course !== course) continue;
    const r = (per[e.concept] ||= { guesses: 0, hinted: 0, failed: 0 });
    if (e.confidence != null && e.confidence < 0.4 && e.correct >= 0.5) r.guesses++;
    if (e.hints >= 2) r.hinted++;
    if (e.correct < 0.5) r.failed++;
  }
  const dependents = (id: string): number => Object.entries(graph.nodes).filter(([, n]) => (n.prereq || []).includes(id)).reduce((s, [k]) => s + 1 + dependents(k), 0);
  return Object.entries(per).map(([id, r]) => ({ id, label: graph.nodes[id]?.label || id, debt: r.guesses + r.hinted + 2 * r.failed, atRisk: dependents(id), ...r }))
    .filter((x) => x.debt >= 2).sort((a, b) => b.debt * (1 + b.atRisk) - a.debt * (1 + a.atRisk));
}

// Mastery Passport: a portable record of demonstrated skills with a hash of the evidence behind it.
export async function passport(name: string, courses: Record<string, Graph>, states: Record<string, Record<string, ConceptState>>, evidence: Evidence[]) {
  const skills: { course: string; concept: string; label: string; stage: Stage; mastery: number; evidence: number; last: string | null }[] = [];
  for (const [cid, g] of Object.entries(courses)) for (const [id, n] of Object.entries(g.nodes)) {
    const s = upgrade(states[cid]?.[id]);
    if (!s.attempts) continue;
    skills.push({ course: g.title || cid, concept: id, label: n.label, stage: stage(s), mastery: Math.round(mastery(s) * 100) / 100, evidence: evidence.filter((e) => e.course === cid && e.concept === id).length, last: s.last ? new Date(s.last).toISOString().slice(0, 10) : null });
  }
  const canonical = JSON.stringify(evidence.map((e) => [e.id, e.course, e.concept, e.kind, e.correct, e.hints, e.at]));
  const bytes = new TextEncoder().encode(canonical);
  const digest = await globalThis.crypto.subtle.digest('SHA-256', bytes);
  const hash = [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, '0')).join('');
  return { format: 'ev-mastery-passport/1', student: name || 'Student', issued: new Date().toISOString(), skills, evidenceCount: evidence.length, evidenceSha256: hash };
}
