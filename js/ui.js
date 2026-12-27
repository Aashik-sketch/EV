// DOM helpers. All untrusted text goes through textContent; links are restricted to http(s).
export const $ = (sel, root = document) => root.querySelector(sel);

export function safeUrl(u, allowData = false) {
  try {
    const x = new URL(u, location.href);
    if (x.protocol === 'https:' || x.protocol === 'http:' || (allowData && (x.protocol === 'data:' || x.protocol === 'blob:'))) return x.href;
  } catch { /* invalid */ }
  return null;
}

export function h(tag, attrs = {}, ...kids) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs || {})) {
    if (v == null || v === false) continue;
    if (k === 'class') el.className = v;
    else if (k === 'text') el.textContent = v;
    else if (k === 'style') { for (const decl of String(v).split(';')) { const i = decl.indexOf(':'); if (i > 0) el.style.setProperty(decl.slice(0, i).trim(), decl.slice(i + 1).trim()); } }
    else if (k.startsWith('on') && typeof v === 'function') el.addEventListener(k.slice(2), v);
    else if (k === 'href') { const u = safeUrl(v); if (u) { el.href = u; el.target = '_blank'; el.rel = 'noopener noreferrer'; } }
    else if (k === 'src') { const u = safeUrl(v, true); if (u) el.src = u; }
    else el.setAttribute(k, v === true ? '' : v);
  }
  for (const kid of kids.flat(Infinity)) if (kid != null && kid !== false) el.append(kid instanceof Node ? kid : document.createTextNode(String(kid)));
  return el;
}

