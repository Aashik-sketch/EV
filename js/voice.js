// Voice: push-to-talk and "Hey EV".
// Commands are heard with continuous recognition and smart endpointing, so EV listens to the whole sentence and waits
// through natural pauses ("open… Spotify and… YouTube"). "Hey EV" has two engines:
//   - Windows companion: the offline Windows recogniser listens (no browser mic, almost no CPU), opens/focuses EV.
//   - In the EV window: one continuous recognition session that is already running when you speak, so the start of
//     "Hey EV" is never lost (the v2 bug), on-device when Chrome supports it.
import { settings } from './settings.js';
import { isTamil } from './core/lang.js';
import { matchWake, endpointDelay } from './core/wake.js';
import { companion } from './companion.js';

const SR = window.SpeechRecognition || window.webkitSpeechRecognition;
let rec = null, h = {}, endTimer = null, maxTimer = null, voices = { en: null, ta: null };
export const voice = { supported: !!SR, listening: false, mode: 'command', speaking: false, wakeOn: false, wakeEngine: 'off', onDevice: false, localEngine: false };

export function initVoice(handlers) {
  h = handlers;
  pickVoices();
  if ('speechSynthesis' in window) speechSynthesis.onvoiceschanged = pickVoices;
  checkOnDevice();
}
export const allVoices = () => ('speechSynthesis' in window ? speechSynthesis.getVoices() : []).filter((v) => /^(en|ta)/i.test(v.lang));
const PREF_EN = ['Microsoft Neerja Online', 'Microsoft Ava Online', 'Microsoft Sonia Online', 'Samantha', 'Google UK English Female', 'Microsoft Heera', 'Microsoft Zira', 'Karen', 'Google US English'];
const PREF_TA = ['Microsoft Pallavi Online', 'Microsoft Valluvar', 'Vani', 'Google தமிழ்'];
function pickVoices() {
  const vs = allVoices(), s = settings.get();
  const find = (names, lang) => names.map((n) => vs.find((v) => v.name.startsWith(n))).find(Boolean) || vs.find((v) => v.lang.toLowerCase().startsWith(lang)) || null;
  voices.en = vs.find((v) => v.name === s.voiceName) || find(PREF_EN, 'en');
  voices.ta = vs.find((v) => v.name === s.voiceNameTa) || find(PREF_TA, 'ta');
}
settings.onChange((_, p) => { if (p.startsWith('voiceName')) pickVoices(); if (p === 'speechLang') checkOnDevice(); });

async function checkOnDevice() {
  try { voice.onDevice = SR?.available ? (await SR.available({ langs: [settings.get().speechLang], processLocally: true })) === 'available' : false; } catch { voice.onDevice = false; }
}
export async function installOnDevice() {
  if (!SR?.install) return 'not supported in this browser';
  const ok = await SR.install({ langs: [settings.get().speechLang], processLocally: true }).catch(() => false);
  await checkOnDevice();
  return ok ? 'installed' : 'not available for this language';
}
function makeRec(continuous) {
  const r = new SR();
  r.lang = settings.get().speechLang;
  r.interimResults = true;
  r.continuous = continuous;
  r.maxAlternatives = 1;
  if (voice.onDevice && 'processLocally' in r) r.processLocally = true;
  return r;
}

