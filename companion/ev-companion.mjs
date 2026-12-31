#!/usr/bin/env node
// E.V. desktop companion (Windows 10/11 and macOS). Zero npm dependencies, Node 20+.
// - Serves the EV app at http://127.0.0.1:7777 with the same /api/* routes as the Vercel deployment.
// - Desktop actions (/bridge/*): open and close any app, Settings pages, typing, media, screenshots…
// - Offline voice: "Hey EV" + faster-whisper (voice/ev_voice.py). Desktop commands run here directly, even when
//   the EV window is closed; everything else opens EV with what you said.
// - Local AI: relays to Ollama / LM Studio / Jan / llama.cpp and runs "EV Brain" on demand.
// Security: loopback only; Host must be loopback (DNS-rebinding defence); actions need an allow-listed Origin and a
// JSON body; fixed actions only, no shell; user text passed to OS scripts only as data.
import http from 'node:http';
import fs from 'node:fs/promises';
import { readFileSync, mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { desktopIntent, runDesktop, resolveOpen, resolveRunning } from './commands.mjs';
import { createVoice } from './voice-engine.mjs';
import { ensureBrain, localServers, BRAIN_PORT, brainInstalled } from './brain.mjs';
import { relay } from '../api/_relay.js';

const HOST = '127.0.0.1'; // never expose desktop control beyond this machine
const PORT = Number(process.env.EV_PORT || 7777);
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const BASE = `http://${HOST}:${PORT}`;
const WIN = process.platform === 'win32';
const P = await import(WIN ? './platform/win.mjs' : './platform/mac.mjs');
const SUPPORTED = WIN || process.platform === 'darwin';

const extra = (process.env.EV_ORIGINS || process.env.JARVIS_ORIGINS || '').split(',').map((s) => s.trim().replace(/\/+$/, '')).filter(Boolean);
for (const o of extra) if (!/^https:\/\/[a-z0-9.-]+(?::\d+)?$/i.test(o)) { console.error(`EV_ORIGINS entry must be an https origin: ${o}`); process.exit(1); }
const ALLOWED_ORIGINS = new Set([BASE, `http://localhost:${PORT}`, 'chrome-extension://ibkpnmhidojhiaajmcafnaefkahkfiip', ...extra]);
const ALLOWED_HOSTS = new Set([`127.0.0.1:${PORT}`, `localhost:${PORT}`]);

const CONF_DIR = WIN ? path.join(process.env.APPDATA || os.homedir(), 'EV') : path.join(os.homedir(), '.ev');
const CONF = path.join(CONF_DIR, 'config.json');
let config = { wake: 'off', engine: 'auto', stt: 'base', lang: 'auto' };
try { config = { ...config, ...JSON.parse(readFileSync(CONF, 'utf8')) }; } catch { /* first run */ }
const saveConfig = () => { mkdirSync(CONF_DIR, { recursive: true }); writeFileSync(CONF, JSON.stringify(config, null, 1)); };

const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.mjs': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.json': 'application/json', '.webmanifest': 'application/manifest+json', '.svg': 'image/svg+xml', '.png': 'image/png', '.ico': 'image/x-icon', '.bin': 'application/octet-stream', '.txt': 'text/plain; charset=utf-8', '.md': 'text/plain; charset=utf-8' };
let SECURITY_HEADERS = {};
try {
  const v = JSON.parse(readFileSync(path.join(ROOT, 'vercel.json'), 'utf8'));
  for (const rule of v.headers || []) if (rule.source === '/(.*)') for (const { key, value } of rule.headers) SECURITY_HEADERS[key] = value;
} catch { SECURITY_HEADERS = { 'X-Content-Type-Options': 'nosniff' }; }