function inline(text, sources) {
  const out = [];
  const re = /(`[^`]+`)|(\*\*[^*]+\*\*)|\[([^\]]+)\]\((https?:\/\/[^\s)]+)\)|(https?:\/\/[^\s<>()]+[^\s<>().,;:!?])|\[(\d{1,2})\]/g;
  let last = 0, m;
  while ((m = re.exec(text))) {
    if (m.index > last) out.push(text.slice(last, m.index));
    if (m[1]) out.push(h('code', { text: m[1].slice(1, -1) }));
    else if (m[2]) out.push(h('strong', { text: m[2].slice(2, -2) }));
    else if (m[3]) out.push(h('a', { href: m[4], text: m[3] }));
    else if (m[5]) out.push(h('a', { href: m[5], text: m[5].replace(/^https?:\/\/(www\.)?/, '').slice(0, 48) }));
    else if (m[6]) {
      const s = sources?.[+m[6] - 1];
      out.push(s ? h('a', { class: 'cite', href: s.url, title: s.title, text: m[6] }) : `[${m[6]}]`);
    }
    last = re.lastIndex;
  }
  if (last < text.length) out.push(text.slice(last));
  return out;
}

// Minimal, safe markdown: paragraphs, lists, headings, code blocks, bold, code, links, citations.
export function md(text, sources) {
  const frag = document.createDocumentFragment();
  const parts = String(text).split(/```(\w*)\n?([\s\S]*?)(?:```|$)/g);
  for (let i = 0; i < parts.length; i += 3) {
    for (const block of parts[i].split(/\n{2,}/)) {
      const lines = block.split('\n').filter((l) => l.trim());
      if (!lines.length) continue;
      if (lines.every((l) => /^\s*(?:[-*•]|\d+[.)])\s+/.test(l))) {
        const ordered = /^\s*\d/.test(lines[0]);
        frag.append(h(ordered ? 'ol' : 'ul', {}, lines.map((l) => h('li', {}, inline(l.replace(/^\s*(?:[-*•]|\d+[.)])\s+/, ''), sources)))));
      } else if (/^#{1,4}\s/.test(lines[0]) && lines.length === 1) {
        frag.append(h('h4', {}, inline(lines[0].replace(/^#+\s*/, ''), sources)));
      } else {
        const p = h('p');
        lines.forEach((l, j) => { if (j) p.append(h('br')); p.append(...inline(l.replace(/^#+\s*/, ''), sources)); });
        frag.append(p);
      }
    }
    if (parts[i + 2] !== undefined && parts[i + 2] !== '') {
      const code = parts[i + 2].replace(/\n$/, '');
      frag.append(h('div', { class: 'codeblock' },
        h('button', { class: 'copy', text: 'Copy', onclick: (e) => { navigator.clipboard.writeText(code); e.target.textContent = 'Copied'; } }),
        h('pre', {}, h('code', { text: code }))));
    }
  }
  return frag;
}

// ---------- conversation ----------
const log = () => $('#log');
function scroll() { const l = log(); l.scrollTop = l.scrollHeight; }

export function addUser(text) {
  log().append(h('div', { class: 'msg user' }, h('div', { class: 'bubble', text })));
  scroll();
}

export function addAssistant(meta = '') {
  const body = h('div', { class: 'bubble' });
  const metaEl = h('div', { class: 'meta', text: meta });
  const el = h('div', { class: 'msg ev streaming' }, h('div', { class: 'who', text: 'E.V.' }), body, metaEl);
  log().append(el);
  scroll();
  let raw = '';
  return {
    el,
    append(t) { raw += t; body.textContent = raw.replace(/(?:^|\n)\s*ACTION\b[\s\S]*$/, ''); scroll(); },
    set(t, sources) { raw = t; body.replaceChildren(md(t, sources)); el.classList.remove('streaming'); scroll(); },
    meta(t) { metaEl.textContent = t; },
    card(node) { el.append(node); scroll(); },
    get text() { return raw; },
  };
}

export function say(text, extra = {}) {
  const a = addAssistant(extra.meta || '');
  a.set(text, extra.sources);
  if (extra.card) a.card(extra.card);
  return a;
}

// ---------- HUD ----------
export function setState(state, label) {
  document.body.dataset.state = state;
  $('#state-label').textContent = label || { idle: 'STANDBY', listening: 'LISTENING', thinking: 'THINKING', speaking: 'SPEAKING', dictation: 'DICTATING' }[state] || state.toUpperCase();
}
export function setLive(text) { $('#live').textContent = text || ''; }

let traceT0 = 0;
export function trace(step, detail = '', reset = false) {
  const t = $('#trace');
  if (reset) { t.replaceChildren(); traceT0 = performance.now(); }
  const ms = Math.round(performance.now() - traceT0);
  t.append(h('span', { class: 'step' }, h('b', { text: step }), detail ? ' ' + detail : '', h('i', { text: ` ${ms} ms` })));
  while (t.children.length > 6) t.firstChild.remove();
}

export function chip(id, text, ok) {
  const el = $('#' + id);
  if (!el) return;
  el.querySelector('span').textContent = text;
  el.classList.toggle('ok', ok === true);
  el.classList.toggle('warn', ok === false);
}

export function toast(text, kind = '') {
  const t = h('div', { class: 'toast ' + kind, text });
  $('#toasts').append(t);
  setTimeout(() => t.classList.add('out'), 4200);
  setTimeout(() => t.remove(), 4800);
}

export function linkCard(items) {
  return h('div', { class: 'cards' }, items.map((it) => h('a', { class: 'card', href: it.url },
    it.thumb ? h('img', { src: it.thumb, alt: '', loading: 'lazy' }) : null,
    h('div', {}, h('b', { text: it.title }), it.meta ? h('small', { text: it.meta }) : null, it.snippet ? h('p', { text: it.snippet }) : null))));
}

export function buttonCard(label, onclick, sub = '') {
  return h('div', { class: 'cards' }, h('button', { class: 'card action', onclick }, h('b', { text: label }), sub ? h('small', { text: sub }) : null));
}

export function openPanel(title, content, wide = false) {
  const d = $('#panel');
  $('#panel-title').textContent = title;
  $('#panel-body').replaceChildren(content);
  d.classList.toggle('wide', wide);
  if (!d.open) d.showModal();
  return $('#panel-body');
}
