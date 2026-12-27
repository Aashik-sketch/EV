// Memory Vault (what EV knows, why, and the controls to edit, export or erase it) and Power Console (suit mode,
// background jobs, storage, microphone, local models). Training exports are explicit and redacted.
import { memory } from '../memory.js';
import { settings } from '../settings.js';
import { courses } from '../mastery-store.js';
import { list as jobs, nextWake } from '../scheduler.js';
import { SUITS, state as power, storageInfo, fmtBytes } from '../power.js';
import { voice } from '../voice.js';
import { chromeAIStatus, banditStats } from '../brain.js';
import * as sync from '../sync.js';
import { h, openPanel, toast } from '../ui.js';

const download = (name, text, type = 'application/json') => { const a = h('a', { download: name }); a.href = URL.createObjectURL(new Blob([text], { type })); a.click(); };
const MODEL_FILES = ['xgb-recall.json', 'ev-me.json', 'ev-me.bin'];

export async function openVault() {
  const st = await memory.stats();
  const store = await storageInfo();
  const cs = await courses();
  const ev = await memory.evidence();
  const perCourse = {};
  for (const e of ev) perCourse[e.course] = (perCourse[e.course] || 0) + 1;
  const suggestions = await memory.get('suggestions', []);
  const mode = h('select', { class: 'nn-input' }, [['off', 'Off: remember nothing after this tab closes'], ['progress', 'Learning progress: evidence + facts I approve (recommended)'], ['full', 'Full: also keep chat history (auto-deleted after retention)']].map(([v, t]) => h('option', { value: v, text: t })));
  mode.value = settings.get().memoryMode;
  mode.addEventListener('change', () => { settings.setPath('memoryMode', mode.value); toast('Memory mode: ' + mode.value); });
  const ret = h('input', { type: 'number', class: 'nn-input mini', min: 1, max: 365, value: settings.get().retentionDays });
  ret.addEventListener('change', () => settings.setPath('retentionDays', +ret.value || 30));
  const modelIn = h('input', { type: 'file', multiple: true, class: 'hidden', accept: '.json,.bin' });
  modelIn.addEventListener('change', async () => {
    const cache = await caches.open('ev-models');
    let n = 0;
    for (const f of modelIn.files) {
      if (!MODEL_FILES.includes(f.name)) { toast(`Skipped ${f.name}: expected ${MODEL_FILES.join(', ')}`, 'warn'); continue; }
      await cache.put(new URL('/models/' + f.name, location.origin).href, new Response(f, { headers: { 'content-type': f.name.endsWith('.bin') ? 'application/octet-stream' : 'application/json' } }));
      n++;
    }
    toast(`${n} model file${n === 1 ? '' : 's'} loaded. Reload EV to use them.`);
  });
  const facts = memory.facts.slice().reverse();
  const tokenInfo = h('span', { class: 'dim' });

  const body = h('div', { class: 'vault' },
    h('div', { class: 'stats' },
      h('div', {}, h('b', { text: fmtBytes(store.used) }), h('small', { text: `of ${fmtBytes(store.quota)} available` })),
      h('div', {}, h('b', { text: String(ev.length) }), h('small', { text: 'learning events' })),
      h('div', {}, h('b', { text: String(facts.length) }), h('small', { text: 'facts you approved' })),
      h('div', {}, h('b', { text: String(st.messages) }), h('small', { text: 'stored chat messages' }))),
    h('h4', { text: 'Memory mode' }), mode, h('label', { class: 'row' }, 'Delete stored chat after', ret, 'days'),
    h('p', { class: 'dim', text: 'Before anything is stored, API keys, passwords, OTPs, emails, phone and card numbers are removed. Health, religion, money and similar topics are never inferred.' }),
    suggestions.length ? [h('h4', { text: 'Suggested memories (not saved yet)' }), h('ul', { class: 'facts' }, suggestions.map((s, i) => h('li', {}, h('span', { text: s }),
      h('button', { class: 'x ok', text: '✓', title: 'Remember', onclick: async (e) => { await memory.addFact(s, 'approved'); suggestions.splice(i, 1); await memory.set('suggestions', suggestions); e.target.closest('li').remove(); } }),
      h('button', { class: 'x', text: '×', title: 'Discard', onclick: async (e) => { suggestions.splice(i, 1); await memory.set('suggestions', suggestions); e.target.closest('li').remove(); } }))))] : null,
    h('h4', { text: 'What EV knows about you' }),
    facts.length ? h('ul', { class: 'facts' }, facts.map((f) => h('li', {}, h('span', { text: f.text }), h('small', { text: `${f.source} · ${new Date(f.ts).toLocaleDateString()}` }),
      h('button', { class: 'x', text: '×', title: 'Forget', onclick: async (e) => { await memory.removeFact(f.id); e.target.closest('li').remove(); } })))) : h('p', { class: 'dim', text: 'Nothing yet. Say "remember that…", or approve a suggestion.' }),
    h('h4', { text: 'Cognitive Flight Recorder' }),
    Object.keys(perCourse).length ? h('ul', { class: 'facts' }, Object.entries(perCourse).map(([c, n]) => h('li', {}, h('span', { text: `${cs[c]?.title || c}: ${n} events` }), h('button', { class: 'x', text: '×', title: 'Delete this course\'s evidence', onclick: async (e) => { if (!confirm('Delete all learning evidence for this course?')) return; await memory.deleteEvidence(c); await memory.remove('mastery3.' + c); e.target.closest('li').remove(); } })))) : h('p', { class: 'dim', text: 'No learning events yet. Answer questions in the Recall Arena.' }),
    h('h4', { text: 'Train your own models' }),
    h('p', { class: 'dim', text: 'Exports are files on your laptop; nothing is uploaded. Train with the scripts in trainer/ (see README), then load the results here.' }),
    h('div', { class: 'row' },
      h('button', { text: 'Export learning evidence (for XGBoost)', onclick: async () => download('ev-evidence.json', JSON.stringify({ format: 'ev-evidence/1', evidence: await memory.evidence() })) }),
      h('button', { text: 'Export training conversations (JSONL)', onclick: async () => {
        if (settings.get().memoryMode !== 'full') { toast('Switch memory mode to Full first; only stored chats can be exported.', 'warn'); return; }
        const t = await memory.trainingExport(1_000_000);
        tokenInfo.textContent = `${t.pairs} conversations, about ${t.tokens.toLocaleString()} tokens (cap 1,000,000).`;
        if (t.pairs) download('ev-training.jsonl', t.jsonl, 'application/jsonl');
      } }), tokenInfo),
    h('div', { class: 'row' },
      h('button', { text: 'Load my models', onclick: () => modelIn.click() }), modelIn,
      h('button', { text: 'Remove loaded models', onclick: async () => { await caches.delete('ev-models'); toast('Models removed.'); } }),
      h('label', { class: 'check' }, (() => { const c = h('input', { type: 'checkbox' }); c.checked = settings.get().useOwnModel; c.addEventListener('change', () => settings.setPath('useOwnModel', c.checked)); return c; })(), ' Use EV-Me for offline answers')),
    h('h4', { text: 'Sync (optional, end-to-end encrypted)' }), syncBox(),
    h('h4', { text: 'Export, import, erase' }),
    h('div', { class: 'row' },
      h('button', { text: 'Export everything', onclick: async () => download('ev-memory.json', JSON.stringify(await memory.exportAll(), null, 1)) }),
      h('button', { text: 'Delete stored chat now', onclick: async () => toast(`Deleted ${await memory.deleteMessagesBefore(Date.now())} messages.`) }),
      h('button', { class: 'danger', text: 'Erase everything', onclick: async () => { if (!confirm('Erase all memory, evidence, courses, learned phrasings, caches and models? Settings stay.')) return; await memory.eraseAll(); toast('Everything erased.'); document.getElementById('panel').close(); } })));
  openPanel('Memory Vault', body, true);
  return '';
}

