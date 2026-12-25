// Google Calendar (secret iCal address) + local reminders. Alerts N minutes before each event.
import { parseICS, expand } from './core/ics.js';
import { settings } from './settings.js';
import { memory } from './memory.js';
import { apiBase } from './companion.js';

let occ = [];
let lastFetch = 0;
let onAlert = () => {};
let onUpdate = () => {};
const NOTIFIED_KEY = 'jarvis.notified';
const notified = new Set(JSON.parse(localStorage.getItem(NOTIFIED_KEY) || '[]'));
try { occ = JSON.parse(localStorage.getItem('jarvis.occ') || '[]'); } catch { occ = []; }

function markNotified(key) {
  notified.add(key);
  localStorage.setItem(NOTIFIED_KEY, JSON.stringify([...notified].slice(-400)));
}

export async function refreshCalendar(force = false) {
  const url = settings.get().icsUrl;
  if (!url) { occ = []; onUpdate(occ); return occ; }
  if (!force && Date.now() - lastFetch < 10 * 60e3) return occ;
  const r = await fetch(`${apiBase()}/api/ics`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ url }), signal: AbortSignal.timeout(12000),
  });
  if (!r.ok) throw new Error((await r.json().catch(() => ({}))).error || 'Calendar fetch failed (' + r.status + ')');
  const events = parseICS(await r.text());
  occ = expand(events, Date.now() - 864e5, Date.now() + 8 * 864e5);
  lastFetch = Date.now();
  localStorage.setItem('jarvis.occ', JSON.stringify(occ));
  onUpdate(occ);
  return occ;
}

export function eventsOn(day = 'today') {
  const d = new Date();
  if (day === 'tomorrow') d.setDate(d.getDate() + 1);
  const a = new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime(), b = a + 864e5;
  return occ.filter((o) => o.start < b && o.end > a && (day !== 'today' || o.allDay || o.end > Date.now()));
}
export const nextEvent = () => occ.find((o) => !o.allDay && o.start > Date.now()) || null;
export const hasCalendar = () => !!settings.get().icsUrl;

async function check() {
  const now = Date.now();
  const lead = (settings.get().leadMinutes || 5) * 60e3;
  for (const o of occ) {
    if (o.allDay) continue;
    const key = o.uid + '@' + o.start;
    if (now >= o.start - lead && now < o.start + 60e3 && !notified.has(key)) {
      markNotified(key);
      onAlert({ kind: 'event', title: o.title, location: o.location, start: o.start, minutes: Math.max(0, Math.round((o.start - now) / 60e3)) });
    }
  }
  for (const r of await memory.reminders()) {
    if (!r.done && r.at && now >= r.at) {
      r.done = true;
      await memory.updateReminder(r);
      onAlert({ kind: 'reminder', title: r.text, start: r.at });
    }
  }
}

// One cheap check every 20 s (no network). Calendar data refreshes every 15 min.
export function startScheduler(handlers) {
  onAlert = handlers.onAlert || onAlert;
  onUpdate = handlers.onUpdate || onUpdate;
  setInterval(() => { check().catch(() => {}); }, 20e3);
  setInterval(() => { refreshCalendar().catch(() => {}); }, 15 * 60e3);
  document.addEventListener('visibilitychange', () => { if (!document.hidden) check().catch(() => {}); });
  check().catch(() => {});
  refreshCalendar(true).catch((e) => handlers.onError?.(e));
}
