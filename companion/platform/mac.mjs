// macOS adapter: AppleScript (user text always passed as argv), screencapture, sips, pmset, networksetup.
import { execFile, spawn } from 'node:child_process';
import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';

export const name = 'macos';
export const nativeWake = false;

function run(cmd, args, { input, timeout = 10000 } = {}) {
  return new Promise((resolve, reject) => {
    const p = execFile(cmd, args, { timeout, maxBuffer: 32 * 1024 * 1024 }, (err, stdout, stderr) => {
      if (err) reject(new Error((stderr || err.message).toString().trim().split('\n').pop()));
      else resolve(stdout.toString());
    });
    if (input !== undefined) p.stdin.end(input);
  });
}
const osa = (lines, args = []) => run('osascript', [...lines.flatMap((l) => ['-e', l]), ...args]);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const tmpdir = () => fs.mkdtemp(path.join(os.tmpdir(), 'ev-'));

export async function installedApps() {
  const dirs = ['/Applications', '/Applications/Utilities', '/System/Applications', '/System/Applications/Utilities', path.join(os.homedir(), 'Applications')];
  const names = new Set(['Finder']);
  for (const d of dirs) { try { for (const f of await fs.readdir(d)) if (f.endsWith('.app')) names.add(f.slice(0, -4)); } catch { /* missing */ } }
  return [...names].sort();
}
export async function runningApps() {
  const installed = new Set(await installedApps());
  const out = await run('ps', ['-axo', 'comm=']);
  const names = new Set();
  for (const line of out.split('\n')) { const m = line.match(/\/([^/]+)\.app\/Contents\/MacOS\//); if (m && installed.has(m[1])) names.add(m[1]); }
  return [...names];
}
export const openApp = (app) => run('open', ['-a', app]);
export async function quitApp(app, { force = false } = {}) {
  if (force) { await run('pkill', ['-x', app]).catch(() => {}); return { closed: true, forced: true }; }
  await osa(['on run argv', 'tell application (item 1 of argv) to quit', 'end run'], [app]);
  return { closed: true };
}
export const say = (text) => run('say', [String(text).slice(0, 600)], { timeout: 60000 }).catch(() => {});
export const openUrl = (url) => run('open', [url]);

export async function frontmost() {
  const asn = (await run('lsappinfo', ['front'])).trim();
  const m = (await run('lsappinfo', ['info', '-only', 'name', asn])).match(/"LSDisplayName"="([^"]+)"/);
  return m ? { app: m[1] } : null;
}
export async function activate(target) {
  if (!target?.app || target.app === 'Google Chrome') return;
  await osa(['on run argv', 'tell application (item 1 of argv) to activate', 'end run'], [target.app]);
  await sleep(350);
}
async function withClipboard(fn) {
  const previous = await run('pbpaste', []).catch(() => '');
  try { return await fn(); } finally { setTimeout(() => { run('pbcopy', [], { input: previous }).catch(() => {}); }, 700); }
}
export async function typeText(text, { target, enter } = {}) {
  await activate(target);
  await withClipboard(async () => {
    await run('pbcopy', [], { input: text });
    await osa(['tell application "System Events" to keystroke "v" using command down']);
    if (enter) await osa(['tell application "System Events" to key code 36']);
  });
}
export async function copySelection(target) {
  await activate(target);
  return withClipboard(async () => {
    const marker = '\u2063ev' + Date.now();
    await run('pbcopy', [], { input: marker });
    await osa(['tell application "System Events" to keystroke "c" using command down']);
    await sleep(280);
    const text = await run('pbpaste', []);
    return text === marker ? '' : text;
  });
}
export async function media(cmd) {
  const verbs = { play: 'play', pause: 'pause', next: 'next track', previous: 'previous track' };
  const running = await runningApps();
  const app = running.includes('Spotify') ? 'Spotify' : running.includes('Music') ? 'Music' : null;
  if (!app) throw Object.assign(new Error('Neither Spotify nor Music is open.'), { status: 404 });
  await osa([`tell application "${app}" to ${verbs[cmd]}`]); // app and verb come from fixed lists
  return { app };
}
export async function volume({ level, delta, mute }) {
  if (mute === true || mute === false) { await osa([`set volume output muted ${mute}`]); return { muted: mute }; }
  let n = Number.isInteger(level) ? level : Number((await osa(['output volume of (get volume settings)'])).trim()) + delta;
  n = Math.max(0, Math.min(100, Math.round(n)));
  await osa([`set volume output volume ${n}`]);
  return { level: n };
}
export const notify = (title, body) => osa(['on run argv', 'display notification (item 2 of argv) with title (item 1 of argv)', 'end run'], [title, body]);

async function toJpeg(file) {
  await run('sips', ['-s', 'format', 'jpeg', '-Z', '1600', file, '--out', file + '.jpg']).catch(() => {});
  const out = await fs.readFile(file + '.jpg').catch(() => fs.readFile(file));
  return { mime: 'image/jpeg', data: out.toString('base64') };
}
export async function screenshot() {
  const dir = await tmpdir();
  try { const f = path.join(dir, 's.png'); await run('screencapture', ['-x', f], { timeout: 15000 }); return await toJpeg(f); } finally { await fs.rm(dir, { recursive: true, force: true }); }
}
export async function captureRegion() {
  const dir = await tmpdir();
  try {
    const f = path.join(dir, 'r.png');
    await run('screencapture', ['-i', '-x', f], { timeout: 90000 });
    await fs.access(f).catch(() => { throw Object.assign(new Error('Capture cancelled.'), { status: 409 }); });
    return await toJpeg(f);
  } finally { await fs.rm(dir, { recursive: true, force: true }); }
}
export async function screenshotDirs() {
  const d = (await run('defaults', ['read', 'com.apple.screencapture', 'location']).catch(() => '')).trim().replace(/^~/, os.homedir());
  return [d || path.join(os.homedir(), 'Desktop')];
}
export async function imageFileToJpeg(src) {
  const dir = await tmpdir();
  try { const f = path.join(dir, 'x' + path.extname(src)); await fs.copyFile(src, f); return await toJpeg(f); } finally { await fs.rm(dir, { recursive: true, force: true }); }
}
export async function clipboardImage(pngFile) {
  await osa(['on run argv', 'set the clipboard to (read (POSIX file (item 1 of argv)) as «class PNGf»)', 'end run'], [pngFile]);
}
export const toPng = (src, dst) => run('sips', ['-s', 'format', 'png', src, '--out', dst]);

const PANES = [
  [/wi-?fi|wireless/, 'com.apple.wifi-settings-extension'], [/bluetooth/, 'com.apple.BluetoothSettings'], [/network|internet|vpn/, 'com.apple.Network-Settings.extension'],
  [/sound|audio|volume|speaker/, 'com.apple.Sound-Settings.extension'], [/display|monitor|brightness|resolution|night/, 'com.apple.Displays-Settings.extension'],
  [/battery|energy|power/, 'com.apple.Battery-Settings.extension'], [/notification/, 'com.apple.Notifications-Settings.extension'], [/focus|do not disturb|dnd/, 'com.apple.Focus-Settings.extension'],
  [/keyboard|shortcut/, 'com.apple.Keyboard-Settings.extension'], [/trackpad|touchpad/, 'com.apple.Trackpad-Settings.extension'], [/mouse/, 'com.apple.Mouse-Settings.extension'],
  [/microphone|mic/, 'com.apple.settings.PrivacySecurity.extension?Privacy_Microphone'], [/screen record|screen capture/, 'com.apple.settings.PrivacySecurity.extension?Privacy_ScreenCapture'],
  [/privacy|security|permission/, 'com.apple.settings.PrivacySecurity.extension'], [/accessibility/, 'com.apple.Accessibility-Settings.extension'],
  [/appearance|dark mode|theme|colou?r/, 'com.apple.Appearance-Settings.extension'], [/wallpaper|background/, 'com.apple.Wallpaper-Settings.extension'],
  [/dock|desktop|menu bar/, 'com.apple.Desktop-Settings.extension'], [/lock screen|screen saver/, 'com.apple.Lock-Screen-Settings.extension'],
  [/user|account|login/, 'com.apple.Users-Groups-Settings.extension'], [/update/, 'com.apple.Software-Update-Settings.extension'], [/storage|disk/, 'com.apple.settings.Storage'],
  [/date|time|clock/, 'com.apple.Date-Time-Settings.extension'], [/general|about|system/, 'com.apple.systempreferences.GeneralSettings'],
];
export async function openSettings(pane) {
  const id = (PANES.find(([re]) => re.test(pane)) || [])[1];
  await run('open', [id ? 'x-apple.systempreferences:' + id : '/System/Applications/System Settings.app']);
  return { pane: id ? pane : 'System Settings' };
}

async function wifiDevice() {
  const out = await run('networksetup', ['-listallhardwareports']);
  return (out.match(/Hardware Port: Wi-Fi\s*\nDevice: (\w+)/) || [])[1] || 'en0';
}
export async function system(cmd, value) {
  if (cmd === 'dark') { const v = value === 'toggle' ? 'not dark mode' : value === true ? 'true' : 'false'; return osa([`tell application "System Events" to tell appearance preferences to set dark mode to ${v}`]); }
  if (cmd === 'wifi') return run('networksetup', ['-setairportpower', await wifiDevice(), value ? 'on' : 'off']);
  if (cmd === 'lock') return run('pmset', ['displaysleepnow']);
  if (cmd === 'sleep') { setTimeout(() => run('pmset', ['sleepnow']).catch(() => {}), 1500); return; }
  throw Object.assign(new Error('Unknown system command'), { status: 400 });
}
export async function battery() {
  const out = await run('pmset', ['-g', 'batt']);
  const m = out.match(/(\d+)%;\s*([^;]+);\s*([^\n]*)/);
  return { level: m ? +m[1] : null, charging: m ? /charg|AC/i.test(m[2]) && !/discharging/i.test(m[2]) : null, state: m ? m[2].trim() : null, remaining: m ? m[3].replace(/present: true/, '').trim() : null };
}
export function launchWindow(url) {
  spawn('open', ['-na', 'Google Chrome', '--args', '--app=' + url], { detached: true, stdio: 'ignore' }).unref();
}
export async function focusWindow() {
  await osa(['tell application "Google Chrome" to activate']).catch(() => {});
  return true;
}
export function startWake() { return null; } // macOS: "Hey EV" runs inside the EV window instead
