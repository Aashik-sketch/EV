// Voice: push-to-talk, "Hey EV" wake word (energy-gated so recognition only runs when someone speaks),
// English/Tamil recognition and speech, sentence-streamed replies, and a read-aloud engine with highlighting.
import { settings } from './settings.js';
import { isTamil } from './core/lang.js';

const SR = window.SpeechRecognition || window.webkitSpeechRecognition;
let rec = null, h = {}, endTimer = null, voices = { en: null, ta: null };
export const voice = { supported: !!SR, listening: false, mode: 'command', speaking: false, wakeOn: false, onDevice: false };

export function initVoice(handlers) {
  h = handlers;
  pickVoices();
  if ('speechSynthesis' in window) speechSynthesis.onvoiceschanged = pickVoices;
  checkOnDevice();
}
export const allVoices = () => ('speechSynthesis' in window ? speechSynthesis.getVoices() : []).filter((v) => /^(en|ta)/i.test(v.lang));

function pickVoices() {
  const vs = allVoices(), s = settings.get();
  voices.en = vs.find((v) => v.name === s.voiceName) || ['Samantha', 'Google UK English Female', 'Karen', 'Moira', 'Serena', 'Microsoft Sonia', 'Google US English']
    .map((n) => vs.find((v) => v.name.startsWith(n))).find(Boolean) || vs.find((v) => /^en/i.test(v.lang)) || null;
  voices.ta = vs.find((v) => v.name === s.voiceNameTa) || vs.find((v) => /^ta/i.test(v.lang)) || null;
}
settings.onChange((_, p) => { if (p.startsWith('voiceName')) pickVoices(); });

// Chrome can recognise speech on-device (no audio leaves the laptop, less network and battery) once the model is installed.
async function checkOnDevice() {
  try { voice.onDevice = SR?.available ? (await SR.available({ langs: [settings.get().speechLang], processLocally: true })) === 'available' : false; } catch { voice.onDevice = false; }
}
export async function installOnDevice() {
  if (!SR?.install) return 'unsupported';
  const ok = await SR.install({ langs: [settings.get().speechLang], processLocally: true });
  await checkOnDevice();
  return ok ? 'installed' : 'failed';
}

function makeRec(lang, continuous) {
  const r = new SR();
  r.lang = lang || settings.get().speechLang;
  r.interimResults = true;
  r.continuous = continuous;
  r.maxAlternatives = 1;
  if (voice.onDevice && 'processLocally' in r) r.processLocally = true;
  return r;
}

// ---------- push-to-talk / command listening ----------
export function startListening(mode = 'command', { prefix = '' } = {}) {
  if (!SR) { h.onError?.('Voice input needs Chrome or Edge.'); return; }
  wakePause(true);
  stopSpeaking();
  try { rec?.abort(); } catch { /* ignore */ }
  const r = makeRec(null, mode === 'dictation');
  rec = r;
  let finalText = prefix ? prefix + ' ' : '';
  r.onresult = (e) => {
    let interim = '';
    for (let i = e.resultIndex; i < e.results.length; i++) {
      const res = e.results[i];
      if (res.isFinal) { finalText += res[0].transcript + ' '; if (mode === 'dictation') h.onDictation?.(res[0].transcript); } else interim += res[0].transcript;
    }
    h.onInterim?.((finalText + interim).trim());
    if (mode === 'command') { clearTimeout(endTimer); endTimer = setTimeout(() => { try { r.stop(); } catch { /* ignore */ } }, settings.get().endpointMs); }
  };
  r.onerror = (e) => { if (!['no-speech', 'aborted'].includes(e.error)) h.onError?.(e.error === 'not-allowed' ? 'Microphone permission was denied.' : 'Voice error: ' + e.error); };
  r.onend = () => {
    clearTimeout(endTimer);
    if (rec === r) rec = null;
    voice.listening = false;
    h.onState?.('idle');
    if (mode === 'command') { const t = finalText.trim(); if (t) h.onFinal?.(t); else h.onNothing?.(); } else h.onDictationEnd?.();
    wakePause(false);
  };
  try { r.start(); } catch (err) { h.onError?.(String(err.message || err)); wakePause(false); return; }
  voice.listening = true;
  voice.mode = mode;
  h.onState?.('listening', mode);
}
export function stopListening() { try { rec?.stop(); } catch { /* ignore */ } }