const fail = (msg, status = 400) => Object.assign(new Error(msg), { status });
const str = (v, max) => (typeof v === 'string' && v.length > 0 && v.length <= max ? v : null);
const exact = (name, list) => list.find((a) => a.toLowerCase() === String(name || '').toLowerCase()) || null;
const log = (...a) => console.log(new Date().toLocaleTimeString(), ...a);
let appCache = { ts: 0, list: [] }, appLoading = null;
const installed = async () => {
  if (Date.now() - appCache.ts < 120e3 && appCache.list.length) return appCache.list;
  appLoading ||= P.installedApps().then((list) => { appCache = { ts: Date.now(), list }; voice?.send({ cmd: 'hotwords', words: list.slice(0, 200) }); return list; }).finally(() => { appLoading = null; });
  return appLoading;
};
let remembered = { target: null, ts: 0 };
const target = () => (Date.now() - remembered.ts < 5 * 60e3 ? remembered.target : null);

// ---------- events to EV windows (Server-Sent Events; idle connections cost nothing) ----------
const clients = new Set();
function broadcast(type, data = {}) { const m = `event: ${type}\ndata: ${JSON.stringify(data)}\n\n`; for (const r of clients) r.write(m); }

// ---------- voice ----------
let voice = null, sysWake = { stop: null, running: false, error: null };
const wakeStatus = () => {
  const v = voice?.status() || {};
  return { mode: config.wake, engine: v.running ? 'local' : sysWake.running ? 'windows' : 'off', local: { installed: !!v.installed, running: !!v.running, wake: v.wake, stt: v.stt, device: v.device, error: v.error, paused: v.paused }, windows: { running: sysWake.running, error: sysWake.error }, native: true };
};
async function speakOut(text) { if (!text) return; if (clients.size) broadcast('say', { text }); else P.say?.(text); }

async function handleHeard(text, how) {
  log(`heard (${how}): "${text}"`);
  if (!text) { // only the wake word: let EV listen
    if (clients.size) { broadcast('wake', {}); await P.focusWindow().catch(() => {}); } else P.launchWindow(BASE + '/?listen=1');
    return;
  }
  broadcast('heard', { text });
  const it = desktopIntent(text);
  if (it && SUPPORTED) {
    try {
      const r = await runDesktop(P, it, { installed, target: target() });
      if (r.handled) { log(`  → ${it.type}: ${r.say}`); broadcast('did', { text, say: r.say, type: it.type }); if (r.say) speakOut(r.say); return; }
    } catch (e) { log('  ✗', e.message); speakOut(e.message); return; }
  }
  // Not a desktop command (a question, a study feature…): hand it to EV, opening EV if needed.
  if (clients.size) { broadcast('command', { text }); await P.focusWindow().catch(() => {}); } else P.launchWindow(BASE + '/?do=' + encodeURIComponent(text));
}

async function onVoiceEvent(ev) {
  if (ev.type === 'wake') {
    const front = await P.frontmost().catch(() => null);
    if (front && front.app !== 'E.V.' && !/^E\.V\./.test(front.app || '')) remembered = { target: front, ts: Date.now() };
    broadcast('wake-heard', { engine: ev.engine });
    log(`"Hey EV" (${ev.engine}, ${ev.score})`);
  } else if (ev.type === 'final') handleHeard(ev.text || '', ev.reason === 'push' ? 'push-to-talk' : 'voice');
  else if (ev.type === 'listening') broadcast('listening', { reason: ev.reason });
  else if (ev.type === 'status' || ev.type === 'ready' || ev.type === 'error') broadcast('wake-status', wakeStatus());
}

function applyWake() {
  voice.stop();
  sysWake.stop?.(); sysWake = { stop: null, running: false, error: null };
  if (config.wake === 'off') { broadcast('wake-status', wakeStatus()); return; }
  const wantLocal = config.engine === 'local' || (config.engine === 'auto' && voice.status().installed);
  if (wantLocal && voice.start({ mode: config.wake === 'auto' ? 'auto' : 'on', stt: config.stt, lang: config.lang })) { installed().catch(() => {}); return; }
  if (WIN) {
    sysWake.stop = P.startWake({ mode: config.wake, onStatus: (s) => { Object.assign(sysWake, s); broadcast('wake-status', wakeStatus()); }, onWake: async () => {
      const front = await P.frontmost().catch(() => null);
      if (front) remembered = { target: front, ts: Date.now() };
      if (clients.size && (await P.focusWindow().catch(() => false))) broadcast('wake', {}); else P.launchWindow(BASE + '/?listen=1');
    } });
  }
  broadcast('wake-status', wakeStatus());
}

