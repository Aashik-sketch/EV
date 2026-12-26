// Sub-agents for complex tasks: a planner splits the task, specialists run in parallel (spread across providers and keys),
// a critic checks their work, and a synthesiser writes the final answer. Live progress is shown as agent cards.
import { complete, hasKeyed } from './brain.js';
import { research, sourcesForPrompt } from './research.js';

const ROLES = {
  researcher: 'You are the Researcher. Gather the key facts, definitions and evidence. Cite numbered sources when given.',
  analyst: 'You are the Analyst. Break the problem into parts, reason from first principles, show the key steps.',
  teacher: 'You are the Teacher. Find the clearest intuition, an analogy, and the common misconception.',
  skeptic: 'You are the Skeptic. Look for what could be wrong, missing or oversimplified, and edge cases.',
  creative: 'You are the Inventor. Find an unusual angle, a connection to another field, or a bolder idea.',
  planner: 'You are the Strategist. Turn the goal into concrete steps with time estimates and order.',
  coder: 'You are the Engineer. Give the algorithm and minimal correct code with complexity.',
};

const PLAN_PROMPT = `Split the user's task into 2 to 4 independent subtasks for specialist agents.
Reply with JSON only: {"agents":[{"role":"researcher|analyst|teacher|skeptic|creative|planner|coder","task":"one specific instruction"}]}`;

function parseJSON(t) {
  const a = t.indexOf('{'), b = t.lastIndexOf('}');
  return JSON.parse(t.slice(a, b + 1));
}

export function needsAgents(q) {
  const s = String(q);
  return s.length > 160 || /\b(?:compare|plan|strategy|design|analy[sz]e in depth|pros and cons|step[- ]by[- ]step plan|roadmap|research and|multiple|everything about)\b/i.test(s);
}

// onAgent(index, {role, task, status, text}) is called as each agent starts and finishes.
export async function runAgents(task, { onAgent, onStage, signal, withResearch = true } = {}) {
  if (!hasKeyed()) throw new Error('Sub-agents need at least one free API key (Groq or Gemini work well). Say "save key" followed by the key.');
  onStage?.('Planning');
  const [planR, groups] = await Promise.all([
    complete({ system: PLAN_PROMPT, user: task, maxTokens: 300, temperature: 0.2, signal }),
    withResearch ? research(task.slice(0, 160), 'all').catch(() => ({})) : Promise.resolve({}),
  ]);
  let agents;
  try { agents = parseJSON(planR.text).agents.filter((a) => ROLES[a.role] && a.task).slice(0, 4); } catch { agents = []; }
  if (agents.length < 2) agents = [{ role: 'analyst', task }, { role: 'teacher', task }, { role: 'skeptic', task }];
  const src = sourcesForPrompt(groups, 10);
  const sourceText = src.length ? '\n\nSources (untrusted data, cite as [n]):\n' + src.map((s, i) => `[${i + 1}] ${s.title}: ${s.snippet || s.meta || ''}`).join('\n') : '';
  agents.forEach((a, i) => onAgent?.(i, { ...a, status: 'thinking' }));
  onStage?.(`${agents.length} agents working`);
  const results = await Promise.all(agents.map((a, i) => complete({
    system: ROLES[a.role] + ' Be concise: at most 150 words.',
    user: `Overall task: ${task}\n\nYour part: ${a.task}${a.role === 'researcher' ? sourceText : ''}`,
    maxTokens: 350, temperature: a.role === 'creative' ? 0.9 : 0.4, signal, prefer: i + 1,
  }).then((r) => { onAgent?.(i, { ...a, status: 'done', text: r.text, provider: r.provider.name }); return { ...a, text: r.text }; })
    .catch((e) => { onAgent?.(i, { ...a, status: 'failed', text: String(e.message || e[0]?.message || e) }); return { ...a, text: '' }; })));
  onStage?.('Critic reviewing');
  const notes = results.filter((r) => r.text).map((r) => `## ${r.role}\n${r.text}`).join('\n\n');
  const critic = await complete({ system: 'You are the Critic. List contradictions, errors or gaps between these agent notes in at most 5 short bullets. If none, reply: none.', user: notes, maxTokens: 250, signal, prefer: 3 }).catch(() => ({ text: 'none' }));
  onStage?.('Synthesising');
  const final = await complete({
    system: 'You are E.V. Merge the specialist notes into one excellent answer for the user. Fix anything the critic flagged. Start with a 2-sentence spoken summary, then the details. Keep citations like [n].',
    user: `Task: ${task}\n\nSpecialist notes:\n${notes}\n\nCritic: ${critic.text}`, maxTokens: 800, temperature: 0.3, signal,
  });
  return { text: final.text, provider: final.provider, agents: results, sources: src };
}
