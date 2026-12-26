// Multi-source research: web, Wikipedia, papers (OpenAlex, arXiv, Crossref), books, YouTube, GitHub, Hacker News.
import { apiBase } from './companion.js';
import { settings } from './settings.js';

const polite = () => (settings.get().email ? '&mailto=' + encodeURIComponent(settings.get().email) : '');

const T = 6500;
const get = (url) => fetch(url, { signal: AbortSignal.timeout(T) }).then((r) => { if (!r.ok) throw new Error(r.status); return r.json(); });
const strip = (s) => String(s || '').replace(/<[^>]+>/g, '').replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/\s+/g, ' ').trim();
const cut = (s, n = 260) => (s.length > n ? s.slice(0, n - 1) + '…' : s);

function abstractFromIndex(inv) {
  if (!inv) return '';
  const words = [];
  for (const [w, pos] of Object.entries(inv)) for (const p of pos) words[p] = w;
  return words.filter(Boolean).join(' ');
}

const SOURCES = {
  web: async (q) => (await get(`${apiBase()}/api/research?source=web&q=${encodeURIComponent(q)}`)).results,
  wiki: async (q) => {
    const j = await get(`https://en.wikipedia.org/w/api.php?action=query&list=search&srsearch=${encodeURIComponent(q)}&srlimit=4&format=json&origin=*`);
    return (j.query?.search || []).map((r) => ({ title: r.title, url: `https://en.wikipedia.org/wiki/${encodeURIComponent(r.title.replace(/ /g, '_'))}`, snippet: cut(strip(r.snippet)), meta: 'Wikipedia' }));
  },
  papers: async (q) => {
    const [oa, ax] = await Promise.allSettled([
      get(`https://api.openalex.org/works?search=${encodeURIComponent(q)}&per-page=6&sort=relevance_score:desc&select=title,publication_year,cited_by_count,doi,id,primary_location,abstract_inverted_index,authorships${polite()}`),
      get(`${apiBase()}/api/research?source=arxiv&q=${encodeURIComponent(q)}`),
    ]);
    const out = [];
    if (oa.status === 'fulfilled') for (const w of oa.value.results || []) {
      out.push({
        title: w.title, url: w.doi || w.primary_location?.landing_page_url || w.id,
        snippet: cut(abstractFromIndex(w.abstract_inverted_index) || 'No abstract available.'),
        meta: `${(w.authorships || []).slice(0, 2).map((a) => a.author?.display_name).filter(Boolean).join(', ')}${w.authorships?.length > 2 ? ' et al.' : ''} · ${w.publication_year || ''} · ${w.cited_by_count || 0} citations`,
      });
    }
    if (ax.status === 'fulfilled') for (const p of ax.value.results || []) out.push({ ...p, snippet: cut(p.snippet), meta: `arXiv · ${p.meta}` });
    if (!out.length) {
      const cr = await get(`https://api.crossref.org/works?query=${encodeURIComponent(q)}&rows=6&select=title,DOI,author,issued,is-referenced-by-count`);
      for (const w of cr.message?.items || []) out.push({ title: w.title?.[0], url: `https://doi.org/${w.DOI}`, snippet: '', meta: `${w.author?.[0]?.family || ''} · ${w.issued?.['date-parts']?.[0]?.[0] || ''} · ${w['is-referenced-by-count'] || 0} citations` });
    }
    return out;
  },
  books: async (q) => {
    const [ol, gb] = await Promise.allSettled([
      get(`https://openlibrary.org/search.json?q=${encodeURIComponent(q)}&limit=5&fields=key,title,author_name,first_publish_year,cover_i,edition_count`),
      get(`https://www.googleapis.com/books/v1/volumes?q=${encodeURIComponent(q)}&maxResults=5&printType=books`),
    ]);
    const out = [];
    if (gb.status === 'fulfilled') for (const v of gb.value.items || []) {
      const i = v.volumeInfo || {};
      out.push({ title: i.title + (i.subtitle ? ': ' + i.subtitle : ''), url: i.infoLink || i.previewLink, snippet: cut(strip(i.description || '')), meta: `${(i.authors || []).join(', ')} · ${(i.publishedDate || '').slice(0, 4)}`, thumb: i.imageLinks?.smallThumbnail?.replace('http:', 'https:') });
    }
    if (ol.status === 'fulfilled') for (const d of ol.value.docs || []) {
      out.push({ title: d.title, url: `https://openlibrary.org${d.key}`, snippet: `${d.edition_count || 1} editions`, meta: `${(d.author_name || []).slice(0, 2).join(', ')} · ${d.first_publish_year || ''} · Open Library`, thumb: d.cover_i ? `https://covers.openlibrary.org/b/id/${d.cover_i}-S.jpg` : null });
    }
    return out;
  },
  videos: async (q) => (await get(`${apiBase()}/api/research?source=youtube&q=${encodeURIComponent(q)}`)).results,
  code: async (q) => {
    const j = await get(`https://api.github.com/search/repositories?q=${encodeURIComponent(q)}&sort=stars&per_page=5`);
    return (j.items || []).map((r) => ({ title: r.full_name, url: r.html_url, snippet: cut(r.description || ''), meta: `★ ${r.stargazers_count.toLocaleString()} · ${r.language || ''}` }));
  },
  images: async (q) => {
    const j = await get(`https://commons.wikimedia.org/w/api.php?action=query&generator=search&gsrsearch=${encodeURIComponent(q + ' filetype:bitmap|drawing')}&gsrnamespace=6&gsrlimit=8&prop=imageinfo&iiprop=url|extmetadata&iiurlwidth=320&format=json&origin=*`);
    return Object.values(j.query?.pages || {}).map((p) => {
      const ii = p.imageinfo?.[0] || {};
      return { title: p.title.replace(/^File:/, '').replace(/\.[a-z]+$/i, ''), url: ii.descriptionurl, thumb: ii.thumburl, meta: strip(ii.extmetadata?.LicenseShortName?.value || 'Wikimedia Commons') };
    }).filter((x) => x.thumb);
  },
  // Researchers who publish most-cited work on the topic: count authorships across the top papers.
  professors: async (q) => {
    const j = await get(`https://api.openalex.org/works?search=${encodeURIComponent(q)}&per-page=40&sort=cited_by_count:desc&select=authorships,cited_by_count,title${polite()}`);
    const by = new Map();
    for (const w of j.results || []) for (const a of (w.authorships || []).slice(0, 4)) {
      const id = a.author?.id;
      if (!id || !a.author.display_name) continue;
      const e = by.get(id) || { name: a.author.display_name, inst: a.institutions?.[0]?.display_name || '', cites: 0, papers: [] };
      e.cites += w.cited_by_count || 0;
      if (e.papers.length < 2) e.papers.push(w.title);
      by.set(id, e);
    }
    return [...by.values()].sort((a, b) => b.cites - a.cites).slice(0, 6).map((e) => ({
      title: e.name, url: `https://scholar.google.com/citations?view_op=search_authors&mauthors=${encodeURIComponent(e.name)}`,
      meta: `${e.inst || 'Institution unknown'} · ${e.cites.toLocaleString()} citations on this topic`, snippet: e.papers.filter(Boolean).map((t) => '“' + cut(t, 90) + '”').join('  '), person: e,
    }));
  },
  courses: async (q) => {
    const e = encodeURIComponent(q);
    return [
      { title: `NPTEL lectures: ${q}`, url: `https://www.google.com/search?q=site%3Anptel.ac.in+${e}`, meta: 'IIT professors, free' },
      { title: `MIT OpenCourseWare: ${q}`, url: `https://ocw.mit.edu/search/?q=${e}`, meta: 'MIT course notes, problem sets, lectures' },
      { title: `Khan Academy: ${q}`, url: `https://www.khanacademy.org/search?page_search_query=${e}`, meta: 'Short lessons with practice' },
      { title: `Coursera: ${q}`, url: `https://www.coursera.org/search?query=${e}`, meta: 'University courses (audit free)' },
      { title: `3Blue1Brown style visual: ${q}`, url: `https://www.youtube.com/results?search_query=${encodeURIComponent(q + ' visual intuition')}`, meta: 'Visual explanations' },
    ];
  },
  discussions: async (q) => {
    const j = await get(`https://hn.algolia.com/api/v1/search?query=${encodeURIComponent(q)}&tags=story&hitsPerPage=5`);
    return (j.hits || []).filter((h) => h.title).map((h) => ({ title: h.title, url: h.url || `https://news.ycombinator.com/item?id=${h.objectID}`, snippet: '', meta: `Hacker News · ${h.points} points · ${h.num_comments} comments` }));
  },
};

