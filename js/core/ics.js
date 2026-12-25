// iCalendar (.ics) parser with RRULE expansion and timezone handling. No dependencies.
const WD = { SU: 0, MO: 1, TU: 2, WE: 3, TH: 4, FR: 5, SA: 6 };
const DAY = 864e5;

export function unfold(text) {
  return String(text).replace(/\r\n?/g, '\n').replace(/\n[ \t]/g, '');
}

function parseLine(line) {
  let i = 0, q = false;
  for (; i < line.length; i++) {
    if (line[i] === '"') q = !q;
    else if (line[i] === ':' && !q) break;
  }
  const parts = line.slice(0, i).split(';');
  const params = {};
  for (const p of parts.slice(1)) {
    const k = p.indexOf('=');
    if (k > 0) params[p.slice(0, k).toUpperCase()] = p.slice(k + 1).replace(/^"|"$/g, '');
  }
  return { name: parts[0].toUpperCase(), params, value: line.slice(i + 1) };
}

const unesc = (v) => v.replace(/\\n/gi, '\n').replace(/\\([,;\\])/g, '$1');

const dtfCache = new Map();
function validTz(tz) {
  if (!tz) return null;
  const tries = [tz, tz.split('/').slice(-2).join('/')];
  for (const t of tries) {
    try { new Intl.DateTimeFormat('en-US', { timeZone: t }); return t; } catch { /* try next */ }
  }
  return null;
}
function tzOffset(tz, utcMs) {
  let f = dtfCache.get(tz);
  if (!f) {
    f = new Intl.DateTimeFormat('en-US', { timeZone: tz, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit' });
    dtfCache.set(tz, f);
  }
  const p = {};
  for (const x of f.formatToParts(new Date(utcMs))) p[x.type] = +x.value;
  return Date.UTC(p.year, p.month - 1, p.day, p.hour % 24, p.minute, p.second) - utcMs;
}

export function wallToUtc(c) {
  if (c.allDay) return new Date(c.y, c.m - 1, c.d).getTime();
  if (c.tz === 'UTC') return Date.UTC(c.y, c.m - 1, c.d, c.h, c.mi, c.s);
  const tz = validTz(c.tz);
  if (!tz) return new Date(c.y, c.m - 1, c.d, c.h, c.mi, c.s).getTime();
  const guess = Date.UTC(c.y, c.m - 1, c.d, c.h, c.mi, c.s);
  const off = tzOffset(tz, guess);
  let t = guess - off;
  const off2 = tzOffset(tz, t);
  if (off2 !== off) t = guess - off2;
  return t;
}

export function parseDateValue(value, params = {}) {
  const m = /^(\d{4})(\d{2})(\d{2})(?:T(\d{2})(\d{2})(\d{2})?(Z)?)?$/.exec(String(value).trim());
  if (!m) return null;
  const allDay = !m[4] || params.VALUE === 'DATE';
  return { y: +m[1], m: +m[2], d: +m[3], h: +(m[4] || 0), mi: +(m[5] || 0), s: +(m[6] || 0), allDay, tz: m[7] ? 'UTC' : (params.TZID || null) };
}

function parseDuration(v) {
  const m = /^([+-])?P(?:(\d+)W)?(?:(\d+)D)?(?:T(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)S)?)?$/.exec(v.trim());
  if (!m) return null;
  const ms = ((+m[2] || 0) * 7 * DAY) + ((+m[3] || 0) * DAY) + ((+m[4] || 0) * 36e5) + ((+m[5] || 0) * 6e4) + ((+m[6] || 0) * 1e3);
  return m[1] === '-' ? -ms : ms;
}

function parseRRule(v) {
  const r = {};
  for (const part of v.split(';')) {
    const [k, val] = part.split('=');
    if (!k || val === undefined) continue;
    const key = k.toUpperCase();
    if (key === 'FREQ' || key === 'WKST') r[key] = val.toUpperCase();
    else if (key === 'INTERVAL' || key === 'COUNT') r[key] = Math.max(1, parseInt(val, 10) || 1);
    else if (key === 'UNTIL') {
      const d = parseDateValue(val);
      if (d) r.UNTIL = d.allDay ? wallToUtc(d) + DAY - 1 : wallToUtc(d);
    } else if (key === 'BYDAY') {
      r.BYDAY = val.split(',').map((x) => {
        const mm = /^([+-]?\d+)?(SU|MO|TU|WE|TH|FR|SA)$/.exec(x.trim().toUpperCase());
        return mm ? { n: mm[1] ? parseInt(mm[1], 10) : 0, wd: WD[mm[2]] } : null;
      }).filter(Boolean);
    } else if (key === 'BYMONTHDAY' || key === 'BYMONTH') {
      r[key] = val.split(',').map((x) => parseInt(x, 10)).filter((x) => Number.isFinite(x) && x !== 0);
    }
  }
  return r;
}

export function parseICS(text) {
  const events = [];
  let cur = null, nested = 0;
  for (const raw of unfold(text).split('\n')) {
    if (!raw.trim()) continue;
    const L = parseLine(raw);
    const v = L.value.trim().toUpperCase();
    if (L.name === 'BEGIN') {
      if (v === 'VEVENT') { cur = { exdates: [] }; nested = 0; } else if (cur) nested++;
      continue;
    }
    if (L.name === 'END') {
      if (v === 'VEVENT' && cur) { if (cur.start) events.push(cur); cur = null; } else if (cur && nested) nested--;
      continue;
    }
    if (!cur || nested) continue;
    switch (L.name) {
      case 'UID': cur.uid = L.value; break;
      case 'SUMMARY': cur.summary = unesc(L.value); break;
      case 'LOCATION': cur.location = unesc(L.value); break;
      case 'DESCRIPTION': cur.description = unesc(L.value).slice(0, 600); break;
      case 'DTSTART': cur.start = parseDateValue(L.value, L.params); break;
      case 'DTEND': cur.end = parseDateValue(L.value, L.params); break;
      case 'DURATION': cur.duration = parseDuration(L.value); break;
      case 'RRULE': cur.rrule = parseRRule(L.value); break;
      case 'STATUS': cur.status = v; break;
      case 'EXDATE':
        for (const x of L.value.split(',')) {
          const d = parseDateValue(x, L.params);
          if (d) cur.exdates.push(wallToUtc(d));
        }
        break;
      case 'RECURRENCE-ID': {
        const d = parseDateValue(L.value, L.params);
        if (d) cur.recurrenceId = wallToUtc(d);
        break;
      }
      default: break;
    }
  }
  return events;
}

const dayNum = (y, m, d) => Math.floor(Date.UTC(y, m - 1, d) / DAY);
function fromDayNum(n) {
  const t = new Date(n * DAY);
  return { y: t.getUTCFullYear(), m: t.getUTCMonth() + 1, d: t.getUTCDate(), wd: t.getUTCDay() };
}
const daysInMonth = (y, m) => new Date(Date.UTC(y, m, 0)).getUTCDate();

function monthDays(y, m, byday, bymd, defaultDay) {
  const dim = daysInMonth(y, m);
  const out = [];
  if (bymd) {
    for (const v of bymd) {
      const d = v > 0 ? v : dim + v + 1;
      if (d >= 1 && d <= dim) out.push(dayNum(y, m, d));
    }
  } else if (byday) {
    for (const b of byday) {
      const all = [];
      for (let d = 1; d <= dim; d++) if (new Date(Date.UTC(y, m - 1, d)).getUTCDay() === b.wd) all.push(d);
      if (b.n) {
        const d = b.n > 0 ? all[b.n - 1] : all[all.length + b.n];
        if (d) out.push(dayNum(y, m, d));
      } else all.forEach((d) => out.push(dayNum(y, m, d)));
    }
  } else if (defaultDay && defaultDay <= dim) out.push(dayNum(y, m, defaultDay));
  return out;
}

// All occurrence start times (UTC ms) of a recurring event that begin before limitMs.
export function occurrences(st, r, fromMs, limitMs) {
  const res = [];
  const interval = r.INTERVAL || 1;
  const maxCount = r.COUNT || Infinity;
  const startDay = dayNum(st.y, st.m, st.d);
  const sd = fromDayNum(startDay);
  const byday = r.BYDAY && r.BYDAY.length ? r.BYDAY : null;
  const bymd = r.BYMONTHDAY && r.BYMONTHDAY.length ? r.BYMONTHDAY : null;
  const bymonth = r.BYMONTH && r.BYMONTH.length ? r.BYMONTH : null;
  const at = (dn) => { const c = fromDayNum(dn); return wallToUtc({ ...st, y: c.y, m: c.m, d: c.d }); };
  // Skip whole periods that end before the window when COUNT does not force counting from the start.
  let k0 = 0;
  if (!r.COUNT) {
    const gapDays = Math.floor((fromMs - wallToUtc(st)) / DAY) - 2;
    if (gapDays > 0) {
      const per = { DAILY: 1, WEEKLY: 7, MONTHLY: 28, YEARLY: 365 }[r.FREQ] || 1;
      k0 = Math.max(0, Math.floor(gapDays / (per * interval)) - 1);
    }
  }
  let count = 0;
  for (let k = k0; k < k0 + 1500; k++) {
    let cands = [];
    if (r.FREQ === 'DAILY') {
      const dn = startDay + k * interval;
      const c = fromDayNum(dn);
      if ((!byday || byday.some((b) => b.wd === c.wd)) && (!bymonth || bymonth.includes(c.m)) && (!bymd || bymd.includes(c.d))) cands = [dn];
    } else if (r.FREQ === 'WEEKLY') {
      const wkst = WD[r.WKST || 'MO'];
      const weekStart = startDay - ((sd.wd - wkst + 7) % 7) + k * 7 * interval;
      const days = byday ? byday.map((b) => b.wd) : [sd.wd];
      cands = days.map((wd) => weekStart + ((wd - wkst + 7) % 7));
    } else if (r.FREQ === 'MONTHLY') {
      const mi = (sd.m - 1) + k * interval;
      const y = sd.y + Math.floor(mi / 12), m = (mi % 12) + 1;
      if (!bymonth || bymonth.includes(m)) cands = monthDays(y, m, byday, bymd, byday || bymd ? null : sd.d);
    } else if (r.FREQ === 'YEARLY') {
      const y = sd.y + k * interval;
      for (const m of (bymonth || [sd.m])) cands.push(...monthDays(y, m, byday, bymd, byday || bymd ? null : sd.d));
    } else break;
    cands.sort((a, b) => a - b);
    let stop = false;
    for (const dn of cands) {
      if (dn < startDay) continue;
      const ms = at(dn);
      if ((r.UNTIL != null && ms > r.UNTIL) || count >= maxCount || ms > limitMs) { stop = true; break; }
      count++;
      res.push(ms);
    }
    if (stop) break;
  }
  return res;
}

// Concrete event instances overlapping [fromMs, toMs], sorted by start time.
export function expand(events, fromMs, toMs) {
  const overrides = new Map();
  for (const e of events) {
    if (e.recurrenceId != null) {
      if (!overrides.has(e.uid)) overrides.set(e.uid, new Set());
      overrides.get(e.uid).add(e.recurrenceId);
    }
  }
  const out = [];
  for (const e of events) {
    if (e.status === 'CANCELLED') continue;
    const s0 = wallToUtc(e.start);
    const dur = e.end ? wallToUtc(e.end) - s0 : (e.duration ?? (e.start.allDay ? DAY : 0));
    const push = (s) => {
      if (s + Math.max(dur, 0) >= fromMs && s <= toMs) {
        out.push({ uid: e.uid || String(s0), title: e.summary || '(No title)', location: e.location || '', start: s, end: s + dur, allDay: !!e.start.allDay });
      }
    };
    if (!e.rrule || e.recurrenceId != null) { push(s0); continue; }
    const ex = new Set(e.exdates);
    const ov = overrides.get(e.uid) || new Set();
    for (const s of occurrences(e.start, e.rrule, fromMs, toMs)) if (!ex.has(s) && !ov.has(s)) push(s);
  }
  return out.sort((a, b) => a.start - b.start);
}
