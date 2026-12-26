// Global hotkeys -> remember the app you were in -> (optionally) grab selection/page text from the active tab ->
// bring the EV tab forward -> listen, analyse, or read aloud.
const COMPANION = 'http://127.0.0.1:7777';
const EV_URLS = ['http://127.0.0.1:7777/*', 'http://localhost:7777/*'];

chrome.runtime.onMessage.addListener((msg, sender) => {
  if (msg?.type === 'ev-here' && sender.tab) chrome.storage.session.set({ evTab: sender.tab.id, evUrl: sender.tab.url });
  if (msg?.type === 'restore-focus') restorePrevious();
});

async function restorePrevious() {
  const { prevTab, prevAt } = await chrome.storage.session.get(['prevTab', 'prevAt']);
  if (!prevTab || Date.now() - prevAt > 5 * 60e3) return;
  try { const t = await chrome.tabs.get(prevTab); await chrome.windows.update(t.windowId, { focused: true }); await chrome.tabs.update(t.id, { active: true }); } catch { /* closed */ }
}

async function findEvTab() {
  const { evTab } = await chrome.storage.session.get('evTab');
  if (evTab) { try { return await chrome.tabs.get(evTab); } catch { /* closed */ } }
  const [t] = await chrome.tabs.query({ url: EV_URLS });
  return t || null;
}

// Runs inside the page you were reading (only when you press the hotkey; activeTab grants one-time access).
function grab() {
  const sel = String(getSelection() || '').trim();
  const root = document.querySelector('article, main, [role=main]') || document.body;
  const text = (root.innerText || '').replace(/\n{3,}/g, '\n\n').trim().slice(0, 30000);
  return { selection: sel.slice(0, 20000), text, title: document.title, url: location.href };
}

chrome.commands.onCommand.addListener(async (command) => {
  if (!['ev-listen', 'ev-lens', 'ev-read'].includes(command)) return;
  try { await fetch(COMPANION + '/bridge/remember-frontmost', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}', signal: AbortSignal.timeout(500) }); } catch { /* companion optional */ }
  const [active] = await chrome.tabs.query({ active: true, lastFocusedWindow: true });
  const tab = await findEvTab();
  let payload = null;
  if (active && (!tab || active.id !== tab.id)) {
    await chrome.storage.session.set({ prevTab: active.id, prevAt: Date.now() });
    if (command !== 'ev-listen') {
      try { [{ result: payload }] = await chrome.scripting.executeScript({ target: { tabId: active.id }, func: grab }); } catch { payload = null; /* chrome:// pages or no access */ }
    }
  }
  const type = { 'ev-listen': 'listen', 'ev-lens': 'lens', 'ev-read': 'read' }[command];
  if (!tab) {
    const { evUrl } = await chrome.storage.session.get('evUrl');
    await chrome.tabs.create({ url: (evUrl ? new URL(evUrl).origin : 'http://127.0.0.1:7777') + (type === 'listen' ? '/?listen=1' : '/') });
    return;
  }
  await chrome.windows.update(tab.windowId, { focused: true });
  await chrome.tabs.update(tab.id, { active: true });
  chrome.tabs.sendMessage(tab.id, { type, payload }).catch(() => {});
});
