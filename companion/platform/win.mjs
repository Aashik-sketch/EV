// Windows 10/11 adapter.
// Speed: one persistent PowerShell process compiles the Win32 helper once and runs every action (about 50 ms instead
// of 1-2 s per action); it exits after 10 idle minutes. Safety: scripts are fixed; values you say travel as
// environment variables (EV_A1…), never inside script text.
// Apps: Start menu (Get-StartApps, includes Store apps), App Paths registry, desktop shortcuts and built-in tools.
import { execFile, spawn } from 'node:child_process';
import fs from 'node:fs/promises';
import { existsSync } from 'node:fs';
import path from 'node:path';
import os from 'node:os';

export const name = 'windows';
export const nativeWake = true;
export const dumped = [];

const CSHARP = `using System; using System.Runtime.InteropServices; using System.Text;
public static class EvW {
  [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
  [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr h, out uint p);
  [DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr h);
  [DllImport("user32.dll")] public static extern bool ShowWindow(IntPtr h, int c);
  [DllImport("user32.dll")] public static extern bool IsIconic(IntPtr h);
  [DllImport("user32.dll")] public static extern bool SetProcessDPIAware();
  [DllImport("user32.dll")] public static extern uint GetClipboardSequenceNumber();
  [DllImport("user32.dll")] public static extern void keybd_event(byte vk, byte scan, uint flags, UIntPtr extra);
  [DllImport("user32.dll")] public static extern bool PostMessage(IntPtr h, uint m, IntPtr w, IntPtr l);
  public delegate bool EnumProc(IntPtr h, IntPtr l);
  [DllImport("user32.dll")] public static extern bool EnumWindows(EnumProc cb, IntPtr l);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] public static extern int GetWindowText(IntPtr h, StringBuilder s, int n);
  [DllImport("user32.dll")] public static extern bool IsWindowVisible(IntPtr h);
  [DllImport("user32.dll")] public static extern IntPtr GetWindow(IntPtr h, uint cmd);
  public static void Key(byte vk) { keybd_event(vk, 0, 0, UIntPtr.Zero); keybd_event(vk, 0, 2, UIntPtr.Zero); }
  public static void Focus(IntPtr h) { if (IsIconic(h)) ShowWindow(h, 9); keybd_event(0x12, 0, 0, UIntPtr.Zero); SetForegroundWindow(h); keybd_event(0x12, 0, 2, UIntPtr.Zero); }
  public static void Close(IntPtr h) { PostMessage(h, 0x0010, IntPtr.Zero, IntPtr.Zero); }
  public static void AltTab() { keybd_event(0x12, 0, 0, UIntPtr.Zero); keybd_event(0x09, 0, 0, UIntPtr.Zero); keybd_event(0x09, 0, 2, UIntPtr.Zero); keybd_event(0x12, 0, 2, UIntPtr.Zero); }
  // Visible, titled, top-level windows: "hwnd<TAB>pid<TAB>title" lines.
  public static string Windows() {
    var sb = new StringBuilder();
    EnumWindows(delegate (IntPtr h, IntPtr l) {
      if (!IsWindowVisible(h) || GetWindow(h, 4) != IntPtr.Zero) return true;
      var t = new StringBuilder(512); GetWindowText(h, t, 512);
      if (t.Length == 0) return true;
      uint p; GetWindowThreadProcessId(h, out p);
      sb.Append(h.ToInt64()).Append('\\t').Append(p).Append('\\t').Append(t.ToString().Replace('\\t', ' ').Replace('\\n', ' ')).Append('\\n');
      return true;
    }, IntPtr.Zero);
    return sb.ToString();
  }
  public static IntPtr FindTitle(string want) {
    IntPtr found = IntPtr.Zero;
    EnumWindows(delegate (IntPtr h, IntPtr l) { if (!IsWindowVisible(h)) return true; var t = new StringBuilder(256); GetWindowText(h, t, 256); if (t.ToString() == want) { found = h; return false; } return true; }, IntPtr.Zero);
    return found;
  }
}`;
const USER32 = `if (-not ('EvW' -as [type])) { Add-Type -TypeDefinition @'\n${CSHARP}\n'@ }\n`;
const FORMS = 'Add-Type -AssemblyName System.Windows.Forms;Add-Type -AssemblyName System.Drawing;';
const PRELUDE = "$ErrorActionPreference='Stop';[Console]::OutputEncoding=[System.Text.Encoding]::UTF8;";

