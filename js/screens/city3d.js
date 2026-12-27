// Web City: your course in 3D. Each concept is a tower (taller = more advanced, colour = mastery stage); webs connect
// prerequisites; towers that are fading carry a Spider-Sense ring. Renders only when something changes (no frame loop),
// web-swings the camera to a tower on double-click, and frees all GPU memory when closed.
import { courses, states as courseStates, spiderSense } from '../mastery-store.js';
import { stage, upgrade, mastery } from '../mastery/learner.js';
import { h, openPanel, toast } from '../ui.js';

const STAGE_COLOR = { new: 0x39414f, exploring: 0x2f6bff, practicing: 0x3aa0ff, stable: 0x16c2a3, 'transfer-ready': 0x2fe0b8, durable: 0xffc24b };
let THREE = null, active = null;

function webglOK() {
  try { const c = document.createElement('canvas'); return !!(c.getContext('webgl2') || c.getContext('webgl')); } catch { return false; }
}

export async function openCity(courseId = null, { onPick } = {}) {
  if (!webglOK()) { toast('3D needs WebGL; showing the 2D network instead.', 'warn'); return null; }
  THREE ||= await import(new URL('../../vendor/three.module.min.js', import.meta.url).href);
  const all = await courses();
  const cid = courseId && all[courseId] ? courseId : Object.keys(all)[0];
  const net = all[cid], st = await courseStates(cid);
  const fading = new Set((await spiderSense()).filter((a) => a.course === cid).map((a) => a.concept));
  const wrap = h('div', { class: 'city' });
  const info = h('div', { class: 'city-info' }, h('p', { class: 'dim', text: 'Drag to orbit, scroll to zoom, click a tower, double-click to web-swing to it.' }));
  const pick = h('select', { class: 'nn-input' }, Object.keys(all).map((id) => h('option', { value: id, text: all[id].title || id })));
  pick.value = cid;
  pick.addEventListener('change', () => openCity(pick.value, { onPick }));
  const dlg = openPanel(`Web City · ${net.title || cid}`, h('div', { class: 'city-screen' }, h('div', { class: 'row' }, pick, h('span', { class: 'legend' }, Object.entries(STAGE_COLOR).map(([s, c]) => h('i', { style: `--c:#${c.toString(16).padStart(6, '0')}`, text: s })))), h('div', { class: 'city-grid' }, wrap, info)), true);
  dispose();

  const W = wrap.clientWidth || 800, H = Math.round(W * 0.56);
  const renderer = new THREE.WebGLRenderer({ antialias: true, powerPreference: 'low-power', alpha: true });
  renderer.setPixelRatio(Math.min(1.5, devicePixelRatio || 1));
  renderer.setSize(W, H);
  wrap.append(renderer.domElement);
  const scene = new THREE.Scene();
  scene.fog = new THREE.Fog(0x070b14, 30, 80);
  const camera = new THREE.PerspectiveCamera(48, W / H, 0.1, 200);
  scene.add(new THREE.HemisphereLight(0xbcd2ff, 0x0b1020, 1.1));
  const sun = new THREE.DirectionalLight(0xffffff, 1.4);
  sun.position.set(12, 30, 18);
  scene.add(sun);
  const grid = new THREE.GridHelper(60, 30, 0x1c2a44, 0x121a2c);
  scene.add(grid);

  // Layout: layers become streets (z), concepts within a layer spread along x.
  const layers = {};
  for (const [id, n] of Object.entries(net.nodes)) (layers[n.layer || 0] ||= []).push(id);
  const pos = {}, towers = [], disposables = [grid.geometry, grid.material];
  const box = new THREE.BoxGeometry(1, 1, 1);
  disposables.push(box);
  Object.keys(layers).map(Number).sort((a, b) => a - b).forEach((L, li) => {
    layers[L].forEach((id, i) => {
      const s = upgrade(st[id]), m = mastery(s), stg = stage(s);
      const height = 2 + L * 1.6 + m * 4;
      const mat = new THREE.MeshStandardMaterial({ color: STAGE_COLOR[stg], roughness: 0.55, metalness: 0.25, emissive: STAGE_COLOR[stg], emissiveIntensity: 0.08 + m * 0.25 });
      disposables.push(mat);
      const mesh = new THREE.Mesh(box, mat);
      const x = (i - (layers[L].length - 1) / 2) * 4.2, z = -li * 5.5 + 8;
      mesh.scale.set(2.2, height, 2.2);
      mesh.position.set(x, height / 2, z);
      mesh.userData = { id, label: net.nodes[id].label, stage: stg, m };
      scene.add(mesh);
      towers.push(mesh);
      pos[id] = new THREE.Vector3(x, height, z);
      if (fading.has(id)) {
        const ringG = new THREE.TorusGeometry(1.9, 0.08, 8, 40), ringM = new THREE.MeshBasicMaterial({ color: 0xff3b3f });
        disposables.push(ringG, ringM);
        const ring = new THREE.Mesh(ringG, ringM);
        ring.rotation.x = Math.PI / 2;
        ring.position.set(x, height + 0.6, z);
        scene.add(ring);
      }
    });
  });
  // Webs: sagging silk strands from each tower top to its prerequisites.
  const webMat = new THREE.LineBasicMaterial({ color: 0xe8eefc, transparent: true, opacity: 0.55 });
  disposables.push(webMat);
  for (const [id, n] of Object.entries(net.nodes)) for (const p of n.prereq || []) {
    if (!pos[p]) continue;
    const a = pos[id], b = pos[p];
    const mid = a.clone().add(b).multiplyScalar(0.5);
    mid.y -= a.distanceTo(b) * 0.18;
    const g = new THREE.BufferGeometry().setFromPoints(new THREE.QuadraticBezierCurve3(a, mid, b).getPoints(24));
    disposables.push(g);
    scene.add(new THREE.Line(g, webMat));
  }

  // Orbit camera (tiny custom controls; no extra library).
  const orbit = { theta: 0.6, phi: 1.05, r: 34, target: new THREE.Vector3(0, 3, 0) };
  const place = () => {
    camera.position.set(orbit.target.x + orbit.r * Math.sin(orbit.phi) * Math.sin(orbit.theta), orbit.target.y + orbit.r * Math.cos(orbit.phi), orbit.target.z + orbit.r * Math.sin(orbit.phi) * Math.cos(orbit.theta));
    camera.lookAt(orbit.target);
  };
  let pending = false;
  const render = () => { if (pending || !active) return; pending = true; requestAnimationFrame(() => { pending = false; if (active) { place(); renderer.render(scene, camera); } }); };
  let drag = null;
  const el = renderer.domElement;
  el.addEventListener('pointerdown', (e) => { drag = { x: e.clientX, y: e.clientY, moved: false }; el.setPointerCapture(e.pointerId); });
  el.addEventListener('pointermove', (e) => {
    if (!drag) return;
    const dx = e.clientX - drag.x, dy = e.clientY - drag.y;
    if (Math.abs(dx) + Math.abs(dy) > 3) drag.moved = true;
    orbit.theta -= dx * 0.008; orbit.phi = Math.max(0.25, Math.min(1.45, orbit.phi - dy * 0.006));
    drag.x = e.clientX; drag.y = e.clientY;
    render();
  });
  const ray = new THREE.Raycaster(), ndc = new THREE.Vector2();
  const hit = (e) => { const r = el.getBoundingClientRect(); ndc.set(((e.clientX - r.left) / r.width) * 2 - 1, -((e.clientY - r.top) / r.height) * 2 + 1); ray.setFromCamera(ndc, camera); return ray.intersectObjects(towers)[0]?.object; };
  el.addEventListener('pointerup', (e) => {
    if (drag && !drag.moved) { const o = hit(e); if (o) showTower(o.userData); }
    drag = null;
  });
  el.addEventListener('wheel', (e) => { e.preventDefault(); orbit.r = Math.max(10, Math.min(70, orbit.r * (1 + Math.sign(e.deltaY) * 0.08))); render(); }, { passive: false });
  el.addEventListener('dblclick', (e) => { const o = hit(e); if (o) swing(o.position.clone().setY(o.position.y)); });

  // Web-swing: an arc flight to the tower, animated only for 900 ms.
  function swing(to) {
    const from = orbit.target.clone(), r0 = orbit.r, t0 = performance.now();
    const step = (now) => {
      if (!active) return;
      const t = Math.min(1, (now - t0) / 900), e = t < 0.5 ? 2 * t * t : 1 - (-2 * t + 2) ** 2 / 2;
      orbit.target.lerpVectors(from, to, e);
      orbit.target.y += Math.sin(Math.PI * e) * 4;
      orbit.r = r0 + (14 - r0) * e;
      place(); renderer.render(scene, camera);
      if (t < 1) requestAnimationFrame(step);
    };
    requestAnimationFrame(step);
  }
  function showTower(d) {
    const n = net.nodes[d.id];
    info.replaceChildren(h('h4', { text: d.label }), h('p', { text: n.idea || '' }), h('p', { class: 'dim', text: `Stage: ${d.stage} · mastery ${Math.round(d.m * 100)}%${fading.has(d.id) ? ' · Spider-Sense: fading' : ''}` }),
      n.objective ? h('p', {}, h('b', { text: 'Exam objective: ' }), n.objective) : null,
      h('ul', { class: 'mats' }, (n.materials || []).map((m) => h('li', {}, h('span', { class: 'mtype', text: m.type }), h('a', { href: m.url, text: m.title })))),
      n.q ? h('button', { class: 'primary', text: 'Train this tower', onclick: () => onPick?.(cid, d.id) }) : null);
  }

  active = { renderer, disposables, scene, onClose: null };
  const ro = new ResizeObserver(() => { const w = wrap.clientWidth; if (!w) return; renderer.setSize(w, Math.round(w * 0.56)); camera.aspect = w / Math.round(w * 0.56); camera.updateProjectionMatrix(); render(); });
  ro.observe(wrap);
  active.ro = ro;
  const panel = document.getElementById('panel');
  active.onClose = () => dispose();
  panel.addEventListener('close', active.onClose, { once: true });
  render();
  return `${net.title}: ${towers.length} towers, ${fading.size} with Spider-Sense rings.`;
}

function dispose() {
  if (!active) return;
  const a = active;
  active = null;
  a.ro?.disconnect();
  for (const d of a.disposables) d.dispose?.();
  a.renderer.dispose();
  a.renderer.forceContextLoss?.();
  a.renderer.domElement.remove();
}
