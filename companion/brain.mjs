// Local AI brains. Finds Ollama / LM Studio / Jan / llama.cpp servers already running on this laptop, and runs
// "EV Brain" (llama.cpp + a small model installed by EV-setup) on demand: it starts on the first question,
// listens on 127.0.0.1 only, and stops after 5 idle minutes so it uses no memory or battery in between.
import { spawn } from 'node:child_process';
import { existsSync, readdirSync, statSync } from 'node:fs';
import path from 'node:path';
import os from 'node:os';

const WIN = process.platform === 'win32';
export const BRAIN_DIR = WIN ? path.join(process.env.LOCALAPPDATA || path.join(os.homedir(), 'AppData', 'Local'), 'EV', 'brain') : path.join(os.homedir(), '.ev', 'brain');
export const BRAIN_PORT = 8090;
const SERVERS = [{ id: 'ollama', name: 'Ollama', port: 11434 }, { id: 'lmstudio', name: 'LM Studio', port: 1234 }, { id: 'jan', name: 'Jan', port: 1337 }, { id: 'llamacpp', name: 'llama.cpp', port: 8080 }];

function find(dir, name, depth = 3) {
  if (depth < 0 || !existsSync(dir)) return null;
  for (const f of readdirSync(dir)) {
    const p = path.join(dir, f);
    if (f.toLowerCase() === name) return p;
    try { if (statSync(p).isDirectory()) { const r = find(p, name, depth - 1); if (r) return r; } } catch { /* skip */ }
  }
  return null;
}
const exe = () => find(path.join(BRAIN_DIR, 'llama'), WIN ? 'llama-server.exe' : 'llama-server');
const model = () => { try { return readdirSync(BRAIN_DIR).filter((f) => f.endsWith('.gguf')).map((f) => path.join(BRAIN_DIR, f))[0] || null; } catch { return null; } };
export const brainInstalled = () => !!(exe() && model());

let proc = null, starting = null, idle = null;
async function healthy() { try { return (await fetch(`http://127.0.0.1:${BRAIN_PORT}/health`, { signal: AbortSignal.timeout(800) })).ok; } catch { return false; } }

export async function ensureBrain() {
  clearTimeout(idle);
  idle = setTimeout(stopBrain, 5 * 60e3);
  if (proc && (await healthy())) return true;
  if (starting) return starting;
  if (!brainInstalled()) throw new Error('EV Brain is not installed. Run EV-setup.cmd and choose the local brain.');
  starting = (async () => {
    const threads = String(Math.max(2, Math.min(6, Math.floor((os.cpus()?.length || 4) / 2))));
    proc = spawn(exe(), ['-m', model(), '--host', '127.0.0.1', '--port', String(BRAIN_PORT), '-c', '4096', '-t', threads, '--alias', 'ev-brain'], { windowsHide: true, stdio: 'ignore' });
    try { os.setPriority(proc.pid, os.constants.priority.PRIORITY_BELOW_NORMAL); } catch { /* best effort */ }
    proc.on('exit', () => { proc = null; });
    for (let i = 0; i < 120; i++) { if (await healthy()) return true; if (!proc) break; await new Promise((r) => setTimeout(r, 500)); }
    stopBrain();
    throw new Error('EV Brain did not start.');
  })().finally(() => { starting = null; });
  return starting;
}
export function stopBrain() { clearTimeout(idle); if (proc) { try { proc.kill(); } catch { /* gone */ } proc = null; } }

export async function localServers() {
  const out = [];
  await Promise.all(SERVERS.map(async (s) => {
    try {
      const r = await fetch(`http://127.0.0.1:${s.port}/v1/models`, { signal: AbortSignal.timeout(500) });
      const ids = ((await r.json()).data || []).map((m) => m.id).filter((id) => id && !/embed/i.test(id));
      if (ids.length) out.push({ ...s, base: `http://127.0.0.1:${s.port}/v1`, models: ids });
    } catch { /* not running */ }
  }));
  if (brainInstalled()) out.push({ id: 'evbrain', name: 'EV Brain (llama.cpp)', port: BRAIN_PORT, base: `http://127.0.0.1:${BRAIN_PORT}/v1`, models: ['ev-brain'], managed: true });
  return out;
}
