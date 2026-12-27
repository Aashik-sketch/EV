// Windows 10/11 adapter. Uses Windows PowerShell 5.1 (built in) with fixed scripts; any user-provided value is passed
// through environment variables (EV_A1, EV_A2), never inserted into script text. "Hey EV" uses the built-in offline
// Windows speech recognizer (System.Speech) with a tiny grammar, so it costs very little CPU.
import { execFile, spawn } from 'node:child_process';
import fs from 'node:fs/promises';
import { existsSync } from 'node:fs';
import path from 'node:path';
import os from 'node:os';

export const name = 'windows';
export const nativeWake = true;

export const dumped = [];
const PRELUDE = "$ErrorActionPreference='Stop';[Console]::OutputEncoding=[System.Text.Encoding]::UTF8;";
const USER32 = `Add-Type -TypeDefinition @'
using System; using System.Runtime.InteropServices;
public static class EvW {
  [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
  [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr h, out uint p);
  [DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr h);
  [DllImport("user32.dll")] public static extern bool ShowWindow(IntPtr h, int c);
  [DllImport("user32.dll")] public static extern bool IsIconic(IntPtr h);
  [DllImport("user32.dll")] public static extern bool SetProcessDPIAware();
  [DllImport("user32.dll")] public static extern uint GetClipboardSequenceNumber();
  [DllImport("user32.dll")] public static extern void keybd_event(byte vk, byte scan, uint flags, UIntPtr extra);
  public static void Key(byte vk) { keybd_event(vk, 0, 0, UIntPtr.Zero); keybd_event(vk, 0, 2, UIntPtr.Zero); }
  public static void Focus(IntPtr h) { if (IsIconic(h)) ShowWindow(h, 9); keybd_event(0x12, 0, 0, UIntPtr.Zero); SetForegroundWindow(h); keybd_event(0x12, 0, 2, UIntPtr.Zero); }
  [DllImport("user32.dll")] public static extern bool PostMessage(IntPtr h, uint m, IntPtr w, IntPtr l);
  public static void Close(IntPtr h) { PostMessage(h, 0x0010, IntPtr.Zero, IntPtr.Zero); }
  public delegate bool EnumProc(IntPtr h, IntPtr l);
  [DllImport("user32.dll")] public static extern bool EnumWindows(EnumProc cb, IntPtr l);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] public static extern int GetWindowText(IntPtr h, System.Text.StringBuilder s, int n);
  [DllImport("user32.dll")] public static extern bool IsWindowVisible(IntPtr h);
  public static IntPtr FindTitle(string t) {
    IntPtr found = IntPtr.Zero;
    EnumWindows(delegate (IntPtr h, IntPtr l) { if (!IsWindowVisible(h)) return true; var sb = new System.Text.StringBuilder(256); GetWindowText(h, sb, 256); if (sb.ToString() == t) { found = h; return false; } return true; }, IntPtr.Zero);
    return found;
  }
  public static void AltTab() { keybd_event(0x12, 0, 0, UIntPtr.Zero); keybd_event(0x09, 0, 0, UIntPtr.Zero); keybd_event(0x09, 0, 2, UIntPtr.Zero); keybd_event(0x12, 0, 2, UIntPtr.Zero); }
}
'@;`;

function ps(script, env = {}, { timeout = 20000 } = {}) {
  if (process.env.EV_PS_DUMP) { dumped.push({ script: PRELUDE + script, env }); return Promise.resolve(process.env.EV_PS_DUMP_REPLY || ''); }
  const enc = Buffer.from(PRELUDE + script, 'utf16le').toString('base64');
  return new Promise((resolve, reject) => {
    execFile('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-EncodedCommand', enc],
      { timeout, windowsHide: true, maxBuffer: 64 * 1024 * 1024, env: { ...process.env, ...env } },
      (err, stdout, stderr) => (err ? reject(new Error((stderr || err.message).toString().trim().split('\n').pop())) : resolve(stdout.toString().trim())));
  });
}
const json = (s) => { try { const v = JSON.parse(s || 'null'); return Array.isArray(v) ? v : v == null ? [] : [v]; } catch { return []; } };
const tmpdir = () => fs.mkdtemp(path.join(os.tmpdir(), 'ev-'));
// explorer.exe returns exit code 1 even when it succeeds, so errors are ignored.
const explorer = (arg) => new Promise((r) => execFile('explorer.exe', [arg], { windowsHide: true }, () => r()));

