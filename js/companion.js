// Client for the optional local companion (runs on 127.0.0.1) that controls apps, typing, media and screenshots.
import { settings } from './settings.js';

let state = { ok: false, apps: [], platform: null, version: null };

export const companion = {
  get ok() { return state.ok; },
  get apps() { return state.apps || []; },
  get platform() { return state.platform; },
  get wake() { return state.wake || null; },
  base() { return String(settings.get().companionUrl || 'http://127.0.0.1:7777').replace(/\/+$/, ''); },

  async check() {
    try {
      const r = await fetch(this.base() + '/bridge/status', { signal: AbortSignal.timeout(3000), cache: 'no-store' });
      if (!r.ok) throw new Error('status ' + r.status);
      state = { ok: true, ...(await r.json()) };
    } catch {
      state = { ...state, ok: false };
    }
    return state.ok;
  },

  async call(action, body = {}) {
    if (!state.ok && !(await this.check())) throw new Error('The EV companion is not running. Double-click EV.cmd (Windows) or run npm start.');
    if (!state.apps?.length && (action === 'open-app')) await this.check();
    const r = await fetch(this.base() + '/bridge/' + action, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body), signal: AbortSignal.timeout(20000),
    });
    const j = await r.json().catch(() => ({}));
    if (!r.ok) throw Object.assign(new Error(j.error || 'Companion error ' + r.status), { status: r.status, suggestions: j.suggestions || null });
    return j;
  },
};

// Where /api/* lives: same origin when served by Vercel or the companion, otherwise the companion.
export function apiBase() {
  if (/^https?:$/.test(location.protocol) && !/^(?:localhost|127\.0\.0\.1)$/.test(location.hostname)) return '';
  if (location.origin === companion.base()) return '';
  return companion.base();
}