// ---------- persistent PowerShell host ----------
const HOST_LOOP = PRELUDE + `[Console]::InputEncoding=[System.Text.Encoding]::UTF8;${FORMS}
while ($true) {
  $line = [Console]::In.ReadLine()
  if ($null -eq $line) { break }
  $req = $line | ConvertFrom-Json
  $res = [ordered]@{ id = $req.id }
  $names = @()
  try {
    foreach ($p in $req.env.PSObject.Properties) { [Environment]::SetEnvironmentVariable($p.Name, [string]$p.Value); $names += $p.Name }
    $code = [System.Text.Encoding]::UTF8.GetString([Convert]::FromBase64String($req.s))
    $out = & ([ScriptBlock]::Create($code)) | Out-String
    $res.ok = $true; $res.out = $out.Trim()
  } catch { $res.ok = $false; $res.err = $_.Exception.Message }
  finally { foreach ($n in $names) { [Environment]::SetEnvironmentVariable($n, $null) } }
  [Console]::Out.WriteLine(($res | ConvertTo-Json -Compress))
  [Console]::Out.Flush()
}`;
let host = null;
function startHost() {
  const enc = Buffer.from(HOST_LOOP, 'utf16le').toString('base64');
  const child = spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-EncodedCommand', enc], { windowsHide: true });
  const h = { child, seq: 0, waiting: new Map(), buf: '', idle: null };
  child.stdout.on('data', (d) => {
    h.buf += d.toString('utf8');
    let i;
    while ((i = h.buf.indexOf('\n')) >= 0) {
      const line = h.buf.slice(0, i).trim();
      h.buf = h.buf.slice(i + 1);
      if (!line.startsWith('{')) continue;
      let r; try { r = JSON.parse(line); } catch { continue; }
      const w = h.waiting.get(r.id);
      if (!w) continue;
      h.waiting.delete(r.id);
      clearTimeout(w.timer);
      r.ok ? w.resolve(r.out || '') : w.reject(new Error(r.err || 'PowerShell error'));
    }
  });
  child.on('exit', () => { for (const w of h.waiting.values()) w.reject(new Error('PowerShell host stopped')); if (host === h) host = null; });
  child.stdin.on('error', () => {});
  return h;
}
function viaHost(script, env, timeout) {
  host ||= startHost();
  const h = host;
  clearTimeout(h.idle);
  h.idle = setTimeout(() => { try { h.child.kill(); } catch { /* gone */ } }, 10 * 60e3);
  return new Promise((resolve, reject) => {
    const id = ++h.seq;
    const timer = setTimeout(() => { h.waiting.delete(id); try { h.child.kill(); } catch { /* gone */ } reject(new Error('Windows action timed out')); }, timeout);
    h.waiting.set(id, { resolve, reject, timer });
    h.child.stdin.write(JSON.stringify({ id, s: Buffer.from(script, 'utf8').toString('base64'), env }) + '\n');
  });
}
// Separate process for long-running scripts. Loads Forms/Drawing like the host does, so scripts behave the same in both.
function spawnPs(script, env, timeout) {
  const enc = Buffer.from(PRELUDE + FORMS + script, 'utf16le').toString('base64');
  return new Promise((resolve, reject) => {
    execFile('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-EncodedCommand', enc], { timeout, windowsHide: true, maxBuffer: 64 * 1024 * 1024, env: { ...process.env, ...env } },
      (err, stdout, stderr) => (err ? reject(new Error((stderr || err.message).toString().trim().split('\n').pop())) : resolve(stdout.toString().trim())));
  });
}
// Runs a fixed script. `own: true` for long-running scripts that must not block the shared host.
function ps(script, env = {}, { timeout = 20000, own = false } = {}) {
  if (process.env.EV_PS_DUMP) { dumped.push({ script: PRELUDE + FORMS + script, env }); return Promise.resolve(process.env.EV_PS_DUMP_REPLY || ''); }
  if (own || process.env.EV_PS_NOHOST) return spawnPs(script, env, timeout);
  return viaHost(script, env, timeout).catch((e) => (/host stopped/.test(e.message) ? viaHost(script, env, timeout) : Promise.reject(e)));
}
const json = (s) => { try { const v = JSON.parse(s || 'null'); return Array.isArray(v) ? v : v == null ? [] : [v]; } catch { return []; } };
const tmpdir = () => fs.mkdtemp(path.join(os.tmpdir(), 'ev-'));
const explorer = (arg) => new Promise((r) => execFile('explorer.exe', [arg], { windowsHide: true }, () => r()));

