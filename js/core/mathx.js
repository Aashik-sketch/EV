// Safe calculator for spoken maths. No eval: a small recursive-descent parser.
const CONST = { pi: Math.PI, e: Math.E, tau: Math.PI * 2 };
const FN = {
  sin: Math.sin, cos: Math.cos, tan: Math.tan, asin: Math.asin, acos: Math.acos, atan: Math.atan,
  sqrt: Math.sqrt, cbrt: Math.cbrt, log: Math.log10, ln: Math.log, abs: Math.abs, exp: Math.exp,
  floor: Math.floor, ceil: Math.ceil, round: Math.round,
};

function factorial(n) {
  if (n < 0 || n > 170 || !Number.isInteger(n)) return NaN;
  let r = 1;
  for (let i = 2; i <= n; i++) r *= i;
  return r;
}

export function evaluate(src) {
  const s = String(src).replace(/\s+/g, '');
  let i = 0;
  const fail = () => { throw new Error('bad expression'); };
  const number = () => {
    const m = /^(\d+\.?\d*|\.\d+)(e[+-]?\d+)?/i.exec(s.slice(i));
    if (!m) return null;
    i += m[0].length;
    return parseFloat(m[0]);
  };
  const primary = () => {
    if (s[i] === '(') {
      i++;
      const v = expr();
      if (s[i] !== ')') fail();
      i++;
      return v;
    }
    const n = number();
    if (n !== null) return n;
    const m = /^[a-z]+/.exec(s.slice(i));
    if (!m) fail();
    const id = m[0];
    i += id.length;
    if (id in CONST) return CONST[id];
    if (id in FN) return FN[id](s[i] === '(' ? primary() : unary());
    return fail();
  };
  const postfix = () => {
    let v = primary();
    while (s[i] === '!') { i++; v = factorial(v); }
    return v;
  };
  const power = () => {
    const b = postfix();
    if (s[i] === '^') { i++; return Math.pow(b, unary()); }
    return b;
  };
  const unary = () => {
    if (s[i] === '-') { i++; return -unary(); }
    if (s[i] === '+') { i++; return unary(); }
    return power();
  };
  const term = () => {
    let v = unary();
    while (s[i] === '*' || s[i] === '/' || s[i] === '%') {
      const op = s[i++];
      const r = unary();
      v = op === '*' ? v * r : op === '/' ? v / r : v % r;
    }
    return v;
  };
  const expr = () => {
    let v = term();
    while (s[i] === '+' || s[i] === '-') {
      const op = s[i++];
      const r = term();
      v = op === '+' ? v + r : v - r;
    }
    return v;
  };
  const v = expr();
  if (i !== s.length) fail();
  return v;
}

const WORDS = [
  [/(\d+(?:\.\d+)?)\s*(?:%|percent)\s+of\s+/g, '($1/100)*'],
  [/(\d+(?:\.\d+)?)\s*degrees?/g, '($1*pi/180)'],
  [/\bsquare root of\b/g, ' sqrt '], [/\bcube root of\b/g, ' cbrt '], [/\broot\b/g, ' sqrt '],
  [/\bplus\b/g, '+'], [/\bminus\b/g, '-'],
  [/\b(?:times|multiplied by|into)\b/g, '*'], [/(\d)\s*x\s*(?=\d)/g, '$1*'], [/×/g, '*'], [/÷/g, '/'],
  [/\b(?:divided by|over)\b/g, '/'],
  [/\b(?:to the power of|raised to(?: the power of)?|power)\b/g, '^'],
  [/\bsquared\b/g, '^2'], [/\bcubed\b/g, '^3'], [/\b(?:mod|modulo)\b/g, '%'],
  [/\bfactorial of (\d+)/g, '$1!'], [/\blog of\b/g, ' log '], [/\bsine of\b/g, ' sin '], [/\bcos(?:ine)? of\b/g, ' cos '],
];

// Returns {expr, value} when the text is a maths question, else null.
export function tryMath(text) {
  let s = String(text).toLowerCase().trim()
    .replace(/[?=]+$/, '')
    .replace(/^(?:what(?:'s| is)|whats|calculate|compute|evaluate|how much is|solve|tell me)\s+/, '')
    .replace(/,(?=\d{3})/g, '');
  for (const [re, rep] of WORDS) s = s.replace(re, rep);
  s = s.trim();
  if (!/\d/.test(s)) return null;
  if (!/^[0-9a-z.+\-*/^%()!\s]+$/.test(s)) return null;
  if (!/[+\-*/^%!]|\b(?:sqrt|cbrt|sin|cos|tan|log|ln|abs|exp)\b/.test(s)) return null;
  const ids = s.match(/[a-z]+/g) || [];
  if (ids.some((w) => !(w in FN) && !(w in CONST))) return null;
  try {
    const value = evaluate(s);
    if (!Number.isFinite(value)) return null;
    return { expr: s.replace(/\s+/g, ' '), value };
  } catch {
    return null;
  }
}

export function formatNumber(v) {
  if (Number.isInteger(v)) return v.toLocaleString('en-IN');
  const r = Math.abs(v) >= 1e6 || Math.abs(v) < 1e-4 ? v.toPrecision(6) : String(+v.toFixed(6));
  return r;
}
