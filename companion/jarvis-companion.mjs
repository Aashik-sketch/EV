#!/usr/bin/env node
// J.A.R.V.I.S. desktop companion. Zero dependencies, Node 20+.
// - Serves the web app at http://127.0.0.1:7777 (same code as the Vercel deployment, including /api/*).
// - Exposes a small, fixed set of desktop actions under /bridge/* (open/quit apps, type text, media, volume,
//   notifications, screenshots). No shell is ever invoked and no arbitrary commands are accepted.
// Security model: listens on loopback only; rejects requests whose Host header is not loopback (DNS-rebinding
// defence); /bridge actions require an allow-listed Origin and a JSON body (forces a CORS preflight).
import http from 'node:http';
import { execFile, spawn } from 'node:child_process';
import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { fileURLToPath, pathToFileURL } from 'node:url';

const HOST = '127.0.0.1'; // loopback only, by design: never expose desktop control to the network
const PORT = Number(process.env.JARVIS_PORT || 7777);
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const EXTENSION_ORIGIN = 'chrome-extension://ibkpnmhidojhiaajmcafnaefkahkfiip';
const MAC = process.platform === 'darwin';

const extraOrigins = (process.env.JARVIS_ORIGINS || '').split(',').map((s) => s.trim().replace(/\/+$/, '')).filter(Boolean);
for (const o of extraOrigins) if (!/^https:\/\/[a-z0-9.-]+(?::\d+)?$/i.test(o)) { console.error(`JARVIS_ORIGINS entry must be an https origin: ${o}`); process.exit(1); }
const ALLOWED_ORIGINS = new Set([`http://127.0.0.1:${PORT}`, `http://localhost:${PORT}`, EXTENSION_ORIGIN, ...extraOrigins]);
const ALLOWED_HOSTS = new Set([`127.0.0.1:${PORT}`, `localhost:${PORT}`]);

const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.mjs': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.json': 'application/json', '.webmanifest': 'application/manifest+json', '.svg': 'image/svg+xml', '.png': 'image/png', '.ico': 'image/x-icon', '.txt': 'text/plain; charset=utf-8' };

// Security headers come from vercel.json so local and deployed behaviour match.
let SECURITY_HEADERS = {};
try {
  const v = JSON.parse(await fs.readFile(path.join(ROOT, 'vercel.json'), 'utf8'));
  for (const rule of v.headers || []) if (rule.source === '/(.*)') for (const { key, value } of rule.headers) SECURITY_HEADERS[key] = value;
} catch { SECURITY_HEADERS = { 'X-Content-Type-Options': 'nosniff' }; }

// ---------- helpers ----------
function run(cmd, args, { input, timeout = 10000 } = {}) {
  return new Promise((resolve, reject) => {
    const p = execFile(cmd, args, { timeout, maxBuffer: 32 * 1024 * 1024 }, (err, stdout, stderr) => {
      if (err) reject(new Error((stderr || err.message).toString().trim().split('\n').pop()));
      else resolve(stdout.toString());
    });
    if (input !== undefined) { p.stdin.end(input); }
  });
}
// AppleScript with user text passed as argv, never interpolated into the script.
const osa = (lines, args = []) => run('osascript', [...lines.flatMap((l) => ['-e', l]), ...args]);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

let appCache = { ts: 0, list: [] };
async function installedApps() {
  if (Date.now() - appCache.ts < 60e3) return appCache.list;
  const dirs = MAC ? ['/Applications', '/Applications/Utilities', '/System/Applications', '/System/Applications/Utilities', path.join(os.homedir(), 'Applications')] : [];
  const names = new Set(MAC ? ['Finder'] : []);
  for (const d of dirs) {
    try { for (const f of await fs.readdir(d)) if (f.endsWith('.app')) names.add(f.slice(0, -4)); } catch { /* missing dir */ }
  }
  appCache = { ts: Date.now(), list: [...names].sort() };
  return appCache.list;
}
// Running apps without needing Automation permission: GUI apps are processes inside an installed .app bundle.
async function runningApps() {
  if (!MAC) return [];
  const installed = new Set(await installedApps());
  const out = await run('ps', ['-axo', 'comm=']);
  const names = new Set();
  for (const line of out.split('\n')) {
    const m = line.match(/\/([^/]+)\.app\/Contents\/MacOS\//);
    if (m && installed.has(m[1])) names.add(m[1]);
  }
  return [...names];
}
async function frontmostApp() {
  if (!MAC) return null;
  const asn = (await run('lsappinfo', ['front'])).trim();
  const m = (await run('lsappinfo', ['info', '-only', 'name', asn])).match(/"LSDisplayName"="([^"]+)"/);
  return m ? m[1] : null;
}
const exactName = (name, list) => list.find((a) => a.toLowerCase() === String(name || '').toLowerCase()) || null;
const str = (v, max) => (typeof v === 'string' && v.length > 0 && v.length <= max ? v : null);
let remembered = { app: null, ts: 0 };

function needMac() { if (!MAC) throw Object.assign(new Error('This action is only available on macOS for now.'), { status: 501 }); }

