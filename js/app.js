// J.A.R.V.I.S. main pipeline: hear -> understand locally -> act instantly, or race the AI with an instant-answer fallback.
import { settings } from './settings.js';
import { memory } from './memory.js';
import { parseIntent, parseWhen, cleanCommand, isFactual } from './core/intents.js';
import { providers, hasKeyed, stream, deepThink, instantAnswer, systemPrompt, splitAction, warmUp } from './brain.js';
import { initVoice, voice, startListening, stopListening, speak, stopSpeaking, SpeechStream } from './voice.js';
import { companion } from './companion.js';
import { runAction, runAiAction } from './actions.js';
import { startScheduler, nextEvent, hasCalendar } from './calendar.js';
import { weather, battery, activeTimers, timeStr, dateStr } from './tools.js';
import * as ui from './ui.js';
import { initPanels, openSettings, openMemory, runResearch, runVision, openCalendarPanel } from './panels.js';
import { openStudio } from './nn/studio.js';

let lastFromVoice = false, currentCtrl = null, dictBuffer = '', idleTimer = null;

const ctx = {
  pending: null,
  confirm: null,
  startDictation,
  research: (q, f) => runResearch(q, f, respond),
  vision: (p) => runVision(p, respond),
  neural: (c) => openStudio(c),
  alert,
  refreshHud,
  openSettings,
};

// ---------- responding ----------
function respond(r) {
  if (!r || r.silent) { if (!voice.speaking && !voice.listening) ui.setState('idle'); return; }
  ui.say(r.say || '', { meta: r.meta, card: r.card, sources: r.sources });
  if (r.say) { memory.addMessage('assistant', r.say); speak(r.say); }
  if (!r.say || !settings.get().speak) ui.setState('idle');
}

function errorText(errs) {
  const list = Array.isArray(errs) ? errs : [errs];
  const e = list.find((x) => x && x.status === 402 || x?.status === 429) || list[0];
  if (e?.status === 402 || e?.status === 429) {
    return /Pollinations/.test(e.message)
      ? 'The free keyless AI allows one question every 45 seconds. Add a free Groq or Gemini key in settings for instant answers.'
      : 'That AI provider is rate-limited right now.';
  }
  return (e && e.message) || 'I could not reach an AI provider.';
}

function showInstant(inst, note = 'instant') {
  ui.say(inst.text, { meta: `${inst.source} · ${note}`, card: inst.url ? ui.linkCard([{ title: inst.title || inst.source, url: inst.url, meta: inst.source }]) : null });
  memory.addMessage('assistant', inst.text, { provider: inst.source });
  speak(inst.text);
}

async function askAI(q, { deep = false, factual = false } = {}) {
  ui.setState('thinking');
  // Deep think makes three calls; the keyless provider allows one per 45 s, so use a single careful answer instead.
  const deepWanted = deep;
  if (deep && !hasKeyed()) deep = false;
  if (factual && !deep) {
    const c = await memory.cacheGet(q);
    if (c) { ui.trace('CACHE', 'hit'); respond({ say: c.answer, meta: `memory cache · ${c.provider}` }); return; }
  }
  const instantP = factual ? instantAnswer(q).catch(() => null) : null;
  if (!providers().length) {
    const inst = await (instantP || instantAnswer(q).catch(() => null));
    if (inst) return showInstant(inst);
    const cooling = settings.get().usePollinations;
    return respond({
      say: cooling ? 'The free keyless AI allows one question every 45 seconds, so it is cooling down. Add a free Groq key in settings for instant answers every time.' : 'No AI provider is enabled. Turn on the free provider or add a key in settings.',
      card: ui.buttonCard('Open settings', openSettings),
    });
  }
  const t0 = performance.now();
  const a = ui.addAssistant(deep ? 'deep think' : 'thinking…');
  const speech = new SpeechStream();
  const ctrl = new AbortController();
  currentCtrl = ctrl;
  let first = false, usedInstant = false;
  const fallback = instantP && setTimeout(async () => {
    if (first) return;
    const inst = await instantP;
    if (!first && inst) { usedInstant = true; ui.trace('FALLBACK', 'instant answer'); showInstant(inst, 'instant · AI was slow'); }
  }, settings.get().fastBudgetMs);
  const style = await memory.get('style');
  const messages = [
    { role: 'system', content: systemPrompt({ facts: memory.facts.slice(-25).map((f) => f.text), memories: memory.relevant(q), style }) },
    ...memory.history(8),
    { role: 'user', content: deepWanted && !deep ? q + '\n\nThink it through step by step, then give a clear answer in under 150 words.' : q },
  ];
  const onToken = (t) => { first = true; a.append(t); if (!usedInstant) speech.push(t); };
  try {
    const result = deep
      ? await deepThink({ q, baseMessages: messages, signal: ctrl.signal, onToken, onStage: (st) => { ui.trace('DEEP', st); a.meta('deep think · ' + st); } })
      : await stream({ messages, maxTokens: 420, signal: ctrl.signal, onToken, onFirst: (p, ms) => ui.trace('FIRST TOKEN', `${p.name} ${ms}`) });
    clearTimeout(fallback);
    const { text, action } = splitAction(result.text);
    a.set(text || '…');
    a.meta(`${result.provider.name} · ${Math.round(performance.now() - t0)} ms${deep ? ' · planned, solved, verified' : ''}${deepWanted && !deep ? ' · add a free key for full deep think' : ''}${usedInstant ? ' · after instant answer' : ''}`);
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
    const inst = await (instantP || instantAnswer(q).catch(() => null));
    if (inst) return showInstant(inst, 'instant');
    respond({ say: errorText(errs) + ' Shall I search Google instead?' });
    ctx.confirm = () => runAction({ type: 'search', query: q, engine: 'google' }, ctx);
  }
}