function syncBox() {
  const s = settings.get();
  const url = h('input', { class: 'nn-input', placeholder: 'https://your-project.supabase.co', value: s.supabaseUrl });
  const key = h('input', { class: 'nn-input', type: 'password', placeholder: 'anon public key', value: s.supabaseAnon });
  const email = h('input', { class: 'nn-input', type: 'email', placeholder: 'you@example.com', value: s.syncEmail });
  const save = () => { settings.setPath('supabaseUrl', url.value.trim()); settings.setPath('supabaseAnon', key.value.trim()); settings.setPath('syncEmail', email.value.trim()); };
  const status = h('span', { class: 'dim', text: sync.signedIn() ? 'Signed in.' : 'Not signed in.' });
  const askPass = () => prompt('Sync passphrase (never stored; use the same one on every device):');
  return h('div', { class: 'syncbox' },
    h('p', { class: 'dim', text: 'Create a free Supabase project, run supabase/schema.sql, then paste the URL and anon key. Data is encrypted with your passphrase before it leaves this device.' }),
    h('div', { class: 'row' }, url, key), h('div', { class: 'row' }, email,
      h('button', { text: 'Email me a sign-in link', onclick: async () => { save(); try { await sync.sendMagicLink(email.value.trim()); toast('Check your email and open the link on this device.'); } catch (e) { toast(e.message, 'warn'); } } }), status),
    h('div', { class: 'row' },
      h('button', { text: 'Back up now', onclick: async () => { const p = askPass(); if (!p) return; try { const r = await sync.backup(p); toast(`Backed up (${Math.round(r.bytes / 1024)} KB encrypted).`); } catch (e) { toast(e.message, 'warn'); } } }),
      h('button', { text: 'Restore from backup', onclick: async () => { const p = askPass(); if (!p) return; try { const r = await sync.restore(p); toast('Restored backup from ' + new Date(r.updated).toLocaleString()); } catch (e) { toast(/decrypt|operation/i.test(e.message) ? 'Wrong passphrase.' : e.message, 'warn'); } } }),
      h('button', { text: 'Sign out', onclick: () => { sync.signOut(); status.textContent = 'Not signed in.'; } })));
}