// ---------- command listening ----------
// Push-to-talk through the companion's offline engine (faster-whisper): better with app names, no internet needed.
// The result comes back as a companion event: "did" (desktop command done) or "command" (for EV to answer).
const useLocalStt = () => companion.ok && (voice.localEngine || !!companion.wake?.local?.installed) && settings.get().sttEngine !== 'browser';
export function startListening(mode = 'command', { prefix = '' } = {}) {
  if (mode === 'command' && !prefix && useLocalStt()) {
    stopSpeaking();
    voice.listening = true; voice.mode = mode;
    h.onState?.('listening', mode);
    companion.call('listen', {}).catch((e) => { voice.listening = false; voice.localEngine = false; h.onError?.('Offline voice: ' + e.message + ' Using the browser.'); startListening(mode); });
    clearTimeout(maxTimer);
    maxTimer = setTimeout(() => { if (voice.listening) { voice.listening = false; h.onState?.('idle'); h.onNothing?.(); } }, 20e3);
    return;
  }
  if (!SR) { h.onError?.('Voice input needs Chrome or Edge.'); return; }
  pauseWake(true);
  stopSpeaking();
  try { rec?.abort(); } catch { /* ignore */ }
  const r = makeRec(true);
  rec = r;
  let finalText = prefix ? prefix + ' ' : '', heard = false;
  const end = () => { try { r.stop(); } catch { /* ignore */ } };
  const arm = (t) => { clearTimeout(endTimer); endTimer = setTimeout(end, mode === 'dictation' ? 60e3 : endpointDelay(t, settings.get().endpointMs)); };
  r.onresult = (e) => {
    heard = true;
    let interim = '';
    for (let i = e.resultIndex; i < e.results.length; i++) {
      const res = e.results[i];
      if (res.isFinal) { finalText += res[0].transcript + ' '; if (mode === 'dictation') h.onDictation?.(res[0].transcript); } else interim += res[0].transcript;
    }
    const all = (finalText + interim).trim();
    h.onInterim?.(all);
    arm(all);
  };
  r.onerror = (e) => { if (!['no-speech', 'aborted'].includes(e.error)) h.onError?.(e.error === 'not-allowed' ? 'Microphone permission was denied. Allow it from the lock icon in the address bar.' : 'Voice error: ' + e.error); };
  r.onend = () => {
    clearTimeout(endTimer); clearTimeout(maxTimer);
    if (rec === r) rec = null;
    voice.listening = false;
    h.onState?.('idle');
    if (mode === 'command') { const t = finalText.trim(); if (t) h.onFinal?.(t); else h.onNothing?.(); } else h.onDictationEnd?.();
    pauseWake(false);
  };
  try { r.start(); } catch (err) { h.onError?.(String(err.message || err)); pauseWake(false); return; }
  voice.listening = true;
  voice.mode = mode;
  h.onState?.('listening', mode);
  endTimer = setTimeout(() => { if (!heard) end(); }, 7000); // nothing said at all
  maxTimer = setTimeout(end, mode === 'dictation' ? 10 * 60e3 : 30e3);
}
export function stopListening() { try { rec?.stop(); } catch { /* ignore */ } }

