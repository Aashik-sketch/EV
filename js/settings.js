// User settings, stored only in this browser (localStorage).
const KEY = 'jarvis.settings.v1';

export const DEFAULTS = {
  name: '',
  lang: 'en-IN',
  voiceName: '',
  rate: 1.06,
  speak: true,
  followUp: true,
  hotkey: 'Backquote',
  endpointMs: 850,
  keys: { groq: '', gemini: '', openrouter: '' },
  models: {
    groq: 'llama-3.3-70b-versatile',
    groqVision: 'meta-llama/llama-4-scout-17b-16e-instruct',
    gemini: 'gemini-2.5-flash',
    openrouter: 'meta-llama/llama-3.3-70b-instruct:free',
    ollama: 'llama3.2',
  },
  useOllama: false,
  usePollinations: true,
  race: true,
  fastBudgetMs: 1500,
  companionUrl: 'http://127.0.0.1:7777',
  icsUrl: '',
  leadMinutes: 5,
  city: 'Chennai',
  lat: 13.0827,
  lon: 80.2707,
  lowPower: 'auto',
  autoLearn: true,
};

function merge(base, over) {
  const out = { ...base };
  for (const [k, v] of Object.entries(over || {})) {
    out[k] = v && typeof v === 'object' && !Array.isArray(v) && base[k] && typeof base[k] === 'object' ? merge(base[k], v) : v;
  }
  return out;
}

let current = (() => {
  try { return merge(DEFAULTS, JSON.parse(localStorage.getItem(KEY) || '{}')); } catch { return merge(DEFAULTS, {}); }
})();
const listeners = new Set();

export const settings = {
  get: () => current,
  getPath(path) { return path.split('.').reduce((o, k) => (o == null ? o : o[k]), current); },
  setPath(path, value) {
    const keys = path.split('.');
    const next = structuredClone(current);
    let o = next;
    for (const k of keys.slice(0, -1)) o = o[k] ??= {};
    o[keys[keys.length - 1]] = value;
    current = next;
    localStorage.setItem(KEY, JSON.stringify(current));
    listeners.forEach((fn) => fn(current, path));
  },
  onChange(fn) { listeners.add(fn); return () => listeners.delete(fn); },
};