// ---------- apps ----------
// Built-in tools that people ask for by name; used when the Start menu does not list them.
const BUILTIN = {
  'Task Manager': ['exe', 'taskmgr.exe'], 'Control Panel': ['exe', 'control.exe'], 'Command Prompt': ['exe', 'cmd.exe'], 'Windows PowerShell': ['exe', 'powershell.exe'],
  'Terminal': ['exe', 'wt.exe'], 'Notepad': ['exe', 'notepad.exe'], 'Paint': ['exe', 'mspaint.exe'], 'File Explorer': ['exe', 'explorer.exe'], 'Registry Editor': ['exe', 'regedit.exe'],
  'Device Manager': ['exe', 'devmgmt.msc'], 'Disk Management': ['exe', 'diskmgmt.msc'], 'Services': ['exe', 'services.msc'], 'Character Map': ['exe', 'charmap.exe'],
  'Settings': ['uri', 'ms-settings:'], 'Calculator': ['uri', 'calculator:'], 'Microsoft Store': ['uri', 'ms-windows-store:'], 'Camera': ['uri', 'microsoft.windows.camera:'],
  'Clock': ['uri', 'ms-clock:'], 'Photos': ['uri', 'ms-photos:'], 'Snipping Tool': ['uri', 'ms-screenclip:'], 'Maps': ['uri', 'bingmaps:'], 'Weather': ['uri', 'bingweather:'],
  'Xbox': ['uri', 'xbox:'], 'Get Help': ['uri', 'ms-contact-support:'], 'Feedback Hub': ['uri', 'feedback-hub:'],
};
const FRIENDLY_EXE = { winword: 'Word', excel: 'Excel', powerpnt: 'PowerPoint', outlook: 'Outlook', onenote: 'OneNote', msedge: 'Microsoft Edge', chrome: 'Google Chrome', firefox: 'Firefox', 'code': 'Visual Studio Code', spotify: 'Spotify', vlc: 'VLC media player', acrord32: 'Adobe Acrobat Reader', acrobat: 'Adobe Acrobat', msteams: 'Microsoft Teams', zoom: 'Zoom', telegram: 'Telegram', discord: 'Discord', whatsapp: 'WhatsApp', notepad: 'Notepad', wordpad: 'WordPad', mspaint: 'Paint', obs64: 'OBS Studio', steam: 'Steam' };

let apps = { at: 0, map: new Map() }, loading = null;
const SCAN = `$out = New-Object System.Collections.Generic.List[object]
try { foreach ($a in Get-StartApps) { if ($a.Name -and $a.AppID) { $out.Add([pscustomobject]@{ n = $a.Name; k = 'appid'; v = $a.AppID }) } } } catch {}
foreach ($root in @('HKLM:\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\App Paths', 'HKCU:\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\App Paths')) {
  try { foreach ($k in Get-ChildItem $root -ErrorAction SilentlyContinue) { if ($k.PSChildName -like '*.exe') { $out.Add([pscustomobject]@{ n = $k.PSChildName; k = 'apppath'; v = $k.PSChildName }) } } } catch {}
}
foreach ($d in @([Environment]::GetFolderPath('Desktop'), [Environment]::GetFolderPath('CommonDesktopDirectory'))) {
  try { foreach ($f in Get-ChildItem -Path $d -Filter *.lnk -ErrorAction SilentlyContinue) { $out.Add([pscustomobject]@{ n = $f.BaseName; k = 'lnk'; v = $f.FullName }) } } catch {}
}
$out | ConvertTo-Json -Compress`;

