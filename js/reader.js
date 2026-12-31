// Read a page, selection or text aloud with the current sentence highlighted. "Explain this" works on any sentence.
import { companion } from './companion.js';
import { sentences } from './core/summarize.js';
import { readAloud, stopSpeaking, pauseSpeech, resumeSpeech } from './voice.js';
import { complete, canThink, explainFailure, instantAnswer } from './brain.js';
import { h, md, openPanel, toast } from './ui.js';

let pageFromExtension = null;
export function setExtensionPage(p) { pageFromExtension = { ...p, at: Date.now() }; }

// Where the text comes from: what the extension grabbed, the selection in another app, or the clipboard.
export async function sourceText(what = 'page') {
  if (pageFromExtension && Date.now() - pageFromExtension.at < 120e3) {
    const p = pageFromExtension;
    const text = what === 'selection' ? p.selection || p.text : p.selection || p.text;
    if (text) return { text, title: p.title, url: p.url };
  }
  if (companion.ok) {
    const r = await companion.call('copy-selection').catch(() => ({}));
    if (r.text?.trim()) return { text: r.text.trim(), title: `From ${r.app || 'your app'}` };
  }
  const clip = await navigator.clipboard.readText().catch(() => '');
  if (clip.trim()) return { text: clip.trim(), title: 'From your clipboard' };
  throw new Error('Highlight the part you want (or press ⌘A in the page), then say "read this" again. With the EV Chrome extension, press ⌘⇧3 on any page.');
}

export function openReader({ text, title = 'Reader', url = '' }) {
  const S = sentences(text).length ? sentences(text) : [text];
  let i = 0, paused = false;
  const spans = S.map((s, k) => h('span', { class: 'rs', 'data-i': k, text: s + ' ', onclick: () => { i = k; play(); } }));
  const body = h('div', { class: 'reader-text' }, spans);
  const explain = h('div', { class: 'reader-explain' });
  const mark = (k) => { spans.forEach((sp, j) => sp.classList.toggle('on', j === k)); spans[k]?.scrollIntoView({ block: 'center', behavior: 'smooth' }); i = k; };
  const play = () => { paused = false; readAloud(S, { from: i, onIndex: mark, onEnd: () => mark(-1) }); };
  const ctl = h('div', { class: 'row' },
    h('button', { text: 'Play', onclick: play }),
    h('button', { text: 'Pause / resume', onclick: () => { paused ? resumeSpeech() : pauseSpeech(); paused = !paused; } }),
    h('button', { text: 'Stop', onclick: () => { stopSpeaking(); mark(-1); } }),
    h('button', { text: 'Explain this sentence', onclick: async () => {
      explain.replaceChildren(h('p', { class: 'dim', text: 'Thinking…' }));
      const sentence = S[Math.max(0, i)];
      const r = canThink() ? await complete({ system: 'You are E.V. Explain the highlighted sentence simply, using the surrounding text as context. 80 words max, then one check question.', user: `Context:\n${S.slice(Math.max(0, i - 3), i + 3).join(' ')}\n\nSentence: ${sentence}` }).catch((e) => ({ failed: explainFailure(e) })) : { failed: 'no AI route right now' };
      if (!r.failed) { explain.replaceChildren(md(r.text)); return; }
      // Keyless: define the sentence's longest unusual word from Wikipedia.
      const word = (sentence.match(/[A-Za-z][A-Za-z-]{6,}/g) || []).sort((a, b) => b.length - a.length)[0];
      const w = word ? await instantAnswer(word, 3000).catch(() => null) : null;
      explain.replaceChildren(md(`*AI unavailable (${r.failed.replace(/\.$/, '')}).*${w ? `\n\n**${word}:** ${w.text} *(${w.source})*` : ''}`));
    } }),
    url ? h('a', { class: 'btnlink', href: url, text: 'Open page' }) : null);
  openPanel(title, h('div', { class: 'reader' }, ctl, body, explain), true);
  play();
  return { sentences: S.length };
}
