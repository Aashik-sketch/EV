// English + Tamil (script and Tanglish) support: detection, command normalisation, and bilingual replies.
export const isTamil = (s) => /[\u0B80-\u0BFF]/.test(String(s));

// Tamil puts the verb last ("Spotify open pannu", "Spotify-ஐ திற"). Rewrite to English verb-first commands.
const VERB_TAIL = [
  [/\s*(?:-?ஐ|-?ai)?\s*(?:திற(?:க்கவும்|ங்க)?|open\s*pannu(?:nga)?|thira(?:kkavum|nga)?|thirandhu|on\s*pannu)\s*$/i, 'open'],
  [/\s*(?:-?ஐ|-?ai)?\s*(?:மூடு(?:ங்க)?|close\s*pannu(?:nga)?|moodu(?:nga)?|off\s*pannu)\s*$/i, 'close'],
  [/\s*(?:-?ஐ|-?ai)?\s*(?:தேடு(?:ங்க)?|search\s*pannu(?:nga)?|thedu(?:nga)?)\s*$/i, 'search'],
  [/\s*(?:-?ஐ|-?ai)?\s*(?:பாடு|இயக்கு|play\s*pannu(?:nga)?|podu(?:nga)?|paadu)\s*$/i, 'play'],
  [/\s*(?:-?ஐ|-?ai)?\s*(?:type\s*pannu(?:nga)?|ezhuthu|எழுது)\s*$/i, 'type'],
  [/\s*(?:padi|படி|read\s*pannu(?:nga)?)\s*$/i, 'read'],
];
const WHOLE = [
  [/^(?:neram\s*enna|time\s*enna|மணி\s*என்ன|நேரம்\s*என்ன)\??$/i, 'what time is it'],
  [/^(?:inniku\s*(?:date|thethi)\s*enna|இன்று\s*தேதி\s*என்ன)\??$/i, "what's the date"],
  [/^(?:vaanilai|weather)\s*(?:eppadi|enna)|வானிலை/i, 'weather'],
  [/^(?:tamil\s*(?:la|le|il)\s*pesu|speak\s*(?:in\s*)?tamil|switch\s*to\s*tamil|தமிழில்\s*பேசு)/i, 'speak tamil'],
  [/^(?:english\s*(?:la|le|il)\s*pesu|speak\s*(?:in\s*)?english|switch\s*to\s*english|ஆங்கிலத்தில்\s*பேசு)/i, 'speak english'],
  [/^(?:nandri|நன்றி|thanks\s*da)\b/i, 'thanks'],
  [/^(?:vanakkam|வணக்கம்)\b/i, 'hello'],
  [/^(?:niruthu|நிறுத்து|stop\s*pannu)$/i, 'stop'],
  [/^(?:ennai\s*train\s*pannu|enakku\s*training\s*kudu)/i, 'train me'],
];
const REMIND = /^(.+?)\s+(?:nu|ன்னு)?\s*(?:remind\s*pannu|ninaivu\s*paduthu|நினைவூட்டு)\s*(.*)$/i;

export function normalizeCommand(raw) {
  let s = String(raw).trim();
  for (const [re, out] of WHOLE) if (re.test(s)) return out;
  const r = s.match(REMIND);
  if (r) return `remind me to ${r[1]} ${r[2]}`.trim();
  for (const [re, verb] of VERB_TAIL) {
    if (re.test(s)) {
      const obj = s.replace(re, '').trim();
      if (obj) return `${verb} ${obj}`;
    }
  }
  return s;
}

const PHRASES = {
  ok: ['Done.', 'முடிந்தது.'],
  opening: ['Opening', 'திறக்கிறேன்:'],
  thinking: ['Let me think.', 'யோசிக்கிறேன்.'],
  hello: ['Hey! What are we working on?', 'வணக்கம்! இன்னைக்கு என்ன பண்ணலாம்?'],
  thanks: ['Anytime, partner.', 'எப்போதும் உங்களுடன்!'],
  clue: ['Here is a clue', 'ஒரு குறிப்பு'],
  correct: ['Exactly right.', 'சரியாகச் சொன்னீர்கள்!'],
  tryAgain: ['Not quite. Try again.', 'கொஞ்சம் தவறு. மீண்டும் முயற்சி செய்யுங்கள்.'],
  langTa: ['', 'சரி, இனிமேல் தமிழில் பேசுகிறேன்.'],
  langEn: ['Okay, switching to English.', ''],
};
export function t(key, lang = 'en') {
  const p = PHRASES[key];
  if (!p) return key;
  return (lang === 'ta' ? p[1] : p[0]) || p[0] || p[1];
}
