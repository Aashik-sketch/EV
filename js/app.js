// E.V. main pipeline: hear ("Hey EV", hotkey or typing) -> normalise (English/Tamil) -> understand locally
// (rules, then the trained intent network) -> act instantly, or think (racing providers, deep think, sub-agents),
// with an instant keyless answer if the AI is slow. Every turn is remembered and used to improve later turns.
import { settings } from './settings.js';
import { memory } from './memory.js';
import { parseIntent, parseWhen, cleanCommand, isFactual } from './core/intents.js';
import { normalizeCommand, isTamil, t as tr } from './core/lang.js';
import { IntentClassifier, SEED_EXAMPLES, SLOTLESS } from './core/classifier.js';
import { hasKeyed, arms, stream, deepThink, instantAnswer, offlineAnswer, explainFailure, probeLocal, findLocal, systemPrompt, splitAction, warmUp, complete } from './brain.js';
import { initVoice, voice, startListening, stopListening, speak, stopSpeaking, SpeechStream, startWake, stopWake, connectCompanionEvents } from './voice.js';
import { initPower, onPower } from './power.js';
import { companion } from './companion.js';
import { runAction, runAiAction } from './actions.js';
import { startScheduler, nextEvent, hasCalendar } from './calendar.js';
import { weather, battery, activeTimers, timeStr, dateStr, partOfDay } from './tools.js';
import { initPanels, openSettings, openMemory, runResearch, openCalendarPanel } from './panels.js';
import { initLens, acquire, openLens, lensPicker, sendToClaude } from './analyze.js';
import { openReader, sourceText, setExtensionPage } from './reader.js';
import * as tutor from './tutor.js';
import * as create from './create.js';
import * as study from './study.js';
import { openConceptNet } from './conceptnet.js';
import { openDataLab } from './datalab.js';
import { runAgents, needsAgents } from './agents.js';
import { openStudio } from './nn/studio.js';
import { initHologram, hologramActive, hologramLevel } from './hologram.js';
import { captureWithCompanion } from './vision.js';
import * as ui from './ui.js';

let lastFromVoice = false, currentCtrl = null, dictBuffer = '', idleTimer = null, lastBattery = null;
const clf = new IntentClassifier();
let newExamples = 0;

const ctx = {
  pending: null, confirm: null, tutor, create, study,
  startDictation, alert, refreshHud, openSettings, applyWake,
  research: (q, f) => runResearch(q, f, respond),
  neural: (c) => openStudio(c),
  lens: (source, prompt) => acquire(source).then((it) => openLens(it, { prompt })).catch((e) => (source === 'screen' && !companion.ok ? lensPicker(prompt) : respond({ say: e.message }))),
  read: (what) => sourceText(what).then((src) => { const r = openReader(src); ui.trace('READ', `${r.sentences} sentences`); }).catch((e) => respond({ say: e.message })),
  conceptNet: (topic) => openConceptNet(topic),
  dataLab: () => openDataLab(),
  agents: (task) => agentsTask(task),
  claude: (prompt, withScreen) => claudeTask(prompt, withScreen),
};

const replyLang = (text) => (settings.get().lang === 'auto' ? (isTamil(text) ? 'ta' : 'en') : settings.get().lang);

// ---------- responding ----------
function respond(r) {
  if (!r || r.silent) { if (!voice.speaking && !voice.listening) ui.setState('idle'); return; }
  ui.say(r.say || '', { meta: r.meta, card: r.card, sources: r.sources });
  if (r.say) { memory.addMessage('assistant', r.say); speak(r.say); }
  if (!r.say || !settings.get().speak) ui.setState('idle');
}

function showInstant(inst, note = 'instant') {
  const links = inst.sources?.length ? inst.sources.slice(0, 4).map((r) => ({ title: r.title || r.url, url: r.url, meta: r.source || 'web' })) : inst.url ? [{ title: inst.title || inst.source, url: inst.url, meta: inst.source }] : null;
  ui.say(inst.text, { meta: `${inst.source} · ${note}`, card: links ? ui.linkCard(links) : null });
  memory.addMessage('assistant', inst.text, { provider: inst.source });
  speak(inst.text);
}

