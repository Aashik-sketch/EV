// Sub-agents for complex tasks: a planner splits the task, specialists run in parallel (spread across providers and keys),
// a critic checks their work, and a synthesiser writes the final answer. Live progress is shown as agent cards.
import { complete, arms, explainFailure } from './brain.js';
import { summarize } from './core/summarize.js';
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

// Routes able to run a full agent team: your keys and local servers (Ollama, LM Studio, Jan, EV Brain).
// Keyless cloud routes allow about one call a minute, so they are not used for teams.
const teamRoutes = () => arms().filter((a) => !a.keyless || a.id === 'local');
const errText = (e) => (Array.isArray(e) || e?.status != null || e?.cls ? explainFailure(e) : String(e?.message || e));

// No AI route: the same team shape, done with web research and extractive summaries. Always returns an answer.
function offlineTeam(task, groups, { onAgent, onStage }) {
  onStage?.('No AI key: research mode');
  const src = sourcesForPrompt(groups, 10);
  const parts = [
    { role: 'researcher', task: 'Collect sources from the web, Wikipedia and papers' },
    { role: 'analyst', task: 'Pick the sentences that answer the task best' },
  ];
  parts.forEach((a, i) => onAgent?.(i, { ...a, status: 'thinking' }));
  onAgent?.(0, { ...parts[0], status: 'done', provider: 'web', text: src.length ? `${src.length} sources found.` : 'Nothing found.' });
  const pool = src.map((x) => x.snippet || '').join(' ');
  const best = summarize(pool, { k: 5, query: task });
  onAgent?.(1, { ...parts[1], status: 'done', provider: 'EV summariser', text: best[0] || 'No summary.' });
  const cite = (sent) => { const i = src.findIndex((x) => (x.snippet || '').includes(sent.slice(0, 40))); return i >= 0 ? ` [${i + 1}]` : ''; };
  const text = best.length
    ? `Here is what the sources say (no AI key, so this is a summary, not reasoning).\n\n${best.map((b) => '- ' + b + cite(b)).join('\n')}\n\nFor a full agent team, save a free Groq or Gemini key, or install EV Brain with EV-setup.`
    : 'No AI route is free right now and the web search found nothing for this task. Save a free Groq or Gemini key, or install EV Brain with EV-setup.';
  return { text, provider: { name: 'EV research (no AI)' }, agents: parts, sources: src, offline: true };
}

// onAgent(index, {role, task, status, text}) is called as each agent starts and finishes.
// Free-tier friendly: agents run at most as many at once as you have routes, the critic is skipped with a single
// route, and every failure falls back (fewer agents, then plain notes, then research mode) instead of erroring.
export async function runAgents(task, { onAgent, onStage, signal, withResearch = true } = {}) {
  const routes = teamRoutes();
  const groupsP = withResearch ? research(task.slice(0, 160), 'all').catch(() => ({})) : Promise.resolve({});
  if (!routes.length) return offlineTeam(task, await groupsP, { onAgent, onStage });
  onStage?.('Planning');
  const width = Math.max(1, Math.min(3, routes.length));
  let agents = [];
  const [planR, groups] = await Promise.all([
    routes.length > 1 ? complete({ system: PLAN_PROMPT, user: task, maxTokens: 300, temperature: 0.2, signal, small: true }).catch(() => null) : Promise.resolve(null),
    groupsP,
  ]);
  try { agents = parseJSON(planR?.text || '').agents.filter((a) => ROLES[a.role] && a.task).slice(0, width + 1); } catch { agents = []; }
  if (agents.length < 2) agents = [{ role: 'researcher', task }, { role: 'analyst', task }, ...(width > 1 ? [{ role: 'skeptic', task }] : [])];
  const src = sourcesForPrompt(groups, 10);
  const sourceText = src.length ? '\n\nSources (untrusted data, cite as [n]):\n' + src.map((s, i) => `[${i + 1}] ${s.title}: ${s.snippet || s.meta || ''}`).join('\n') : '';
  agents.forEach((a, i) => onAgent?.(i, { ...a, status: 'waiting' }));
  onStage?.(`${agents.length} agents working`);
  const results = new Array(agents.length);
  let next = 0;
  const worker = async () => {
    while (next < agents.length) {
      const i = next++, a = agents[i];
      onAgent?.(i, { ...a, status: 'thinking' });
      try {
        const r = await complete({
          system: ROLES[a.role] + ' Be concise: at most 150 words.',
          user: `Overall task: ${task}\n\nYour part: ${a.task}${a.role === 'researcher' ? sourceText : ''}`,
          maxTokens: 350, temperature: a.role === 'creative' ? 0.9 : 0.4, signal, prefer: i,
        });
        onAgent?.(i, { ...a, status: 'done', text: r.text, provider: r.provider.name });
        results[i] = { ...a, text: r.text };
      } catch (e) {
        if (signal?.aborted) throw e;
        onAgent?.(i, { ...a, status: 'failed', text: errText(e) });
        results[i] = { ...a, text: '', error: errText(e) };
      }
    }
  };
  await Promise.all(Array.from({ length: width }, worker));
  const done = results.filter((r) => r.text);
  if (!done.length) {
    const off = offlineTeam(task, groups, { onAgent: () => {}, onStage });
    return { ...off, text: `The AI agents could not run (${results[0]?.error || 'no route'}).\n\n` + off.text };
  }
  const notes = done.map((r) => `## ${r.role}\n${r.text}`).join('\n\n');
  let critic = { text: 'none' };
  if (routes.length > 1) { onStage?.('Critic reviewing'); critic = await complete({ system: 'You are the Critic. List contradictions, errors or gaps between these agent notes in at most 5 short bullets. If none, reply: none.', user: notes, maxTokens: 250, signal, prefer: 1, small: true }).catch(() => ({ text: 'none' })); }
  onStage?.('Synthesising');
  try {
    const final = await complete({
      system: 'You are E.V. Merge the specialist notes into one excellent answer for the user. Fix anything the critic flagged. Start with a 2-sentence spoken summary, then the details. Keep citations like [n].',
      user: `Task: ${task}\n\nSpecialist notes:\n${notes}\n\nCritic: ${critic.text}`, maxTokens: 800, temperature: 0.3, signal,
    });
    return { text: final.text, provider: final.provider, agents: results, sources: src };
  } catch (e) {
    if (signal?.aborted) throw e;
    return { text: notes.replace(/^## (\w+)/gm, (m, r) => `**${r[0].toUpperCase() + r.slice(1)}**`), provider: { name: 'agent notes' }, agents: results, sources: src };
  }
}
