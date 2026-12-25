// GET /api/research?source=web|youtube|arxiv&q=...
// Server-side search for sources that do not allow browser (CORS) access. Each source has one fixed upstream host,
// so this cannot be used as an open proxy. Public data only; no secrets.
const UA = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124 Safari/537.36';

const json = (data, status = 200, cache = 'public, max-age=300, s-maxage=3600') =>
  new Response(JSON.stringify(data), { status, headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': cache } });

const decode = (s) => String(s).replace(/<[^>]+>/g, '').replace(/&#x27;|&#39;/g, "'").replace(/&quot;/g, '"').replace(/&amp;/g, '&')
  .replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&nbsp;/g, ' ').replace(/&#(\d+);/g, (_, n) => String.fromCharCode(+n)).replace(/\s+/g, ' ').trim();

function bingTarget(href) {
  const h = href.replace(/&amp;/g, '&');
  const m = h.match(/[?&]u=a1([^&]+)/);
  if (!m) return h;
  try { return Buffer.from(m[1].replace(/-/g, '+').replace(/_/g, '/'), 'base64').toString('utf8'); } catch { return h; }
}

async function bing(q) {
  const r = await fetch(`https://www.bing.com/search?q=${encodeURIComponent(q)}&setlang=en&cc=IN`, {
    headers: { 'user-agent': UA, 'accept-language': 'en-US,en;q=0.9' }, signal: AbortSignal.timeout(7000),
  });
  const html = await r.text();
  const out = [];
  for (const [, block] of html.matchAll(/<li class="b_algo"([\s\S]*?)<\/li>/g)) {
    const a = block.match(/<h2[^>]*>\s*<a[^>]+href="([^"]+)"[^>]*>([\s\S]*?)<\/a>/);
    if (!a) continue;
    const url = bingTarget(a[1]);
    if (!/^https?:\/\//.test(url)) continue;
    const p = block.match(/<p[^>]*>([\s\S]*?)<\/p>/);
    out.push({ title: decode(a[2]), url, snippet: decode(p ? p[1] : '').replace(/^[A-Z][a-z]{2} \d{1,2}, \d{4}\s*·\s*/, ''), meta: new URL(url).hostname.replace(/^www\./, '') });
    if (out.length >= 8) break;
  }
  return out;
}

async function web(q) {
  const first = await bing(q).catch(() => []);
  if (first.length) return first;
  return ddg(q);
}

async function ddg(q) {
  const r = await fetch('https://html.duckduckgo.com/html/', {
    method: 'POST', headers: { 'user-agent': UA, 'content-type': 'application/x-www-form-urlencoded' },
    body: 'q=' + encodeURIComponent(q) + '&kl=in-en', signal: AbortSignal.timeout(7000),
  });
  const html = await r.text();
  const out = [];
  const re = /<a[^>]+class="result__a"[^>]+href="([^"]+)"[^>]*>([\s\S]*?)<\/a>[\s\S]*?(?:<a[^>]+class="result__snippet"[^>]*>([\s\S]*?)<\/a>)?/g;
  let m;
  while ((m = re.exec(html)) && out.length < 8) {
    let url = m[1].replace(/&amp;/g, '&');
    const u = url.match(/[?&]uddg=([^&]+)/);
    if (u) url = decodeURIComponent(u[1]);
    if (url.startsWith('//')) url = 'https:' + url;
    if (!/^https?:\/\//.test(url) || /duckduckgo\.com\/y\.js/.test(url)) continue;
    out.push({ title: decode(m[2]), url, snippet: decode(m[3] || ''), meta: new URL(url).hostname.replace(/^www\./, '') });
  }
  return out;
}

function findVideos(node, out, depth = 0) {
  if (!node || typeof node !== 'object' || out.length >= 8 || depth > 40) return;
  if (node.videoRenderer?.videoId) {
    const v = node.videoRenderer;
    out.push({
      id: v.videoId, url: `https://www.youtube.com/watch?v=${v.videoId}`,
      title: v.title?.runs?.map((r) => r.text).join('') || v.title?.simpleText || 'Video',
      meta: [v.ownerText?.runs?.[0]?.text, v.lengthText?.simpleText, v.viewCountText?.simpleText, v.publishedTimeText?.simpleText].filter(Boolean).join(' · '),
      snippet: (v.detailedMetadataSnippets?.[0]?.snippetText?.runs || []).map((r) => r.text).join('').slice(0, 220),
      thumb: `https://i.ytimg.com/vi/${v.videoId}/mqdefault.jpg`,
    });
    return;
  }
  for (const k in node) findVideos(node[k], out, depth + 1);
}

async function youtube(q) {
  const r = await fetch(`https://www.youtube.com/results?search_query=${encodeURIComponent(q)}&hl=en&gl=IN`, {
    headers: { 'user-agent': UA, 'accept-language': 'en-US,en;q=0.9' }, signal: AbortSignal.timeout(7000),
  });
  const html = await r.text();
  const start = html.indexOf('var ytInitialData = ');
  if (start < 0) return [];
  const end = html.indexOf(';</script>', start);
  const data = JSON.parse(html.slice(start + 20, end));
  const out = [];
  findVideos(data, out);
  return out;
}

async function arxiv(q) {
  const r = await fetch(`https://export.arxiv.org/api/query?search_query=all:${encodeURIComponent(q)}&start=0&max_results=6&sortBy=relevance`, { signal: AbortSignal.timeout(8000) });
  const xml = await r.text();
  return [...xml.matchAll(/<entry>([\s\S]*?)<\/entry>/g)].map(([, e]) => {
    const tag = (t) => decode((e.match(new RegExp(`<${t}[^>]*>([\\s\\S]*?)</${t}>`)) || [])[1] || '');
    const authors = [...e.matchAll(/<name>([\s\S]*?)<\/name>/g)].map((a) => decode(a[1]));
    return { title: tag('title'), url: tag('id').replace(/^http:/, 'https:'), snippet: tag('summary'), meta: `${authors.slice(0, 2).join(', ')}${authors.length > 2 ? ' et al.' : ''} · ${tag('published').slice(0, 4)}` };
  });
}

const SOURCES = { web, youtube, arxiv };

export async function GET(request) {
  const u = new URL(request.url);
  const source = u.searchParams.get('source');
  const q = (u.searchParams.get('q') || '').trim().slice(0, 200);
  if (!SOURCES[source]) return json({ error: 'source must be web, youtube or arxiv' }, 400, 'no-store');
  if (!q) return json({ error: 'q is required' }, 400, 'no-store');
  try {
    return json({ source, q, results: await SOURCES[source](q) });
  } catch (e) {
    return json({ source, q, results: [], error: 'upstream failed' }, 502, 'no-store');
  }
}
