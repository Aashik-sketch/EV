// Runs EV-Me (your trained model) off the main thread. Loaded on first use; terminated after 2 idle minutes.
import { loadGPT, generate } from './gpt.js';

let model = null;
self.onmessage = async (e) => {
  const { cmd, prompt, base } = e.data;
  if (cmd !== 'generate') return;
  try {
    if (!model) {
      const [man, bin] = await Promise.all([fetch(base + 'ev-me.json').then((r) => { if (!r.ok) throw new Error('no model found in models/ (train one with trainer/tiny_gpt_tf.py)'); return r.json(); }), fetch(base + 'ev-me.bin').then((r) => r.arrayBuffer())]);
      model = loadGPT(man, bin);
    }
    generate(model, prompt, { maxTokens: 160, temperature: 0.6, onText: (text) => self.postMessage({ type: 'text', text }) });
    self.postMessage({ type: 'done' });
  } catch (err) {
    self.postMessage({ type: 'error', error: String(err.message || err) });
  }
};