// ---------- actions (the complete list) ----------
const ACTIONS = {
  async 'resolve-app'({ spoken }) { return { ok: true, ...(await resolveOpen(P, str(spoken, 120) || '', installed)) }; },
  async 'open-app'({ name, spoken }) {
    let app = name ? exact(name, await installed()) : null;
    if (!app && (spoken || name)) { const r = await resolveOpen(P, spoken || name, installed); if (r.kind === 'url') { await P.openUrl(r.url); return { ok: true, app: r.label, url: r.url }; } if (r.kind === 'app') app = r.app; else throw Object.assign(fail(`I couldn't find "${spoken || name}" on this laptop.`, 404), { suggestions: r.suggestions }); }
    if (!app) throw fail(`"${name}" is not an installed app.`, 404);
    await P.openApp(app);
    return { ok: true, app };
  },
  async 'quit-app'({ name, spoken, force }) {
    let app = name ? exact(name, await P.runningApps()) : null;
    if (!app) { const r = await resolveRunning(P, spoken || name || ''); if (!r.app) throw Object.assign(fail(`"${spoken || name}" is not running.`, 404), { suggestions: r.suggestions }); app = r.app; }
    return { ok: true, app, ...(await P.quitApp(app, { force: force === true })) };
  },
  async 'open-url'({ url }) {
    const u = str(url, 2000);
    let ok = false;
    try { const p = new URL(u); ok = p.protocol === 'https:' || p.protocol === 'http:'; } catch { /* not a URL */ }
    if (!ok && !/^spotify:(?:search|track|album|playlist|artist):[^\s"'`]{1,300}$/.test(u || '')) throw fail('Only http(s) and Spotify links can be opened.');
    await P.openUrl(u);
    return { ok: true };
  },
  async 'remember-frontmost'() { remembered = { target: await P.frontmost().catch(() => null), ts: Date.now() }; return { ok: true, app: remembered.target?.app || null }; },
  async frontmost() { return { ok: true, app: (await P.frontmost().catch(() => null))?.app || null }; },
  async running() { return { ok: true, running: await P.runningApps() }; },
  async type({ text, useRemembered, enter }) {
    const t = str(text, 5000);
    if (!t) throw fail('text is required');
    const tg = useRemembered ? target() : null;
    await P.typeText(t, { target: tg, enter: enter === true });
    return { ok: true, app: tg?.app || null };
  },
  async 'copy-selection'() { const tg = target(); return { ok: true, app: tg?.app || null, text: String((await P.copySelection(tg)) || '').slice(0, 20000) }; },
  async media({ cmd }) { if (!['play', 'pause', 'next', 'previous'].includes(cmd)) throw fail('Unknown media command'); return { ok: true, ...(await P.media(cmd)) }; },
  async volume({ level, delta, mute }) {
    if (level != null && !Number.isInteger(level)) throw fail('level must be an integer');
    if (delta != null && !Number.isInteger(delta)) throw fail('delta must be an integer');
    if (level == null && delta == null && mute !== true && mute !== false) throw fail('level, delta or mute is required');
    return { ok: true, ...(await P.volume({ level, delta, mute })) };
  },
  async notify({ title, body }) { await P.notify(str(title, 100) || 'E.V.', str(body, 400) || ''); return { ok: true }; },
  async screenshot() { return { ok: true, ...(await P.screenshot()) }; },
  async 'capture-region'() { return { ok: true, ...(await P.captureRegion()) }; },
  async 'latest-screenshot'() {
    const files = [];
    for (const dir of await P.screenshotDirs()) for (const f of await fs.readdir(dir).catch(() => [])) {
      if (!/^(?:Screenshot|Screen Shot|CleanShot|Capture).*\.(?:png|jpe?g)$/i.test(f)) continue;
      const st = await fs.stat(path.join(dir, f)).catch(() => null);
      if (st) files.push([st.mtimeMs, path.join(dir, f)]);
    }
    if (!files.length) throw fail(WIN ? 'No screenshots found. Press Win + Print Screen to take one.' : 'No screenshots found. Press ⌘⇧4 to take one.', 404);
    files.sort((a, b) => b[0] - a[0]);
    return { ok: true, name: path.basename(files[0][1]), ...(await P.imageFileToJpeg(files[0][1])) };
  },
  async 'clipboard-image'({ data }) {
    if (typeof data !== 'string' || data.length > 12e6 || !/^[A-Za-z0-9+/=]+$/.test(data)) throw fail('Invalid image data');
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'ev-'));
    const src = path.join(dir, 'in.jpg'), png = path.join(dir, 'clip.png');
    try { await fs.writeFile(src, Buffer.from(data, 'base64')); await P.toPng(src, png); await P.clipboardImage(png); return { ok: true }; } finally { setTimeout(() => fs.rm(dir, { recursive: true, force: true }).catch(() => {}), 3000); }
  },
  async 'open-settings'({ pane }) { return { ok: true, ...(await P.openSettings(String(pane || '').toLowerCase().slice(0, 60))) }; },
  async system({ cmd, value }) {
    if (!['dark', 'wifi', 'lock', 'sleep'].includes(cmd)) throw fail('Unknown system command');
    if (cmd === 'dark' && ![true, false, 'toggle'].includes(value)) throw fail('value must be true, false or "toggle"');
    await P.system(cmd, cmd === 'wifi' ? value === true : value);
    return { ok: true };
  },
  async battery() { return { ok: true, ...(await P.battery()) }; },
  async wake({ mode, engine, stt, lang }) {
    if (!['off', 'on', 'auto'].includes(mode)) throw fail('mode must be off, on or auto');
    if (engine && !['auto', 'local', 'windows'].includes(engine)) throw fail('engine must be auto, local or windows');
    if (stt && !/^(?:tiny|base|small)(?:\.en)?$/.test(stt)) throw fail('stt must be tiny, base or small');
    if (lang && !['auto', 'en', 'ta'].includes(lang)) throw fail('lang must be auto, en or ta');
    Object.assign(config, { mode, wake: mode }, engine ? { engine } : {}, stt ? { stt } : {}, lang ? { lang } : {});
    delete config.mode;
    saveConfig();
    applyWake();
    await new Promise((r) => setTimeout(r, 400));
    return { ok: true, ...wakeStatus(), error: wakeStatus().local.error || wakeStatus().windows.error || null };
  },
  async 'wake-status'() { return { ok: true, ...wakeStatus() }; },
  // Push-to-talk through the offline engine (more accurate for app names, works without internet).
  async listen() {
    if (!voice.status().running) { if (!voice.status().installed) throw fail('The offline voice engine is not installed. Run EV-setup.cmd.', 409); voice.start({ mode: 'on', stt: config.stt, lang: config.lang }); await new Promise((r) => setTimeout(r, 1500)); }
    voice.send({ cmd: 'listen' });
    return { ok: true };
  },
  async 'local-llm'() { return { ok: true, servers: await localServers() }; },
  async doctor() {
    const apps = await installed().catch((e) => ({ error: e.message }));
    return { ok: true, platform: process.platform, arch: process.arch, node: process.version, apps: Array.isArray(apps) ? apps.length : apps, sample: Array.isArray(apps) ? apps.slice(0, 12) : [], voice: wakeStatus(), brain: { installed: brainInstalled() }, local: await localServers() };
  },
};