async function scan() {
  const map = new Map();
  for (const x of json(await ps(SCAN, {}, { timeout: 45000 }))) {
    if (!x?.n) continue;
    if (x.k === 'apppath') {
      const base = x.n.replace(/\.exe$/i, '').toLowerCase();
      const label = FRIENDLY_EXE[base] || x.n.replace(/\.exe$/i, '');
      if (!map.has(label)) map.set(label, { kind: 'exe', value: x.v });
      continue;
    }
    if (!map.has(x.n)) map.set(x.n, { kind: x.k, value: x.v });
  }
  for (const [n, [kind, value]] of Object.entries(BUILTIN)) if (!map.has(n)) map.set(n, { kind, value });
  apps = { at: Date.now(), map };
  return map;
}
export async function installedApps() {
  if (Date.now() - apps.at > 120e3 || !apps.map.size) { loading ||= scan().finally(() => { loading = null; }); await loading; }
  return [...apps.map.keys()].sort();
}
const DESKTOPS = () => [path.join(os.homedir(), 'Desktop'), path.join(os.homedir(), 'OneDrive', 'Desktop'), path.join(process.env.PUBLIC || 'C:\\Users\\Public', 'Desktop')].map((d) => d.toLowerCase());
export async function openApp(app) {
  if (!apps.map.size) await installedApps();
  const e = apps.map.get(app);
  if (!e) throw Object.assign(new Error(`"${app}" is not installed.`), { status: 404 });
  if (e.kind === 'appid') return explorer('shell:AppsFolder\\' + e.value);
  if (e.kind === 'uri') return explorer(e.value);
  if (e.kind === 'lnk') {
    if (!DESKTOPS().some((d) => e.value.toLowerCase().startsWith(d)) || !/\.lnk$/i.test(e.value)) throw Object.assign(new Error('Shortcut outside the desktop'), { status: 400 });
    return ps('Start-Process -FilePath $env:EV_A1', { EV_A1: e.value });
  }
  if (e.kind === 'exe') { if (!/^[\w .-]+\.(?:exe|msc)$/i.test(e.value)) throw Object.assign(new Error('Invalid program'), { status: 400 }); return ps('Start-Process -FilePath $env:EV_A1', { EV_A1: e.value }); }
}

// ---------- running apps and closing ----------
const PROCS = `$w = [EvW]::Windows() -split "\`n" | Where-Object { $_ }
$byPid = @{}; foreach ($p in Get-Process) { $byPid[[int]$p.Id] = $p }
$w | ForEach-Object { $f = $_ -split "\`t", 3; $p = $byPid[[int]$f[1]]; if ($p) { $d = ''; try { $d = $p.Description } catch {}; [pscustomobject]@{ h = $f[0]; pid = [int]$f[1]; proc = $p.ProcessName; desc = $d; title = $f[2] } } } | ConvertTo-Json -Compress`;
const SHELL = new Set(['explorer', 'textinputhost', 'shellexperiencehost', 'searchhost', 'startmenuexperiencehost', 'applicationframehost', 'systemsettings', 'lockapp', 'dwm']);
const CRITICAL = new Set(['explorer', 'dwm', 'winlogon', 'csrss', 'lsass', 'services', 'svchost', 'smss', 'wininit', 'system', 'fontdrvhost', 'sihost', 'ctfmon', 'powershell', 'node', 'conhost']);
let running = { at: 0, list: [] };
export async function windows() {
  if (Date.now() - running.at < 3000) return running.list;
  const list = json(await ps(USER32 + PROCS)).map((w) => {
    const titleApp = (w.title.split(/\s+[-—–]\s+/).pop() || '').trim();
    const name = w.proc === 'ApplicationFrameHost' || !w.desc ? (w.proc === 'ApplicationFrameHost' ? w.title : titleApp || w.proc) : w.desc;
    return { ...w, name, titleApp };
  });
  running = { at: Date.now(), list };
  return list;
}
export async function runningApps() {
  const list = await windows();
  const names = new Set();
  for (const w of list) { names.add(w.name); if (w.titleApp && w.titleApp.length < 40) names.add(w.titleApp); if (!SHELL.has(w.proc.toLowerCase())) names.add(w.proc); }
  return [...names].filter(Boolean);
}
// Graceful close of every window of the app; `force` ends the process (for apps that hide in the tray).
export async function quitApp(app, { force = false } = {}) {
  const list = await windows();
  const low = String(app).toLowerCase();
  const hits = list.filter((w) => [w.name, w.titleApp, w.proc, w.desc].some((x) => String(x || '').toLowerCase() === low));
  if (!hits.length) throw Object.assign(new Error(`"${app}" is not running.`), { status: 404 });
  running.at = 0;
  const procs = [...new Set(hits.map((h) => h.proc))];
  if (force) {
    const bad = procs.find((p) => CRITICAL.has(p.toLowerCase()) || p === 'ApplicationFrameHost');
    if (bad) throw Object.assign(new Error(`EV will not force-close ${bad}; it is part of Windows.`), { status: 400 });
    for (const p of procs) await ps('Stop-Process -Name $env:EV_A1 -ErrorAction SilentlyContinue', { EV_A1: p });
    return { closed: true, forced: true };
  }
  for (const h of hits) await ps(USER32 + '[EvW]::Close([IntPtr][int64]$env:EV_A1)', { EV_A1: String(h.h) });
  await new Promise((r) => setTimeout(r, 1800));
  running.at = 0;
  const still = (await windows()).filter((w) => hits.some((h) => h.h === w.h)).length;
  const backgroundLeft = !still && procs.some((p) => p !== 'ApplicationFrameHost') ? (await ps('Get-Process -Name $env:EV_A1 -ErrorAction SilentlyContinue | Measure-Object | Select-Object -ExpandProperty Count', { EV_A1: procs[0] }).catch(() => '0')) !== '0' : false;
  return { closed: !still, stillRunning: still > 0 || backgroundLeft, inTray: !still && backgroundLeft };
}
export const openUrl = (url) => ps('Start-Process -FilePath $env:EV_A1', { EV_A1: url });

