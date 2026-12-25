// Voice in (Web Speech recognition) and voice out (speech synthesis), with streaming sentence-by-sentence speech.
import { settings } from './settings.js';

const SR = window.SpeechRecognition || window.webkitSpeechRecognition;
let rec = null, h = {}, endTimer = null, meter = null, voiceObj = null;

export const voice = { supported: !!SR, listening: false, mode: 'command', speaking: false };

export function initVoice(handlers) {
  h = handlers;
  pickVoice();
  if ('speechSynthesis' in window) speechSynthesis.onvoiceschanged = pickVoice;
}

export function voices() {
  return ('speechSynthesis' in window ? speechSynthesis.getVoices() : []).filter((v) => /^en/i.test(v.lang));
}

function pickVoice() {
  const vs = voices();
  const want = settings.get().voiceName;
  voiceObj = vs.find((v) => v.name === want)
    || ['Daniel', 'Google UK English Male', 'Arthur', 'Oliver', 'Rishi', 'Microsoft Ryan', 'Google US English'].map((n) => vs.find((v) => v.name.startsWith(n))).find(Boolean)
    || vs.find((v) => /en[-_]GB/i.test(v.lang)) || vs[0] || null;
}
settings.onChange((_, path) => { if (path === 'voiceName') pickVoice(); });

// ---------- listening ----------
export function startListening(mode = 'command') {
  if (!SR) { h.onError?.('Voice input needs Chrome or Edge.'); return; }
  stopSpeaking();
  if (rec) { try { rec.abort(); } catch { /* ignore */ } }
  const r = new SR();
  rec = r;
  r.lang = settings.get().lang;
  r.interimResults = true;
  r.continuous = mode === 'dictation';
  r.maxAlternatives = 1;
  let finalText = '';
  r.onresult = (e) => {
    let interim = '';
    for (let i = e.resultIndex; i < e.results.length; i++) {
      const res = e.results[i];
      if (res.isFinal) { finalText += res[0].transcript + ' '; if (mode === 'dictation') h.onDictation?.(res[0].transcript); }
      else interim += res[0].transcript;
    }
    h.onInterim?.((finalText + interim).trim());
    // End the turn quickly once the user pauses, instead of waiting for the browser's longer silence timeout.
    if (mode === 'command') {
      clearTimeout(endTimer);
      endTimer = setTimeout(() => { try { r.stop(); } catch { /* ignore */ } }, settings.get().endpointMs);
    }
  };
  r.onerror = (e) => { if (e.error !== 'no-speech' && e.error !== 'aborted') h.onError?.(e.error === 'not-allowed' ? 'Microphone permission was denied.' : 'Voice error: ' + e.error); };
  r.onend = () => {
    clearTimeout(endTimer);
    if (rec === r) rec = null;
    voice.listening = false;
    meterStop();
    h.onState?.('idle');
    if (mode === 'command') { const t = finalText.trim(); if (t) h.onFinal?.(t); else h.onNothing?.(); }
    else h.onDictationEnd?.();
  };
  try { r.start(); } catch (err) { h.onError?.(String(err.message || err)); return; }
  voice.listening = true;
  voice.mode = mode;
  h.onState?.('listening', mode);
  if (!document.body.classList.contains('lowpower')) meterStart();
}

export function stopListening() { if (rec) try { rec.stop(); } catch { /* ignore */ } }
export function toggleListening(mode) { if (voice.listening) stopListening(); else startListening(mode); }

async function meterStart() {
  try {
    const stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true } });
    if (!voice.listening) { stream.getTracks().forEach((t) => t.stop()); return; }
    const ctx = new AudioContext();
    const an = ctx.createAnalyser();
    an.fftSize = 256;
    ctx.createMediaStreamSource(stream).connect(an);
    const buf = new Uint8Array(an.fftSize);
    meter = { stream, ctx, raf: 0 };
    const tick = () => {
      an.getByteTimeDomainData(buf);
      let sum = 0;
      for (const v of buf) sum += (v - 128) * (v - 128);
      h.onLevel?.(Math.min(1, Math.sqrt(sum / buf.length) / 40));
      meter.raf = requestAnimationFrame(tick);
    };
    tick();
  } catch { /* the meter is decoration; recognition still works */ }
}
function meterStop() {
  if (!meter) return;
  cancelAnimationFrame(meter.raf);
  meter.stream.getTracks().forEach((t) => t.stop());
  meter.ctx.close();
  meter = null;
  h.onLevel?.(0);
}

// ---------- speaking ----------
export function speechText(t) {
  return String(t)
    .replace(/```[\s\S]*?(```|$)/g, ' Code is on screen. ')
    .replace(/https?:\/\/\S+/g, ' link ')
    .replace(/\[(\d+)\]/g, '')
    .replace(/[*_#>`|]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}

let pending = 0;
function utter(text) {
  const s = speechText(text);
  if (!s || !settings.get().speak || !('speechSynthesis' in window)) return;
  const u = new SpeechSynthesisUtterance(s);
  if (voiceObj) u.voice = voiceObj;
  u.lang = voiceObj?.lang || 'en-GB';
  u.rate = settings.get().rate;
  u.pitch = 0.95;
  pending++;
  voice.speaking = true;
  h.onState?.('speaking');
  u.onboundary = () => h.onWord?.();
  const done = () => {
    pending = Math.max(0, pending - 1);
    if (!pending) { voice.speaking = false; h.onSpeechDone?.(); }
  };
  u.onend = done;
  u.onerror = done;
  speechSynthesis.speak(u);
}

export function speak(text) { utter(text); }

export function stopSpeaking() {
  if ('speechSynthesis' in window) speechSynthesis.cancel();
  pending = 0;
  voice.speaking = false;
}

// Speaks a reply while it is still streaming in, one sentence at a time.
export class SpeechStream {
  constructor() { this.buf = ''; this.inCode = false; this.cut = false; }
  push(tok) {
    if (this.cut) return;
    this.buf += tok;
    const a = this.buf.search(/(?:^|\n)\s*ACTION\b/);
    if (a >= 0) { this.buf = this.buf.slice(0, a); this.flush(); this.cut = true; return; }
    for (;;) {
      const m = this.buf.match(/^([\s\S]{12,}?[.!?:;])(\s+|\n)/) || this.buf.match(/^([\s\S]+?)\n\n/);
      if (!m) break;
      utter(m[1]);
      this.buf = this.buf.slice(m[0].length);
    }
  }
  flush() { if (this.buf.trim()) utter(this.buf); this.buf = ''; }
  end() { if (!this.cut) this.flush(); }
}