async function askAI(q, { deep = false, factual = false, lang = 'en' } = {}) {
  ui.setState('thinking');
  study.logEvent('ask', { q: q.slice(0, 80) });
  const deepWanted = deep;
  if (deep && !hasKeyed()) deep = false;
  if (deep && needsAgents(q)) return agentsTask(q);
  if (factual && !deep) {
    const c = await memory.cacheGet(q);
    if (c) { ui.trace('CACHE', 'hit'); return respond({ say: c.answer, meta: `memory · ${c.provider}` }); }
  }
  const instantP = factual || !hasKeyed() ? instantAnswer(q).catch(() => null) : null;
  if (!arms().length) return answerWithoutAI(q, null, instantP);
  const t0 = performance.now();
  const a = ui.addAssistant(deep ? 'deep think' : 'thinking…');
  const speech = new SpeechStream();
  const ctrl = new AbortController();
  currentCtrl = ctrl;
  let first = false, usedInstant = false;
  const fallback = instantP && setTimeout(async () => {
    if (first || ctrl.signal.aborted) return;
    const inst = await instantP;
    if (!first && inst && !ctrl.signal.aborted) { usedInstant = true; ui.trace('SWITCH', 'instant answer'); showInstant(inst, 'instant · AI was slow'); }
  }, settings.get().fastBudgetMs);
  const style = await memory.get('style');
  const messages = [
    { role: 'system', content: systemPrompt({ facts: memory.facts.slice(-25).map((f) => f.text), memories: memory.relevant(q), style, q, lang }) },
    ...memory.history(8),
    { role: 'user', content: deepWanted && !deep ? q + '\n\nThink it through step by step, then answer clearly in under 150 words.' : q },
  ];
  const onToken = (t) => { first = true; a.append(t); if (!usedInstant) speech.push(t); };
  try {
    const result = deep
      ? await deepThink({ q, baseMessages: messages, signal: ctrl.signal, onToken, onStage: (st) => { ui.trace('DEEP', st); a.meta('deep think · ' + st); } })
      : await stream({ messages, maxTokens: 420, signal: ctrl.signal, onToken, onFirst: (p, ms) => ui.trace('FIRST WORD', `${p.name} ${ms}`) });
    clearTimeout(fallback);
    const { text, action } = splitAction(result.text);
    a.set(text || '…');
    a.meta(`${result.provider.name} · ${Math.round(performance.now() - t0)} ms${deep ? ' · planned, solved, verified' : ''}${deepWanted && !deep ? ' · save a key for full deep think' : ''}`);
    if (!usedInstant) speech.end();
    if (text) memory.addMessage('assistant', text, { provider: result.provider.id });
    if (factual && !deep && text) memory.cachePut(q, text, result.provider.name);
    if (action) {
      ui.trace('AI ACTION', action.type);
      const r = await runAiAction(action, ctx).catch((e) => ({ say: e.message }));
      if (r?.card) a.card(r.card);
      if (r?.say && !text) speak(r.say);
    }
    if (!settings.get().speak || usedInstant) ui.setState('idle');
    learnInBackground();
  } catch (errs) {
    clearTimeout(fallback);
    if (ctrl.signal.aborted) { a.set('(stopped)'); ui.setState('idle'); return; }
    a.el.remove();
    if (usedInstant) return;
    if (ctrl.signal.aborted) return;
    return answerWithoutAI(q, errs, instantP);
  }
}
// EV always answers: when no AI route works it searches the web and summarises (like a classic voice assistant),
// and says in plain words why the AI failed (for example "Groq: daily free limit reached").
async function answerWithoutAI(q, errs, instantP) {
  const why = errs ? explainFailure(errs) : '';
  if (why) ui.trace('AI FAILED', why, true);
  const inst = (instantP && (await instantP)) || (await offlineAnswer(q).catch(() => null));
  const note = errs ? 'web answer · AI unavailable' : 'web answer · no AI route free right now';
  if (inst) {
    showInstant(inst, note);
    if (why) ui.toast(why + ' Settings → "Test my keys" shows every key.', 'warn');
    return;
  }
  respond({ say: `I could not reach any AI${why ? ` (${why.replace(/\.$/, '')})` : ''} and the web search found nothing. Shall I search Google?`, card: ui.buttonCard('Test my keys', openSettings) });
  ctx.confirm = () => runAction({ type: 'search', query: q, engine: 'google' }, ctx);
}

