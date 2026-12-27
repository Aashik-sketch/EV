// Optional sync across laptop and phone through your own free Supabase project (PostgreSQL + Row Level Security).
// Everything is encrypted in the browser with your passphrase (AES-GCM, PBKDF2 310k iterations) before upload,
// so neither Supabase nor anyone with database access can read it. Off unless you configure it.
import { settings } from './settings.js';
import { memory } from './memory.js';

const SESSION = 'ev.supabase.session';
const base = () => String(settings.get().supabaseUrl || '').replace(/\/+$/, '');
const anon = () => settings.get().supabaseAnon || '';
export const configured = () => /^https:\/\/[a-z0-9-]+\.supabase\.co$/.test(base()) && anon().length > 20;
const session = () => { try { return JSON.parse(localStorage.getItem(SESSION) || 'null'); } catch { return null; } };
export const signedIn = () => !!session()?.access_token;

async function api(path, { method = 'GET', body, auth = true, headers = {} } = {}) {
  let s = session();
  if (auth && s && s.expires_at * 1000 < Date.now() + 60e3) s = await refresh(s);
  const r = await fetch(base() + path, {
    method, body: body ? JSON.stringify(body) : undefined,
    headers: { apikey: anon(), 'Content-Type': 'application/json', ...(auth && s ? { Authorization: 'Bearer ' + s.access_token } : {}), ...headers },
  });
  if (!r.ok) throw new Error(`Supabase ${r.status}: ${(await r.text()).slice(0, 160)}`);
  return r.status === 204 ? null : r.json().catch(() => null);
}
async function refresh(s) {
  const j = await api('/auth/v1/token?grant_type=refresh_token', { method: 'POST', body: { refresh_token: s.refresh_token }, auth: false });
  localStorage.setItem(SESSION, JSON.stringify(j));
  return j;
}

// Magic-link sign-in: Supabase emails a link that returns to EV with the session in the URL fragment.
export async function sendMagicLink(email) {
  if (!configured()) throw new Error('Add your Supabase project URL and anon key first.');
  await api('/auth/v1/otp', { method: 'POST', auth: false, body: { email, create_user: true, data: {}, options: { email_redirect_to: location.origin + '/' } } });
}
export function captureSessionFromUrl() {
  if (!location.hash.includes('access_token=')) return false;
  const p = new URLSearchParams(location.hash.slice(1));
  const s = { access_token: p.get('access_token'), refresh_token: p.get('refresh_token'), expires_at: Math.floor(Date.now() / 1000) + Number(p.get('expires_in') || 3600) };
  if (!s.access_token) return false;
  localStorage.setItem(SESSION, JSON.stringify(s));
  history.replaceState(null, '', location.pathname + location.search);
  return true;
}
export function signOut() { localStorage.removeItem(SESSION); }

const b64 = (buf) => btoa(String.fromCharCode(...new Uint8Array(buf)));
const unb64 = (s) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));
async function keyFrom(pass, salt) {
  const k = await crypto.subtle.importKey('raw', new TextEncoder().encode(pass), 'PBKDF2', false, ['deriveKey']);
  return crypto.subtle.deriveKey({ name: 'PBKDF2', salt, iterations: 310000, hash: 'SHA-256' }, k, { name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']);
}
export async function encrypt(obj, pass) {
  const salt = crypto.getRandomValues(new Uint8Array(16)), iv = crypto.getRandomValues(new Uint8Array(12));
  const data = new TextEncoder().encode(JSON.stringify(obj));
  const ct = await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, await keyFrom(pass, salt), data);
  return { ciphertext: b64(ct), iv: b64(iv), salt: b64(salt) };
}
export async function decrypt(rec, pass) {
  const pt = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: unb64(rec.iv) }, await keyFrom(pass, unb64(rec.salt)), unb64(rec.ciphertext));
  return JSON.parse(new TextDecoder().decode(pt));
}

async function userId() { const u = await api('/auth/v1/user'); return u.id; }

// What travels: learning evidence, courses, mastery, facts, notes and settings (API keys only if you choose).
export async function backup(pass, { includeKeys = false } = {}) {
  const data = await memory.exportAll();
  delete data.messages; delete data.cache;
  const s = structuredClone(settings.get());
  if (!includeKeys) s.keys = {};
  const enc = await encrypt({ data, settings: s }, pass);
  await api('/rest/v1/ev_vault', { method: 'POST', headers: { Prefer: 'resolution=merge-duplicates,return=minimal' }, body: { user_id: await userId(), ...enc, version: 3, updated_at: new Date().toISOString() } });
  return { bytes: enc.ciphertext.length };
}
export async function restore(pass) {
  const rows = await api(`/rest/v1/ev_vault?select=*&user_id=eq.${await userId()}`);
  if (!rows?.length) throw new Error('No backup found for this account.');
  const { data, settings: s } = await decrypt(rows[0], pass);
  await memory.importAll(data);
  for (const [k, v] of Object.entries(s || {})) if (k !== 'keys' || Object.values(v || {}).some(Boolean)) settings.setPath(k, v);
  return { updated: rows[0].updated_at };
}