// Every few turns, ask the AI (cheaply) to extract lasting facts about the user. Skipped without a key.
let sinceLearn = 0;
function learnInBackground() {
  if (!settings.get().autoLearn || !providers().some((p) => !p.keyless) || ++sinceLearn < 4) return;
  sinceLearn = 0;
  const recent = memory.history(12).filter((m) => m.role === 'user').map((m) => '- ' + m.content).join('\n');
  setTimeout(async () => {
    try {
      const { complete } = await import('./brain.js');
      const r = await complete({ user: `From these messages by the user, extract durable facts about them (name, studies, goals, preferences, routines). Reply with a JSON array of short third-person sentences, or [] if none.\n${recent}`, maxTokens: 200, temperature: 0 });
      const arr = JSON.parse(r.text.slice(r.text.indexOf('['), r.text.lastIndexOf(']') + 1));
      for (const f of arr.slice(0, 5)) if (typeof f === 'string') await memory.addFact(f, 'ai');
    } catch { /* learning is best effort */ }
  }, 1500);
}

// ---------- the pipeline ----------
async function handle(raw, { fromVoice = false } = {}) {
  const text = String(raw).trim();
  if (!text) return;
  lastFromVoice = fromVoice;
  activity();
  ui.trace('HEARD', `"${text.slice(0, 32)}${text.length > 32 ? '…' : ''}"`, true);
  ui.addUser(text);
  ui.setLive('');
  memory.addMessage('user', text);
  if (settings.get().autoLearn) memory.learnFrom(text);

  let cmd = text;
  const alias = await memory.alias(cleanCommand(text));
  if (alias) { cmd = alias; ui.trace('ALIAS', alias); }

  if (ctx.pending?.slot === 'when') {
    const p = ctx.pending;
    ctx.pending = null;
    const at = parseWhen(cleanCommand(cmd));
    if (at) return respond(await runAction({ type: 'remind', text: p.text, at }, ctx));
  }
  const intent = parseIntent(cmd);
  ui.trace('INTENT', intent.type);
  if (ctx.confirm) {
    const c = ctx.confirm;
    ctx.confirm = null;
    if (intent.type === 'yes') return respond(await c().catch((e) => ({ say: e.message })));
    if (intent.type === 'no') return respond({ say: 'Cancelled.' });
  }
  if (intent.type === 'stop') { stopSpeaking(); currentCtrl?.abort(); ui.setState('idle'); return; }
  if (intent.type === 'yes' || intent.type === 'no') return respond({ say: intent.type === 'yes' ? 'There is nothing waiting for confirmation.' : 'Okay.' });
  if (intent.type !== 'ask') {
    try {
      const r = await runAction(intent, ctx);
      if (r) { if (r.confirm) ctx.confirm = r.confirm; ui.trace('DONE'); return respond(r); }
    } catch (e) {
      return respond({ say: e.message || String(e) });
    }
  }
  return askAI(intent.type === 'ask' ? intent.q : cmd, { deep: !!intent.deep, factual: intent.factual ?? isFactual(cmd) });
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
  ui.toast('Dictating. Say "stop dictation" or press the key again to type it.');
}