async function agentsTask(task) {
  const a = ui.addAssistant('sub-agents');
  const grid = ui.h('div', { class: 'agents' });
  a.card(grid);
  const cards = [];
  ui.setState('thinking', 'AGENTS');
  try {
    const r = await runAgents(task, {
      onStage: (s) => { a.meta('sub-agents · ' + s); ui.trace('AGENTS', s); },
      onAgent: (i, ag) => {
        cards[i] ||= grid.appendChild(ui.h('div', { class: 'agent' }));
        cards[i].className = 'agent ' + ag.status;
        cards[i].replaceChildren(ui.h('b', { text: ag.role }), ui.h('small', { text: ag.status === 'done' ? `done · ${ag.provider}` : ag.status }), ui.h('p', { text: (ag.text || ag.task).slice(0, 220) }));
      },
    });
    a.set(r.text, r.sources);
    a.card(grid);
    memory.addMessage('assistant', r.text);
    speak(r.text.split('\n')[0]);
  } catch (e) {
    a.set(String(e.message || e[0]?.message || e));
    ui.setState('idle');
  }
}

async function claudeTask(prompt, withScreen) {
  const p = prompt || 'Explain what is on this screen and help me with it.';
  if (withScreen && companion.ok) return sendToClaude({ kind: 'image', img: await captureWithCompanion() }, p).catch((e) => respond({ say: e.message }));
  if (withScreen) return lensPicker(p);
  return sendToClaude(null, p);
}

// Every 4 turns, extract durable facts about the user (keys only; best effort).
let sinceLearn = 0;
function learnInBackground() {
  if (!settings.get().autoLearn || !hasKeyed() || ++sinceLearn < 4) return;
  sinceLearn = 0;
  const recent = memory.history(12).filter((m) => m.role === 'user').map((m) => '- ' + m.content).join('\n');
  setTimeout(async () => {
    try {
      const r = await complete({ user: `From these messages, extract durable facts about the user (name, studies, goals, struggles, routines, preferences). JSON array of short third-person sentences, or [].\n${recent}`, maxTokens: 200, temperature: 0 });
      for (const f of JSON.parse(r.text.slice(r.text.indexOf('['), r.text.lastIndexOf(']') + 1)).slice(0, 5)) if (typeof f === 'string') await memory.addFact(f, 'ai');
    } catch { /* best effort */ }
  }, 1500);
}

// ---------- understanding ----------
const FROM_LABEL = {
  time: { type: 'time' }, date: { type: 'date' }, weather: { type: 'weather', place: null, day: 'today' }, briefing: { type: 'briefing' }, agenda: { type: 'agenda', day: 'today' },
  greet: { type: 'greet' }, thanks: { type: 'thanks' }, help: { type: 'help' }, stop: { type: 'stop' }, media_pause: { type: 'media', cmd: 'pause' }, media_next: { type: 'media', cmd: 'next' },
  volume_up: { type: 'volume', delta: 15 }, volume_down: { type: 'volume', delta: -15 }, analyse_screen: { type: 'lens', source: 'screen' }, analyse_selection: { type: 'lens', source: 'selection' },
  read_page: { type: 'read', what: 'page' }, hint: { type: 'hint' }, daily: { type: 'daily' }, study_start: { type: 'study', cmd: 'start', topic: '' }, study_stop: { type: 'study', cmd: 'stop' }, study_report: { type: 'study', cmd: 'report' },
};
function labelOf(it) {
  if (it.type === 'media') return it.cmd === 'pause' ? 'media_pause' : it.cmd === 'next' ? 'media_next' : null;
  if (it.type === 'volume' && it.delta) return it.delta > 0 ? 'volume_up' : 'volume_down';
  if (it.type === 'lens') return it.source === 'screen' ? 'analyse_screen' : it.source === 'selection' ? 'analyse_selection' : null;
  if (it.type === 'read') return 'read_page';
  if (it.type === 'study') return { start: 'study_start', stop: 'study_stop', report: 'study_report' }[it.cmd];
  return SLOTLESS.has(it.type) ? it.type : null;
}