export async function frontmost() {
  const out = await ps(USER32 + "$h=[EvW]::GetForegroundWindow();$p=0;[void][EvW]::GetWindowThreadProcessId($h,[ref]$p);$pr=Get-Process -Id $p;$d='';try{$d=$pr.Description}catch{};[pscustomobject]@{ hwnd=[string][int64]$h; app=$(if($d){$d}else{$pr.ProcessName}); proc=$pr.ProcessName } | ConvertTo-Json -Compress");
  return json(out)[0] || null;
}
const BROWSERS = /^(?:chrome|msedge)$/i;
export async function activate(target) {
  if (!target?.hwnd || BROWSERS.test(target.proc || '')) return;
  await ps(USER32 + '[EvW]::Focus([IntPtr][int64]$env:EV_A1);Start-Sleep -Milliseconds 300', { EV_A1: String(target.hwnd) });
}
export async function typeText(text, { target, enter } = {}) {
  await ps(USER32 + `$prev=$null;try{$prev=Get-Clipboard -Raw}catch{}
if($env:EV_A2){[EvW]::Focus([IntPtr][int64]$env:EV_A2);Start-Sleep -Milliseconds 300}elseif($env:EV_A4 -eq '1'){[EvW]::AltTab();Start-Sleep -Milliseconds 450}
Set-Clipboard -Value $env:EV_A1;Start-Sleep -Milliseconds 120;[System.Windows.Forms.SendKeys]::SendWait('^v')
if($env:EV_A3 -eq '1'){[System.Windows.Forms.SendKeys]::SendWait('{ENTER}')}
Start-Sleep -Milliseconds 600;if($prev){Set-Clipboard -Value $prev}`, { EV_A1: text, EV_A2: target?.hwnd && !BROWSERS.test(target.proc || '') ? String(target.hwnd) : '', EV_A3: enter ? '1' : '', EV_A4: target ? '' : '1' });
}
export async function copySelection(target) {
  return ps(USER32 + `$prev=$null;try{$prev=Get-Clipboard -Raw}catch{}
if($env:EV_A1){[EvW]::Focus([IntPtr][int64]$env:EV_A1);Start-Sleep -Milliseconds 300}
$m='ev'+[guid]::NewGuid();Set-Clipboard -Value $m;[System.Windows.Forms.SendKeys]::SendWait('^c');Start-Sleep -Milliseconds 300
$t=Get-Clipboard -Raw;if($prev){Set-Clipboard -Value $prev};if($t -ne $m){$t}`, { EV_A1: target?.hwnd ? String(target.hwnd) : '' });
}
const VK = { play: 0xb3, pause: 0xb3, next: 0xb0, previous: 0xb1, up: 0xaf, down: 0xae, mute: 0xad };
export async function media(cmd) { await ps(USER32 + `[EvW]::Key(${VK[cmd]})`); return { app: null }; }
export async function volume({ level, delta, mute }) {
  if (mute === true || mute === false) { await ps(USER32 + `[EvW]::Key(${VK.mute})`); return { muted: mute }; }
  const down = Number.isInteger(level) ? 50 : delta < 0 ? Math.round(-delta / 2) : 0;
  const up = Number.isInteger(level) ? Math.round(Math.max(0, Math.min(100, level)) / 2) : delta > 0 ? Math.round(delta / 2) : 0;
  const steps = [];
  if (down) steps.push(`1..${down}|%{[EvW]::Key(${VK.down})}`);
  if (up) steps.push(`1..${up}|%{[EvW]::Key(${VK.up})}`);
  if (steps.length) await ps(USER32 + steps.join(';'));
  return { level: Number.isInteger(level) ? Math.max(0, Math.min(100, level)) : null };
}
export function notify(title, body) {
  ps("$n=New-Object System.Windows.Forms.NotifyIcon;$n.Icon=[System.Drawing.SystemIcons]::Information;$n.Visible=$true;$n.BalloonTipTitle=$env:EV_A1;$n.BalloonTipText=$env:EV_A2;$n.ShowBalloonTip(6000);Start-Sleep -Seconds 7;$n.Dispose()", { EV_A1: title, EV_A2: body }, { own: true }).catch(() => {});
}
// Speaks with the Windows voice (used when the EV window is closed).
export const say = (text) => ps('Add-Type -AssemblyName System.Speech;$s=New-Object System.Speech.Synthesis.SpeechSynthesizer;$s.Rate=1;$s.Speak($env:EV_A1);$s.Dispose()', { EV_A1: String(text).slice(0, 600) }, { own: true, timeout: 60000 }).catch(() => {});

