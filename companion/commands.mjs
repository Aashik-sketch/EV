// Desktop commands handled by the companion itself: they work by voice even when the EV window is closed,
// with no AI and no internet. Uses the same command parser and app matcher as the EV app.
import { parseIntent, cleanCommand } from '../js/core/intents.js';
import { normalizeCommand } from '../js/core/lang.js';
import { rankApps, SITES, SEARCH_ENGINES, toUrl } from '../js/core/sites.js';

const DESKTOP = new Set(['open', 'close', 'settings', 'system', 'media', 'volume', 'battery', 'time', 'date', 'type', 'search', 'play']);

export function desktopIntent(text) {
  const cmd = normalizeCommand(cleanCommand(text));
  let it = parseIntent(cmd);
  const force = cmd.match(/^(?:force\s+(?:close|quit|stop)|kill|end task(?: for)?|terminate)\s+(.+)$/i);
  if (force) it = { type: 'close', target: force[1], force: true };
  return DESKTOP.has(it.type) ? it : null;
}

// Resolution shared by the bridge (EV window) and voice: picks an app, or says what it heard and the closest matches.
export async function resolveOpen(P, spoken, installed, usage = {}) {
  const t = String(spoken).toLowerCase().trim().replace(/^(?:the|my)\s+/, '');
  const wantsSite = /\b(?:website|site|web|online|in (?:the )?browser)\b/.test(t);
  const clean = t.replace(/\s+(?:app|application|website|site|web|online|in (?:the )?browser)$/g, '').trim();
  const url = toUrl(clean);
  if (url) return { kind: 'url', url, label: clean };
  const ranked = wantsSite ? [] : rankApps(clean, await installed(), usage);
  if (ranked[0]?.score >= 99) return { kind: 'app', app: ranked[0].app, label: ranked[0].app };
  if (SITES[clean] && (!ranked[0] || ranked[0].score < 85)) return { kind: 'url', url: SITES[clean], label: clean };
  if (ranked[0]?.score >= 45) return { kind: 'app', app: ranked[0].app, label: ranked[0].app, others: ranked.slice(1, 3).map((r) => r.app) };
  if (SITES[clean]) return { kind: 'url', url: SITES[clean], label: clean };
  return { kind: 'none', label: clean, suggestions: ranked.slice(0, 3).map((r) => r.app) };
}

export async function resolveRunning(P, spoken) {
  const running = await P.runningApps();
  const ranked = rankApps(spoken, running);
  return ranked[0]?.score >= 45 ? { app: ranked[0].app, running } : { app: null, running, suggestions: ranked.slice(0, 3).map((r) => r.app) };
}

const timeStr = () => new Date().toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });

// Executes a desktop intent. Returns {handled, say}. Wi-Fi off and sleep need a confirmation, so they go to the EV window.
export async function runDesktop(P, it, { installed, target, usage } = {}) {
  switch (it.type) {
    case 'open': {
      const parts = it.target.split(/\s*(?:,|\band\b|&)\s*/).filter(Boolean);
      const said = [], missed = [];
      for (const p of parts) {
        const r = await resolveOpen(P, p, installed, usage);
        if (r.kind === 'app') { await P.openApp(r.app); said.push(r.app); }
        else if (r.kind === 'url') { await P.openUrl(r.url); said.push(r.label); }
        else missed.push(r.suggestions?.length ? `${p} (did you mean ${r.suggestions.join(' or ')}?)` : p);
      }
      return { handled: true, say: [said.length ? `Opening ${said.join(' and ')}.` : '', missed.length ? `I couldn't find ${missed.join(', ')}.` : ''].filter(Boolean).join(' ') };
    }
    case 'close': {
      const r = await resolveRunning(P, it.target);
      if (!r.app) return { handled: true, say: `${it.target} doesn't seem to be open.${r.suggestions?.length ? ` Open now: ${r.suggestions.join(', ')}.` : ''}` };
      if (/^(?:google chrome|chrome|microsoft edge|msedge)$/i.test(r.app) && !it.force) return { handled: false };
      const out = await P.quitApp(r.app, { force: !!it.force });
      if (out?.inTray) return { handled: true, say: `${r.app} closed its window but is still running in the background. Say "force close ${r.app}" to end it.` };
      if (out?.stillRunning) return { handled: true, say: `${r.app} is still open; it may be asking you to save. Say "force close ${r.app}" to end it.` };
      return { handled: true, say: `${r.app} ${it.force ? 'ended' : 'closed'}.` };
    }
    case 'settings': { const r = await P.openSettings(it.pane); return { handled: true, say: `Opening ${r.pane === 'Settings' || r.pane === 'System Settings' ? 'Settings' : it.pane + ' settings'}.` }; }
    case 'system':
      if (it.cmd === 'sleep' || (it.cmd === 'wifi' && !it.value)) return { handled: false };
      await P.system(it.cmd, it.value);
      return { handled: true, say: { dark: it.value === false ? 'Light mode on.' : 'Dark mode on.', wifi: 'Wi-Fi on.', lock: 'Locking.' }[it.cmd] };
    case 'media': { await P.media(it.cmd); return { handled: true, say: { pause: 'Paused.', play: 'Playing.', next: 'Next track.', previous: 'Previous track.' }[it.cmd] }; }
    case 'volume': { const r = await P.volume(it); return { handled: true, say: it.mute === true ? 'Muted.' : it.mute === false ? 'Sound on.' : r.level != null ? `Volume ${r.level}.` : 'Done.' }; }
    case 'battery': { const b = await P.battery(); return { handled: true, say: b.level == null ? 'No battery found.' : `Battery at ${b.level}%, ${b.state}${b.remaining ? ', ' + b.remaining : ''}.` }; }
    case 'time': return { handled: true, say: `It's ${timeStr()}.` };
    case 'date': return { handled: true, say: `Today is ${new Date().toLocaleDateString([], { weekday: 'long', day: 'numeric', month: 'long' })}.` };
    case 'type': await P.typeText(it.text, { target }); return { handled: true, say: '' };
    case 'search': await P.openUrl((SEARCH_ENGINES[it.engine] || SEARCH_ENGINES.google) + encodeURIComponent(it.query)); return { handled: true, say: `Searching ${it.engine} for ${it.query}.` };
    case 'play':
      if ((it.on || '').startsWith('spotify')) await P.openUrl('spotify:search:' + encodeURIComponent(it.query));
      else await P.openUrl(SEARCH_ENGINES.youtube + encodeURIComponent(it.query));
      return { handled: true, say: `Playing ${it.query}.` };
    default: return { handled: false };
  }
}