// ---------- "Hey EV" ----------
const WAKE = /\b(?:hey|hi|hai|ok(?:ay)?|a|he)\s*,?\s*(?:e\.?\s?v\.?|ev|eve|evie|eevee|evy|evi|eva|ivy|ebay|e v|ee vee|eavy|ivi)\b[\s,.!]*/i;
let wk = null;

export async function startWake() {
  if (!SR || wk) return;
  let stream;
  try { stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true } }); } catch { h.onError?.('Allow the microphone to use "Hey EV".'); return; }
  const ctx = new AudioContext({ latencyHint: 'playback' });
  const an = ctx.createAnalyser();
  an.fftSize = 512;
  ctx.createMediaStreamSource(stream).connect(an);
  const buf = new Float32Array(an.fftSize);
  wk = { stream, ctx, an, floor: 0.004, hot: 0, busy: false, paused: false, tries: [] };
  // ~8 checks per second of one number each: negligible CPU. Recognition only starts when there is speech energy.
  wk.timer = setInterval(() => {
    if (!wk || wk.paused || wk.busy || document.hidden && !voice.onDevice) return;
    an.getFloatTimeDomainData(buf);
    let sum = 0;
    for (let i = 0; i < buf.length; i++) sum += buf[i] * buf[i];
    const rms = Math.sqrt(sum / buf.length);
    if (rms < wk.floor * 2.5) { wk.floor = 0.97 * wk.floor + 0.03 * rms; wk.hot = 0; return; }
    if (++wk.hot >= 2) { wk.hot = 0; tryWake(); }
  }, 125);
  voice.wakeOn = true;
  h.onWake?.(true);
}

function tryWake() {
  const now = Date.now();
  wk.tries = wk.tries.filter((t) => now - t < 60e3);
  if (wk.tries.length > 12) return; // very noisy room: back off instead of running recognition non-stop
  wk.tries.push(now);
  wk.busy = true;
  const r = makeRec(null, false);
  let found = false, said = '';
  const stopAt = setTimeout(() => { try { r.abort(); } catch { /* ignore */ } }, 4500);
  r.onresult = (e) => {
    said = [...e.results].map((x) => x[0].transcript).join(' ');
    const m = said.match(WAKE);
    if (m && !found) { found = true; h.onWakeHeard?.(); }
    if (found && e.results[e.results.length - 1].isFinal) { try { r.stop(); } catch { /* ignore */ } }
  };
  r.onend = () => {
    clearTimeout(stopAt);
    if (!wk) return;
    wk.busy = false;
    if (!found) return;
    const rest = said.slice(said.search(WAKE)).replace(WAKE, '').trim();
    if (rest.split(/\s+/).length >= 2) h.onFinal?.(rest);
    else startListening('command');
  };
  r.onerror = () => {};
  try { r.start(); } catch { wk.busy = false; }
}

function wakePause(p) { if (wk) wk.paused = p; }
export function stopWake() {
  if (!wk) return;
  clearInterval(wk.timer);
  wk.stream.getTracks().forEach((t) => t.stop());
  wk.ctx.close();
  wk = null;
  voice.wakeOn = false;
  h.onWake?.(false);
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
  wakePause(true);
  h.onState?.('speaking');
  u.onstart = () => onStart?.();
  u.onboundary = () => h.onWord?.();
  const done = () => { pending = Math.max(0, pending - 1); onEnd?.(); if (!pending) { voice.speaking = false; wakePause(false); h.onSpeechDone?.(); } };
  u.onend = done;
  u.onerror = done;
  speechSynthesis.speak(u);
}
export function speak(text) { if (settings.get().speak) utter(text); }
export function stopSpeaking() { if ('speechSynthesis' in window) speechSynthesis.cancel(); pending = 0; voice.speaking = false; wakePause(false); }
export const pauseSpeech = () => speechSynthesis.pause();
export const resumeSpeech = () => speechSynthesis.resume();

// Read a list of sentences aloud, reporting which one is being spoken (for highlighting).
export function readAloud(sentences, { onIndex, onEnd, from = 0 } = {}) {
  stopSpeaking();
  sentences.slice(from).forEach((s, k) => utter(s, { onStart: () => onIndex?.(from + k), onEnd: from + k === sentences.length - 1 ? onEnd : undefined }));
}

// Speaks a streaming reply sentence by sentence.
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