// ---------- bridge actions (the complete list) ----------
const ACTIONS = {
  async 'open-app'({ name }) {
    needMac();
    const app = exactName(name, await installedApps());
    if (!app) throw Object.assign(new Error(`"${name}" is not an installed app.`), { status: 404 });
    await run('open', ['-a', app]);
    return { ok: true, app };
  },
  async 'quit-app'({ name }) {
    needMac();
    const app = exactName(name, await runningApps());
    if (!app) throw Object.assign(new Error(`"${name}" is not running.`), { status: 404 });
    await osa(['on run argv', 'tell application (item 1 of argv) to quit', 'end run'], [app]);
    return { ok: true, app };
  },
  async 'open-url'({ url }) {
    const u = str(url, 2000);
    if (!u) throw Object.assign(new Error('url is required'), { status: 400 });
    let ok = false;
    try { const p = new URL(u); ok = p.protocol === 'https:' || p.protocol === 'http:'; } catch { /* not a URL */ }
    if (!ok && !/^spotify:(?:search|track|album|playlist|artist):[^\s]{1,300}$/.test(u)) throw Object.assign(new Error('Only http(s) and Spotify links can be opened.'), { status: 400 });
    if (MAC) await run('open', [u]);
    else if (process.platform === 'linux') await run('xdg-open', [u]);
    else needMac();
    return { ok: true };
  },
  async 'remember-frontmost'() {
    remembered = { app: await frontmostApp().catch(() => null), ts: Date.now() };
    return { ok: true, app: remembered.app };
  },
  async type({ text, useRemembered, enter }) {
    needMac();
    const t = str(text, 5000);
    if (!t) throw Object.assign(new Error('text is required'), { status: 400 });
    const target = useRemembered && remembered.app && Date.now() - remembered.ts < 5 * 60e3 ? exactName(remembered.app, await installedApps()) || remembered.app : null;
    // Chrome tabs are restored by the browser extension before this call; other apps are brought to the front here.
    if (target && target !== 'Google Chrome') {
      await osa(['on run argv', 'tell application (item 1 of argv) to activate', 'end run'], [target]);
      await sleep(350);
    }
    // Paste through the clipboard (fast and Unicode-safe), then restore what was there before.
    const previous = await run('pbpaste', []).catch(() => '');
    await run('pbcopy', [], { input: t });
    await osa(['tell application "System Events" to keystroke "v" using command down']);
    if (enter === true) await osa(['tell application "System Events" to key code 36']);
    setTimeout(() => { run('pbcopy', [], { input: previous }).catch(() => {}); }, 800);
    return { ok: true, app: target };
  },
  async media({ cmd }) {
    needMac();
    const verbs = { play: 'play', pause: 'pause', playpause: 'playpause', next: 'next track', previous: 'previous track' };
    if (!verbs[cmd]) throw Object.assign(new Error('Unknown media command'), { status: 400 });
    const running = await runningApps();
    const app = running.includes('Spotify') ? 'Spotify' : running.includes('Music') ? 'Music' : null;
    if (!app) throw Object.assign(new Error('Neither Spotify nor Music is open.'), { status: 404 });
    await osa([`tell application "${app}" to ${verbs[cmd]}`]); // both names and verbs come from fixed lists above
    return { ok: true, app };
  },
  async volume({ level, delta, mute }) {
    needMac();
    if (mute === true || mute === false) { await osa([`set volume output muted ${mute}`]); return { ok: true, muted: mute }; }
    let n = Number.isInteger(level) ? level : null;
    if (n === null && Number.isInteger(delta)) n = Number((await osa(['output volume of (get volume settings)'])).trim()) + delta;
    if (n === null) throw Object.assign(new Error('level or delta is required'), { status: 400 });
    n = Math.max(0, Math.min(100, Math.round(n)));
    await osa([`set volume output volume ${n}`]); // n is a validated integer
    return { ok: true, level: n };
  },
  async notify({ title, body }) {
    needMac();
    await osa(['on run argv', 'display notification (item 2 of argv) with title (item 1 of argv)', 'end run'], [str(title, 100) || 'J.A.R.V.I.S.', str(body, 400) || '']);
    return { ok: true };
  },
  async screenshot() {
    needMac();
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'jarvis-'));
    const file = path.join(dir, 'screen.jpg');
    try {
      await run('screencapture', ['-x', '-t', 'jpg', file], { timeout: 15000 });
      await run('sips', ['-Z', '1600', file]).catch(() => {});
      const data = (await fs.readFile(file)).toString('base64');
      return { ok: true, mime: 'image/jpeg', data };
    } finally {
      await fs.rm(dir, { recursive: true, force: true });
    }
  },
  async running() { return { ok: true, running: await runningApps() }; },
};

// ---------- HTTP ----------
function send(res, status, body, headers = {}) {
  const isBuf = Buffer.isBuffer(body);
  res.writeHead(status, { ...SECURITY_HEADERS, ...(isBuf ? {} : { 'content-type': 'application/json' }), ...headers });
  res.end(isBuf ? body : JSON.stringify(body));
}

