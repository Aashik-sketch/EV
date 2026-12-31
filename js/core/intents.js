// Instant, offline command understanding. Anything not recognised becomes {type:'ask'} for the AI.
import { tryMath } from './mathx.js';

const NUMWORDS = {
  a: 1, an: 1, one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10,
  eleven: 11, twelve: 12, fifteen: 15, twenty: 20, thirty: 30, forty: 40, fifty: 50, sixty: 60, ninety: 90,
};
const UNIT_MS = { s: 1e3, m: 6e4, h: 36e5, d: 864e5 };

export function cleanCommand(raw) {
  let s = String(raw || '').trim().replace(/\s+/g, ' ');
  s = s.replace(/^(?:(?:hey|hi|ok|okay|yo)[,\s]+)?(?:(?:jarvis|e\.?v\.?|ev|eve|evie)\b[,!.:]?\s*)?/i, '');
  s = s.replace(/^(?:(?:can|could|would|will)\s+you\s+(?:please\s+)?|please\s+|kindly\s+|i want you to\s+|i need you to\s+)/i, '');
  s = s.replace(/[\s,]*(?:please|jarvis|ev|for me|da|pa)$/i, '').replace(/[.!?]+$/, '').trim();
  return s;
}

export function parseDuration(input) {
  const s = String(input).toLowerCase().trim().replace(/^(?:for|in|after)\s+/, '');
  const re = /\b(\d+(?:\.\d+)?|half an?|an?|one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|fifteen|twenty|thirty|forty|fifty|sixty|ninety)\s*(seconds?|secs?|s\b|minutes?|mins?|m\b|hours?|hrs?|h\b|days?)/g;
  let total = 0, matched = false, m;
  while ((m = re.exec(s))) {
    const w = m[1];
    const n = /^\d/.test(w) ? parseFloat(w) : w.startsWith('half') ? 0.5 : NUMWORDS[w];
    total += n * UNIT_MS[m[2][0]];
    matched = true;
  }
  if (!matched) return null;
  const leftover = s.replace(re, ' ').replace(/\b(?:and|from now|later)\b|,/g, ' ').trim();
  return leftover ? null : total;
}

