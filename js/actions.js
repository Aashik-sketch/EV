// Executes understood commands. Returns {say, card?, sources?} or null when the AI should answer instead.
import { companion, apiBase } from './companion.js';
import { memory } from './memory.js';
import { settings, saveKey } from './settings.js';
import { t as tr } from './core/lang.js';
import { SITES, APP_ALIASES, SEARCH_ENGINES, matchApp, toUrl } from './core/sites.js';
import { formatNumber } from './core/mathx.js';
import { weather, weatherSentence, startTimer, spokenDuration, timeStr, dateStr, partOfDay } from './tools.js';
import { eventsOn, nextEvent, hasCalendar } from './calendar.js';
import { h, linkCard, buttonCard } from './ui.js';

const WEB_FALLBACK = { spotify: 'https://open.spotify.com', 'google drive': 'https://drive.google.com', whatsapp: 'https://web.whatsapp.com', slack: 'https://app.slack.com', notion: 'https://www.notion.so', teams: 'https://teams.microsoft.com', 'microsoft teams': 'https://teams.microsoft.com', outlook: 'https://outlook.office.com', word: 'https://www.office.com', excel: 'https://www.office.com', discord: 'https://discord.com/app', telegram: 'https://web.telegram.org' };

function resolve(targetRaw) {
  let t = targetRaw.toLowerCase().trim().replace(/^(?:the|my|up)\s+/, '');
  const wantsSite = /\b(?:website|site|web|online|in (?:the )?browser)\b/.test(t);
  t = t.replace(/\s+(?:app|application|website|site|web|online|in (?:the )?browser)$/g, '').trim();
  const url = toUrl(t);
  if (url) return { kind: 'url', url, label: t };
  const alias = APP_ALIASES[t];
  if (companion.ok && !wantsSite) {
    // Try the Mac-style alias and the words as spoken: Windows names apps differently ("Word", "Sticky Notes", "Settings").
    const app = (alias && matchApp(alias, companion.apps, memory.usage || {})) || matchApp(t, companion.apps, memory.usage || {});
    if (app) return { kind: 'app', name: app, label: app };
  }
  if (SITES[t]) return { kind: 'url', url: SITES[t], label: t };
  if (WEB_FALLBACK[t] || (alias && WEB_FALLBACK[alias.toLowerCase()])) return { kind: 'url', url: WEB_FALLBACK[t] || WEB_FALLBACK[alias.toLowerCase()], label: t };
  return null;
}

export async function openUrl(url, label = '') {
  if (companion.ok) {
    await companion.call('open-url', { url });
    return { opened: true };
  }
  const w = window.open(url, '_blank');
  if (w) { w.opener = null; return { opened: true }; }
  return { opened: false, card: buttonCard(`Open ${label || new URL(url).hostname}`, () => window.open(url, '_blank', 'noopener'), 'Your browser blocked the automatic pop-up') };
}