async function readBody(req, limit = 64 * 1024) {
  const chunks = [];
  let size = 0;
  for await (const c of req) { size += c.length; if (size > limit) throw Object.assign(new Error('Body too large'), { status: 413 }); chunks.push(c); }
  return Buffer.concat(chunks);
}

async function viaHandler(mod, method, req, res, url) {
  const handler = (await import(pathToFileURL(path.join(ROOT, 'api', mod)).href))[method];
  if (!handler) return send(res, 405, { error: 'Method not allowed' });
  const body = method === 'POST' ? await readBody(req, 16 * 1024) : undefined;
  const r = await handler(new Request(`http://${HOST}:${PORT}${url.pathname}${url.search}`, { method, headers: { 'content-type': req.headers['content-type'] || '' }, body }));
  const buf = Buffer.from(await r.arrayBuffer());
  const headers = Object.fromEntries(r.headers.entries());
  return send(res, r.status, buf, headers);
}

async function serveStatic(res, url) {
  let rel = decodeURIComponent(url.pathname);
  if (rel === '/') rel = '/index.html';
  const file = path.resolve(ROOT, '.' + rel);
  if (!file.startsWith(ROOT + path.sep) || rel.split('/').some((p) => p.startsWith('.') && p !== '') || /^\/(?:node_modules|tests|companion)\//.test(rel)) return send(res, 404, { error: 'Not found' });
  try {
    const data = await fs.readFile(file);
    return send(res, 200, data, { 'content-type': MIME[path.extname(file)] || 'application/octet-stream', 'cache-control': 'no-cache' });
  } catch {
    return send(res, 404, { error: 'Not found' });
  }
}

const server = http.createServer(async (req, res) => {
  try {
    const host = (req.headers.host || '').toLowerCase();
    if (!ALLOWED_HOSTS.has(host)) return send(res, 421, { error: 'Unexpected Host header' });
    const origin = req.headers.origin;
    if (origin && !ALLOWED_ORIGINS.has(origin)) return send(res, 403, { error: 'Origin not allowed. Add it with JARVIS_ORIGINS=https://your-app.vercel.app' });
    const cors = origin ? { 'access-control-allow-origin': origin, vary: 'Origin' } : {};
    const url = new URL(req.url, `http://${host}`);

    if (req.method === 'OPTIONS') {
      return send(res, 204, Buffer.alloc(0), {
        ...cors, 'access-control-allow-methods': 'GET, POST', 'access-control-allow-headers': 'content-type', 'access-control-max-age': '600',
        ...(req.headers['access-control-request-private-network'] ? { 'access-control-allow-private-network': 'true' } : {}),
      });
    }

    if (url.pathname.startsWith('/bridge/')) {
      const action = url.pathname.slice(8);
      if (action === 'status' && req.method === 'GET') {
        return send(res, 200, { ok: true, version: 1, platform: process.platform, apps: await installedApps() }, { ...cors, 'cache-control': 'no-store' });
      }
      if (req.method !== 'POST' || !Object.hasOwn(ACTIONS, action)) return send(res, 404, { error: 'Unknown action' }, cors);
      if (!origin) return send(res, 403, { error: 'Missing Origin' });
      if (!(req.headers['content-type'] || '').startsWith('application/json')) return send(res, 415, { error: 'Content-Type must be application/json' }, cors);
      let body = {};
      try { const raw = (await readBody(req)).toString('utf8'); body = raw ? JSON.parse(raw) : {}; } catch (e) { return send(res, e.status || 400, { error: e.status ? e.message : 'Invalid JSON' }, cors); }
      if (!body || typeof body !== 'object' || Array.isArray(body)) return send(res, 400, { error: 'Body must be a JSON object' }, cors);
      const out = await ACTIONS[action](body);
      console.log(`${new Date().toLocaleTimeString()}  ${action}${out.app ? ' → ' + out.app : ''}`);
      return send(res, 200, out, { ...cors, 'cache-control': 'no-store' });
    }

    if (url.pathname === '/api/research') return viaHandler('research.js', req.method === 'GET' ? 'GET' : 'NONE', req, res, url);
    if (url.pathname === '/api/ics') return viaHandler('ics.js', req.method === 'POST' ? 'POST' : 'GET', req, res, url);
    if (req.method !== 'GET' && req.method !== 'HEAD') return send(res, 405, { error: 'Method not allowed' });
    return serveStatic(res, url);
  } catch (e) {
    const status = e.status || 500;
    const origin = req.headers.origin;
    send(res, status, { error: status === 500 ? 'Action failed: ' + e.message : e.message }, origin && ALLOWED_ORIGINS.has(origin) ? { 'access-control-allow-origin': origin, vary: 'Origin' } : {});
  }
});

server.listen(PORT, HOST, () => {
  console.log(`\n  J.A.R.V.I.S. companion online → http://${HOST}:${PORT}\n`);
  console.log(`  Allowed origins: ${[...ALLOWED_ORIGINS].join(', ')}`);
  if (MAC) console.log('  macOS will ask for Accessibility (typing) and Screen Recording (screenshots) permission the first time.\n');
  if (process.argv.includes('--open') && MAC) run('open', [`http://${HOST}:${PORT}/`]).catch(() => {});
});
