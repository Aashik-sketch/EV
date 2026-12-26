// A small intent classifier that EV trains in the browser, and retrains from your own phrasing over time.
// Hashed sparse features (words, word pairs, character trigrams) -> one hidden layer -> softmax. Pure JS, ~50 ms to train.
import { rng } from '../nn/engine.js';

const DIM = 1024;

function fnv(s) {
  let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 0x01000193); }
  return h >>> 0;
}

export function features(text) {
  const words = String(text).toLowerCase().replace(/[^\p{L}\p{N}\s']/gu, ' ').split(/\s+/).filter(Boolean);
  const counts = new Map();
  const add = (k, w = 1) => { const i = fnv(k) % DIM; counts.set(i, (counts.get(i) || 0) + w); };
  words.forEach((w, i) => {
    add('w:' + w, 1.4);
    if (i) add('b:' + words[i - 1] + ' ' + w, 1.0);
    const g = `<${w}>`;
    for (let j = 0; j + 3 <= g.length; j++) add('c:' + g.slice(j, j + 3), 0.35);
  });
  if (!words.length) add('empty');
  let norm = 0;
  for (const v of counts.values()) norm += v * v;
  norm = Math.sqrt(norm) || 1;
  return [...counts].map(([i, v]) => [i, v / norm]);
}

export class IntentClassifier {
  constructor({ hidden = 32, seed = 11 } = {}) { this.hidden = hidden; this.seed = seed; this.labels = []; this.trained = false; }

  train(examples, { epochs = 45, lr = 0.08, l2 = 1e-4 } = {}) {
    this.labels = [...new Set(examples.map((e) => e.intent))].sort();
    const K = this.labels.length, H = this.hidden, R = rng(this.seed);
    const lim1 = Math.sqrt(6 / 30), lim2 = Math.sqrt(6 / (H + K));
    this.W1 = Float32Array.from({ length: DIM * H }, () => (R() * 2 - 1) * lim1);
    this.b1 = new Float32Array(H);
    this.W2 = Float32Array.from({ length: H * K }, () => (R() * 2 - 1) * lim2);
    this.b2 = new Float32Array(K);
    const data = examples.map((e) => ({ x: features(e.text), y: this.labels.indexOf(e.intent), w: e.weight || 1 }));
    const idx = data.map((_, i) => i);
    for (let ep = 0; ep < epochs; ep++) {
      for (let i = idx.length - 1; i > 0; i--) { const j = Math.floor(R() * (i + 1)); [idx[i], idx[j]] = [idx[j], idx[i]]; }
      const rate = lr * (1 - ep / (epochs + 5));
      for (const n of idx) this.step(data[n], rate, l2);
    }
    this.trained = true;
    return this;
  }

  forward(x) {
    const H = this.hidden, K = this.labels.length;
    const h = Float32Array.from(this.b1);
    for (const [f, v] of x) { const off = f * H; for (let j = 0; j < H; j++) h[j] += this.W1[off + j] * v; }
    for (let j = 0; j < H; j++) h[j] = h[j] > 0 ? h[j] : 0.01 * h[j];
    const z = Float32Array.from(this.b2);
    for (let j = 0; j < H; j++) { const hj = h[j], off = j * K; for (let k = 0; k < K; k++) z[k] += hj * this.W2[off + k]; }
    let mx = -Infinity; for (const v of z) if (v > mx) mx = v;
    let s = 0; for (let k = 0; k < K; k++) { z[k] = Math.exp(z[k] - mx); s += z[k]; }
    for (let k = 0; k < K; k++) z[k] /= s;
    return { h, p: z };
  }

  step({ x, y, w }, lr, l2) {
    const H = this.hidden, K = this.labels.length;
    const { h, p } = this.forward(x);
    const dz = Float32Array.from(p); dz[y] -= 1;
    for (let k = 0; k < K; k++) dz[k] *= w;
    const dh = new Float32Array(H);
    for (let j = 0; j < H; j++) {
      const off = j * K; let s = 0;
      for (let k = 0; k < K; k++) { s += this.W2[off + k] * dz[k]; this.W2[off + k] -= lr * (dz[k] * h[j] + l2 * this.W2[off + k]); }
      dh[j] = s * (h[j] > 0 ? 1 : 0.01);
    }
    for (let k = 0; k < K; k++) this.b2[k] -= lr * dz[k];
    for (const [f, v] of x) { const off = f * H; for (let j = 0; j < H; j++) this.W1[off + j] -= lr * dh[j] * v; }
    for (let j = 0; j < H; j++) this.b1[j] -= lr * dh[j];
  }

  predict(text) {
    if (!this.trained) return { intent: null, p: 0, top: [] };
    const { p } = this.forward(features(text));
    const top = [...p].map((v, i) => ({ intent: this.labels[i], p: v })).sort((a, b) => b.p - a.p).slice(0, 3);
    return { intent: top[0].intent, p: top[0].p, top };
  }

  evaluate(examples) {
    let ok = 0;
    for (const e of examples) if (this.predict(e.text).intent === e.intent) ok++;
    return ok / examples.length;
  }
}

// Seed phrasings in English, Tanglish and Tamil. EV adds your own phrasings to these as you use it.
const T = {
  time: ['what time is it', 'tell me the time', 'current time please', 'time now', 'what is the time right now', 'neram enna', 'மணி என்ன', 'got the time', 'clock check'],
  date: ['what is the date today', "today's date", 'what day is it', 'which date is today', 'inniku date enna', 'what is today'],
  weather: ['how is the weather', 'will it rain today', 'is it hot outside', 'weather forecast', 'do i need an umbrella', 'temperature outside', 'vaanilai eppadi', 'is it going to rain tomorrow'],
  briefing: ['good morning', 'brief me', 'what is my day like', 'give me my daily briefing', 'morning update', 'how does today look', 'catch me up on today'],
  agenda: ['what is on my calendar', 'do i have any meetings', 'show my schedule', 'what classes do i have today', 'any events tomorrow', 'when is my next meeting', 'whats planned today'],
  greet: ['hello', 'hi there', 'hey', 'vanakkam', 'yo ev', 'good evening', 'are you there', 'wassup'],
  thanks: ['thank you', 'thanks a lot', 'nandri', 'great job', 'you are the best', 'appreciate it', 'cheers buddy'],
  help: ['what can you do', 'help me', 'list your features', 'how do i use you', 'what are your abilities', 'show commands'],
  stop: ['stop', 'be quiet', 'shut up', 'cancel that', 'never mind', 'niruthu', 'enough', 'stop talking'],
  media_pause: ['pause the music', 'pause song', 'stop the music', 'hold the song', 'pause spotify', 'pause playback'],
  media_next: ['next song', 'skip this track', 'play the next one', 'skip', 'change the song', 'next track please'],
  volume_up: ['volume up', 'louder', 'turn it up', 'increase the volume', 'make it louder', 'sound konjam increase pannu'],
  volume_down: ['volume down', 'quieter', 'turn it down', 'lower the volume', 'too loud', 'sound kammi pannu'],
  analyse_screen: ['analyse my screen', 'what is on my screen', 'look at my screen', 'explain what i am seeing', 'check my screen', 'screen la enna irukku', 'read my screen and help'],
  analyse_selection: ['analyse the highlighted text', 'explain what i selected', 'research the selected part', 'what does this highlighted line mean', 'break down my selection', 'analyse what i copied'],
  read_page: ['read this page', 'read the page aloud', 'read out this article', 'read it to me', 'page ah padi', 'narrate this page'],
  quiz: ['quiz me', 'ask me tough questions', 'test my understanding', 'ask me conceptual questions', 'question me on this', 'challenge me'],
  hint: ['give me a clue', 'i need a hint', 'another hint', 'help me with a clue', 'clue kudu', 'one more clue'],
  daily: ['train me', 'daily training', 'make me better today', 'todays challenge', 'start my daily workout', 'brain workout'],
  study_start: ['start study session', 'begin studying', 'start focus mode', 'track my study time', 'i am starting to study', 'start a pomodoro'],
  study_stop: ['stop study session', 'end studying', 'i am done studying', 'finish the session', 'end focus mode'],
  study_report: ['how am i doing', 'how fast am i learning', 'show my study report', 'how can i improve', 'my learning stats', 'progress report'],
  ask: ['why is the sky blue', 'explain recursion', 'how does a transistor work', 'what is the difference between stack and queue', 'who wrote the origin of species',
    'tell me a joke', 'how do i solve quadratic equations', 'what is entropy', 'explain backpropagation simply', 'what should i learn next in dsa', 'write a poem about rain',
    'how far is the moon', 'can you help me plan my week', 'why do we dream', 'explain sliding window technique', 'what is ohms law'],
};
export const SEED_EXAMPLES = Object.entries(T).flatMap(([intent, list]) => list.map((text) => ({ intent, text })));

// Intents that carry no slot, so a confident prediction can be acted on directly.
export const SLOTLESS = new Set(['time', 'date', 'weather', 'briefing', 'agenda', 'greet', 'thanks', 'help', 'stop', 'media_pause', 'media_next',
  'volume_up', 'volume_down', 'analyse_screen', 'analyse_selection', 'read_page', 'hint', 'daily', 'study_start', 'study_stop', 'study_report']);