const SAVE_JPEG = "$s=[Math]::Min(1.0,1600/[Math]::Max($img.Width,$img.Height));$w=[int]($img.Width*$s);$h=[int]($img.Height*$s);$o=New-Object System.Drawing.Bitmap $w,$h;$g=[System.Drawing.Graphics]::FromImage($o);$g.InterpolationMode='HighQualityBicubic';$g.DrawImage($img,0,0,$w,$h);$o.Save($env:EV_A1,[System.Drawing.Imaging.ImageFormat]::Jpeg);$g.Dispose();$o.Dispose();$img.Dispose();";
async function readJpeg(fn) {
  const dir = await tmpdir();
  try { const f = path.join(dir, 'x.jpg'); const r = await fn(f); if (r === 'cancel') throw Object.assign(new Error('Capture cancelled.'), { status: 409 }); return { mime: 'image/jpeg', data: (await fs.readFile(f)).toString('base64') }; } finally { await fs.rm(dir, { recursive: true, force: true }); }
}
export const screenshot = () => readJpeg((f) => ps(USER32 + "[void][EvW]::SetProcessDPIAware();$b=[System.Windows.Forms.SystemInformation]::VirtualScreen;$img=New-Object System.Drawing.Bitmap $b.Width,$b.Height;$gr=[System.Drawing.Graphics]::FromImage($img);$gr.CopyFromScreen($b.Left,$b.Top,0,0,$img.Size);$gr.Dispose();" + SAVE_JPEG, { EV_A1: f }));
export const captureRegion = () => readJpeg((f) => ps(USER32 + FORMS + "$s0=[EvW]::GetClipboardSequenceNumber();Start-Process 'ms-screenclip:';$end=(Get-Date).AddSeconds(60);$r='cancel';while((Get-Date) -lt $end){Start-Sleep -Milliseconds 300;if([EvW]::GetClipboardSequenceNumber() -ne $s0 -and [System.Windows.Forms.Clipboard]::ContainsImage()){$img=[System.Windows.Forms.Clipboard]::GetImage();" + SAVE_JPEG + "$r='ok';break}};$r", { EV_A1: f }, { timeout: 70000, own: true }));
export async function screenshotDirs() {
  const h = os.homedir();
  return [path.join(h, 'Pictures', 'Screenshots'), path.join(h, 'OneDrive', 'Pictures', 'Screenshots'), path.join(h, 'Desktop')];
}
export const imageFileToJpeg = (src) => readJpeg((f) => ps('$img=[System.Drawing.Image]::FromFile($env:EV_A2);' + SAVE_JPEG, { EV_A1: f, EV_A2: src }));
export const clipboardImage = (pngFile) => ps('$i=[System.Drawing.Image]::FromFile($env:EV_A1);[System.Windows.Forms.Clipboard]::SetImage($i);$i.Dispose()', { EV_A1: pngFile });
export const toPng = (src, dst) => ps('$i=[System.Drawing.Image]::FromFile($env:EV_A1);$i.Save($env:EV_A2,[System.Drawing.Imaging.ImageFormat]::Png);$i.Dispose()', { EV_A1: src, EV_A2: dst });

