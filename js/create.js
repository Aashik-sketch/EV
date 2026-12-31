// Create: images (free, keyless via Pollinations) and narrated explainer videos rendered on a canvas,
// exportable as a WebM file. Rendering runs only while a video plays.
import { complete, canThink } from './brain.js';
import { summarize } from './core/summarize.js';
import { instantAnswer } from './brain.js';
import { speak, stopSpeaking } from './voice.js';
import { h, openPanel, toast } from './ui.js';

let lastImageAt = 0;
export function imageUrl(prompt, { w = 768, hgt = 512, seed = Math.floor(Math.random() * 1e6) } = {}) {
  return `https://image.pollinations.ai/prompt/${encodeURIComponent(prompt.slice(0, 400))}?width=${w}&height=${hgt}&seed=${seed}&nologo=true`;
}

export function createImage(prompt) {
  const wait = 46e3 - (Date.now() - lastImageAt);
  if (wait > 0) return { say: `The free image engine allows one picture every 45 seconds. Try again in ${Math.ceil(wait / 1000)} seconds.` };
  lastImageAt = Date.now();
  const url = imageUrl(prompt);
  const img = h('img', { class: 'genimg', alt: prompt, crossorigin: 'anonymous' });
  img.src = url;
  const status = h('p', { class: 'dim', text: 'Painting… usually 5 to 20 seconds.' });
  img.addEventListener('load', () => { status.textContent = prompt; });
  img.addEventListener('error', () => { status.textContent = 'The free image engine is busy. Try again in a minute.'; });
  openPanel('Image', h('div', { class: 'create' }, img, status, h('div', { class: 'row' }, h('a', { class: 'btnlink', href: url, text: 'Open full size' }))));
  return { say: `Creating an image of ${prompt}.` };
}

async function script(topic) {
  if (canThink()) {
    const r = await complete({
      system: 'Write a 5-scene explainer for a first-year engineering student. JSON only: {"title": string, "scenes":[{"heading": "≤6 words", "bullets": ["≤10 words", "≤10 words"], "narration": "2 short spoken sentences", "visual": "a concrete image idea for this scene, 12 words"}]}',
      user: `Topic: ${topic}`, maxTokens: 900, temperature: 0.6,
    }).catch(() => null);
    let j = null;
    try { j = r && JSON.parse(r.text.slice(r.text.indexOf('{'), r.text.lastIndexOf('}') + 1)); } catch { /* offline script below */ }
    if (j?.scenes?.length) return j;
  }
  const inst = await instantAnswer(topic, 4000).catch(() => null);
  const s = summarize(inst?.text || topic, { k: 4 });
  return { title: topic, scenes: (s.length ? s : [topic]).map((t, i) => ({ heading: i ? `Part ${i + 1}` : topic, bullets: [t.slice(0, 70)], narration: t, visual: `${topic}, diagram, clean illustration` })) };
}

function wrap(g, text, x, y, maxW, lh) {
  const words = String(text).split(' ');
  let line = '';
  for (const w of words) {
    if (g.measureText(line + w).width > maxW && line) { g.fillText(line, x, y); y += lh; line = ''; }
    line += w + ' ';
  }
  g.fillText(line, x, y);
  return y + lh;
}

export async function createVideo(topic) {
  const canvas = h('canvas', { class: 'vidcanvas', width: 1280, height: 720 });
  const status = h('p', { class: 'dim', text: 'Writing the script…' });
  const btnRec = h('button', { text: 'Export video (WebM)' });
  openPanel(`Explainer · ${topic}`, h('div', { class: 'create' }, canvas, status, h('div', { class: 'row' }, btnRec)), true);
  const g = canvas.getContext('2d');
  let sc;
  try { sc = await script(topic); } catch (e) { status.textContent = 'Could not write a script: ' + (e.message || e); return ''; }
  status.textContent = `${sc.scenes.length} scenes. Loading visuals…`;
  // Visuals are requested one at a time (the free engine allows one per ~45 s); scenes without one get a drawn web motif.
  const imgs = sc.scenes.map(() => null);
  const first = new Image();
  first.crossOrigin = 'anonymous';
  first.onload = () => { imgs[0] = first; };
  first.src = imageUrl(sc.scenes[0].visual + ', educational illustration', { w: 1024, hgt: 576 });
  lastImageAt = Date.now();

  let raf = 0, sceneIdx = 0, sceneStart = 0;
  const draw = (now) => {
    const s = sc.scenes[sceneIdx], t = (now - sceneStart) / 1000;
    g.fillStyle = '#07080f'; g.fillRect(0, 0, 1280, 720);
    const im = imgs[sceneIdx] || imgs[0];
    if (im?.complete && im.naturalWidth) { g.globalAlpha = 0.5; const z = 1 + t * 0.02; g.drawImage(im, 640 - 640 * z, 360 - 360 * z, 1280 * z, 720 * z); g.globalAlpha = 1; }
    else { g.strokeStyle = 'rgba(230,36,41,.35)'; for (let r = 60; r < 700; r += 70) { g.beginPath(); g.arc(1100, 120, r + (t * 20) % 70, 0, Math.PI * 2); g.stroke(); } }
    g.fillStyle = 'rgba(7,8,15,.55)'; g.fillRect(60, 380, 1160, 300);
    g.fillStyle = '#ff3b3f'; g.font = '700 24px system-ui, sans-serif'; g.fillText(`${sceneIdx + 1} / ${sc.scenes.length} · ${sc.title}`, 90, 420);
    g.fillStyle = '#fff'; g.font = '700 54px system-ui, sans-serif'; g.fillText(s.heading, 90, 490);
    g.font = '30px system-ui, sans-serif'; g.fillStyle = '#d6e4ff';
    let y = 545;
    (s.bullets || []).forEach((b, i) => { if (t > 0.6 + i * 1.2) y = wrap(g, '• ' + b, 100, y, 1080, 40); });
    raf = requestAnimationFrame(draw);
  };
  const play = () => new Promise((resolve) => {
    stopSpeaking();
    sceneIdx = 0;
    const next = () => {
      if (sceneIdx >= sc.scenes.length) { cancelAnimationFrame(raf); resolve(); return; }
      sceneStart = performance.now();
      status.textContent = sc.scenes[sceneIdx].narration;
      const u = new SpeechSynthesisUtterance(sc.scenes[sceneIdx].narration);
      u.rate = 1.02;
      u.onend = () => { sceneIdx++; setTimeout(next, 500); };
      u.onerror = u.onend;
      speechSynthesis.speak(u);
    };
    raf = requestAnimationFrame(draw);
    next();
  });
  btnRec.onclick = async () => {
    const rec = new MediaRecorder(canvas.captureStream(30), { mimeType: 'video/webm' });
    const chunks = [];
    rec.ondataavailable = (e) => chunks.push(e.data);
    rec.start();
    toast('Recording the explainer. Narration plays aloud; the file has captions only.');
    await play();
    rec.stop();
    await new Promise((r) => { rec.onstop = r; });
    const a = h('a', { download: `${topic.replace(/[^a-z0-9]+/gi, '-')}.webm` });
    a.href = URL.createObjectURL(new Blob(chunks, { type: 'video/webm' }));
    a.click();
  };
  play();
  return `Here's a ${sc.scenes.length}-scene explainer on ${topic}.`;
}