// ---------- HTTP ----------
function send(res, status, body, headers = {}) {
  const isBuf = Buffer.isBuffer(body);
  res.writeHead(status, { ...SECURITY_HEADERS, ...(isBuf ? {} : { 'content-type': 'application/json' }), ...headers });
  res.end(isBuf ? body : JSON.stringify(body));
}
async function readBody(req, limit) {
  const chunks = [];
  let size = 0;
  for await (const c of req) { size += c.length; if (size > limit) throw fail('Body too large', 413); chunks.push(c); }
  return Buffer.concat(chunks);
}
async function viaHandler(mod, method, req, res, url) {
  const handler = (await import(pathToFileURL(path.join(ROOT, 'api', mod)).href))[method];
  if (!handler) return send(res, 405, { error: 'Method not allowed' });
  const body = method === 'POST' ? await readBody(req, 16 * 1024) : undefined;
  const r = await handler(new Request(`${BASE}${url.pathname}${url.search}`, { method, headers: { 'content-type': req.headers['content-type'] || '' }, body }));
  return send(res, r.status, Buffer.from(await r.arrayBuffer()), Object.fromEntries(r.headers.entries()));
}
const PRIVATE_DIRS = /^\/(?:node_modules|tests|companion|scripts|trainer|src|supabase|extension|voice)\//;
async function serveStatic(res, url) {
  let rel = decodeURIComponent(url.pathname);
  if (rel === '/') rel = '/index.html';
  const file = path.resolve(ROOT, '.' + rel);
  if (!file.startsWith(ROOT + path.sep) || rel.split('/').some((p) => p.startsWith('.') && p !== '') || PRIVATE_DIRS.test(rel)) return send(res, 404, { error: 'Not found' });
  try { return send(res, 200, await fs.readFile(file), { 'content-type': MIME[path.extname(file)] || 'application/octet-stream', 'cache-control': 'no-cache' }); } catch { return send(res, 404, { error: 'Not found' }); }
}
// Streams a relayed AI response back to the browser.
async function llm(req, res, cors) {
  const body = JSON.parse((await readBody(req, 16 * 1024 * 1024)).toString('utf8') || '{}');
  if (String(body.target || '').startsWith(`http://127.0.0.1:${BRAIN_PORT}/`)) await ensureBrain();
  const ctrl = new AbortController();
  res.on('close', () => { if (!res.writableEnded) ctrl.abort(); });
  const r = await relay(body, { allowLocal: true, signal: ctrl.signal });
  res.writeHead(r.status, { ...cors, ...Object.fromEntries(r.headers.entries()) });
  if (!r.body) return res.end();
  try { for await (const chunk of r.body) res.write(chunk); } catch { /* client went away */ }
  res.end();
}

