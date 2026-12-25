// Executes understood commands. Returns {say, card?, sources?} or null when the AI should answer instead.
import { companion, apiBase } from './companion.js';
import { memory } from './memory.js';
import { settings } from './settings.js';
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
    const app = matchApp(alias || t, companion.apps, memory.usage || {}) || (alias ? null : null);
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

async function open(target) {
  const parts = target.split(/\s*(?:,|\band\b|&)\s*/).filter(Boolean);
  const list = parts.length > 1 && parts.every((p) => resolve(p)) ? parts : [target];
  const done = [], cards = [];
  for (const p of list) {
    const r = resolve(p);
    if (!r) return list.length === 1 ? null : { say: `I opened ${done.join(' and ')}, but I couldn't find ${p}.` };
    if (r.kind === 'app') {
      await companion.call('open-app', { name: r.name });
      memory.bumpUsage(r.name);
      done.push(r.name);
    } else {
      const o = await openUrl(r.url, r.label);
      if (o.card) cards.push(o.card);
      done.push(r.label);
    }
  }
  return { say: cards.length ? `Here is ${done.join(' and ')}. Tap to open it.` : `Opening ${done.join(' and ')}.`, card: cards[0] };
}

async function close(target) {
  if (!companion.ok) return { say: 'Closing apps needs the JARVIS companion running on this laptop. Start it with npm start.' };
  const st = await companion.call('running');
  const t = target.replace(/^(?:the|my)\s+/, '').replace(/\s+(?:app|application)$/, '');
  if (/^(?:all|everything|all apps)$/.test(t)) return { say: 'I will not quit every app at once. Name the one you want closed.' };
  const app = matchApp(APP_ALIASES[t] || t, st.running || []);
  if (!app) return { say: `${target} doesn't seem to be running.` };
  const run = async () => { await companion.call('quit-app', { name: app }); return { say: `${app} closed.` }; };
  if (app === 'Google Chrome' && /Chrome/.test(navigator.userAgent)) return { say: 'Quitting Chrome will close me too. Say yes to confirm.', confirm: run };
  return run();
}

async function typeText(text) {
  if (companion.ok) {
    // Ask the optional extension to switch back to the tab you were in, so the text lands there.
    window.postMessage({ source: 'jarvis-page', type: 'restore-focus' }, location.origin);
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
    case 'help': return { say: 'I can open and close apps, type what you say, play music, set reminders, read your calendar, search the web, research papers, books and videos, analyse your screen, build neural networks, and answer questions. Press the backquote key and talk.' };
    case 'open': return open(it.target);
    case 'close': return close(it.target);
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
    case 'nn': ctx.neural(a.concept); return null;
    default: return null;
  }
}
