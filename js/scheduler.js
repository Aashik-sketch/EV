// The one scheduler that owns every timer in EV. A single setTimeout sleeps until the next job is due, so EV
// wakes the CPU only when there is real work. Jobs can be one-shot or repeating, and can pause while hidden or in Eco.
const jobs = new Map();
let timer = 0, armedFor = 0;
const MAX = 2 ** 31 - 1;
let eco = false;

const eligible = (j) => !(j.visibleOnly && document.hidden) && !(j.skipInEco && eco);

function arm() {
  clearTimeout(timer);
  timer = 0;
  let next = Infinity;
  for (const j of jobs.values()) if (eligible(j) && j.next < next) next = j.next;
  if (next === Infinity) { armedFor = 0; return; }
  armedFor = next;
  timer = setTimeout(tick, Math.min(MAX, Math.max(0, next - Date.now())));
}

async function tick() {
  const now = Date.now();
  for (const [name, j] of [...jobs]) {
    if (!eligible(j) || j.next > now + 25) continue;
    j.runs++;
    if (j.every) j.next = now + (eco && j.ecoEvery ? j.ecoEvery : j.every);
    else jobs.delete(name);
    try { await j.fn(); } catch (e) { console.warn('job', name, e); }
  }
  arm();
}

// Run fn once at a timestamp (replaces any job with the same name).
export function at(name, when, fn) {
  jobs.set(name, { name, next: when, fn, every: 0, runs: 0 });
  arm();
}
// Run fn every `ms` (first run after `ms`, or now with runNow). ecoEvery: slower interval in Eco mode.
export function every(name, ms, fn, { visibleOnly = false, skipInEco = false, ecoEvery = 0, runNow = false } = {}) {
  jobs.set(name, { name, next: Date.now() + (runNow ? 0 : ms), fn, every: ms, ecoEvery, visibleOnly, skipInEco, runs: 0 });
  arm();
}
export function cancel(name) { if (jobs.delete(name)) arm(); }
export function setEco(on) { eco = !!on; arm(); }
export const list = () => [...jobs.values()].map((j) => ({ name: j.name, next: j.next, every: j.every, paused: !eligible(j), runs: j.runs }));
export const nextWake = () => armedFor;

document.addEventListener('visibilitychange', () => {
  if (!document.hidden) { const now = Date.now(); for (const j of jobs.values()) if (j.visibleOnly && j.next < now) j.next = now; }
  arm();
});
