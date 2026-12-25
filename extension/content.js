// Runs only on pages that declare themselves as JARVIS (<meta name="jarvis-app">). Relays messages both ways.
if (document.querySelector('meta[name="jarvis-app"]')) {
  chrome.runtime.sendMessage({ type: 'jarvis-here' });
  chrome.runtime.onMessage.addListener((msg) => {
    if (msg?.type === 'listen') window.postMessage({ source: 'jarvis-extension', type: 'listen' }, location.origin);
  });
  window.addEventListener('message', (e) => {
    if (e.source !== window || e.data?.source !== 'jarvis-page') return;
    if (e.data.type === 'restore-focus') chrome.runtime.sendMessage({ type: 'restore-focus' });
  });
}