// Opening: the companion matches what you said against every app on the laptop (Start menu, Store apps, desktop
// shortcuts, built-in tools) with fuzzy, alias-aware ranking, so "open spotfy" or "open word" work.
function suggestCard(names, verb) {
  return h('div', { class: 'row' }, names.map((n) => h('button', { class: 'chipbtn', text: `${verb} ${n}`, onclick: () => document.dispatchEvent(new CustomEvent('ev-command', { detail: `${verb.toLowerCase()} ${n}` })) })));
}
async function openOne(p) {
  if (companion.ok && !toUrl(p)) {
    try {
      const r = await companion.call('open-app', { spoken: p });
      if (r.app) memory.bumpUsage(r.app);
      return { label: r.app || p };
    } catch (e) {
      if (e.status !== 404) throw e;
      const web = resolve(p);
      if (web?.kind === 'url') { const o = await openUrl(web.url, web.label); return { label: web.label, card: o.card }; }
      return { missing: p, suggestions: e.suggestions || [] };
    }
  }
  const r = resolve(p);
  if (!r) return { missing: p, suggestions: [] };
  if (r.kind === 'app') { await companion.call('open-app', { name: r.name }); memory.bumpUsage(r.name); return { label: r.name }; }
  const o = await openUrl(r.url, r.label);
  return { label: r.label, card: o.card };
}
async function open(target) {
  const parts = target.split(/\s*(?:,|\band\b|&)\s*/).filter(Boolean);
  const list = parts.length > 1 ? parts : [target];
  const done = [], cards = [], missed = [];
  for (const p of list) {
    const r = await openOne(p);
    if (r.missing) missed.push(r); else { done.push(r.label); if (r.card) cards.push(r.card); }
  }
  if (!done.length && list.length === 1 && !companion.ok && !missed[0].suggestions.length) return null; // let the AI or search handle it
  const sug = missed.flatMap((m) => m.suggestions).slice(0, 3);
  const miss = missed.length ? ` I couldn't find ${missed.map((m) => m.missing).join(' or ')} on this laptop${sug.length ? `. Did you mean ${sug.join(' or ')}?` : '.'}` : '';
  const say = (done.length ? (cards.length ? `Here is ${done.join(' and ')}. Tap to open it.` : `Opening ${done.join(' and ')}.`) : '') + miss;
  return { say: say.trim() || `I couldn't find ${target}.`, card: cards[0] || (sug.length ? suggestCard(sug, 'Open') : null), confirm: !done.length && sug.length ? () => openOne(sug[0]).then((r) => ({ say: `Opening ${r.label}.` })) : undefined };
}