let appCache = { ts: 0, map: new Map() };
async function startApps() {
  if (Date.now() - appCache.ts < 120e3) return appCache.map;
  const list = json(await ps('Get-StartApps | Select-Object Name, AppID | ConvertTo-Json -Compress', {}, { timeout: 30000 }));
  appCache = { ts: Date.now(), map: new Map(list.filter((a) => a.Name && a.AppID).map((a) => [a.Name, a.AppID])) };
  return appCache.map;
}
export async function installedApps() { return [...(await startApps()).keys()].sort(); }
export async function openApp(app) {
  const id = (await startApps()).get(app);
  if (!id) throw Object.assign(new Error(`"${app}" is not installed.`), { status: 404 });
  await explorer('shell:AppsFolder\\' + id);
}

// Windows with a title, named the way people say them: "Google Chrome", "Spotify", "Calculator", "Settings".
let runCache = new Map(), runAt = 0;
export async function runningApps() {
  if (Date.now() - runAt < 4000 && runCache.size) return [...runCache.keys()];
  const list = json(await ps("Get-Process | Where-Object { $_.MainWindowHandle -ne 0 -and $_.MainWindowTitle } | ForEach-Object { $n = if ($_.ProcessName -eq 'ApplicationFrameHost') { $_.MainWindowTitle } elseif ($_.Description) { $_.Description } else { $_.ProcessName }; [pscustomobject]@{ n = $n; p = $_.ProcessName; h = [string][int64]$_.MainWindowHandle } } | ConvertTo-Json -Compress"));
  runCache = new Map();
  for (const x of list) if (x.n && !runCache.has(x.n)) runCache.set(x.n, { proc: x.p, hwnd: x.h });
  runAt = Date.now();
  return [...runCache.keys()];
}
// Asks the app to close normally (unsaved work prompts still appear). Store apps get WM_CLOSE on their own window.
export async function quitApp(app) {
  const r = runCache.get(app);
  runAt = 0;
  if (!r || r.proc === 'ApplicationFrameHost') { if (r) await ps(USER32 + '[EvW]::Close([IntPtr][int64]$env:EV_A1)', { EV_A1: r.hwnd }); return; }
  await ps('Get-Process -Name $env:EV_A1 -ErrorAction SilentlyContinue | Where-Object { $_.MainWindowHandle -ne 0 } | ForEach-Object { [void]$_.CloseMainWindow() }', { EV_A1: r.proc });
}
export const openUrl = (url) => ps('Start-Process -FilePath $env:EV_A1', { EV_A1: url });

export async function frontmost() {
  const out = await ps(USER32 + "$h=[EvW]::GetForegroundWindow();$p=0;[void][EvW]::GetWindowThreadProcessId($h,[ref]$p);$pr=Get-Process -Id $p;[pscustomobject]@{ hwnd=[string][int64]$h; app=$(if($pr.Description){$pr.Description}else{$pr.ProcessName}); proc=$pr.ProcessName } | ConvertTo-Json -Compress");
  return json(out)[0] || null;
}
const BROWSERS = /^(?:chrome|msedge)$/i;
export async function activate(target) {
  if (!target?.hwnd || BROWSERS.test(target.proc || '')) return;
  await ps(USER32 + '[EvW]::Focus([IntPtr][int64]$env:EV_A1);Start-Sleep -Milliseconds 300', { EV_A1: String(target.hwnd) });
}
const FORMS = 'Add-Type -AssemblyName System.Windows.Forms;';
export async function typeText(text, { target, enter } = {}) {
  await ps(USER32 + FORMS + `$prev=$null;try{$prev=Get-Clipboard -Raw}catch{}
if($env:EV_A2){[EvW]::Focus([IntPtr][int64]$env:EV_A2);Start-Sleep -Milliseconds 300}elseif($env:EV_A4 -eq '1'){[EvW]::AltTab();Start-Sleep -Milliseconds 450}
Set-Clipboard -Value $env:EV_A1;Start-Sleep -Milliseconds 120;[System.Windows.Forms.SendKeys]::SendWait('^v')
if($env:EV_A3 -eq '1'){[System.Windows.Forms.SendKeys]::SendWait('{ENTER}')}
Start-Sleep -Milliseconds 600;if($prev){Set-Clipboard -Value $prev}`, { EV_A1: text, EV_A2: target?.hwnd && !BROWSERS.test(target.proc || '') ? String(target.hwnd) : '', EV_A3: enter ? '1' : '', EV_A4: target ? '' : '1' });
}
export async function copySelection(target) {
  return ps(USER32 + FORMS + `$prev=$null;try{$prev=Get-Clipboard -Raw}catch{}
if($env:EV_A1){[EvW]::Focus([IntPtr][int64]$env:EV_A1);Start-Sleep -Milliseconds 300}
$m='ev'+[guid]::NewGuid();Set-Clipboard -Value $m;[System.Windows.Forms.SendKeys]::SendWait('^c');Start-Sleep -Milliseconds 300
$t=Get-Clipboard -Raw;if($prev){Set-Clipboard -Value $prev};if($t -ne $m){$t}`, { EV_A1: target?.hwnd ? String(target.hwnd) : '' });
}
const VK = { play: 0xb3, pause: 0xb3, next: 0xb0, previous: 0xb1, up: 0xaf, down: 0xae, mute: 0xad };
export async function media(cmd) { await ps(USER32 + `[EvW]::Key(${VK[cmd]})`); return { app: null }; } // VK value comes from the fixed table
export async function volume({ level, delta, mute }) {
  if (mute === true || mute === false) { await ps(USER32 + `[EvW]::Key(${VK.mute})`); return { muted: mute }; }
  const down = Number.isInteger(level) ? 50 : delta < 0 ? Math.round(-delta / 2) : 0;
  const up = Number.isInteger(level) ? Math.round(Math.max(0, Math.min(100, level)) / 2) : delta > 0 ? Math.round(delta / 2) : 0;
  const steps = []; // counts are integers computed here, never user text
  if (down) steps.push(`1..${down}|%{[EvW]::Key(${VK.down})}`);
  if (up) steps.push(`1..${up}|%{[EvW]::Key(${VK.up})}`);
  if (steps.length) await ps(USER32 + steps.join(';'));
  return { level: Number.isInteger(level) ? Math.max(0, Math.min(100, level)) : null };
}
export function notify(title, body) {
  ps(FORMS + "Add-Type -AssemblyName System.Drawing;$n=New-Object System.Windows.Forms.NotifyIcon;$n.Icon=[System.Drawing.SystemIcons]::Information;$n.Visible=$true;$n.BalloonTipTitle=$env:EV_A1;$n.BalloonTipText=$env:EV_A2;$n.ShowBalloonTip(6000);Start-Sleep -Seconds 7;$n.Dispose()", { EV_A1: title, EV_A2: body }).catch(() => {});
}

