// POST /api/ics {url}: fetches a private Google/Outlook calendar feed for the browser (calendar hosts send no CORS headers).
// Only fixed calendar hosts are allowed and redirects are refused, so this cannot reach arbitrary URLs.
// The URL arrives in the request body (not the query string) so it does not end up in access logs. Nothing is stored.
const ALLOWED = [
  { host: 'calendar.google.com', path: /^\/calendar\/ical\/[^/]+\/[^/]+\/basic\.ics$/ },
  { host: 'outlook.office365.com', path: /^\/owa\/calendar\/[^?#]+\.ics$/ },
  { host: 'outlook.live.com', path: /^\/owa\/calendar\/[^?#]+\.ics$/ },
];
const MAX_BYTES = 5 * 1024 * 1024;

const err = (msg, status) => new Response(JSON.stringify({ error: msg }), { status, headers: { 'content-type': 'application/json', 'cache-control': 'no-store' } });

export async function POST(request) {
  let url;
  try {
    const body = await request.json();
    url = new URL(String(body?.url || ''));
  } catch {
    return err('Send JSON {"url": "<secret iCal address>"}', 400);
  }
  const rule = ALLOWED.find((a) => a.host === url.hostname);
  if (url.protocol !== 'https:' || !rule || !rule.path.test(url.pathname) || url.username || url.password || url.port) {
    return err('Only Google Calendar or Outlook secret iCal (.ics) addresses are allowed.', 400);
  }
  try {
    const r = await fetch(url.href, { redirect: 'error', signal: AbortSignal.timeout(10000), headers: { accept: 'text/calendar' } });
    if (!r.ok) return err(r.status === 404 ? 'Calendar not found. Check the secret address.' : 'Calendar server returned ' + r.status, 502);
    const text = await r.text();
    if (text.length > MAX_BYTES) return err('Calendar is too large.', 413);
    if (!text.includes('BEGIN:VCALENDAR')) return err('That address did not return a calendar.', 502);
    return new Response(text, { status: 200, headers: { 'content-type': 'text/calendar; charset=utf-8', 'cache-control': 'private, no-store' } });
  } catch {
    return err('Could not reach the calendar server.', 502);
  }
}

export function GET() {
  return err('Use POST', 405);
}