export const GROUPS = { web: 'Google & web', wiki: 'Wikipedia', papers: 'Research papers', videos: 'YouTube', books: 'Books', images: 'Visual data', professors: 'Professors & experts', courses: 'Courses', code: 'GitHub', discussions: 'Discussions' };

export async function research(query, focus = 'all', onGroup) {
  const pick = focus === 'papers' ? ['papers', 'professors', 'wiki', 'web', 'videos'] : focus === 'books' ? ['books', 'wiki', 'web'] : focus === 'videos' ? ['videos', 'web']
    : focus === 'lens' ? ['web', 'wiki', 'papers', 'videos', 'books', 'images', 'professors', 'courses'] : ['web', 'wiki', 'papers', 'videos', 'books', 'images', 'code', 'discussions'];
  const groups = {};
  await Promise.allSettled(pick.map(async (k) => {
    try {
      const items = (await SOURCES[k](query)).filter((x) => x && x.title && x.url).slice(0, 6);
      groups[k] = items;
      onGroup?.(k, items);
    } catch { groups[k] = []; onGroup?.(k, []); }
  }));
  return groups;
}

// Numbered source list for the AI to synthesise from. The text is untrusted data.
export function sourcesForPrompt(groups, max = 12) {
  const list = [];
  for (const k of ['wiki', 'papers', 'web', 'books', 'videos', 'code', 'discussions', 'professors']) for (const it of groups[k] || []) list.push({ ...it, group: GROUPS[k] });
  return list.slice(0, max);
}
