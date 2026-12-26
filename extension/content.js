// Runs only on pages that declare themselves as EV (<meta name="ev-app">). Relays messages both ways.
if (document.querySelector('meta[name="ev-app"]')) {
  chrome.runtime.sendMessage({ type: 'ev-here' });
  chrome.runtime.onMessage.addListener((msg) => {
    if (['listen', 'lens', 'read'].includes(msg?.type)) window.postMessage({ source: 'ev-extension', type: msg.type, payload: msg.payload || null }, location.origin);
  });
  window.addEventListener('message', (e) => {
    if (e.source !== window || e.data?.source !== 'ev-page') return;
    if (e.data.type === 'restore-focus') chrome.runtime.sendMessage({ type: 'restore-focus' });
  });
}