async function trainClassifier() {
  const mine = await memory.get('examples', []);
  const t0 = performance.now();
  clf.train([...SEED_EXAMPLES, ...mine]);
  newExamples = 0;
  ui.trace('TRAINED', `${SEED_EXAMPLES.length + mine.length} phrases ${Math.round(performance.now() - t0)}`);
}
function rememberPhrasing(text, label) {
  if (!label || text.length > 100) return;
  memory.addExample(text, label).then(() => { if (++newExamples >= 8) (window.requestIdleCallback || setTimeout)(trainClassifier); });
}

async function handle(raw, { fromVoice = false } = {}) {
  const text = String(raw).trim();
  if (!text) return;
  lastFromVoice = fromVoice;
  currentCtrl?.abort(); // a new request replaces any answer still in progress
  activity();
  ui.trace('HEARD', `"${text.slice(0, 30)}${text.length > 30 ? '…' : ''}"`, true);
  ui.addUser(text);
  ui.setLive('');
  memory.addMessage('user', text);
  // Facts are only suggested; nothing about you is stored until you approve it (Memory Vault, or say "yes, remember").
  if (settings.get().autoLearn) for (const f of memory.candidates(text)) { ctx.suggestion = f; const sug = await memory.get('suggestions', []); if (!sug.includes(f)) { sug.push(f); await memory.set('suggestions', sug.slice(-20)); } }
  if (ctx.suggestion && /^(?:yes,? )?remember(?: that| it)?$/i.test(cleanCommand(text))) { const f = ctx.suggestion; ctx.suggestion = null; await memory.addFact(f, 'approved'); return respond({ say: `Remembered: ${f}` }); }
  const lang = replyLang(text);

  let cmd = normalizeCommand(cleanCommand(text));
  const alias = await memory.alias(cmd);
  if (alias) { cmd = alias; ui.trace('SHORTCUT', alias); }

  if (ctx.pending?.slot === 'when') {
    const p = ctx.pending;
    ctx.pending = null;
    const at = parseWhen(cleanCommand(cmd));
    if (at) return respond(await runAction({ type: 'remind', text: p.text, at }, ctx));
  }
  const v3 = await v3Command(cmd);
  if (v3 !== null) return v3 ? respond(typeof v3 === 'string' ? { say: v3 } : v3) : respond({ silent: true });
  let intent = parseIntent(cmd);
  const label = labelOf(intent);
  if (label) rememberPhrasing(cmd, label);
  if (intent.type === 'ask' && !tutor.quizActive() && clf.trained) {
    const pr = clf.predict(cmd);
    if (pr.p > 0.82 && FROM_LABEL[pr.intent] && pr.intent !== 'ask') { intent = { ...FROM_LABEL[pr.intent] }; ui.trace('NEURAL', `${pr.intent} ${Math.round(pr.p * 100)}%`); }
  }
  ui.trace('INTENT', intent.type);
  if (ctx.confirm) {
    const c = ctx.confirm;
    ctx.confirm = null;
    if (intent.type === 'yes') return respond(await c().catch((e) => ({ say: e.message })));
    if (intent.type === 'no') return respond({ say: 'Cancelled.' });
  }
  if (intent.type === 'stop') { stopSpeaking(); currentCtrl?.abort(); ui.setState('idle'); return; }
  if (intent.type === 'greet' && lang === 'ta') return respond({ say: tr('hello', 'ta') });
  if (intent.type === 'thanks' && lang === 'ta') return respond({ say: tr('thanks', 'ta') });
  if (intent.type === 'yes' || intent.type === 'no') return respond({ say: intent.type === 'yes' ? 'Nothing is waiting for a yes.' : 'Okay.' });
  if (intent.type === 'ask' && tutor.quizActive()) return respond({ say: await tutor.answer(text) });
  if (intent.type !== 'ask') {
    try {
      const r = await runAction(intent, ctx);
      if (r) { if (r.confirm) ctx.confirm = r.confirm; study.logEvent('command', { type: intent.type }); return respond(r); }
    } catch (e) { return respond({ say: e.message || String(e) }); }
  }
  return askAI(intent.type === 'ask' ? intent.q : cmd, { deep: !!intent.deep, factual: intent.factual ?? isFactual(cmd), lang });
}