export async function openPowerConsole() {
  const store = await storageInfo();
  const suit = h('select', { class: 'nn-input' }, [['auto', 'Automatic (Classic when charging, Stealth on low battery)'], ...Object.entries(SUITS).map(([k, v]) => [k, `${v.name} — ${v.short}`])].map(([v, t]) => h('option', { value: v, text: t })));
  suit.value = settings.get().suit;
  suit.addEventListener('change', () => { settings.setPath('suit', suit.value); setTimeout(openPowerConsole, 50); });
  const perms = {};
  for (const n of ['microphone', 'notifications']) perms[n] = await navigator.permissions?.query({ name: n }).then((p) => p.state).catch(() => '?');
  const nw = nextWake();
  const bs = banditStats();
  openPanel('Power Console', h('div', { class: 'power' },
    h('div', { class: 'stats' },
      h('div', {}, h('b', { text: SUITS[power.suit]?.name || power.suit }), h('small', { text: SUITS[power.suit]?.desc || '' })),
      h('div', {}, h('b', { text: power.battery != null ? Math.round(power.battery * 100) + '%' : '—' }), h('small', { text: power.charging ? 'charging' : power.charging === false ? 'on battery' : 'battery unknown' })),
      h('div', {}, h('b', { text: voice.wakeOn ? 'Listening' : 'Off' }), h('small', { text: `"Hey EV" · ${voice.wakeEngine}` })),
      h('div', {}, h('b', { text: fmtBytes(store.used) }), h('small', { text: 'stored by EV' }))),
    h('h4', { text: 'Suit (power mode)' }), suit,
    h('h4', { text: 'Background work' }),
    h('p', { class: 'dim', text: nw ? `Next scheduled wake-up: ${new Date(nw).toLocaleTimeString()}. Between jobs EV does nothing at all.` : 'No jobs scheduled: EV is completely idle.' }),
    h('table', { class: 'ctable' }, h('tr', {}, ['Job', 'Every', 'Next', 'Status'].map((t) => h('th', { text: t }))),
      jobs().map((j) => h('tr', {}, h('td', { text: j.name }), h('td', { text: j.every ? Math.round(j.every / 60e3) + ' min' : 'once' }), h('td', { text: new Date(j.next).toLocaleTimeString() }), h('td', { text: j.paused ? 'paused' : 'armed' })))),
    h('h4', { text: 'Permissions and engines' }),
    h('ul', { class: 'facts' },
      h('li', { text: `Microphone: ${perms.microphone} · in use ${voice.listening ? 'now (listening)' : voice.wakeOn && voice.wakeEngine.startsWith('browser') ? 'for "Hey EV"' : 'no'}` }),
      h('li', { text: `Notifications: ${perms.notifications}` }),
      h('li', { text: `Speech recognition on-device: ${voice.onDevice ? 'yes' : 'no (cloud)'}` }),
      h('li', { text: `Chrome on-device AI: ${chromeAIStatus()}` }),
      h('li', { text: `Network: ${power.online ? 'online' : 'offline (local answers only)'}` }),
      h('li', { text: `AI routes learned: ${Object.keys(bs).filter((k) => !k.includes('|')).length}` })),
    h('p', { class: 'dim', text: 'Biggest savings: keep "Hey EV" off unless you want it, use the Stealth suit on battery, and close the 3D city when done (it releases the GPU).' })), true);
  return '';
}