const PANES = [
  [/wi-?fi|wireless/, 'ms-settings:network-wifi'], [/bluetooth|devices/, 'ms-settings:bluetooth'], [/vpn/, 'ms-settings:network-vpn'], [/hotspot/, 'ms-settings:network-mobilehotspot'], [/network|internet/, 'ms-settings:network-status'],
  [/sound|audio|volume|speaker/, 'ms-settings:sound'], [/display|monitor|brightness|resolution|night/, 'ms-settings:display'], [/battery|energy saver|battery saver/, 'ms-settings:batterysaver'],
  [/power|sleep/, 'ms-settings:powersleep'], [/notification/, 'ms-settings:notifications'], [/focus|do not disturb|dnd/, 'ms-settings:quiethours'],
  [/keyboard|typing/, 'ms-settings:typing'], [/touchpad|trackpad/, 'ms-settings:devices-touchpad'], [/mouse/, 'ms-settings:mousetouchpad'], [/pen|stylus/, 'ms-settings:pen'],
  [/microphone|mic/, 'ms-settings:privacy-microphone'], [/camera|webcam/, 'ms-settings:privacy-webcam'], [/location/, 'ms-settings:privacy-location'], [/privacy|security|permission/, 'ms-settings:privacy'],
  [/windows security|defender|antivirus|virus/, 'windowsdefender:'], [/accessibility|ease of access/, 'ms-settings:easeofaccess'], [/dark mode|appearance|theme|colou?r/, 'ms-settings:colors'],
  [/wallpaper|background|personali/, 'ms-settings:personalization-background'], [/taskbar/, 'ms-settings:taskbar'], [/start menu|start/, 'ms-settings:personalization-start'], [/lock screen/, 'ms-settings:lockscreen'],
  [/account|user|sign-?in|password/, 'ms-settings:signinoptions'], [/update/, 'ms-settings:windowsupdate'], [/storage|disk/, 'ms-settings:storagesense'], [/default app/, 'ms-settings:defaultapps'],
  [/startup/, 'ms-settings:startupapps'], [/app/, 'ms-settings:appsfeatures'], [/date|time|clock/, 'ms-settings:dateandtime'], [/language|region/, 'ms-settings:regionlanguage'],
  [/speech|voice/, 'ms-settings:speech'], [/printer/, 'ms-settings:printers'], [/projector|project|cast/, 'ms-settings:project'], [/general|about|system/, 'ms-settings:about'],
];
export async function openSettings(pane) {
  const uri = (PANES.find(([re]) => re.test(pane)) || [])[1];
  await explorer(uri || 'ms-settings:');
  return { pane: uri ? pane : 'Settings' };
}
const regRun = (args) => new Promise((res, rej) => execFile('reg', args, { windowsHide: true }, (e, out) => (e ? rej(e) : res(String(out)))));
export async function system(cmd, value) {
  if (cmd === 'dark') {
    const key = 'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Themes\\Personalize';
    let dark = value;
    if (value === 'toggle') dark = /AppsUseLightTheme\s+REG_DWORD\s+0x1/.test(await regRun(['query', key, '/v', 'AppsUseLightTheme']).catch(() => ''));
    for (const v of ['AppsUseLightTheme', 'SystemUsesLightTheme']) await regRun(['add', key, '/v', v, '/t', 'REG_DWORD', '/d', dark ? '0' : '1', '/f']);
    return;
  }
  if (cmd === 'wifi') {
    if (!value) return new Promise((r) => execFile('netsh', ['wlan', 'disconnect'], { windowsHide: true }, () => r()));
    const out = await new Promise((r) => execFile('netsh', ['wlan', 'show', 'profiles'], { windowsHide: true }, (e, o) => r(String(o || ''))));
    const prof = (out.match(/All User Profile\s*:\s*(.+)/) || [])[1]?.trim();
    if (!prof) return explorer('ms-settings:network-wifi');
    return new Promise((r) => execFile('netsh', ['wlan', 'connect', 'name=' + prof], { windowsHide: true }, () => r()));
  }
  if (cmd === 'lock') return new Promise((r) => execFile('rundll32.exe', ['user32.dll,LockWorkStation'], () => r()));
  if (cmd === 'sleep') { setTimeout(() => execFile('rundll32.exe', ['powrprof.dll,SetSuspendState', '0,1,0'], () => {}), 1500); return; }
  throw Object.assign(new Error('Unknown system command'), { status: 400 });
}
export async function battery() {
  const b = json(await ps('Get-CimInstance Win32_Battery | Select-Object EstimatedChargeRemaining,BatteryStatus,EstimatedRunTime | ConvertTo-Json -Compress'))[0];
  if (!b) return { level: null, charging: true, state: 'no battery', remaining: null };
  const charging = b.BatteryStatus !== 1;
  const mins = b.EstimatedRunTime > 0 && b.EstimatedRunTime < 10000 ? b.EstimatedRunTime : null;
  return { level: b.EstimatedChargeRemaining, charging, state: charging ? 'on power' : 'on battery', remaining: mins ? `${Math.floor(mins / 60)}:${String(mins % 60).padStart(2, '0')} remaining` : null };
}
function browserExe() {
  const pf = process.env.ProgramFiles || 'C:\\Program Files', pf86 = process.env['ProgramFiles(x86)'] || 'C:\\Program Files (x86)', local = process.env.LOCALAPPDATA || '';
  return [path.join(pf, 'Google\\Chrome\\Application\\chrome.exe'), path.join(pf86, 'Google\\Chrome\\Application\\chrome.exe'), path.join(local, 'Google\\Chrome\\Application\\chrome.exe'),
    path.join(pf86, 'Microsoft\\Edge\\Application\\msedge.exe'), path.join(pf, 'Microsoft\\Edge\\Application\\msedge.exe')].find((p) => existsSync(p));
}
export function launchWindow(url) {
  const exe = browserExe();
  if (!exe) return explorer(url);
  spawn(exe, ['--app=' + url], { detached: true, stdio: 'ignore' }).unref();
}
export async function focusWindow() {
  return (await ps(USER32 + "$h=[EvW]::FindTitle('E.V.');if($h -ne [IntPtr]::Zero){[EvW]::Focus($h);'yes'}").catch(() => '')) === 'yes';
}

