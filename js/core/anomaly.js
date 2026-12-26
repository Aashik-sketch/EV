// Data detective: finds outliers, sudden jumps, physically impossible values and suspicious patterns in tabular data.
export function parseTable(text) {
  const lines = String(text).trim().split(/\r?\n/).filter((l) => l.trim());
  if (lines.length < 2) throw new Error('Need a header row and at least one data row');
  const sep = [',', '\t', ';', '|'].map((c) => [c, lines[0].split(c).length]).sort((a, b) => b[1] - a[1])[0][0];
  const split = (l) => l.split(sep).map((c) => c.trim().replace(/^"|"$/g, ''));
  const header = split(lines[0]);
  const rows = lines.slice(1).map(split).filter((r) => r.length === header.length);
  const columns = header.map((name, j) => {
    const raw = rows.map((r) => r[j]);
    const nums = raw.map((v) => (v === '' ? NaN : Number(v.replace(/,/g, ''))));
    const numeric = nums.filter(Number.isFinite).length >= raw.length * 0.8;
    return { name, raw, values: numeric ? nums : null };
  });
  return { header, rows, columns };
}

const mean = (a) => a.reduce((s, v) => s + v, 0) / a.length;
const median = (a) => { const s = [...a].sort((x, y) => x - y), m = s.length >> 1; return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2; };
const quantile = (s, q) => { const pos = (s.length - 1) * q, lo = Math.floor(pos); return s[lo] + (s[Math.ceil(pos)] - s[lo]) * (pos - lo); };

export function describe(values) {
  const v = values.filter(Number.isFinite);
  const s = [...v].sort((a, b) => a - b);
  const m = mean(v);
  const sd = Math.sqrt(v.reduce((acc, x) => acc + (x - m) ** 2, 0) / Math.max(1, v.length - 1));
  return { n: v.length, missing: values.length - v.length, mean: m, sd, min: s[0], q1: quantile(s, 0.25), median: quantile(s, 0.5), q3: quantile(s, 0.75), max: s[s.length - 1] };
}

// Robust outliers: modified z-score with the median absolute deviation (Iglewicz & Hoaglin), threshold 3.5.
export function outliers(values, threshold = 3.5) {
  const v = values.map((x, i) => [x, i]).filter(([x]) => Number.isFinite(x));
  const med = median(v.map(([x]) => x));
  const mad = median(v.map(([x]) => Math.abs(x - med)));
  if (mad === 0) {
    const sd = describe(values).sd || 1;
    return v.filter(([x]) => Math.abs(x - med) / sd > 3).map(([x, i]) => ({ index: i, value: x, score: Math.abs(x - med) / sd }));
  }
  return v.map(([x, i]) => ({ index: i, value: x, score: 0.6745 * Math.abs(x - med) / mad })).filter((o) => o.score > threshold).sort((a, b) => b.score - a.score);
}

// Sudden level shift: the split that best separates two medians, scaled by the pooled robust spread.
// Medians make it immune to single spikes; requires 3+ points on each side. Returns the first index of the new level, or -1.
export function changePoint(values, threshold = 5) {
  const v = values.filter(Number.isFinite);
  if (v.length < 8) return -1;
  // Pick the split with the lowest total absolute deviation from each side's median, then test its size.
  let best = -1, bestCost = Infinity, bestScore = 0;
  for (let i = 3; i <= v.length - 3; i++) {
    const L = v.slice(0, i), R = v.slice(i);
    const mL = median(L), mR = median(R);
    const devs = [...L.map((x) => Math.abs(x - mL)), ...R.map((x) => Math.abs(x - mR))];
    const cost = devs.reduce((a, b) => a + b, 0);
    if (cost < bestCost - 1e-12) {
      const scale = Math.max(1.4826 * median(devs), 1e-6 * Math.abs(median(v)) + 1e-9);
      bestCost = cost; best = i; bestScore = Math.abs(mL - mR) / scale;
    }
  }
  return bestScore > threshold ? best : -1;
}

const isIndexLike = (v) => v.every((x, i) => i === 0 || x > v[i - 1]);

// Benford's law: in many natural datasets the leading digit is 1 about 30% of the time.
export function benford(values) {
  const lead = values.filter((x) => Number.isFinite(x) && Math.abs(x) >= 1).map((x) => +String(Math.abs(x)).replace(/[^1-9]/g, '')[0]).filter(Boolean);
  if (lead.length < 50) return null;
  const obs = Array(10).fill(0);
  for (const d of lead) obs[d]++;
  let chi = 0;
  for (let d = 1; d <= 9; d++) { const e = lead.length * Math.log10(1 + 1 / d); chi += (obs[d] - e) ** 2 / e; }
  return { chi, suspicious: chi > 20.09, share1: obs[1] / lead.length }; // 20.09: chi-square, 8 df, p = 0.01
}

export function correlation(a, b) {
  const pairs = a.map((x, i) => [x, b[i]]).filter(([x, y]) => Number.isFinite(x) && Number.isFinite(y));
  if (pairs.length < 5) return 0;
  const mx = mean(pairs.map((p) => p[0])), my = mean(pairs.map((p) => p[1]));
  let sxy = 0, sx = 0, sy = 0;
  for (const [x, y] of pairs) { sxy += (x - mx) * (y - my); sx += (x - mx) ** 2; sy += (y - my) ** 2; }
  return sx && sy ? sxy / Math.sqrt(sx * sy) : 0;
}