export function parseWhen(input, now = new Date()) {
  let s = String(input).toLowerCase().trim().replace(/[.!?]+$/, '')
    .replace(/\ba\.?\s?m\.?/g, 'am').replace(/\bp\.?\s?m\.?/g, 'pm').replace(/o'?clock/g, '').trim();
  if (/^(?:in|after)\s/.test(s)) {
    const d = parseDuration(s);
    return d ? now.getTime() + d : null;
  }
  let day = 0, pmHint = false, amHint = false, explicitDay = false;
  s = s.replace(/\b(today|tonight|tomorrow|this evening|this afternoon|this morning|tomorrow morning|tomorrow evening)\b/g, (w) => {
    explicitDay = true;
    if (w.startsWith('tomorrow')) day = 1;
    if (/tonight|evening|afternoon/.test(w)) pmHint = true;
    if (/morning/.test(w)) amHint = true;
    return ' ';
  }).replace(/\s+/g, ' ').trim();
  s = s.replace(/^(?:at|by|on|around)\s+/, '').replace(/\s+(?:at|by)\s+/, ' ').trim();
  let h, mi = 0, ap = null;
  if (s === 'noon') { h = 12; ap = 'pm'; }
  else if (s === 'midnight') { h = 0; ap = 'am'; if (!explicitDay) day = 1; }
  else {
    const m = s.match(/^(\d{1,2})(?:[:.]?(\d{2}))?\s*(am|pm)?$/);
    if (!m) {
      const d = parseDuration(s);
      return d && !explicitDay ? now.getTime() + d : null;
    }
    h = +m[1]; mi = m[2] ? +m[2] : 0; ap = m[3] || null;
  }
  if (h > 23 || mi > 59) return null;
  if (ap === 'pm' && h < 12) h += 12;
  if (ap === 'am' && h === 12) h = 0;
  if (!ap && pmHint && h < 12) h += 12;
  const t = new Date(now);
  t.setDate(t.getDate() + day);
  t.setHours(h, mi, 0, 0);
  if (!ap && !pmHint && !amHint && h >= 1 && h <= 12 && !explicitDay && t <= now) {
    const later = new Date(t);
    later.setHours(h === 12 ? 12 : h + 12);
    if (h < 12 && later > now) return later.getTime();
    t.setDate(t.getDate() + 1);
  } else if (t <= now && !explicitDay) {
    t.setDate(t.getDate() + 1);
  }
  return t.getTime();
}

// "remind me to X at 5pm" / "remind me in 10 minutes to X": pick the leftmost tail that parses as a time.
function splitReminder(body, now) {
  const m1 = body.match(/^((?:in|at|after|tomorrow|tonight|today|this)\b.+?)\s+(?:to|that|about)\s+(.+)$/);
  if (m1) {
    const at = parseWhen(m1[1], now);
    if (at) return { text: m1[2], at };
  }
  const re = /\s(?=(?:in|at|after|by|tomorrow|tonight|today|this evening|this afternoon|this morning)\b)/g;
  let m;
  while ((m = re.exec(body))) {
    const at = parseWhen(body.slice(m.index + 1), now);
    if (at) return { text: body.slice(0, m.index).trim(), at };
  }
  return { text: body, at: null };
}

const FACTUAL = /^(?:who|what|when|where|which|whose|how (?:many|much|old|tall|far|long|big|deep|high|fast|heavy))\b|\b(?:capital of|population of|meaning of|define|definition of|invented|discovered|founder of|ceo of|born)\b/;
export function isFactual(q) {
  const s = q.toLowerCase();
  return s.length < 140 && FACTUAL.test(s) && !/\b(?:my|me|i|i'm|you|your|yours)\b/.test(s);
}

export function parseIntent(raw, now = new Date()) {
  const text = cleanCommand(raw);
  const s = text.toLowerCase();
  let m;
  if (!s) return { type: 'none' };

  if (/^(?:stop|cancel|never ?mind|shut up|quiet|silence|be quiet|stop talking|that's all|enough)$/.test(s)) return { type: 'stop' };
  if (/^(?:yes|yeah|yep|yup|confirm|do it|sure|go ahead|ok do it|affirmative)$/.test(s)) return { type: 'yes' };
  if (/^(?:no|nope|don't|do not|negative)$/.test(s)) return { type: 'no' };
  if (/^(?:hi|hello|hey|yo|hii+|good (?:afternoon|evening)|are you there)$/.test(s)) return { type: 'greet' };
  if (/^(?:thanks|thank you|thank you jarvis|thank you ev|thanks a lot|cheers|great job|good job)$/.test(s)) return { type: 'thanks' };
  if (/^(?:help|what can you do|who are you|what are your (?:features|abilities))$/.test(s)) return { type: 'help' };

  if ((m = s.match(/^when i say\s+["']?(.+?)["']?\s*,?\s+(?:you should\s+|then\s+|just\s+)?((?:open|launch|play|search|start|run|research)\s+.+)$/))) {
    return { type: 'alias', phrase: m[1].trim(), command: m[2].trim() };
  }

  // ---------- EV ----------
  if ((m = text.match(/^(?:save|add|store|use)\s+(?:my\s+|this\s+|the\s+)?(?:(groq|gemini|google|cerebras|openrouter|open router|nvidia|nim|hugging ?face|hf|opencode|open code|mistral|anthropic|claude|custom)\s+)?(?:api\s+)?(?:key|token)\s*(?:is|:|=)?\s*(\S{16,})$/i))) return { type: 'savekey', hint: (m[1] || '').toLowerCase().replace(/^google$/, 'gemini').replace(/^open router$/, 'openrouter').replace(/^open code$/, 'opencode').replace(/^hugging ?face$/, 'huggingface'), key: m[2] };
  if (/^(?:gsk_|AIza|csk-|sk-or-|sk-ant-|nvapi-|hf_)\S{16,}$/.test(text)) return { type: 'savekey', hint: '', key: text };
  if (/^speak tamil$/.test(s)) return { type: 'lang', lang: 'ta' };
  if (/^speak english$/.test(s)) return { type: 'lang', lang: 'en' };
  if ((m = s.match(/^(?:start|enable|turn on|activate)\s+(?:the\s+)?(?:wake word|hey ev|always listening|listening for hey ev)$/))) return { type: 'wake', on: true };
  if ((m = s.match(/^(?:stop|disable|turn off|deactivate)\s+(?:the\s+)?(?:wake word|hey ev|always listening|listening for hey ev)$/))) return { type: 'wake', on: false };
  if (/^(?:open|show)\s+(?:ev|your|e\.v\.)\s+settings$/.test(s)) return { type: 'evsettings' };
  if ((m = s.match(/^(?:open|show|go to|launch)\s+(?:the\s+|my\s+)?(.+?)\s+(?:settings|preferences|setting)$/))) return { type: 'settings', pane: m[1] };
  if ((m = s.match(/^(?:turn|switch)\s+(on|off)\s+(?:the\s+)?(dark mode|wi-?fi|wifi)$/) || s.match(/^(?:turn|switch)\s+(?:the\s+)?(dark mode|wi-?fi|wifi)\s+(on|off)$/))) {
    const on = (m[1] === 'on' || m[2] === 'on'), what = /dark/.test(m[0]) ? 'dark' : 'wifi';
    return { type: 'system', cmd: what, value: on };
  }
  if (/^(?:toggle )?(?:dark|light) mode$|^switch to (?:dark|light) mode$/.test(s)) return { type: 'system', cmd: 'dark', value: /dark/.test(s) ? (/toggle/.test(s) ? 'toggle' : true) : false };
  if (/^lock (?:my |the )?(?:screen|laptop|mac|computer)$/.test(s)) return { type: 'system', cmd: 'lock' };
  if (/^(?:put (?:the |my )?(?:laptop|mac|computer) to sleep|sleep (?:the |my )?(?:laptop|mac|computer))$/.test(s)) return { type: 'system', cmd: 'sleep' };
  if (/^(?:battery|battery status|how much battery(?: is left)?|what'?s my battery|battery level|charge level)$/.test(s)) return { type: 'battery' };
  if ((m = text.match(/^(?:use (?:sub-?)?agents?(?: to| for| on)?|agents?:|team up on|deep research(?: on| about)?|multi-?agent)\s+(.+)$/i))) return { type: 'agents', task: m[1] };
  if ((m = text.match(/^(?:send|put|give|share)\s+(?:this|it|my screen|the screen|a screenshot|the screenshot|screenshot)?\s*(?:to|in|into|on|with)\s+claude(?:\s+(?:and\s+)?(?:ask|to|with)?\s*(.*))?$/i)) || (m = text.match(/^ask claude(?:\s+(?:about|to))?\s+(.+)$/i))) {
    return { type: 'claude', prompt: (m[1] || '').trim(), withScreen: /screen|screenshot|this|it\b/i.test(text.split(/claude/i)[0]) };
  }
  if (/\b(?:analy[sz]e|explain|research|break down|look up|what does|what is|check|summari[sz]e|understand)\b.*\b(?:highlighted|selected|selection|copied)\b/.test(s)) return { type: 'lens', source: 'selection', prompt: text };
  if (/\b(?:last|latest|recent|newest)\s+screenshot\b/.test(s) || /\b(?:analy[sz]e|explain|research)\b.*\bscreenshot(?:ted)?\b/.test(s)) return { type: 'lens', source: 'last', prompt: text };
  if (/\b(?:region|an area|this area|part of (?:the|my) screen|select (?:an? )?(?:area|region)|crop)\b/.test(s) && /\b(?:analy[sz]e|explain|capture|research|look|read|solve)\b/.test(s)) return { type: 'lens', source: 'region', prompt: text };
  if ((m = s.match(/^(?:read|read out|read aloud|narrate|read it out)\s*(?:me\s+)?(?:this|the|my)?\s*(page|article|selection|selected text|highlighted(?: text| part)?|text|pdf|it|this|that)?(?:\s+(?:aloud|out loud|to me))*$/))) {
    return { type: 'read', what: /select|highlight/.test(m[1] || '') ? 'selection' : 'page' };
  }
  if ((m = text.match(/^(?:quiz me|test me|challenge me|ask me (?:a |some )?(?:tough |hard |difficult |conceptual |tricky )*questions?|question me)(?:\s+(?:on|about|in|from)\s+(.+))?$/i))) return { type: 'quiz', topic: (m[1] || '').trim() };
  if (/^(?:clue|hint|a clue|a hint|give me a (?:clue|hint)|another (?:clue|hint)|one more (?:clue|hint)|next (?:clue|hint)|clue kudu|i need a (?:clue|hint))$/.test(s)) return { type: 'hint' };
  if ((m = text.match(/^(?:connect|link|relate|bridge)\s+(.+?)\s+(?:and|with|to)\s+(.+)$/i)) || (m = text.match(/^how (?:is|are|does|do)\s+(.+?)\s+(?:related|connected|linked|similar)\s+to\s+(.+?)\??$/i))) return { type: 'connect', a: m[1], b: m[2] };
  {
    const cm = text.match(/(?:concept\s+)?(?:neural\s*net(?:work)?|nn|concept\s+(?:network|map)|mind\s*map|knowledge\s+graph)\s+(?:of|on|about)\s+(.+)$/i) || text.match(/^(?:concept (?:network|map)|mind map|knowledge graph)\s+(?:for)\s+(.+)$/i);
    if (cm && !/\b(?:spiral|xor|circle|moons?|clusters?|blobs?|checker|sine|parabola|predict|classif|gate|regression)\b/i.test(cm[1])) return { type: 'cnet', topic: cm[1].replace(/\s+(?:concepts?|topics?)$/i, '').trim() };
  }
  if (/\b(?:anomal(?:y|ies)|outliers?|data detective|analy[sz]e (?:this |my |the )?(?:data|table|csv|readings|results)|find patterns in)\b/.test(s)) return { type: 'datalab' };
  if ((m = text.match(/^(?:create|generate|draw|make|paint|show me|design)\s+(?:me\s+)?(?:an?\s+)?(?:image|picture|drawing|illustration|photo|art(?:work)?|poster|diagram)\s+(?:of|about|showing|for)\s+(.+)$/i))) return { type: 'image', prompt: m[1] };
  if ((m = text.match(/^(?:create|make|generate|render)\s+(?:me\s+)?(?:an?\s+)?(?:explainer\s+)?(?:video|animation|explainer|movie)\s+(?:on|about|of|explaining|for)\s+(.+)$/i)) || (m = text.match(/^explain\s+(.+?)\s+(?:with|in|as)\s+a\s+video$/i))) return { type: 'video', topic: m[1] };
  if ((m = text.match(/^(?:start|begin)\s+(?:a\s+|my\s+)?(?:study|focus)(?:\s+(?:session|mode|timer))?(?:\s+(?:on|for)\s+(.+))?$/i)) || (m = text.match(/^(?:i'?m|i am)\s+(?:going to |starting to )?study(?:ing)?(?:\s+(.+))?$/i))) return { type: 'study', cmd: 'start', topic: (m[1] || '').trim() };
  if (/^(?:stop|end|finish|pause)\s+(?:the\s+|my\s+)?(?:study|focus)(?:\s+(?:session|mode|timer))?$|^i'?m done studying$|^done studying$/.test(s)) return { type: 'study', cmd: 'stop' };
  if (/^(?:study report|show (?:my )?study report|how am i doing|how fast am i learning|my (?:learning|study) (?:stats|report|progress)|how can i improve|progress report|how fast do i understand)/.test(s)) return { type: 'study', cmd: 'report' };
  if (/^(?:train me|daily training|daily challenge|today'?s challenge|start (?:my )?daily (?:training|workout)|brain workout|make me better(?: today)?)$/.test(s)) return { type: 'daily' };
  if ((m = text.match(/^remember\s+(?:that\s+)?(.+)$/i))) return { type: 'remember', fact: m[1] };
  if ((m = text.match(/^forget\s+(?:that\s+|about\s+)?(.+)$/i))) return { type: 'forget', query: m[1] };
  if (/^(?:what do you (?:know|remember) about me|what have you learned(?: about me)?|tell me what you know about me)$/.test(s)) return { type: 'recall' };

  if ((m = text.match(/^(?:remind me|set (?:a )?reminder|create (?:a )?reminder)\s*(?:to\s+|for\s+|that\s+)?(.*)$/i))) {
    const body = m[1].trim();
    if (!body) return { type: 'remind', text: '', at: null };
    const r = splitReminder(body.replace(/^(?:to|that)\s+/i, ''), now);
    return { type: 'remind', text: r.text.replace(/^(?:to|that)\s+/i, ''), at: r.at };
  }
  if ((m = s.match(/^(?:set |start )?(?:a |an )?timer\s+(?:for\s+)?(.+)$/)) || (m = s.match(/^(.+?)\s+timer$/))) {
    const ms = parseDuration(m[1]);
    if (ms) return { type: 'timer', ms };
  }

  if (/\b(?:next (?:meeting|event|class))\b/.test(s)) return { type: 'agenda', day: 'next' };
  if ((m = s.match(/^(?:what(?:'s| is)|show(?: me)?|read|tell me|check|open)?\s*(?:on\s+)?(?:my\s+)?(?:calendar|schedule|agenda|events|meetings|classes)(?:\s+for)?(?:\s+(today|tomorrow))?$/))
    || (m = s.match(/^(?:do i have|any)\s+(?:meetings|events|classes)(?:\s+(today|tomorrow))?/))
    || (m = s.match(/^what(?:'s| is| do i have) (?:on |planned )?(today|tomorrow)$/))) {
    return { type: 'agenda', day: m[1] || 'today' };
  }
  if (/^(?:good morning|morning jarvis|morning ev|brief me|daily briefing|morning briefing|briefing|what's my day like|how does my day look)/.test(s)) return { type: 'briefing' };

  if (/^(?:start\s+)?(?:dictation|dictate|take dictation|start typing what i say)$/.test(s)) return { type: 'dictate' };
  if ((m = text.match(/^(?:type|write|enter)\s+(?:out\s+)?(.+)$/i))) return { type: 'type', text: m[1] };

  if (/^(?:pause|stop)(?: the)?(?: music| song| spotify| playback| track)$|^pause$/.test(s)) return { type: 'media', cmd: 'pause' };
  if (/^(?:resume|play|continue)(?: the)?(?: music| song| spotify| playback)?$/.test(s)) return { type: 'media', cmd: 'play' };
  if (/^(?:next|skip)(?: song| track| this| this song)?$|^play (?:the )?next (?:song|track)$/.test(s)) return { type: 'media', cmd: 'next' };
  if (/^(?:previous|last|go back)(?: song| track)$|^play (?:the )?previous (?:song|track)$/.test(s)) return { type: 'media', cmd: 'previous' };
  if ((m = s.match(/^(?:set\s+)?(?:the\s+)?volume\s+(?:to\s+)?(\d{1,3})(?:\s*%|\s*percent)?$/))) return { type: 'volume', level: Math.min(100, +m[1]) };
  if (/^(?:volume up|turn (?:it|the volume) up|louder|increase (?:the )?volume)$/.test(s)) return { type: 'volume', delta: 15 };
  if (/^(?:volume down|turn (?:it|the volume) down|quieter|lower (?:the )?volume|decrease (?:the )?volume)$/.test(s)) return { type: 'volume', delta: -15 };
  if (/^(?:mute|mute (?:the )?(?:sound|volume|audio))$/.test(s)) return { type: 'volume', mute: true };
  if (/^(?:unmute|unmute (?:the )?(?:sound|volume|audio))$/.test(s)) return { type: 'volume', mute: false };

  if ((m = text.match(/^play\s+(.+?)(?:\s+on\s+(youtube|spotify|youtube music))?$/i))) {
    return { type: 'play', query: m[1], on: (m[2] || '').toLowerCase() || null };
  }
  if ((m = s.match(/^(?:open|launch|start|run|fire up|bring up|show)\s+(.+)$/))) {
    if (!/\b(?:screen|screenshot)\b/.test(m[1])) return { type: 'open', target: m[1] };
  }
  if ((m = s.match(/^(?:force\s+(?:close|quit|stop)|kill|end task(?: for)?|terminate)\s+(.+)$/))) return { type: 'close', target: m[1], force: true };
  if ((m = s.match(/^(?:close|quit|exit|shut down|shutdown)\s+(.+)$/))) return { type: 'close', target: m[1] };

  if ((m = text.match(/^(?:deep research(?: on| about)?|find everything (?:on|about)|find (?:research papers|papers|studies|research)(?: on| about)?|research papers (?:on|about)|papers (?:on|about)|find books (?:on|about)|books (?:on|about)|find videos (?:on|about)|videos (?:on|about)|research(?: on| about)?|investigate)\s+(.+)$/i))) {
    const focus = /book/.test(s) ? 'books' : /video/.test(s) ? 'videos' : /paper|stud/.test(s) ? 'papers' : 'all';
    return { type: 'research', query: m[1], focus };
  }
  if ((m = text.match(/^(?:search|google|look up|find|search for|google for)\s+(?:for\s+)?(.+?)(?:\s+on\s+(google|youtube|github|wikipedia|amazon|maps|scholar|spotify|reddit|stackoverflow|leetcode|news|images))?$/i))) {
    return { type: 'search', query: m[1], engine: (m[2] || 'google').toLowerCase() };
  }
  if ((m = text.match(/^youtube\s+(.+)$/i))) return { type: 'search', query: m[1], engine: 'youtube' };

  if (/\b(?:screen|screenshot|what am i looking at)\b/.test(s) && /\b(?:analy[sz]e|read|look|explain|what|summari[sz]e|check|see|take|capture|describe|solve|translate|help)\b/.test(s)) {
    return { type: 'lens', source: 'screen', prompt: text };
  }
  if ((m = text.match(/\b(?:build|create|make|train|design|generate|show)\b.*?\b(?:neural\s*net(?:work)?s?|nn|perceptron|deep learning model|network|classifier|model)\b(?:\s+(?:for|that|to|which|on|about|of|learning|predicting|classifying)\s+(.+))?$/i))) {
    return { type: 'nn', concept: (m[1] || text).trim() };
  }

  if ((m = text.match(/^(?:take a note|make a note|note down|add a note|note)\s*(?:that|:)?\s+(.+)$/i))) return { type: 'note', text: m[1] };
  if (/^(?:read|show|what are|list)\s+(?:me\s+)?my notes$/.test(s)) return { type: 'notes' };

  if (/\b(?:weather|temperature|forecast|raining|rain today|rain tomorrow|humidity|how hot|how cold)\b/.test(s)) {
    const pm = s.match(/\b(?:in|at|for)\s+([a-z][a-z\s]{1,40}?)(?:\s+(?:today|tomorrow|now|right now))?$/);
    const place = pm && !/^(?:today|tomorrow|now|the|my)$/.test(pm[1]) ? pm[1].trim() : null;
    return { type: 'weather', place, day: /tomorrow/.test(s) ? 'tomorrow' : 'today' };
  }
  if (/^(?:what(?:'s| is) the time|what time is it|time|current time|tell me the time|time now|what's the time now)$/.test(s)) return { type: 'time' };
  if (/^(?:what(?:'s| is) (?:the |today's )?date|what day is (?:it|today)|today's date|date)$/.test(s)) return { type: 'date' };

  const math = tryMath(s);
  if (math) return { type: 'math', ...math };

  if ((m = text.match(/^(?:think (?:deeply|hard|carefully|step by step)(?: about| on)?|deep think(?: about)?|reason (?:about|through))\s+(.+)$/i))) {
    return { type: 'ask', q: m[1], deep: true };
  }
  return { type: 'ask', q: text, deep: false, factual: isFactual(text) };
}
