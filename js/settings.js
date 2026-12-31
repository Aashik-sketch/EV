// User settings, stored only in this browser (localStorage). Keys are pools: several free keys per provider rotate automatically.
const KEY = 'ev.settings.v1';

export const DEFAULTS = {
  name: '',
  lang: 'auto',          // auto | en | ta : reply language
  speechLang: 'en-IN',   // recognition language; switches to ta-IN when you say "Tamil la pesu"
  voiceName: '',
  voiceNameTa: '',
  rate: 1.05,
  speak: true,
  followUp: true,
  hotkey: 'Backquote',
  endpointMs: 1100,      // silence that ends a voice command; longer automatically after "and", "the", "of"…
  wake: 'off',           // off | on | auto (pauses on low battery). Opt-in: the microphone stays open while on
  suit: 'auto',          // auto | stealth (Eco) | classic (Balanced) | iron (Power boost)
  memoryMode: 'progress',// off | progress (evidence + approved facts) | full (chat history too, auto-expiring)
  retentionDays: 30,
  verify: true,          // proof-carrying answers for maths/code/science (Classic and Iron Spider suits)
  useChromeAI: true,     // Chrome's on-device model when available (free, offline)
  useOwnModel: false,    // your trained EV-Me model (offline answers)
  trackApps: false,      // study sessions: also note which app is in front (companion), every 60 s
  supabaseUrl: '',
  supabaseAnon: '',
  syncEmail: '',
  persona: 'buddy',      // buddy | coach | professor
  keys: { groq: '', gemini: '', cerebras: '', openrouter: '', nvidia: '', huggingface: '', opencode: '', mistral: '', anthropic: '', custom: '' },
  customBase: '',        // any OpenAI-compatible API, e.g. https://api.together.xyz/v1
  customModel: '',
  useLocal: 'auto',      // auto: use Ollama / LM Studio / Jan / llama.cpp when running on this laptop
  sttEngine: 'auto',     // auto | local (offline faster-whisper through the companion) | browser
  wakeEngine: 'auto',    // auto | local (openWakeWord/Vosk) | windows (System.Speech) | browser
  models: { anthropic: 'claude-sonnet-4-5' }, // other providers: discovered per key (fixed names were why keys "failed")
  v: 4,
  usePollinations: true,
  race: false,           // send each question to one route at a time: free quotas last much longer
  fastBudgetMs: 1500,
  companionUrl: 'http://127.0.0.1:7777',
  icsUrl: '',
  leadMinutes: 10,
  city: 'Chennai',
  lat: 13.0827,
  lon: 80.2707,
  lowPower: 'auto',
  autoLearn: true,
  hologram: true,
  distractions: 'Instagram, YouTube, WhatsApp, Netflix, Hotstar, Reddit, Twitter, X, Discord, Telegram, Facebook',
  email: '',
};

function merge(base, over) {
  const out = { ...base };
  for (const [k, v] of Object.entries(over || {})) {
    out[k] = v && typeof v === 'object' && !Array.isArray(v) && base[k] && typeof base[k] === 'object' ? merge(base[k], v) : v;
  }
  return out;
}

function load() {
  try {
    const saved = localStorage.getItem(KEY) ?? localStorage.getItem('jarvis.settings.v1'); // carry settings over from JARVIS
    const raw = JSON.parse(saved || '{}');
    const s = merge(DEFAULTS, raw);
    if (s.leadMinutes === 5) s.leadMinutes = 10;
    if (saved && !(raw.v >= 4)) { // from EV 3: drop saved fixed model names (many were retired) and stop racing (it doubled quota use)
      s.models = { anthropic: s.models?.anthropic || DEFAULTS.models.anthropic };
      s.race = false;
      delete s.useOllama;
      s.v = 4;
      localStorage.setItem(KEY, JSON.stringify(s));
    }
    if (typeof s.lang !== 'string' || !['auto', 'en', 'ta'].includes(s.lang)) { s.speechLang = s.lang || 'en-IN'; s.lang = 'auto'; }
    return s;
  } catch { return merge(DEFAULTS, {}); }
}

let current = load();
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

// "save key gsk_..." : recognise the provider from the key's shape (or the name you said) and add it to that pool.
import { detectProvider } from './llm/registry.js';
export function saveKey(raw, hint = '') {
  const key = String(raw).trim().replace(/^["']|["']$/g, '');
  const provider = detectProvider(key, String(hint).toLowerCase().trim());
  if (!provider) return null;
  const pool = splitKeys(current.keys[provider]);
  if (!pool.includes(key)) pool.push(key);
  settings.setPath('keys.' + provider, pool.join(','));
  return { provider, count: pool.length };
}
export const splitKeys = (s) => String(s || '').split(/[\s,]+/).map((x) => x.trim()).filter(Boolean);