const server = http.createServer(async (req, res) => {
  const origin = req.headers.origin;
  const cors = origin && ALLOWED_ORIGINS.has(origin) ? { 'access-control-allow-origin': origin, vary: 'Origin' } : {};
  try {
    if (!ALLOWED_HOSTS.has((req.headers.host || '').toLowerCase())) return send(res, 421, { error: 'Unexpected Host header' });
    if (origin && !ALLOWED_ORIGINS.has(origin)) return send(res, 403, { error: 'Origin not allowed. Add it with EV_ORIGINS=https://your-app.vercel.app' });
    const url = new URL(req.url, BASE);
    if (req.method === 'OPTIONS') {
      return send(res, 204, Buffer.alloc(0), { ...cors, 'access-control-allow-methods': 'GET, POST', 'access-control-allow-headers': 'content-type', 'access-control-max-age': '600',
        ...(req.headers['access-control-request-private-network'] ? { 'access-control-allow-private-network': 'true' } : {}) });
    }
    if (url.pathname === '/bridge/events' && req.method === 'GET') {
      res.writeHead(200, { ...cors, 'content-type': 'text/event-stream', 'cache-control': 'no-store', connection: 'keep-alive' });
      res.write(`event: hello\ndata: ${JSON.stringify(wakeStatus())}\n\n`);
      clients.add(res);
      req.on('close', () => clients.delete(res));
      return;
    }
    if (url.pathname.startsWith('/bridge/')) {
      const action = url.pathname.slice(8);
      if (action === 'status' && req.method === 'GET') {
        if (!appCache.list.length) installed().catch(() => {});
        return send(res, 200, { ok: true, version: 4, platform: process.platform, supported: SUPPORTED, apps: appCache.list, wake: wakeStatus() }, { ...cors, 'cache-control': 'no-store' });
      }
      if (req.method !== 'POST' || (!Object.hasOwn(ACTIONS, action) && action !== 'llm')) return send(res, 404, { error: 'Unknown action' }, cors);
      if (!origin) return send(res, 403, { error: 'Missing Origin' });
      if (!(req.headers['content-type'] || '').startsWith('application/json')) return send(res, 415, { error: 'Content-Type must be application/json' }, cors);
      if (action === 'llm') return await llm(req, res, cors);
      if (!SUPPORTED && !['local-llm', 'doctor', 'wake-status'].includes(action)) return send(res, 501, { error: 'Desktop actions support Windows and macOS.' }, cors);
      let body;
      try { const raw = (await readBody(req, action === 'clipboard-image' ? 16 * 1024 * 1024 : 64 * 1024)).toString('utf8'); body = raw ? JSON.parse(raw) : {}; } catch (e) { return send(res, e.status || 400, { error: e.status ? e.message : 'Invalid JSON' }, cors); }
      if (!body || typeof body !== 'object' || Array.isArray(body)) return send(res, 400, { error: 'Body must be a JSON object' }, cors);
      const out = await ACTIONS[action](body);
      if (!['frontmost', 'wake-status', 'battery', 'local-llm', 'resolve-app', 'doctor'].includes(action)) log(`${action}${out.app ? ' → ' + out.app : ''}`);
      return send(res, 200, out, { ...cors, 'cache-control': 'no-store' });
    }
    if (url.pathname === '/api/research') return viaHandler('research.js', req.method === 'GET' ? 'GET' : 'NONE', req, res, url);
    if (url.pathname === '/api/ics') return viaHandler('ics.js', req.method === 'POST' ? 'POST' : 'GET', req, res, url);
    if (req.method !== 'GET' && req.method !== 'HEAD') return send(res, 405, { error: 'Method not allowed' });
    return serveStatic(res, url);
  } catch (e) {
    const status = e.status || 500;
    if (res.headersSent) { try { res.end(); } catch { /* ignore */ } return; }
    send(res, status, { error: status === 500 ? 'Action failed: ' + e.message : e.message, ...(e.suggestions ? { suggestions: e.suggestions } : {}) }, cors);
  }
});

voice = createVoice(ROOT, { onEvent: onVoiceEvent });
server.on('error', (e) => { console.error(e.code === 'EADDRINUSE' ? `Port ${PORT} is in use: EV is probably already running.` : e.message); process.exit(1); });
server.listen(PORT, HOST, () => {
  console.log(`\n  E.V. companion online → ${BASE}   (${P.name}, ${process.arch})`);
  console.log(`  Offline voice engine: ${voice.status().installed ? 'installed' : 'not installed (run EV-setup.cmd)'} · EV Brain: ${brainInstalled() ? 'installed' : 'not installed'}`);
  console.log(`  "Hey EV": ${config.wake}${config.wake === 'off' ? '  (say or type "start wake word" in EV to turn it on)' : ''}\n`);
  if (SUPPORTED) installed().then((l) => log(`${l.length} apps found`)).catch((e) => log('App scan failed: ' + e.message));
  if (process.argv.includes('--wake')) { config.wake = 'on'; saveConfig(); }
  applyWake();
  if (process.argv.includes('--open')) P.launchWindow(BASE + '/');
});
for (const sig of ['SIGINT', 'SIGTERM']) process.on(sig, () => { voice?.stop(); sysWake.stop?.(); process.exit(0); });