// Fallback wake engine: the Windows desktop speech recogniser (removed from some Windows 11 builds).
const WAKE = FORMS + `try{Add-Type -AssemblyName System.Speech}catch{[Console]::Out.WriteLine('ERR System.Speech is not available');exit 1}
$ri=[System.Speech.Recognition.SpeechRecognitionEngine]::InstalledRecognizers()|Where-Object{$_.Culture.Name -like 'en-*'}|Select-Object -First 1
if(-not $ri){[Console]::Out.WriteLine('ERR No Windows speech recogniser on this PC. Run EV-setup.cmd to install the offline EV voice engine.');exit 1}
$e=New-Object System.Speech.Recognition.SpeechRecognitionEngine($ri)
$c=New-Object System.Speech.Recognition.Choices;foreach($p in @('hey e v','hey ev','hey evie','hey eevee','hey eve','okay e v','hi e v','e v')){$c.Add($p)}
$gb=New-Object System.Speech.Recognition.GrammarBuilder;$gb.Culture=$ri.Culture;$gb.Append($c);$g=New-Object System.Speech.Recognition.Grammar($gb);$g.Name='wake';$e.LoadGrammar($g)
$gx=New-Object System.Speech.Recognition.GrammarBuilder;$gx.Culture=$ri.Culture;$gx.AppendWildcard();$gw=New-Object System.Speech.Recognition.Grammar($gx);$gw.Name='other';$e.LoadGrammar($gw)
$e.SetInputToDefaultAudioDevice();[Console]::Out.WriteLine('READY '+$ri.Culture.Name);[Console]::Out.Flush()
while($true){
  if($env:EV_WAKE_MODE -eq 'auto'){$s=[System.Windows.Forms.SystemInformation]::PowerStatus;if($s.PowerLineStatus -ne 'Online' -and $s.BatteryLifePercent -lt 0.3){Start-Sleep -Seconds 60;continue}}
  $r=$e.Recognize([TimeSpan]::FromSeconds(30))
  if($r -ne $null -and $r.Grammar.Name -eq 'wake'){$min=0.6;if($r.Text -eq 'e v'){$min=0.85};if($r.Confidence -ge $min){[Console]::Out.WriteLine('WAKE '+$r.Confidence);[Console]::Out.Flush()}}
}`;
export function startWake({ mode, onWake, onStatus }) {
  const enc = Buffer.from("[Console]::OutputEncoding=[System.Text.Encoding]::UTF8;" + WAKE, 'utf16le').toString('base64');
  const child = spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-EncodedCommand', enc], { windowsHide: true, env: { ...process.env, EV_WAKE_MODE: mode } });
  let buf = '';
  child.stdout.on('data', (d) => {
    buf += d.toString();
    let i;
    while ((i = buf.indexOf('\n')) >= 0) {
      const line = buf.slice(0, i).trim();
      buf = buf.slice(i + 1);
      if (line.startsWith('WAKE')) onWake(parseFloat(line.slice(5)) || 0);
      else if (line.startsWith('READY')) onStatus({ running: true, culture: line.slice(6), engine: 'windows' });
      else if (line.startsWith('ERR')) onStatus({ running: false, error: line.slice(4) });
    }
  });
  child.on('exit', () => onStatus({ running: false }));
  try { os.setPriority(child.pid, os.constants.priority.PRIORITY_BELOW_NORMAL); } catch { /* best effort */ }
  return () => { try { child.kill(); } catch { /* gone */ } };
}

// Exposed only so tests can parse-check every fixed script.
export const _scripts = { HOST_LOOP, CSHARP, USER32, SCAN, PROCS, WAKE };