// ---------- "Hey EV" ----------
let wk = null, events = null;
export async function startWake(mode = 'on') {
  stopWake(false);
  // 1. Companion: the offline EV voice engine (Vosk wake word + faster-whisper), or Windows speech as a fallback.
  //    Works with the EV window closed; the browser microphone stays off.
  const pref = settings.get().wakeEngine;
  if (companion.ok && pref !== 'browser' && (companion.platform === 'win32' || voice.localEngine || companion.wake?.local?.installed)) {
    try {
      const st = await companion.call('wake', { mode, engine: pref === 'windows' ? 'windows' : pref === 'local' ? 'local' : 'auto', lang: settings.get().lang === 'ta' ? 'ta' : 'auto' });
      if (st.engine && st.engine !== 'off') { applyWakeStatus(st); return; }
      if (st.error) h.onError?.('Offline "Hey EV": ' + st.error + ' Using the browser instead.');
    } catch (e) { /* fall through to the browser engine */ }
  }
  // 2. In the EV window: continuous recognition, restarted automatically, paused while EV speaks or is hidden.
  if (!SR) { h.onError?.('"Hey EV" needs Chrome or Edge.'); return; }
  wk = { stopped: false, paused: false, backoff: 300, r: null };
  voice.wakeOn = true;
  voice.wakeEngine = voice.onDevice ? 'browser (on-device)' : 'browser';
  h.onWake?.(true, voice.wakeEngine);
  runWake();
}
function runWake() {
  if (!wk || wk.stopped || wk.paused || voice.listening) return;
  if (document.hidden && !voice.onDevice) return; // cloud recognition only while EV is on screen
  const r = makeRec(true);
  wk.r = r;
  let woke = false, buffer = '', settleTimer = null, started = Date.now();
  r.onresult = (e) => {
    let text = '';
    for (let i = e.resultIndex; i < e.results.length; i++) text += e.results[i][0].transcript + (e.results[i].isFinal ? ' ' : '');
    if (!woke) {
      const m = matchWake(text);
      if (!m.matched) return;
      woke = true;
      h.onWakeHeard?.();
      buffer = m.rest;
    } else buffer = (matchWake(text).matched ? matchWake(text).rest : text) || buffer;
    h.onInterim?.(buffer);
    clearTimeout(settleTimer);
    settleTimer = setTimeout(() => { try { r.stop(); } catch { /* ignore */ } }, endpointDelay(buffer, settings.get().endpointMs) + (buffer ? 0 : 1400));
  };
  r.onerror = (e) => { if (e.error === 'not-allowed') { stopWake(); h.onError?.('Allow the microphone to use "Hey EV".'); } };
  r.onend = () => {
    clearTimeout(settleTimer);
    if (!wk || wk.r !== r) return;
    wk.r = null;
    if (woke) {
      const cmd = buffer.trim();
      if (cmd.split(/\s+/).length >= 2) h.onFinal?.(cmd); else startListening('command', { prefix: cmd });
      return;
    }
    wk.backoff = Date.now() - started < 1500 ? Math.min(10e3, wk.backoff * 2) : 300; // repeated instant endings: back off
    setTimeout(runWake, wk.backoff);
  };
  try { r.start(); } catch { setTimeout(runWake, 1000); }
}
function pauseWake(p) {
  if (!wk) return;
  wk.paused = p;
  if (p) { try { wk.r?.abort(); } catch { /* ignore */ } wk.r = null; } else setTimeout(runWake, 400);
}
export function stopWake(tellCompanion = true) {
  if (wk) { wk.stopped = true; try { wk.r?.abort(); } catch { /* ignore */ } wk = null; }
  if (tellCompanion && /^(?:windows|local)$/.test(voice.wakeEngine) && companion.ok) companion.call('wake', { mode: 'off' }).catch(() => {});
  voice.wakeOn = false;
  voice.wakeEngine = 'off';
  h.onWake?.(false, 'off');
}
document.addEventListener('visibilitychange', () => { if (wk && !document.hidden) setTimeout(runWake, 300); });

function applyWakeStatus(st) {
  voice.localEngine = !!st.local?.installed;
  if (st.engine && st.engine !== 'off' && st.mode !== 'off') { voice.wakeOn = true; voice.wakeEngine = st.engine; h.onWake?.(true, st.engine === 'local' ? 'offline EV engine' : 'Windows speech'); }
  else if (/^(?:windows|local)$/.test(voice.wakeEngine)) { voice.wakeOn = false; voice.wakeEngine = 'off'; h.onWake?.(false, 'off'); }
  if (st.local?.error || st.windows?.error) h.onWakeError?.(st.local?.error || st.windows?.error);
}
export const wakeStatusText = () => (voice.wakeOn ? `on (${voice.wakeEngine === 'local' ? 'offline EV engine' : voice.wakeEngine})` : 'off');
// Live events from the companion. An idle SSE connection costs no CPU.
//  wake-heard: "Hey EV" heard, the engine is now recording the command
//  heard: what was said     did: a desktop command was done     command: something for EV to answer
//  wake: only the wake word was said, so EV listens     say: speak this     wake-status: engine state changed
export function connectCompanionEvents() {
  if (events || !companion.ok) return;
  const on = (type, fn) => events.addEventListener(type, (e) => { let d = {}; try { d = JSON.parse(e.data || '{}'); } catch { /* ignore */ } fn(d); });
  try {
    events = new EventSource(companion.base() + '/bridge/events');
    on('hello', applyWakeStatus);
    on('wake-status', applyWakeStatus);
    on('wake-heard', () => { h.onWakeHeard?.(); voice.listening = true; h.onState?.('listening', 'command'); });
    on('listening', () => { voice.listening = true; h.onState?.('listening', 'command'); });
    on('heard', (d) => { clearTimeout(maxTimer); voice.listening = false; h.onInterim?.(d.text || ''); });
    on('did', (d) => { voice.listening = false; h.onState?.('idle'); h.onCompanionDid?.(d); });
    on('command', (d) => { voice.listening = false; h.onState?.('idle'); if (d.text) h.onFinal?.(d.text); });
    on('wake', () => { voice.listening = false; h.onWakeHeard?.(); startListening('command'); });
    on('say', (d) => { if (d.text) speak(d.text); });
    events.onerror = () => { events?.close(); events = null; setTimeout(() => companion.check().then(() => connectCompanionEvents()).catch(() => {}), 5000); };
  } catch { events = null; }
}

