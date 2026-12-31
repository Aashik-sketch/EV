// POST /api/llm : relays AI requests for providers that block browsers (NVIDIA, OpenCode). Remote providers only.
// The request carries the user's own key; this function holds no secrets and stores nothing.
import { relay } from './_relay.js';

export async function POST(request) {
  const len = Number(request.headers.get('content-length') || 0);
  if (len > 15 * 1024 * 1024) return new Response('{"error":{"message":"request too large"}}', { status: 413, headers: { 'content-type': 'application/json' } });
  let body;
  try { body = await request.json(); } catch { return new Response('{"error":{"message":"body must be JSON"}}', { status: 400, headers: { 'content-type': 'application/json' } }); }
  return relay(body, { allowLocal: false, signal: request.signal });
}

export function GET() {
  return new Response('{"error":{"message":"Use POST"}}', { status: 405, headers: { 'content-type': 'application/json' } });
}