// Closing: polite close of every window first (apps can ask to save), then a check. "Force close X" ends the process.
async function close(target, force = false) {
  if (!companion.ok) return { say: 'Closing apps needs the EV companion on this laptop. On Windows, double-click EV-setup.cmd once, then EV.cmd; it starts the companion and opens me.' };
  const t = target.replace(/^(?:the|my)\s+/, '').replace(/\s+(?:app|application|window)$/, '');
  if (/^(?:all|everything|all apps)$/.test(t)) return { say: 'I will not quit every app at once. Name the one you want closed.' };
  const run = async () => {
    try {
      const r = await companion.call('quit-app', { spoken: t, force });
      if (r.inTray) return { say: `${r.app} closed its window but is still running in the background. Say "force close ${r.app}" to end it.` };
      if (r.stillRunning) return { say: `${r.app} is still open; it may be asking you to save. Say "force close ${r.app}" to end it.` };
      return { say: `${r.app} ${r.forced ? 'ended' : 'closed'}.` };
    } catch (e) {
      if (e.status !== 404) return { say: e.message };
      const sug = e.suggestions || [];
      return { say: `${target} doesn't seem to be open.${sug.length ? ` Open now: ${sug.join(', ')}.` : ''}`, card: sug.length ? suggestCard(sug, 'Close') : null };
    }
  };
  if (/^(?:google )?chrome$|^(?:microsoft )?edge$/.test(t) && /Chrome|Edg\//.test(navigator.userAgent)) return { say: 'Closing the browser closes me too, unless I am installed as an app. Say yes to confirm.', confirm: run };
  return run();
}

async function typeText(text) {
  if (companion.ok) {
    // Ask the optional extension to switch back to the tab you were in, so the text lands there.
    window.postMessage({ source: 'ev-page', type: 'restore-focus' }, location.origin);
    await new Promise((r) => setTimeout(r, 300));
    const r = await companion.call('type', { text, useRemembered: true });
    return { say: r.app ? `Typed into ${r.app}.` : 'Typed.' };
  }
  await navigator.clipboard.writeText(text).catch(() => {});
  return { say: 'Copied to your clipboard. Press Command V where you want it.' };
}

async function play(query, on) {
  const where = on || 'youtube';
  if (where.startsWith('spotify')) {
    if (companion.ok) { await companion.call('open-url', { url: 'spotify:search:' + encodeURIComponent(query) }); return { say: `Searching Spotify for ${query}.` }; }
    const o = await openUrl(SEARCH_ENGINES.spotify + encodeURIComponent(query), 'Spotify');
    return { say: `Searching Spotify for ${query}.`, card: o.card };
  }
  try {
    const j = await fetch(`${apiBase()}/api/research?source=youtube&q=${encodeURIComponent(query)}`, { signal: AbortSignal.timeout(5000) }).then((r) => r.json());
    const v = j.results?.[0];
    if (v) { const o = await openUrl(v.url, v.title); return { say: `Playing ${v.title}.`, card: o.card || linkCard([v]) }; }
  } catch { /* fall back to the results page */ }
  const o = await openUrl(SEARCH_ENGINES.youtube + encodeURIComponent(query), 'YouTube');
  return { say: `Here are YouTube results for ${query}.`, card: o.card };
}

function agendaText(list, day) {
  if (!list.length) return `Nothing on your calendar ${day}.`;
  const items = list.slice(0, 5).map((e) => (e.allDay ? `${e.title} all day` : `${e.title} at ${timeStr(e.start)}`));
  return `You have ${list.length} event${list.length > 1 ? 's' : ''} ${day}: ${items.join(', ')}.`;
}
function agendaCard(list) {
  return h('div', { class: 'agenda' }, list.slice(0, 8).map((e) => h('div', { class: 'ev' },
    h('b', { text: e.allDay ? 'All day' : timeStr(e.start) }), h('span', { text: e.title }), e.location ? h('small', { text: e.location }) : null)));
}

export async function runAction(it, ctx) {
  const s = settings.get();
  const name = s.name ? `, ${s.name}` : '';
  switch (it.type) {
    case 'greet': return { say: `Good ${partOfDay()}${name}. What do you need?` };
    case 'thanks': return { say: 'Anytime.' };
    case 'help': return { say: 'Say "Hey EV" or press the backquote key. I can open and close apps, settings and websites, type into any app, analyse what you highlight or screenshot next to Google, papers, YouTube, books and professors, read pages aloud, quiz you with clues, connect two concepts, build concept networks, find anomalies in data, make images and explainer videos, track your study sessions, and remind you 10 minutes before events. English or Tamil.' };
    case 'settings': {
      if (!companion.ok) return { say: 'Opening system settings needs the EV companion. Run npm start.' };
      const r = await companion.call('open-settings', { pane: it.pane });
      return { say: `Opening ${r.pane === 'System Settings' ? 'System Settings' : it.pane + ' settings'}.` };
    }
    case 'system': {
      if (!companion.ok) return { say: 'That needs the EV companion running on your laptop.' };
      const go = async () => { await companion.call('system', { cmd: it.cmd, value: it.value }); return { say: { dark: it.value === false ? 'Light mode on.' : 'Dark mode on.', wifi: `Wi-Fi ${it.value ? 'on' : 'off'}.`, lock: 'Locking the screen.', sleep: 'Going to sleep. See you soon.' }[it.cmd] }; };
      if (it.cmd === 'sleep' || (it.cmd === 'wifi' && !it.value)) return { say: it.cmd === 'sleep' ? 'Put the laptop to sleep? Say yes to confirm.' : 'Turning Wi-Fi off will cut my internet. Say yes to confirm.', confirm: go };
      return go();
    }
    case 'battery': {
      if (companion.ok) { const b = await companion.call('battery'); if (b.level != null) return { say: `Battery at ${b.level}%, ${b.state}${b.remaining && !/no estimate/.test(b.remaining) ? ', ' + b.remaining : ''}.` }; }
      const b = await navigator.getBattery?.();
      return { say: b ? `Battery at ${Math.round(b.level * 100)}%${b.charging ? ', charging' : ''}.` : "I can't read the battery here." };
    }
    case 'savekey': {
      const r = saveKey(it.key, it.hint);
      ctx.refreshHud();
      return r ? { say: `Saved. You now have ${r.count} ${r.provider} key${r.count > 1 ? 's' : ''}; I'll rotate between them and switch providers if one is slow or out of quota.` } : { say: "I couldn't tell which provider that key belongs to. Say, for example: save mistral key, then the key." };
    }
    case 'lang': settings.setPath('lang', it.lang); settings.setPath('speechLang', it.lang === 'ta' ? 'ta-IN' : 'en-IN'); return { say: tr(it.lang === 'ta' ? 'langTa' : 'langEn', it.lang) };
    case 'wake': settings.setPath('wake', it.on ? 'on' : 'off'); ctx.applyWake(); return { say: it.on ? 'Listening for "Hey EV". The microphone stays on in standby; say "stop wake word" to turn it off.' : 'Wake word off. Press the backquote key to talk.' };
    case 'evsettings': ctx.openSettings(); return { say: '', silent: true };
    case 'lens': ctx.lens(it.source, it.prompt); return { say: '', silent: true };
    case 'read': ctx.read(it.what); return { say: '', silent: true };
    case 'quiz': return { say: await ctx.tutor.startQuiz(it.topic) };
    case 'hint': return { say: ctx.tutor.hint() };
    case 'connect': return { say: await ctx.tutor.connect(it.a, it.b) };
    case 'cnet': return { say: await ctx.conceptNet(it.topic) };
    case 'datalab': ctx.dataLab(); return { say: 'Paste your data and I will look for anything unusual.' };
    case 'image': return ctx.create.createImage(it.prompt);
    case 'video': return { say: await ctx.create.createVideo(it.topic) };
    case 'study': {
      if (it.cmd === 'start') return { say: ctx.study.startStudy(it.topic) };
      if (it.cmd === 'stop') return ctx.study.stopStudy();
      const r = await ctx.study.report();
      return { say: r.say, card: r.tips?.length ? h('ul', { class: 'facts' }, r.tips.map((x) => h('li', { text: x }))) : null };
    }
    case 'daily': return { say: await ctx.tutor.daily() };
    case 'agents': ctx.agents(it.task); return { say: '', silent: true };
    case 'claude': ctx.claude(it.prompt, it.withScreen); return { say: '', silent: true };
    case 'open': return open(it.target);
    case 'close': return close(it.target, !!it.force);
    case 'type': return typeText(it.text);
    case 'dictate': ctx.startDictation(); return { say: '', silent: true };
    case 'search': {
      const url = (SEARCH_ENGINES[it.engine] || SEARCH_ENGINES.google) + encodeURIComponent(it.query);
      const o = await openUrl(url, it.engine);
      return { say: `Searching ${it.engine} for ${it.query}.`, card: o.card };
    }
    case 'play': return play(it.query, it.on);
    case 'media': {
      if (!companion.ok) return { say: 'Media control needs the companion. Start it with npm start.' };
      const r = await companion.call('media', { cmd: it.cmd });
      return { say: { pause: 'Paused.', play: 'Playing.', next: 'Next track.', previous: 'Previous track.' }[it.cmd] + (r.app && r.app !== 'Spotify' ? ` (${r.app})` : '') };
    }
    case 'volume': {
      if (!companion.ok) return { say: 'Volume control needs the companion. Start it with npm start.' };
      const r = await companion.call('volume', it);
      return { say: it.mute === true ? 'Muted.' : it.mute === false ? 'Sound on.' : `Volume ${r.level}.` };
    }
    case 'remind': {
      if (!it.text) return { say: 'What should I remind you about, and when?' };
      if (!it.at) { ctx.pending = { slot: 'when', text: it.text }; return { say: `When should I remind you to ${it.text}?` }; }
      await memory.addReminder({ text: it.text, at: it.at });
      ctx.refreshHud();
      const day = new Date(it.at).toDateString() === new Date().toDateString() ? '' : ' tomorrow';
      return { say: `Reminder set for ${timeStr(it.at)}${day}: ${it.text}.` };
    }
    case 'timer': {
      const t = startTimer(it.ms, () => ctx.alert({ kind: 'timer', title: `Your ${spokenDuration(it.ms)} timer is done.` }));
      ctx.refreshHud();
      return { say: `Timer set for ${spokenDuration(it.ms)}, ending at ${timeStr(t.end)}.` };
    }
    case 'agenda': {
      if (!hasCalendar()) return { say: 'Your calendar is not connected yet. Add your Google Calendar secret iCal address in settings.', card: buttonCard('Open settings', ctx.openSettings) };
      if (it.day === 'next') { const e = nextEvent(); return { say: e ? `Next up: ${e.title} at ${timeStr(e.start)}${e.location ? ', ' + e.location : ''}.` : 'Nothing else scheduled in the next week.' }; }
      const list = eventsOn(it.day);
      return { say: agendaText(list, it.day), card: list.length ? agendaCard(list) : null };
    }
    case 'briefing': {
      const bits = [`Good ${partOfDay()}${name}. It's ${timeStr()} on ${dateStr()}.`];
      try { bits.push(weatherSentence(await weather())); } catch { /* offline */ }
      if (hasCalendar()) bits.push(agendaText(eventsOn('today'), 'today'));
      const rem = (await memory.reminders()).filter((r) => !r.done && r.at - Date.now() < 864e5);
      if (rem.length) bits.push(`${rem.length} reminder${rem.length > 1 ? 's' : ''} pending: ${rem.slice(0, 3).map((r) => r.text).join(', ')}.`);
      return { say: bits.join(' ') };
    }
    case 'weather': return { say: weatherSentence(await weather(it.place), it.day) };
    case 'time': return { say: `It's ${timeStr()}.` };
    case 'date': return { say: `Today is ${dateStr()}.` };
    case 'math': return { say: `${formatNumber(it.value)}.`, meta: it.expr };
    case 'research': ctx.research(it.query, it.focus); return { say: '', silent: true };
    case 'vision': ctx.vision(it.prompt); return { say: '', silent: true };
    case 'nn': ctx.neural(it.concept); return { say: `Building a neural network for ${it.concept}.` };
    case 'remember': await memory.addFact(it.fact, 'user'); return { say: 'Noted. I will remember that.' };
    case 'forget': { const n = await memory.forget(it.query); return { say: n ? `Forgotten ${n} thing${n > 1 ? 's' : ''}.` : "I didn't have anything stored about that." }; }
    case 'recall': {
      const f = memory.facts.slice(-12).map((x) => x.text);
      return { say: f.length ? `Here is what I know: ${f.slice(-5).join(' ')}` : "I haven't learned anything about you yet. Tell me with 'remember that…'.", card: f.length ? h('ul', { class: 'facts' }, f.map((x) => h('li', { text: x }))) : null };
    }
    case 'alias': await memory.setAlias(it.phrase, it.command); return { say: `Understood. When you say "${it.phrase}", I'll ${it.command}.` };
    case 'note': await memory.addNote(it.text); return { say: 'Note saved.' };
    case 'notes': {
      const n = (await memory.notes()).slice(-8);
      return { say: n.length ? `You have ${n.length} recent notes. Latest: ${n[n.length - 1].text}` : 'You have no notes yet.', card: n.length ? h('ul', { class: 'facts' }, n.map((x) => h('li', { text: x.text }))) : null };
    }
    default: return null;
  }
}

// Actions proposed by the AI (from its ACTION line). Only a safe subset is allowed.
export async function runAiAction(a, ctx) {
  switch (a.type) {
    case 'open': return open(a.target);
    case 'search': return runAction({ type: 'search', query: a.query, engine: SEARCH_ENGINES[a.engine] ? a.engine : 'google' }, ctx);
    case 'play': return play(a.query, a.on);
    case 'remind': return runAction({ type: 'remind', text: a.text, at: Date.now() + Math.max(1, Math.min(10080, +a.minutes || 10)) * 60e3 }, ctx);
    case 'research': ctx.research(a.query, 'all'); return null;
    case 'quiz': return { say: await ctx.tutor.startQuiz(a.topic) };
    case 'image': return ctx.create.createImage(String(a.prompt));
    case 'nn': ctx.neural(a.concept); return null;
    default: return null;
  }
}
