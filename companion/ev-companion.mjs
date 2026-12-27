#!/usr/bin/env node
// E.V. desktop companion (Windows 10/11 and macOS). Zero dependencies, Node 20+.
// - Serves the EV app at http://127.0.0.1:7777, including the same /api/* routes as the Vercel deployment.
// - Exposes a fixed list of desktop actions under /bridge/*, implemented per OS in companion/platform/.
// - Optional "Hey EV": on Windows the offline system recogniser listens and opens or focuses the EV window.
// Security: loopback only; Host header must be loopback (DNS-rebinding defence); actions need an allow-listed Origin
// and a JSON body (forces a browser preflight); no shell, no arbitrary commands; user text passed as data only.
import http from 'node:http';
import fs from 'node:fs/promises';
import { existsSync, readFileSync, mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { fileURLToPath, pathToFileURL } from 'node:url';

const HOST = '127.0.0.1'; // never expose desktop control beyond this machine
const PORT = Number(process.env.EV_PORT || process.env.JARVIS_PORT || 7777);
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const BASE = `http://${HOST}:${PORT}`;
const P = await import(process.platform === 'win32' ? './platform/win.mjs' : './platform/mac.mjs');
const SUPPORTED = process.platform === 'win32' || process.platform === 'darwin';

const extra = (process.env.EV_ORIGINS || process.env.JARVIS_ORIGINS || '').split(',').map((s) => s.trim().replace(/\/+$/, '')).filter(Boolean);
for (const o of extra) if (!/^https:\/\/[a-z0-9.-]+(?::\d+)?$/i.test(o)) { console.error(`EV_ORIGINS entry must be an https origin: ${o}`); process.exit(1); }
const EXTENSION = 'chrome-extension://ibkpnmhidojhiaajmcafnaefkahkfiip';
const ALLOWED_ORIGINS = new Set([BASE, `http://localhost:${PORT}`, EXTENSION, ...extra]);
const ALLOWED_HOSTS = new Set([`127.0.0.1:${PORT}`, `localhost:${PORT}`]);

// Small persistent config (wake mode) in the user's app-data folder.
const CONF_DIR = process.platform === 'win32' ? path.join(process.env.APPDATA || os.homedir(), 'EV') : path.join(os.homedir(), '.ev');
const CONF = path.join(CONF_DIR, 'config.json');
let config = { wake: 'off' };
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
let appCache = { ts: 0, list: [] };
let appLoading = null;
const installed = async () => {
  if (Date.now() - appCache.ts < 120e3 && appCache.list.length) return appCache.list;
  appLoading ||= P.installedApps().then((list) => { appCache = { ts: Date.now(), list }; return list; }).finally(() => { appLoading = null; });
  return appLoading;
};
let remembered = { target: null, ts: 0 };
const target = () => (Date.now() - remembered.ts < 5 * 60e3 ? remembered.target : null);

// ---------- live events to EV windows (Server-Sent Events: an idle connection costs nothing) ----------
const clients = new Set();
function broadcast(type, data = {}) {
  const msg = `event: ${type}\ndata: ${JSON.stringify(data)}\n\n`;
  for (const res of clients) res.write(msg);
}

// ---------- "Hey EV" ----------
let wake = { stop: null, running: false, error: null, culture: null, lastAt: 0 };
function applyWake() {
  wake.stop?.();
  wake = { ...wake, stop: null, running: false };
  if (config.wake === 'off' || !P.nativeWake) return;
  wake.stop = P.startWake({
    mode: config.wake,
    onStatus: (s) => { Object.assign(wake, s); broadcast('wake-status', wakeStatus()); },
    onWake: async (confidence) => {
      if (Date.now() - wake.lastAt < 4000) return;
      wake.lastAt = Date.now();
      console.log(`${new Date().toLocaleTimeString()}  "Hey EV" (${Math.round(confidence * 100)}%)`);
      // Remember where you were (so "type …" goes back there), bring EV forward, then start listening.
      const front = await P.frontmost().catch(() => null);
      if (front && front.app !== 'E.V.') remembered = { target: front, ts: Date.now() };
      const focused = clients.size ? await P.focusWindow().catch(() => false) : false;
      if (clients.size && focused !== false) broadcast('wake', { confidence });
      else P.launchWindow(BASE + '/?listen=1');
    },
  });
}
const wakeStatus = () => ({ mode: config.wake, native: P.nativeWake, running: wake.running, error: wake.error, culture: wake.culture });

// ---------- actions (the complete list) ----------
const ACTIONS = {
  async 'open-app'({ name }) { const app = exact(name, await installed()); if (!app) throw fail(`"${name}" is not an installed app.`, 404); await P.openApp(app); return { ok: true, app }; },
  async 'quit-app'({ name }) { const app = exact(name, await P.runningApps()); if (!app) throw fail(`"${name}" is not running.`, 404); await P.quitApp(app); return { ok: true, app }; },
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
    for (const dir of await P.screenshotDirs()) {
      for (const f of await fs.readdir(dir).catch(() => [])) {
        if (!/^(?:Screenshot|Screen Shot|CleanShot|Capture).*\.(?:png|jpe?g)$/i.test(f)) continue;
        const st = await fs.stat(path.join(dir, f)).catch(() => null);
        if (st) files.push([st.mtimeMs, path.join(dir, f)]);
      }
    }
    if (!files.length) throw fail(process.platform === 'win32' ? 'No screenshots found. Press Win + Print Screen to take one.' : 'No screenshots found. Press ⌘⇧4 to take one.', 404);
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
  async wake({ mode }) {
    if (!['off', 'on', 'auto'].includes(mode)) throw fail('mode must be off, on or auto');
    config.wake = mode;
    saveConfig();
    applyWake();
    return { ok: true, ...wakeStatus() };
  },
  async 'wake-status'() { return { ok: true, ...wakeStatus() }; },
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
const PRIVATE_DIRS = /^\/(?:node_modules|tests|companion|scripts|trainer|src|supabase|extension)\//;
async function serveStatic(res, url) {
  let rel = decodeURIComponent(url.pathname);
  if (rel === '/') rel = '/index.html';
  const file = path.resolve(ROOT, '.' + rel);
  if (!file.startsWith(ROOT + path.sep) || rel.split('/').some((p) => p.startsWith('.') && p !== '') || PRIVATE_DIRS.test(rel)) return send(res, 404, { error: 'Not found' });
  try {
    return send(res, 200, await fs.readFile(file), { 'content-type': MIME[path.extname(file)] || 'application/octet-stream', 'cache-control': 'no-cache' });
  } catch { return send(res, 404, { error: 'Not found' }); }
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
        if (!appCache.list.length) installed().catch(() => {}); // never block the status check on the app scan
        return send(res, 200, { ok: true, version: 3, platform: process.platform, supported: SUPPORTED, apps: appCache.list, wake: wakeStatus() }, { ...cors, 'cache-control': 'no-store' });
      }
      if (req.method !== 'POST' || !Object.hasOwn(ACTIONS, action)) return send(res, 404, { error: 'Unknown action' }, cors);
      if (!origin) return send(res, 403, { error: 'Missing Origin' });
      if (!SUPPORTED) return send(res, 501, { error: 'Desktop actions support Windows and macOS.' }, cors);
      if (!(req.headers['content-type'] || '').startsWith('application/json')) return send(res, 415, { error: 'Content-Type must be application/json' }, cors);
      let body;
      try { const raw = (await readBody(req, action === 'clipboard-image' ? 16 * 1024 * 1024 : 64 * 1024)).toString('utf8'); body = raw ? JSON.parse(raw) : {}; } catch (e) { return send(res, e.status || 400, { error: e.status ? e.message : 'Invalid JSON' }, cors); }
      if (!body || typeof body !== 'object' || Array.isArray(body)) return send(res, 400, { error: 'Body must be a JSON object' }, cors);
      const out = await ACTIONS[action](body);
      if (!['frontmost', 'wake-status', 'battery'].includes(action)) console.log(`${new Date().toLocaleTimeString()}  ${action}${out.app ? ' → ' + out.app : ''}`);
      return send(res, 200, out, { ...cors, 'cache-control': 'no-store' });
    }
    if (url.pathname === '/api/research') return viaHandler('research.js', req.method === 'GET' ? 'GET' : 'NONE', req, res, url);
    if (url.pathname === '/api/ics') return viaHandler('ics.js', req.method === 'POST' ? 'POST' : 'GET', req, res, url);
    if (req.method !== 'GET' && req.method !== 'HEAD') return send(res, 405, { error: 'Method not allowed' });
    return serveStatic(res, url);
  } catch (e) {
    const status = e.status || 500;
    send(res, status, { error: status === 500 ? 'Action failed: ' + e.message : e.message }, cors);
  }
});

server.on('error', (e) => { console.error(e.code === 'EADDRINUSE' ? `Port ${PORT} is in use: EV is probably already running.` : e.message); process.exit(1); });
server.listen(PORT, HOST, () => {
  console.log(`\n  E.V. companion online → ${BASE}   (${P.name})\n  Allowed origins: ${[...ALLOWED_ORIGINS].join(', ')}`);
  console.log(`  "Hey EV": ${config.wake}${P.nativeWake ? ' (Windows offline recogniser)' : ' (listens inside the EV window)'}`);
  if (process.platform === 'darwin') console.log('  macOS will ask for Accessibility and Screen Recording permission the first time.');
  console.log('');
  if (SUPPORTED) installed().then((l) => console.log(`  ${l.length} apps found.\n`)).catch((e) => console.log('  App scan failed: ' + e.message));
  if (process.argv.includes('--wake')) { config.wake = 'on'; saveConfig(); }
  applyWake();
  if (process.argv.includes('--open')) P.launchWindow(BASE + '/');
});
for (const sig of ['SIGINT', 'SIGTERM']) process.on(sig, () => { wake.stop?.(); process.exit(0); });
