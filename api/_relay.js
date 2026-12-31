// Relay for AI providers that refuse direct browser requests (NVIDIA, OpenCode) and for local model servers.
// Used by /api/llm on Vercel (remote hosts only) and by the companion (also loopback model servers).
// Only fixed provider hosts are allowed, redirects are refused, and the caller's own key is forwarded unchanged.
// Nothing is logged or stored. Files starting with "_" are not exposed as Vercel routes.
const REMOTE = new Set(['api.groq.com', 'api.cerebras.ai', 'generativelanguage.googleapis.com', 'openrouter.ai', 'integrate.api.nvidia.com', 'router.huggingface.co',
  'opencode.ai', 'api.mistral.ai', 'api.anthropic.com', 'api.together.xyz', 'api.deepseek.com', 'api.fireworks.ai', 'text.pollinations.ai', 'api.sambanova.ai']);
const LOCAL_PORTS = new Set(['11434', '1234', '1337', '8080', '8090']);
const FORWARD = ['authorization', 'x-api-key', 'x-goog-api-key', 'anthropic-version', 'http-referer', 'x-title', 'content-type', 'accept'];
const MAX_BODY = 15 * 1024 * 1024;

export function checkTarget(target, { allowLocal = false } = {}) {
  let u;
  try { u = new URL(String(target)); } catch { return 'target must be a URL'; }
  if (u.username || u.password) return 'credentials in URL are not allowed';
  const local = (u.hostname === '127.0.0.1' || u.hostname === 'localhost') && u.protocol === 'http:' && LOCAL_PORTS.has(u.port);
  if (local) return allowLocal ? null : 'local model servers are only reachable through the EV companion';
  if (u.protocol !== 'https:' || u.port || !REMOTE.has(u.hostname)) return `host ${u.hostname} is not an allowed AI provider`;
  return null;
}

const json = (status, error) => new Response(JSON.stringify({ error: { message: error } }), { status, headers: { 'content-type': 'application/json', 'cache-control': 'no-store' } });

export async function relay(req, { allowLocal = false, signal } = {}) {
  if (!req || typeof req !== 'object') return json(400, 'body must be JSON {target, method, headers, body}');
  const bad = checkTarget(req.target, { allowLocal });
  if (bad) return json(400, bad);
  const method = req.method === 'GET' ? 'GET' : 'POST';
  if (typeof req.body === 'string' && req.body.length > MAX_BODY) return json(413, 'request too large');
  const headers = {};
  for (const [k, v] of Object.entries(req.headers || {})) if (FORWARD.includes(k.toLowerCase()) && typeof v === 'string' && v.length < 4096) headers[k.toLowerCase()] = v;
  let upstream;
  try {
    upstream = await fetch(req.target, { method, headers, body: method === 'POST' ? (typeof req.body === 'string' ? req.body : JSON.stringify(req.body ?? {})) : undefined, redirect: 'error', signal });
  } catch (e) {
    return json(502, signal?.aborted ? 'cancelled' : 'provider unreachable: ' + (e.cause?.code || e.message));
  }
  const out = { 'content-type': upstream.headers.get('content-type') || 'application/json', 'cache-control': 'no-store' };
  const ra = upstream.headers.get('retry-after');
  if (ra) out['retry-after'] = ra;
  return new Response(upstream.body, { status: upstream.status, headers: out });
}
