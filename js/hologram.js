// Hologram: a rotating 3D spider-web sphere that reacts to your voice.
// Battery rules: draws only while EV is listening, thinking or speaking and the page is visible; 30 fps cap;
// resolution capped; nothing at all in low-power mode. When idle the last frame stays on screen at zero cost.
let cv, g, raf = 0, active = false, level = 0, rot = 0, last = 0, pts = [], edges = [];
const FPS = 30;

function build() {
  pts = []; edges = [];
  const rings = 7, spokes = 14;
  for (let r = 1; r <= rings; r++) {
    const lat = -Math.PI / 2 + (r / (rings + 1)) * Math.PI;
    for (let s = 0; s < spokes; s++) {
      const lon = (s / spokes) * Math.PI * 2;
      pts.push([Math.cos(lat) * Math.cos(lon), Math.sin(lat), Math.cos(lat) * Math.sin(lon)]);
      const i = pts.length - 1;
      edges.push([i, (r - 1) * spokes + ((s + 1) % spokes)]);
      if (r > 1) edges.push([i, i - spokes]);
    }
  }
}

function resize() {
  const dpr = Math.min(1.5, devicePixelRatio || 1);
  const b = cv.getBoundingClientRect();
  cv.width = Math.round(b.width * dpr);
  cv.height = Math.round(b.height * dpr);
}

function frame(now) {
  raf = 0;
  if (!active || document.hidden || document.body.classList.contains('lowpower')) return;
  raf = requestAnimationFrame(frame);
  if (now - last < 1000 / FPS) return;
  const dt = Math.min(0.1, (now - last) / 1000);
  last = now;
  const state = document.body.dataset.state;
  rot += dt * (state === 'thinking' ? 1.6 : 0.5);
  const W = cv.width, H = cv.height, R = Math.min(W, H) * (0.36 + level * 0.06), cx = W / 2, cy = H / 2;
  g.clearRect(0, 0, W, H);
  const cos = Math.cos(rot), sin = Math.sin(rot), tilt = 0.35;
  const P = pts.map(([x, y, z]) => {
    const x1 = x * cos - z * sin, z1 = x * sin + z * cos;
    const y1 = y * Math.cos(tilt) - z1 * Math.sin(tilt), z2 = y * Math.sin(tilt) + z1 * Math.cos(tilt);
    const wob = 1 + level * 0.15 * Math.sin(now / 90 + y * 6);
    const f = 2.6 / (2.6 + z2);
    return [cx + x1 * R * f * wob, cy + y1 * R * f * wob, z2];
  });
  const col = state === 'thinking' ? '255,178,56' : state === 'listening' || state === 'dictation' ? '80,200,255' : '255,59,63';
  g.lineWidth = Math.max(1, W / 500);
  for (const [a, b] of edges) {
    const z = (P[a][2] + P[b][2]) / 2;
    g.strokeStyle = `rgba(${col},${(0.12 + 0.45 * (1 - (z + 1) / 2)).toFixed(3)})`;
    g.beginPath(); g.moveTo(P[a][0], P[a][1]); g.lineTo(P[b][0], P[b][1]); g.stroke();
  }
  g.fillStyle = `rgba(${col},.9)`;
  for (const [x, y, z] of P) if (z < 0) { g.beginPath(); g.arc(x, y, Math.max(1.2, W / 420) * (1 + level), 0, Math.PI * 2); g.fill(); }
}

export function initHologram(canvas) {
  cv = canvas;
  g = cv.getContext('2d', { alpha: true });
  build();
  resize();
  new ResizeObserver(resize).observe(cv);
  document.addEventListener('visibilitychange', () => { if (!document.hidden && active && !raf) raf = requestAnimationFrame(frame); });
  active = true;
  raf = requestAnimationFrame(frame);
  setTimeout(() => { if (document.body.dataset.state === 'idle') active = false; }, 1200);
}
export function hologramActive(on) {
  active = on;
  if (on && !raf) { last = 0; raf = requestAnimationFrame(frame); }
}
export function hologramLevel(l) { level = level * 0.6 + l * 0.4; }