async function alert(a) {
  const name = settings.get().name;
  const msg = a.kind === 'event'
    ? `${name ? name + ', ' : ''}${a.title} starts ${a.minutes ? `in ${a.minutes} minute${a.minutes > 1 ? 's' : ''}` : 'now'}${a.location ? `, at ${a.location}` : ''}.`
    : a.kind === 'reminder' ? `Reminder: ${a.title}.` : a.title;
  ui.toast(msg, 'alert');
  ui.say(msg, { meta: a.kind });
  speak(msg);
  if ('Notification' in window && Notification.permission === 'granted') new Notification('J.A.R.V.I.S.', { body: msg, tag: a.kind + a.start });
  if (companion.ok) companion.call('notify', { title: 'J.A.R.V.I.S.', body: msg }).catch(() => {});
  refreshHud();
}

// ---------- HUD ----------
async function refreshHud() {
  ui.$('#clock').textContent = timeStr();
  ui.$('#date').textContent = dateStr();
  const ne = nextEvent();
  ui.$('#next-event').replaceChildren(ne ? ui.h('div', {}, ui.h('b', { text: ne.title }), ui.h('small', { text: `${timeStr(ne.start)} · ${new Date(ne.start).toLocaleDateString([], { weekday: 'short' })}` })) : ui.h('small', { text: hasCalendar() ? 'Nothing in the next 7 days' : 'Calendar not connected' }));
  const rem = (await memory.reminders()).filter((r) => !r.done).sort((x, y) => x.at - y.at).slice(0, 4);
  const tim = activeTimers();
  ui.$('#reminders').replaceChildren(...tim.map((t) => ui.h('li', { text: `⏱ ends ${timeStr(t.end)}` })), ...rem.map((r) => ui.h('li', { text: `${timeStr(r.at)} · ${r.text}` })));
  if (!rem.length && !tim.length) ui.$('#reminders').append(ui.h('li', { class: 'dim', text: 'No reminders' }));
  const p = providers();
  ui.chip('chip-ai', p.length ? p.filter((x) => !x.keyless || p.every((y) => y.keyless)).map((x) => x.name.split(' ')[0]).slice(0, 2).join(' + ') : 'AI off', p.length > 0);
  ui.chip('chip-bridge', companion.ok ? 'Desktop linked' : 'Web only', companion.ok);
  ui.chip('chip-cal', hasCalendar() ? 'Calendar' : 'No calendar', hasCalendar());
}

function activity() {
  document.body.classList.remove('idle');
  clearTimeout(idleTimer);
  idleTimer = setTimeout(() => { if (!voice.listening && !voice.speaking) document.body.classList.add('idle'); }, 25e3);
}

function applyPower(b) {
  const mode = settings.get().lowPower;
  const low = mode === 'on' || (mode === 'auto' && b && !b.charging && b.level < 0.3) || matchMedia('(prefers-reduced-motion: reduce)').matches;
  document.body.classList.toggle('lowpower', !!low);
  if (b) ui.chip('chip-battery', `${Math.round(b.level * 100)}%${b.charging ? ' ⚡' : ''}`, b.level > 0.2);
}