// ---------- speaking ----------
export function speechText(t) {
  return String(t).replace(/```[\s\S]*?(```|$)/g, ' Code is on screen. ').replace(/https?:\/\/\S+/g, ' link ').replace(/\[(\d+)\]/g, '').replace(/[*_#>`|]/g, '').replace(/\s+/g, ' ').trim();
}
let pending = 0;
function utter(text, { onStart, onEnd } = {}) {
  const s = speechText(text);
  if (!s || !('speechSynthesis' in window)) { onEnd?.(); return; }
  const ta = isTamil(s);
  const v = ta ? voices.ta : voices.en;
  const u = new SpeechSynthesisUtterance(s);
  if (v) u.voice = v;
  u.lang = v?.lang || (ta ? 'ta-IN' : 'en-IN');
  u.rate = settings.get().rate * (ta ? 0.95 : 1);
  pending++;
  voice.speaking = true;
  pauseWake(true);
  h.onState?.('speaking');
  u.onstart = () => onStart?.();
  u.onboundary = () => h.onWord?.();
  const done = () => { pending = Math.max(0, pending - 1); onEnd?.(); if (!pending) { voice.speaking = false; pauseWake(false); h.onSpeechDone?.(); } };
  u.onend = done;
  u.onerror = done;
  speechSynthesis.speak(u);
}
export function speak(text) { if (settings.get().speak) utter(text); }
export function stopSpeaking() { if ('speechSynthesis' in window) speechSynthesis.cancel(); pending = 0; voice.speaking = false; }
export const pauseSpeech = () => speechSynthesis.pause();
export const resumeSpeech = () => speechSynthesis.resume();
export function readAloud(sentences, { onIndex, onEnd, from = 0 } = {}) {
  stopSpeaking();
  sentences.slice(from).forEach((s, k) => utter(s, { onStart: () => onIndex?.(from + k), onEnd: from + k === sentences.length - 1 ? onEnd : undefined }));
}
export class SpeechStream {
  constructor() { this.buf = ''; this.cut = false; }
  push(tok) {
    if (this.cut) return;
    this.buf += tok;
    const a = this.buf.search(/(?:^|\n)\s*ACTION\b/);
    if (a >= 0) { this.buf = this.buf.slice(0, a); this.flush(); this.cut = true; return; }
    for (;;) {
      const m = this.buf.match(/^([\s\S]{12,}?[.!?:;।])(\s+|\n)/) || this.buf.match(/^([\s\S]+?)\n\n/);
      if (!m) break;
      speak(m[1]);
      this.buf = this.buf.slice(m[0].length);
    }
  }
  flush() { if (this.buf.trim()) speak(this.buf); this.buf = ''; }
  end() { if (!this.cut) this.flush(); }
}
