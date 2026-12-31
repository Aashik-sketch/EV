// Starts and talks to the offline voice engine (voice/ev_voice.py) over stdin/stdout. No network port is opened.
// Installed by EV-setup.cmd (Windows) or scripts/setup-voice.sh (macOS) into the user's app-data folder.
import { spawn } from 'node:child_process';
import { existsSync, readdirSync } from 'node:fs';
import path from 'node:path';
import os from 'node:os';

const WIN = process.platform === 'win32';
export const VOICE_DIR = process.env.EV_VOICE_DIR || (WIN ? path.join(process.env.LOCALAPPDATA || path.join(os.homedir(), 'AppData', 'Local'), 'EV', 'voice') : path.join(os.homedir(), '.ev', 'voice'));
const PY = process.env.EV_VOICE_PYTHON || (WIN ? path.join(VOICE_DIR, 'venv', 'Scripts', 'python.exe') : path.join(VOICE_DIR, 'venv', 'bin', 'python'));
const MODELS = path.join(VOICE_DIR, 'models');

export function installed() {
  if (!existsSync(PY) || !existsSync(MODELS)) return false;
  try { return readdirSync(MODELS).some((d) => d.startsWith('vosk-model') || d === 'hey_ev.onnx'); } catch { return false; }
}

export function createVoice(root, { onEvent }) {
  const script = path.join(root, 'voice', 'ev_voice.py');
  let child = null, status = { installed: installed(), running: false, error: null, wake: null, stt: null, device: null, paused: false }, lastErr = '';
  let wanted = null, crashes = [], retry = null; // restart after a crash (mic unplugged, driver hiccup), at most 3 times in 10 minutes
  const set = (o) => { Object.assign(status, o); onEvent({ type: 'status', ...status }); };

  function start({ mode = 'on', stt = 'base', lang = 'auto' } = {}) {
    stop();
    wanted = { mode, stt, lang };
    status.installed = installed();
    if (!status.installed) { set({ running: false, error: 'The offline voice engine is not installed. Run EV-setup.cmd.' }); return false; }
    const whisperCached = (() => { try { return readdirSync(MODELS).some((d) => d.includes(`faster-whisper-${stt}`)); } catch { return false; } })();
    // EV_VOICE_TEST_FILE (tests only): read a WAV file instead of the microphone.
    const test = process.env.EV_VOICE_TEST_FILE ? ['--test-file', process.env.EV_VOICE_TEST_FILE] : [];
    child = spawn(PY, [script, '--models-dir', MODELS, '--stt', stt, '--lang', lang, '--mode', mode, ...test], {
      windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'],
      env: { ...process.env, PYTHONWARNINGS: 'ignore', PYTHONIOENCODING: 'utf-8', HF_HUB_DISABLE_TELEMETRY: '1', ...(whisperCached ? { HF_HUB_OFFLINE: '1' } : {}) },
    });
    try { os.setPriority(child.pid, os.constants.priority.PRIORITY_BELOW_NORMAL); } catch { /* best effort */ }
    let buf = '';
    child.stdout.on('data', (d) => {
      buf += d.toString('utf8');
      let i;
      while ((i = buf.indexOf('\n')) >= 0) {
        const line = buf.slice(0, i).trim();
        buf = buf.slice(i + 1);
        if (!line.startsWith('{')) continue;
        let ev; try { ev = JSON.parse(line); } catch { continue; }
        if (ev.type === 'ready') set({ running: true, error: null, wake: ev.wake, stt: ev.stt, device: ev.device });
        else if (ev.type === 'status') set({ paused: ev.paused ?? status.paused });
        else if (ev.type === 'error') set({ error: ev.error });
        onEvent(ev);
      }
    });
    child.stderr.on('data', (d) => { lastErr = (lastErr + d.toString()).slice(-2000); });
    const me = child;
    child.on('exit', (code) => {
      if (child !== me) return; // replaced or stopped on purpose
      child = null;
      const tail = lastErr.split('\n').map((l) => l.trim()).filter((l) => l && !/warn/i.test(l)).pop() || '';
      set({ running: false, error: code ? (status.error || tail || `voice engine stopped (code ${code})`) : null });
      crashes = crashes.filter((t) => Date.now() - t < 10 * 60e3);
      if (code && wanted && !process.env.EV_VOICE_TEST_FILE && crashes.length < 3) {
        crashes.push(Date.now());
        const w = wanted;
        retry = setTimeout(() => { if (wanted === w) { lastErr = ''; start(w); } }, 5000 * crashes.length);
      }
    });
    return true;
  }
  function send(cmd) { if (child) child.stdin.write(JSON.stringify(cmd) + '\n'); return !!child; }
  function stop() { wanted = null; clearTimeout(retry); if (child) { try { child.stdin.write('{"cmd":"quit"}\n'); } catch { /* ignore */ } const c = child; setTimeout(() => { try { c.kill(); } catch { /* gone */ } }, 1500); child = null; } status.running = false; }
  return { start, stop, send, status: () => ({ ...status, installed: installed() }) };
}