// ---------- boot ----------
async function boot() {
  initPanels({ handle, refreshHud, onSettingsChange: () => { refreshHud(); applyPower(lastBattery); } });
  await memory.init();
  memory.usage = await memory.get('usage', {});
  initVoice({
    onState: (st, mode) => {
      if (st === 'listening') ui.setState(mode === 'dictation' ? 'dictation' : 'listening');
      else if (st === 'speaking') ui.setState('speaking');
      else if (!voice.speaking) ui.setState('idle');
    },
    onInterim: (t) => ui.setLive(t),
    onFinal: (t) => handle(t, { fromVoice: true }),
    onNothing: () => { lastFromVoice = false; ui.setLive(''); ui.setState('idle'); },
    onLevel: (l) => document.body.style.setProperty('--lvl', l.toFixed(3)),
    onWord: () => { document.body.classList.remove('beat'); void document.body.offsetWidth; document.body.classList.add('beat'); },
    onSpeechDone: () => {
      ui.setState('idle');
      if (settings.get().followUp && lastFromVoice && !voice.listening) { lastFromVoice = false; setTimeout(() => startListening('command'), 250); }
      activity();
    },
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
  });

  document.addEventListener('keydown', (e) => {
    if (e.code === 'Escape') { stopSpeaking(); stopListening(); currentCtrl?.abort(); ui.setState('idle'); return; }
    if (e.code !== settings.get().hotkey || e.repeat || e.metaKey || e.ctrlKey || e.altKey) return;
    const el = document.activeElement;
    const typing = el && (el.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(el.tagName));
    if (typing && !(el.id === 'cmd' && !el.value)) return;
    e.preventDefault();
    listenToggle();
  });
  ui.$('#mic').addEventListener('click', listenToggle);
  ui.$('#cmdform').addEventListener('submit', (e) => {
    e.preventDefault();
    const v = ui.$('#cmd').value;
    ui.$('#cmd').value = '';
    handle(v);
  });
  ui.$('#deep').addEventListener('click', () => { const v = ui.$('#cmd').value.trim(); if (v) { ui.$('#cmd').value = ''; handle('think deeply about ' + v); } else ui.toast('Type a question first, or say "think deeply about…".'); });
  document.querySelectorAll('[data-say]').forEach((b) => b.addEventListener('click', () => handle(b.dataset.say)));
  ui.$('#btn-research').addEventListener('click', () => { const q = prompt('Research what?'); if (q) runResearch(q, 'all', respond); });
  ui.$('#btn-vision').addEventListener('click', () => runVision('', respond, true));
  ui.$('#btn-neural').addEventListener('click', () => openStudio(''));
  ui.$('#btn-memory').addEventListener('click', openMemory);
  ui.$('#btn-calendar').addEventListener('click', openCalendarPanel);
  ui.$('#btn-settings').addEventListener('click', openSettings);

  // Global hotkey from the optional Chrome extension.
  window.addEventListener('message', (e) => {
    if (e.source !== window || e.data?.source !== 'jarvis-extension') return;
    if (e.data.type === 'listen') listenToggle();
  });
  document.addEventListener('pointerdown', activity, { passive: true });
  window.addEventListener('focus', () => { if (!companion.ok) companion.check().then(refreshHud); });

  ui.setState('idle');
  refreshHud();
  activity();
  companion.check().then(refreshHud);
  battery((b) => { lastBattery = b; applyPower(b); }).catch(() => {});
  applyPower(null);
  weather().then((w) => { ui.$('#weather').replaceChildren(ui.h('b', { text: `${w.temp}°` }), ui.h('span', { text: ` ${w.text}` }), ui.h('small', { text: `${w.place} · ${w.today.min}–${w.today.max}° · rain ${w.today.rain}%` })); }).catch(() => {});
  startScheduler({ onAlert: alert, onUpdate: refreshHud, onError: (e) => ui.toast('Calendar: ' + e.message, 'warn') });
  const tick = () => { refreshHud(); setTimeout(tick, 60e3 - (Date.now() % 60e3) + 50); };
  setTimeout(tick, 60e3 - (Date.now() % 60e3) + 50);
  if ('serviceWorker' in navigator && location.protocol === 'https:') navigator.serviceWorker.register('/sw.js').catch(() => {});
  if (new URLSearchParams(location.search).get('listen') === '1') setTimeout(listenToggle, 400);
  if (!memory.count) ui.say(`Good ${new Date().getHours() < 12 ? 'morning' : new Date().getHours() < 17 ? 'afternoon' : 'evening'}. I'm JARVIS. Press the backquote key (\`) and speak, or type below. Open settings to add your name, a free AI key and your calendar.`);
}
let lastBattery = null;

boot().catch((e) => { console.error(e); ui.toast('Startup error: ' + e.message, 'warn'); });