// ---------- voice ----------
function listenToggle() {
  activity();
  if (voice.listening) { stopListening(); return; }
  stopSpeaking();
  currentCtrl?.abort();
  warmUp();
  startListening('command');
}
function startDictation() {
  dictBuffer = '';
  startListening('dictation');
  ui.setState('dictation');
  ui.toast('Dictating. Say "stop dictation" or press the key again, and I will type it where you were.');
}
// "Hey EV" is opt-in. On Windows the companion's offline recogniser listens (and opens EV if it is closed);
// otherwise this window listens. Auto mode pauses on low battery.
function applyWake() {
  const mode = settings.get().wake;
  const low = mode === 'auto' && lastBattery && !lastBattery.charging && lastBattery.level < 0.3;
  if (mode === 'off' || low) { if (voice.wakeOn) stopWake(); return; }
  if (!voice.wakeOn) startWake(mode);
}

// EV 3 screens, loaded only when used.
const lazy = (path, fn) => import(path).then((m) => m[fn]);
async function v3Command(cmd) {
  const s = cmd.toLowerCase().trim();
  let m;
  if (/^(?:open |show )?(?:the )?(?:mastery radar|radar|spider[- ]?sense|what(?:'s| is) fading|my mastery|mastery)$/.test(s)) return (await lazy('./screens/radar.js', 'openRadar'))();
  if (/^(?:open |start )?(?:the )?(?:recall arena|arena|practice|practise|test my recall)$/.test(s)) return (await lazy('./screens/arena.js', 'openArena'))();
  if (/^(?:start |open )?(?:an? )?exam (?:rehearsal|practice|mode)$/.test(s)) return (await lazy('./screens/arena.js', 'openArena'))(null, { rehearsal: true });
  if (/^(?:open |show )?(?:the )?(?:web city|3d city|city|3d view|course city)$/.test(s)) return (await lazy('./screens/city3d.js', 'openCity'))(null, { onPick: (c) => lazy('./screens/arena.js', 'openArena').then((f) => f(c)) }) || '';
  if (/^(?:open |show )?(?:the )?(?:memory vault|vault|my memory|privacy)$/.test(s)) return (await lazy('./screens/vault.js', 'openVault'))();
  if (/^(?:open |show )?(?:the )?(?:power console|power|battery mode|suit mode|suits?)$/.test(s)) return (await lazy('./screens/vault.js', 'openPowerConsole'))();
  if ((m = s.match(/^(?:switch to |use |activate )?(?:the )?(stealth|classic|iron spider|iron) suit$/))) { settings.setPath('suit', m[1].startsWith('iron') ? 'iron' : m[1]); return `${m[1].replace(/^\w/, (c) => c.toUpperCase())} suit on.`; }
  if (/^(?:compile|import|add) (?:my |a )?(?:syllabus|course)$/.test(s)) { (await lazy('./features.js', 'openSyllabusCompiler'))((id) => lazy('./screens/city3d.js', 'openCity').then((f) => f(id))); return ''; }
  if ((m = cmd.match(/^(?:break|counterexample(?: for)?|find a counterexample (?:to|for)|forge)\s*(?:this)?:?\s*(.*)$/i)) && /^(?:break|counterexample|find a counterexample|forge)/i.test(cmd)) { (await lazy('./features.js', 'openForge'))(m[1] || ''); return ''; }
  if ((m = cmd.match(/^explain (.+?) (?:in )?three ways$/i))) return (await lazy('./features.js', 'openThreeWays'))(m[1]);
  if ((m = cmd.match(/^(?:start (?:a |an )?)?(?:oral )?viva (?:on|about) (.+)$/i))) return (await lazy('./tutor.js', 'startViva'))(m[1]);
  if ((m = cmd.match(/^(?:time machine|spider-?verse|compare my explanations?)(?: (?:for|of|on))? (.+)$/i))) { const r = await (await lazy('./features.js', 'timeMachine'))(m[1]); return r.say; }
  if ((await import('./tutor.js')).vivaActive() && !/^(?:stop|cancel)/.test(s)) return (await lazy('./tutor.js', 'vivaAnswer'))(cmd);
  return null;
}

async function alert(a) {
  const name = settings.get().name;
  const msg = a.kind === 'event'
    ? `${name ? name + ', ' : ''}${a.title} starts ${a.minutes ? `in ${a.minutes} minute${a.minutes > 1 ? 's' : ''}` : 'now'}${a.location ? `, at ${a.location}` : ''}.`
    : a.kind === 'reminder' ? `Reminder: ${a.title}.` : a.title;
  ui.toast(msg, 'alert');
  ui.say(msg, { meta: a.kind });
  speak(msg);
  if ('Notification' in window && Notification.permission === 'granted') new Notification('E.V.', { body: msg, tag: a.kind + a.start, icon: '/assets/icon.svg' });
  if (companion.ok) companion.call('notify', { title: 'E.V.', body: msg }).catch(() => {});
  refreshHud();
}

// ---------- HUD ----------
async function refreshHud() {
  ui.$('#clock').textContent = timeStr();
  ui.$('#date').textContent = dateStr();
  const ne = nextEvent();
  ui.$('#next-event').replaceChildren(ne ? ui.h('div', {}, ui.h('b', { text: ne.title }), ui.h('small', { text: `${timeStr(ne.start)} · ${new Date(ne.start).toLocaleDateString([], { weekday: 'short' })}` })) : ui.h('small', { text: hasCalendar() ? 'Nothing in the next 7 days' : 'Calendar not connected' }));
  const rem = (await memory.reminders()).filter((r) => !r.done).sort((x, y) => x.at - y.at).slice(0, 4);
  ui.$('#reminders').replaceChildren(...activeTimers().map((t) => ui.h('li', { text: `⏱ ends ${timeStr(t.end)}` })), ...rem.map((r) => ui.h('li', { text: `${timeStr(r.at)} · ${r.text}` })));
  if (!ui.$('#reminders').children.length) ui.$('#reminders').append(ui.h('li', { class: 'dim', text: 'No reminders' }));
  const keyed = arms().filter((a) => !a.keyless);
  ui.chip('chip-ai', keyed.length ? `${keyed.length} key${keyed.length > 1 ? 's' : ''}` : arms().length ? 'Free mode' : 'Cooling', keyed.length > 0);
  ui.chip('chip-bridge', companion.ok ? 'Desktop linked' : 'Web only', companion.ok);
  ui.chip('chip-cal', hasCalendar() ? 'Calendar' : 'No calendar', hasCalendar());
  ui.chip('chip-wake', voice.wakeOn ? '"Hey EV" on' : 'Wake off', voice.wakeOn);
  ui.$('#study-state').textContent = study.studyActive() ? 'Session running' : 'No session';
}
function activity() {
  document.body.classList.remove('idle');
  clearTimeout(idleTimer);
  idleTimer = setTimeout(() => { if (!voice.listening && !voice.speaking) document.body.classList.add('idle'); }, 25e3);
}
function applyPower(b) {
  if (b) ui.chip('chip-battery', `${Math.round(b.level * 100)}%${b.charging ? ' ⚡' : ''}`, b.level > 0.2);
}

// ---------- boot ----------
async function boot() {
  initPanels({ handle, refreshHud, onSettingsChange: () => { refreshHud(); applyPower(lastBattery); applyWake(); } });
  initPower();
  onPower((p) => ui.chip('chip-suit', { stealth: 'Stealth', classic: 'Classic', iron: 'Iron Spider' }[p.suit] || p.suit, p.suit !== 'iron'));
  initLens({ quiz: (t) => runAction({ type: 'quiz', topic: t }, ctx).then(respond), conceptNet: (t) => openConceptNet(t), read: (src) => openReader(src), userName: () => settings.get().name, setPendingQuestion: () => {} });
  await memory.init();
  memory.usage = await memory.get('usage', {});
  initVoice({
    onState: (st, mode) => {
      if (st === 'listening') ui.setState(mode === 'dictation' ? 'dictation' : 'listening');
      else if (st === 'speaking') ui.setState('speaking');
      else if (!voice.speaking) ui.setState('idle');
    },
    onInterim: (t) => { ui.setLive(t); if (t.split(' ').length === 2) warmUp(); },
    onFinal: (t) => handle(t, { fromVoice: true }),
    onNothing: () => { lastFromVoice = false; ui.setLive(''); ui.setState('idle'); },
    onWord: () => { hologramLevel(0.8); document.body.classList.remove('beat'); void document.body.offsetWidth; document.body.classList.add('beat'); },
    onSpeechDone: () => {
      ui.setState('idle');
      hologramLevel(0);
      if (settings.get().followUp && lastFromVoice && !voice.listening) { lastFromVoice = false; setTimeout(() => startListening('command'), 250); }
      activity();
    },
    onWake: () => refreshHud(),
    onWakeHeard: () => { activity(); ui.setState('listening'); ui.trace('WAKE', '"Hey EV"', true); },
    onDictation: (seg) => {
      dictBuffer += seg + ' ';
      if (/\b(?:stop|end) dictation\s*$/i.test(dictBuffer.trim())) { dictBuffer = dictBuffer.replace(/\b(?:stop|end) dictation\s*$/i, ''); stopListening(); }
      ui.setLive(dictBuffer);
    },
    onDictationEnd: async () => {
      const t = dictBuffer.trim();
      dictBuffer = '';
      ui.setLive('');
      if (t) respond(await runAction({ type: 'type', text: t }, ctx).catch((e) => ({ say: e.message })));
    },
    onError: (m) => ui.toast(m, 'warn'),
    // The companion already did a desktop command heard by the offline engine (and speaks the reply via "say").
    onCompanionDid: (d) => { activity(); ui.addUser(d.text); ui.setLive(''); ui.trace('DESKTOP', d.type || 'done', true); if (d.say) { ui.say(d.say, { meta: 'companion · offline voice' }); memory.addMessage('user', d.text); memory.addMessage('assistant', d.say); } },
    onWakeError: (m) => ui.trace('WAKE', m),
  });
  if (settings.get().hologram) initHologram(ui.$('#holo'));
  new MutationObserver(() => hologramActive(document.body.dataset.state !== 'idle')).observe(document.body, { attributes: true, attributeFilter: ['data-state'] });

  document.addEventListener('keydown', (e) => {
    if (e.code === 'Escape') { stopSpeaking(); stopListening(); currentCtrl?.abort(); ui.setState('idle'); return; }
    if (e.code !== settings.get().hotkey || e.repeat || e.metaKey || e.ctrlKey || e.altKey) return;
    const el = document.activeElement;
    if (el && (el.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(el.tagName)) && !(el.id === 'cmd' && !el.value)) return;
    e.preventDefault();
    listenToggle();
  });
  ui.$('#mic').addEventListener('click', listenToggle);
  ui.$('#cmdform').addEventListener('submit', (e) => { e.preventDefault(); const v = ui.$('#cmd').value; ui.$('#cmd').value = ''; handle(v); });
  ui.$('#deep').addEventListener('click', () => { const v = ui.$('#cmd').value.trim(); if (v) { ui.$('#cmd').value = ''; handle('think deeply about ' + v); } else ui.toast('Type a question first.'); });
  document.querySelectorAll('[data-say]').forEach((b) => b.addEventListener('click', () => handle(b.dataset.say)));
  const on = (id, fn) => ui.$(id)?.addEventListener('click', fn);
  on('#btn-lens', () => lensPicker());
  on('#btn-read', () => ctx.read('page'));
  on('#btn-quiz', () => handle('quiz me'));
  on('#btn-cnet', () => openConceptNet('arrays'));
  on('#btn-data', () => openDataLab());
  on('#btn-create', () => { const p = prompt('What should I create? Start with "video:" for an explainer.'); if (p) handle(/^video:/i.test(p) ? 'make a video about ' + p.slice(6) : 'create an image of ' + p); });
  on('#btn-study', () => handle(study.studyActive() ? 'stop study session' : 'start study session'));
  on('#btn-daily', () => handle('train me'));
  on('#btn-agents', () => { const t = prompt('What complex task should the agents work on?'); if (t) handle('use agents to ' + t); });
  on('#btn-studio', () => openStudio(''));
  on('#btn-memory', () => lazy('./screens/vault.js', 'openVault').then((f) => f()));
  on('#btn-radar', () => handle('mastery radar'));
  on('#btn-arena', () => handle('recall arena'));
  on('#btn-city', () => handle('web city'));
  on('#btn-power', () => handle('power console'));
  on('#btn-syllabus', () => handle('compile my syllabus'));
  on('#btn-calendar', openCalendarPanel);
  on('#btn-settings', openSettings);

  // Messages from the EV Chrome extension (global hotkeys, selection and page text from the tab you were on).
  window.addEventListener('message', (e) => {
    if (e.source !== window || e.data?.source !== 'ev-extension') return;
    const { type, payload } = e.data;
    if (payload) setExtensionPage(payload);
    if (type === 'listen') listenToggle();
    if (type === 'lens') (payload?.selection ? openLens({ kind: 'text', text: payload.selection, title: payload.title, url: payload.url }) : ctx.lens('selection'));
    if (type === 'read') ctx.read(payload?.selection ? 'selection' : 'page');
  });
  document.addEventListener('ev-say', (e) => respond({ say: e.detail }));
  document.addEventListener('ev-command', (e) => handle(e.detail));
  document.addEventListener('ev-nudge', (e) => { ui.toast(e.detail, 'alert'); speak(e.detail); });
  document.addEventListener('paste', (e) => {
    const el = document.activeElement;
    if (el && /^(INPUT|TEXTAREA)$/.test(el.tagName)) return;
    const f = [...(e.clipboardData?.files || [])].find((x) => x.type.startsWith('image/'));
    const txt = e.clipboardData?.getData('text/plain') || '';
    if (f) { e.preventDefault(); acquire('upload', { file: f }).then((it) => openLens(it)); }
    else if (txt.length > 60) { e.preventDefault(); if (/^[^\n]+,[^\n]+\n[^\n]+,/.test(txt)) openDataLab(txt); else openLens({ kind: 'text', text: txt, title: 'Pasted text' }); }
  });
  document.addEventListener('pointerdown', activity, { passive: true });
  window.addEventListener('focus', () => { if (!companion.ok) companion.check().then(refreshHud); });

  ui.setState('idle');
  refreshHud();
  activity();
  companion.check().then(() => { refreshHud(); connectCompanionEvents(); applyWake(); findLocal(true).then(refreshHud).catch(() => {}); });
  probeLocal().catch(() => {});
  battery((b) => { lastBattery = b; applyPower(b); applyWake(); refreshHud(); }).catch(() => {});
  applyPower(null);
  weather().then((w) => ui.$('#weather').replaceChildren(ui.h('b', { text: `${w.temp}°` }), ui.h('span', { text: ` ${w.text}` }), ui.h('small', { text: `${w.place} · ${w.today.min}–${w.today.max}° · rain ${w.today.rain}%` }))).catch(() => {});
  startScheduler({ onAlert: alert, onUpdate: refreshHud, onError: (e) => ui.toast('Calendar: ' + e.message, 'warn') });
  const tick = () => { refreshHud(); setTimeout(tick, 60e3 - (Date.now() % 60e3) + 50); };
  setTimeout(tick, 60e3 - (Date.now() % 60e3) + 50);
  (window.requestIdleCallback || setTimeout)(trainClassifier);
  if ('serviceWorker' in navigator && (location.protocol === 'https:' || location.hostname === '127.0.0.1' || location.hostname === 'localhost')) navigator.serviceWorker.register('/sw.js').catch(() => {});
  const qs = new URLSearchParams(location.search);
  if (qs.get('listen') === '1') setTimeout(listenToggle, 400);
  if (qs.get('do')) setTimeout(() => handle(qs.get('do')), 600);
  if (!memory.count) ui.say(`Good ${partOfDay()}! I'm E.V., your study partner. Say "Hey EV" or press \` and talk, in English or Tamil. Start with "train me", "analyse my screen" or "make a nn of arrays". I answer even without a key; a free Groq or Gemini key, or the offline EV Brain, makes me smarter.`);
}

boot().catch((e) => { console.error(e); ui.toast('Startup error: ' + e.message, 'warn'); });
