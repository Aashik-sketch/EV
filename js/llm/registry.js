// Provider registry and model discovery. Model names change every few months (the cause of "key failed" in v3:
// llama-3.3-70b:free and gemini-2.5-flash were retired). EV now asks each provider which models your key can use,
// picks the best one, caches it for a day, and re-discovers automatically when a model disappears.
export const REG = {
  groq: { name: 'Groq', api: 'openai', base: 'https://api.groq.com/openai/v1', cors: true, rpm: 28, shape: /^gsk_[A-Za-z0-9]{20,}$/,
    prefer: [/gpt-oss-120b/, /llama-3\.3-70b/, /qwen3/i, /llama-4-maverick/, /kimi/, /gpt-oss-20b/, /llama-3\.1-8b/], fast: [/llama-3\.1-8b-instant/, /gpt-oss-20b/],
    vision: [/llama-4-(?:scout|maverick)/, /vision|-vl/i], avoid: /whisper|guard|tts|embed|distil|compound|safeguard|orpheus|playai|allam/i, signup: 'https://console.groq.com/keys' },
  cerebras: { name: 'Cerebras', api: 'openai', base: 'https://api.cerebras.ai/v1', cors: true, rpm: 28, shape: /^csk-[A-Za-z0-9]{20,}$/,
    prefer: [/gpt-oss-120b/, /llama-3\.3-70b/, /qwen-3-235b/, /qwen/, /llama/], fast: [/llama3\.1-8b|llama-3\.1-8b/], avoid: /embed/, signup: 'https://cloud.cerebras.ai' },
  gemini: { name: 'Gemini', api: 'gemini', base: 'https://generativelanguage.googleapis.com/v1beta', cors: true, rpm: 9, shape: /^AIza[0-9A-Za-z_-]{30,}$/, visionAll: true, signup: 'https://aistudio.google.com/apikey' },
  openrouter: { name: 'OpenRouter', api: 'openai', base: 'https://openrouter.ai/api/v1', cors: true, rpm: 16, shape: /^sk-or-[A-Za-z0-9-]{20,}$/, publicModels: true, freeOnly: true,
    prefer: [/llama-3\.3-70b/, /deepseek/, /gpt-oss-120b/, /qwen3|qwen-3/, /glm-5/, /gemma-4-31b/, /gemma/, /nemotron-3\.5-lightning/, /nemotron/, /mistral/, /llama/], vision: [/-vl|vision|gemma-4/],
    avoid: /^~|toolcall|omni|guard|embed|lfm-3-1\.7b/, signup: 'https://openrouter.ai/keys' },
  nvidia: { name: 'NVIDIA', api: 'openai', base: 'https://integrate.api.nvidia.com/v1', cors: false, rpm: 35, shape: /^nvapi-[A-Za-z0-9_-]{20,}$/, publicModels: true,
    prefer: [/nemotron-3\.5-lightning/, /llama-3\.3-70b/, /kimi/, /glm-5/, /deepseek/, /qwen3/, /gpt-oss/, /nemotron-3-ultra/, /nemotron/, /llama/], fast: [/lightning|bolt|nano|8b/],
    vision: [/-vl-|vision/], avoid: /embed|guard|safety|reward|rerank|decision|clip|parse|retriever|pii|starcoder|omni|gliner|bolt-e4b/, signup: 'https://build.nvidia.com' },
  huggingface: { name: 'Hugging Face', api: 'openai', base: 'https://router.huggingface.co/v1', cors: true, rpm: 10, shape: /^hf_[A-Za-z0-9]{20,}$/,
    prefer: [/llama-3\.3-70b/i, /qwen.*instruct/i, /deepseek/i, /gpt-oss/i, /gemma/i, /llama/i], avoid: /embed|vl|vision|omni|coder-480/i, signup: 'https://huggingface.co/settings/tokens' },
  opencode: { name: 'OpenCode', api: 'openai', base: 'https://opencode.ai/inference/openai/v1', modelsUrl: 'https://opencode.ai/inference/v1/models', cors: false, rpm: 18, publicModels: true, freeOnly: 'price',
    prefer: [/deepseek.*free/, /free$/, /big-pickle/], avoid: /jev|decision|embed/, signup: 'https://opencode.ai/console' },
  mistral: { name: 'Mistral', api: 'openai', base: 'https://api.mistral.ai/v1', cors: true, rpm: 50, shape: null,
    prefer: [/^mistral-small-latest$/, /^mistral-medium-latest$/, /open-mistral-nemo/, /ministral-8b/, /mistral-small/], avoid: /embed|moderation|ocr|codestral-embed|voxtral/, signup: 'https://console.mistral.ai/api-keys' },
  anthropic: { name: 'Claude', api: 'anthropic', base: 'https://api.anthropic.com/v1', cors: true, rpm: 40, shape: /^sk-ant-[A-Za-z0-9_-]{20,}$/, visionAll: true, paid: true, signup: 'https://console.anthropic.com' },
  custom: { name: 'Custom', api: 'openai', base: '', cors: true, rpm: 30 },
};
export const KEYED = ['groq', 'cerebras', 'gemini', 'openrouter', 'nvidia', 'huggingface', 'opencode', 'mistral', 'anthropic', 'custom'];
// OpenAI-compatible servers that run on this laptop. EV finds whichever is running (no setup in EV needed).
export const LOCAL_SERVERS = [
  { id: 'ollama', name: 'Ollama', port: 11434 }, { id: 'lmstudio', name: 'LM Studio', port: 1234 },
  { id: 'jan', name: 'Jan', port: 1337 }, { id: 'llamacpp', name: 'llama.cpp', port: 8080 },
];