// Physical plausibility, guessed from column names. Each rule: name pattern, test, explanation.
const PHYSICS = [
  [/\b(?:mass|weight|kg)\b/i, (x) => x < 0, 'negative mass is impossible'],
  [/\b(?:length|distance|height|width|radius|area|volume)\b/i, (x) => x < 0, 'negative size is impossible'],
  [/\b(?:time|duration|seconds?|period)\b/i, (x) => x < 0, 'negative duration is impossible'],
  [/\b(?:speed|velocity)\b.*\b(?:m\/s|mps)\b|\bv_?ms\b/i, (x) => Math.abs(x) > 299792458, 'faster than light'],
  [/\bkelvin\b|\(k\)|_k\b/i, (x) => x < 0, 'below absolute zero'],
  [/\b(?:temp|temperature)\b.*(?:°?c|celsius)\b/i, (x) => x < -273.15, 'below absolute zero (−273.15 °C)'],
  [/\befficiency\b/i, (x) => x > 100 || x < 0, 'efficiency must be between 0 and 100%'],
  [/\b(?:probability|prob)\b/i, (x) => x < 0 || x > 1, 'probability must be between 0 and 1'],
  [/\b(?:percent|percentage|%)\b/i, (x) => x < 0 || x > 100, 'percentage outside 0 to 100'],
  [/\b(?:age)\b/i, (x) => x < 0 || x > 125, 'implausible human age'],
  [/\b(?:resistance|ohm)\b/i, (x) => x < 0, 'negative resistance in a passive component'],
  [/\b(?:count|number|qty|quantity)\b/i, (x) => x < 0 || !Number.isInteger(x), 'counts must be whole, non-negative numbers'],
];

export function analyseTable(text) {
  const t = parseTable(text);
  const findings = [];
  const numeric = t.columns.filter((c) => c.values);
  for (const c of numeric) {
    const d = describe(c.values);
    c.stats = d;
    if (d.missing) findings.push({ kind: 'missing', column: c.name, severity: 1, text: `${d.missing} missing value${d.missing > 1 ? 's' : ''} in "${c.name}".` });
    const ordered = isIndexLike(c.values);
    if (!ordered) for (const o of outliers(c.values).slice(0, 3)) findings.push({ kind: 'outlier', column: c.name, row: o.index + 1, severity: Math.min(3, o.score / 3.5), text: `Row ${o.index + 1}: "${c.name}" = ${o.value} is unusual (robust z = ${o.score.toFixed(1)}; median ${d.median}).` });
    const plain = c.name.replace(/[_\-.]+/g, ' ');
    for (const [re, bad, why] of PHYSICS) {
      if (!re.test(plain)) continue;
      const hits = c.values.map((x, i) => [x, i]).filter(([x]) => Number.isFinite(x) && bad(x));
      if (hits.length) findings.push({ kind: 'physics', column: c.name, row: hits[0][1] + 1, severity: 3, text: `Row ${hits[0][1] + 1}: "${c.name}" = ${hits[0][0]}: ${why}${hits.length > 1 ? ` (${hits.length} rows)` : ''}.` });
      break;
    }
    const cp = ordered ? -1 : changePoint(c.values);
    if (cp > 0) findings.push({ kind: 'shift', column: c.name, row: cp + 1, severity: 2, text: `"${c.name}" shifts to a new level around row ${cp + 1}. Something changed there.` });
    const reps = new Map();
    for (const v of c.values) reps.set(v, (reps.get(v) || 0) + 1);
    const [topV, topN] = [...reps].sort((a, b) => b[1] - a[1])[0] || [];
    const sentinel = [0, -1, 99, 999, 9999, -99, -999, -9999].includes(topV) && topN >= 3;
    if (sentinel || (topN > c.values.length * 0.4 && reps.size > 10)) findings.push({ kind: 'repeat', column: c.name, severity: 1, text: `"${c.name}" repeats ${topV} in ${topN} rows: a placeholder, default value or copy-paste?` });
    const bf = benford(c.values);
    if (bf?.suspicious) findings.push({ kind: 'benford', column: c.name, severity: 1, text: `Leading digits of "${c.name}" do not follow Benford's law (χ² = ${bf.chi.toFixed(1)}). Natural data usually does; check whether values were rounded, capped or invented.` });
  }
  const corr = [];
  for (let i = 0; i < numeric.length; i++) for (let j = i + 1; j < numeric.length; j++) {
    const r = correlation(numeric[i].values, numeric[j].values);
    if (Math.abs(r) > 0.7) corr.push({ a: numeric[i].name, b: numeric[j].name, r });
  }
  for (const c of corr.slice(0, 3)) findings.push({ kind: 'correlation', severity: 1, text: `"${c.a}" and "${c.b}" move together (r = ${c.r.toFixed(2)}). Related, or both driven by something else?` });
  findings.sort((a, b) => b.severity - a.severity);
  return { table: t, numeric: numeric.map((c) => ({ name: c.name, stats: c.stats })), findings, correlations: corr };
}