const SAVE_JPEG = "$s=[Math]::Min(1.0,1600/[Math]::Max($img.Width,$img.Height));$w=[int]($img.Width*$s);$h=[int]($img.Height*$s);$o=New-Object System.Drawing.Bitmap $w,$h;$g=[System.Drawing.Graphics]::FromImage($o);$g.InterpolationMode='HighQualityBicubic';$g.DrawImage($img,0,0,$w,$h);$o.Save($env:EV_A1,[System.Drawing.Imaging.ImageFormat]::Jpeg);$g.Dispose();$o.Dispose();$img.Dispose();";
async function readJpeg(fn) {
  const dir = await tmpdir();
  try { const f = path.join(dir, 'x.jpg'); const r = await fn(f); if (r === 'cancel') throw Object.assign(new Error('Capture cancelled.'), { status: 409 }); return { mime: 'image/jpeg', data: (await fs.readFile(f)).toString('base64') }; } finally { await fs.rm(dir, { recursive: true, force: true }); }
}
export const screenshot = () => readJpeg((f) => ps(USER32 + FORMS + "Add-Type -AssemblyName System.Drawing;[void][EvW]::SetProcessDPIAware();$b=[System.Windows.Forms.SystemInformation]::VirtualScreen;$img=New-Object System.Drawing.Bitmap $b.Width,$b.Height;$gr=[System.Drawing.Graphics]::FromImage($img);$gr.CopyFromScreen($b.Left,$b.Top,0,0,$img.Size);$gr.Dispose();" + SAVE_JPEG, { EV_A1: f }));
// Opens the Windows Snipping overlay (Win+Shift+S) and waits up to 60 s for the region to land on the clipboard.
export const captureRegion = () => readJpeg((f) => ps(USER32 + FORMS + "Add-Type -AssemblyName System.Drawing;$s0=[EvW]::GetClipboardSequenceNumber();Start-Process 'ms-screenclip:';$end=(Get-Date).AddSeconds(60);while((Get-Date) -lt $end){Start-Sleep -Milliseconds 300;if([EvW]::GetClipboardSequenceNumber() -ne $s0 -and [System.Windows.Forms.Clipboard]::ContainsImage()){$img=[System.Windows.Forms.Clipboard]::GetImage();" + SAVE_JPEG + "'ok';exit}};'cancel'", { EV_A1: f }, { timeout: 70000 }));
export async function screenshotDirs() {
  const h = os.homedir();
  return [path.join(h, 'Pictures', 'Screenshots'), path.join(h, 'OneDrive', 'Pictures', 'Screenshots'), path.join(h, 'Desktop')];
}
export const imageFileToJpeg = (src) => readJpeg((f) => ps("Add-Type -AssemblyName System.Drawing;$img=[System.Drawing.Image]::FromFile($env:EV_A2);" + SAVE_JPEG, { EV_A1: f, EV_A2: src }));
export const clipboardImage = (pngFile) => ps(FORMS + 'Add-Type -AssemblyName System.Drawing;$i=[System.Drawing.Image]::FromFile($env:EV_A1);[System.Windows.Forms.Clipboard]::SetImage($i);$i.Dispose()', { EV_A1: pngFile });
export const toPng = (src, dst) => ps("Add-Type -AssemblyName System.Drawing;$i=[System.Drawing.Image]::FromFile($env:EV_A1);$i.Save($env:EV_A2,[System.Drawing.Imaging.ImageFormat]::Png);$i.Dispose()", { EV_A1: src, EV_A2: dst });

