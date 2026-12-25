// Global hotkey -> remember the app you were in -> bring the JARVIS tab forward -> start listening.
const COMPANION = 'http://127.0.0.1:7777';

chrome.runtime.onMessage.addListener((msg, sender) => {
  if (msg?.type === 'jarvis-here' && sender.tab) chrome.storage.session.set({ jarvisTab: sender.tab.id, jarvisUrl: sender.tab.url });
  if (msg?.type === 'restore-focus') restorePrevious();
});

async function restorePrevious() {
  const { prevTab, prevAt } = await chrome.storage.session.get(['prevTab', 'prevAt']);
  if (!prevTab || Date.now() - prevAt > 5 * 60e3) return;
  try {
    const t = await chrome.tabs.get(prevTab);
    await chrome.windows.update(t.windowId, { focused: true });
    await chrome.tabs.update(t.id, { active: true });
  } catch { /* tab closed */ }
}

async function findJarvisTab() {
  const { jarvisTab } = await chrome.storage.session.get('jarvisTab');
  if (jarvisTab) { try { return await chrome.tabs.get(jarvisTab); } catch { /* closed */ } }
  const [t] = await chrome.tabs.query({ url: ['http://127.0.0.1:7777/*', 'http://localhost:7777/*'] });
  return t || null;
}

chrome.commands.onCommand.addListener(async (command) => {
  if (command !== 'jarvis-listen') return;
  // 1. Tell the companion which app is in front, so dictated text can be typed back into it.
  try { await fetch(COMPANION + '/bridge/remember-frontmost', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}', signal: AbortSignal.timeout(500) }); } catch { /* companion optional */ }
  // 2. Remember the Chrome tab you were on.
  const [active] = await chrome.tabs.query({ active: true, lastFocusedWindow: true });
  const tab = await findJarvisTab();
  if (active && (!tab || active.id !== tab.id)) await chrome.storage.session.set({ prevTab: active.id, prevAt: Date.now() });
  // 3. Bring JARVIS forward and start listening.
  if (!tab) {
    const { jarvisUrl } = await chrome.storage.session.get('jarvisUrl');
    const base = jarvisUrl ? new URL(jarvisUrl).origin : 'http://127.0.0.1:7777';
    await chrome.tabs.create({ url: base + '/?listen=1' });
    return;
  }
  await chrome.windows.update(tab.windowId, { focused: true });
  await chrome.tabs.update(tab.id, { active: true });
  chrome.tabs.sendMessage(tab.id, { type: 'listen' }).catch(() => {});
});
