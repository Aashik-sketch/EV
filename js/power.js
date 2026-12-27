// Battery constitution, presented as suits:
//   Stealth suit (Eco, default): no animation loops, single-provider AI, wake word only if you enable it, no polling.
//   Classic suit (Balanced): short animations, race two providers when it saves time.
//   Iron Spider (Power boost): verification passes, 3D city, local models; for when you are plugged in.
import { settings } from './settings.js';
import { setEco } from './scheduler.js';

export const SUITS = {
  stealth: { name: 'Stealth suit', short: 'Eco', desc: 'Lowest power: no motion, one AI route at a time, nothing runs while idle.' },
  classic: { name: 'Classic suit', short: 'Balanced', desc: 'Short animations, parallel AI racing when it saves time.' },
  iron: { name: 'Iron Spider', short: 'Power boost', desc: 'Answer verification, 3D city, local models. Best when plugged in.' },
};

let battery = null, listeners = new Set();
export const state = { suit: 'stealth', battery: null, charging: null, online: navigator.onLine, saver: false };

export function effectiveSuit() {
  const want = settings.get().suit || 'auto';
  if (want !== 'auto') return want;
  if (settings.get().lowPower === 'on') return 'stealth';
  if (settings.get().lowPower === 'off') return 'classic';
  if (state.charging) return 'classic';
  if (state.battery != null && state.battery < 0.3) return 'stealth';
  return state.battery != null && state.battery > 0.6 ? 'classic' : 'stealth';
}

function apply() {
  state.suit = effectiveSuit();
  state.saver = state.suit === 'stealth';
  document.body.dataset.suit = state.suit;
  document.body.classList.toggle('lowpower', state.saver || matchMedia('(prefers-reduced-motion: reduce)').matches);
  document.body.classList.toggle('offline', !state.online);
  setEco(state.saver);
  listeners.forEach((fn) => fn(state));
}
export const onPower = (fn) => { listeners.add(fn); return () => listeners.delete(fn); };
export const isEco = () => state.saver;
export const canRace = () => state.suit !== 'stealth';
export const canVerify = () => state.suit === 'iron' || (state.suit === 'classic' && settings.get().verify !== false);

export async function initPower() {
  addEventListener('online', () => { state.online = true; apply(); });
  addEventListener('offline', () => { state.online = false; apply(); });
  settings.onChange((_, p) => { if (p === 'suit') apply(); });
  try {
    battery = await navigator.getBattery?.();
    if (battery) {
      const upd = () => { state.battery = battery.level; state.charging = battery.charging; apply(); };
      battery.addEventListener('levelchange', upd);
      battery.addEventListener('chargingchange', upd);
      upd();
      return;
    }
  } catch { /* not supported */ }
  apply();
}

export async function storageInfo() {
  const est = await navigator.storage?.estimate?.().catch(() => null);
  const persisted = await navigator.storage?.persisted?.().catch(() => false);
  return { used: est?.usage || 0, quota: est?.quota || 0, persisted };
}
export const fmtBytes = (b) => (b > 1e9 ? (b / 1e9).toFixed(2) + ' GB' : b > 1e6 ? (b / 1e6).toFixed(1) + ' MB' : Math.round(b / 1e3) + ' KB');