export function detectProvider(key, hint = '') {
  const k = String(key).trim();
  const named = { claude: 'anthropic', hf: 'huggingface', 'hugging face': 'huggingface', huggingface: 'huggingface', nim: 'nvidia' }[hint] || hint;
  for (const [id, p] of Object.entries(REG)) if (p.shape && p.shape.test(k)) return id;
  return REG[named] && named !== 'custom' && /^[A-Za-z0-9_.\-]{16,300}$/.test(k) ? named : null;
}

const firstMatch = (ids, patterns) => { for (const re of patterns || []) { const m = ids.find((id) => re.test(id)); if (m) return m; } return null; };

// Pure: picks chat, fast and vision models from a provider's model list.
export function pickModels(id, list) {
  const p = REG[id];
  if (p.api === 'gemini') return pickGemini(list);
  let rows = (list?.data || list?.models || []).map((m) => (typeof m === 'string' ? { id: m } : m)).filter((m) => m && m.id);
  if (p.freeOnly === true) rows = rows.filter((m) => /:free$/.test(m.id) || (m.pricing && +m.pricing.prompt === 0 && +m.pricing.completion === 0));
  if (p.freeOnly === 'price') rows = rows.filter((m) => (m.type || 'chat') === 'chat' && (/free$/.test(m.id) || (m.cost?.text?.input?.price === 0 && m.cost?.text?.output?.price === 0)));
  rows = rows.filter((m) => !(p.avoid && p.avoid.test(m.id)) && (!m.architecture || (m.architecture.output_modalities || ['text']).includes('text')));
  const ids = rows.map((m) => m.id);
  if (!ids.length) return null;
  const chat = firstMatch(ids, p.prefer) || ids[0];
  return { chat, fast: firstMatch(ids, p.fast) || chat, vision: p.visionAll ? chat : firstMatch(ids, p.vision), count: ids.length };
}

// Gemini: prefer Google's auto-updating aliases, otherwise the newest stable Flash / Flash-Lite.
export function pickGemini(list) {
  const names = (list?.models || []).filter((m) => (m.supportedGenerationMethods || []).includes('generateContent')).map((m) => String(m.name).replace(/^models\//, ''))
    .filter((n) => /^gemini/.test(n) && !/image|tts|live|embedding|aqa|robotics|computer-use|native-audio|thinking/.test(n));
  if (!names.length) return null;
  const ver = (n) => parseFloat((n.match(/^gemini-(\d+(?:\.\d+)?)/) || [])[1] || '0');
  const stable = (n) => !/preview|exp/.test(n);
  const best = (re) => names.filter((n) => re.test(n)).sort((a, b) => (stable(b) - stable(a)) || ver(b) - ver(a))[0];
  const chat = names.includes('gemini-flash-latest') ? 'gemini-flash-latest' : best(/flash(?!-lite)/) || names[0];
  const fast = names.includes('gemini-flash-lite-latest') ? 'gemini-flash-lite-latest' : best(/flash-lite/) || chat;
  return { chat, fast, vision: chat, count: names.length };
}

// Classifies a provider error so EV can react correctly instead of just "failed".
export function classifyError(status, message = '') {
  const m = String(message).toLowerCase();
  if (status === 401 || status === 403 || /invalid (?:api )?key|unauthori[sz]ed|api key not valid|permission denied|incorrect api key/.test(m)) {
    if (/free.*(?:require|only).*opencode|requires? opencode/.test(m)) return 'client-only';
    return 'auth';
  }
  if (status === 404 || /model.*(?:not found|does not exist|decommission|deprecated|no longer|not supported|unavailable)|no endpoints found|unknown model|invalid model/.test(m)) return 'model';
  if (status === 402 || /insufficient|credits|payment|billing/.test(m)) return 'credits';
  if (status === 429 || /rate limit|quota|too many requests|resource.?exhausted/.test(m)) return /per day|daily|rpd|requests per day|quota exceeded for metric.*day/.test(m) ? 'daily' : 'rate';
  if (status === 413 || /too large|context length|maximum context|tokens? (?:limit|exceed)/.test(m)) return 'too-long';
  if (status >= 500) return 'server';
  if (status === 0) return 'network';
  return 'other';
}

export const ERROR_HELP = {
  auth: 'the key was rejected: check it was copied completely, or create a new one',
  'client-only': "this provider's free models only work inside its own app",
  model: 'the model was retired; EV picked a new one automatically',
  credits: 'the free credit on this key is used up',
  daily: "today's free limit is used up; it resets tomorrow",
  rate: 'too many requests in a minute; EV waits and uses another key',
  'too-long': 'the request was too long; EV shortened it',
  server: 'the provider had a temporary problem',
  network: "the provider couldn't be reached (offline or blocked)",
  other: 'unexpected error',
};