const PANES = [
  [/wi-?fi|wireless/, 'ms-settings:network-wifi'], [/bluetooth|devices/, 'ms-settings:bluetooth'], [/vpn/, 'ms-settings:network-vpn'], [/network|internet/, 'ms-settings:network-status'],
  [/sound|audio|volume|speaker/, 'ms-settings:sound'], [/display|monitor|brightness|resolution|night/, 'ms-settings:display'], [/battery|energy saver|battery saver/, 'ms-settings:batterysaver'],
  [/power|sleep/, 'ms-settings:powersleep'], [/notification/, 'ms-settings:notifications'], [/focus|do not disturb|dnd/, 'ms-settings:quiethours'],
  [/keyboard|typing/, 'ms-settings:typing'], [/touchpad|trackpad/, 'ms-settings:devices-touchpad'], [/mouse/, 'ms-settings:mousetouchpad'],
  [/microphone|mic/, 'ms-settings:privacy-microphone'], [/camera|webcam/, 'ms-settings:privacy-webcam'], [/privacy|security|permission/, 'ms-settings:privacy'],
  [/accessibility|ease of access/, 'ms-settings:easeofaccess'], [/dark mode|appearance|theme|colou?r/, 'ms-settings:colors'], [/wallpaper|background|personali/, 'ms-settings:personalization-background'],
  [/taskbar/, 'ms-settings:taskbar'], [/lock screen/, 'ms-settings:lockscreen'], [/account|user|sign-?in/, 'ms-settings:signinoptions'], [/update/, 'ms-settings:windowsupdate'],
  [/storage|disk/, 'ms-settings:storagesense'], [/app/, 'ms-settings:appsfeatures'], [/date|time|clock/, 'ms-settings:dateandtime'], [/language|region/, 'ms-settings:regionlanguage'],
  [/speech/, 'ms-settings:speech'], [/printer/, 'ms-settings:printers'], [/general|about|system/, 'ms-settings:about'],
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
    const d = dark ? '0' : '1';
    for (const v of ['AppsUseLightTheme', 'SystemUsesLightTheme']) await regRun(['add', key, '/v', v, '/t', 'REG_DWORD', '/d', d, '/f']);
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
  spawn(exe, ['--app=' + url], { detached: true, stdio: 'ignore', windowsHide: false }).unref();
}
export async function focusWindow() {
  const out = await ps(USER32 + "$h=[EvW]::FindTitle('E.V.');if($h -ne [IntPtr]::Zero){[EvW]::Focus($h);'yes'}").catch(() => '');
  return out === 'yes';
}

// "Hey EV" with the offline Windows recogniser. A wildcard "garbage" grammar competes with the wake phrases so that
// ordinary speech is not mistaken for the wake word. In auto mode it pauses below 30% battery when unplugged.
const WAKE = FORMS + `try{Add-Type -AssemblyName System.Speech}catch{[Console]::Out.WriteLine('ERR System.Speech is not available');exit 1}
$ri=[System.Speech.Recognition.SpeechRecognitionEngine]::InstalledRecognizers()|Where-Object{$_.Culture.Name -like 'en-*'}|Select-Object -First 1
if(-not $ri){[Console]::Out.WriteLine('ERR No English speech recogniser. Install one in Settings > Time & language > Speech.');exit 1}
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
  const enc = Buffer.from(PRELUDE.replace("$ErrorActionPreference='Stop';", '') + WAKE, 'utf16le').toString('base64');
  const child = spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-EncodedCommand', enc], { windowsHide: true, env: { ...process.env, EV_WAKE_MODE: mode } });
  let buf = '';
  child.stdout.on('data', (d) => {
    buf += d.toString();
    let i;
    while ((i = buf.indexOf('\n')) >= 0) {
      const line = buf.slice(0, i).trim();
      buf = buf.slice(i + 1);
      if (line.startsWith('WAKE')) onWake(parseFloat(line.slice(5)) || 0);
      else if (line.startsWith('READY')) onStatus({ running: true, culture: line.slice(6) });
      else if (line.startsWith('ERR')) onStatus({ running: false, error: line.slice(4) });
    }
  });
  child.on('exit', () => onStatus({ running: false }));
  try { os.setPriority(child.pid, os.constants.priority.PRIORITY_BELOW_NORMAL); } catch { /* best effort */ }
  return () => { try { child.kill(); } catch { /* already gone */ } };
}
