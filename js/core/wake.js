// "Hey EV" matcher. Speech engines rarely write "EV": they hear "heavy", "hey Eevee", "hey Evie", "a v", "hey TV"…
// Accepts the realistic transcriptions at the start of an utterance and returns the command that followed.
const NAME = String.raw`(?:e\.?\s?v\.?|ev|eve|evie|eevee|evey|evi|evy|eva|ivy|ivey|iv|e-v|ee\s?v|ebay|evee|aevi|ibe|abhi)`;
const LEAD = String.raw`(?:hey|hay|hi|hai|he|a|ok(?:ay)?|yo|hello)`;
const PATTERNS = [
  new RegExp(String.raw`^\s*${LEAD}[\s,.!-]*${NAME}\b[\s,.!?-]*`, 'i'),
  new RegExp(String.raw`^\s*(?:heavy|heavey|hevi|heyev|heyevie|hey\s?tv|hey\s?vv|hey\s?b|hey\s?bee)\b[\s,.!?-]*`, 'i'),
  new RegExp(String.raw`^\s*${NAME}[\s,.!-]+(?=\w)`, 'i'), // "EV, open Spotify" (the name alone, followed by a command)
];
// Anywhere in a longer stretch of speech (continuous listening), after a pause-like break.
const INLINE = new RegExp(String.raw`(?:^|[.!?]\s+|\s{2,})${LEAD}[\s,.!-]*${NAME}\b[\s,.!?-]*`, 'i');

export function matchWake(transcript) {
  const t = String(transcript || '');
  for (const re of PATTERNS) {
    const m = t.match(re);
    if (m) return { matched: true, rest: t.slice(m[0].length).trim() };
  }
  const m = t.match(INLINE);
  if (m) return { matched: true, rest: t.slice(m.index + m[0].length).trim() };
  return { matched: false, rest: '' };
}

// Words after which people pause mid-sentence: wait longer before ending the turn.
const CONNECTORS = new Set(['and', 'or', 'but', 'to', 'the', 'a', 'an', 'of', 'on', 'in', 'for', 'about', 'with', 'my', 'is', 'are', 'what', 'how', 'why', 'then', 'so', 'that', 'this', 'if', 'because', 'from', 'into', 'at', 'by', 'like', 'um', 'uh', 'er', 'and then']);
export function endpointDelay(transcript, base = 1100) {
  const words = String(transcript).trim().toLowerCase().split(/\s+/).filter(Boolean);
  if (!words.length) return Math.max(base, 2500);
  const last = words[words.length - 1].replace(/[^a-z\u0B80-\u0BFF]/g, '');
  if (words.length < 2 || CONNECTORS.has(last)) return Math.max(base * 2.2, 2400);
  return base;
}
