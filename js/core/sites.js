// Known websites, app aliases and fuzzy app-name matching.
export const SITES = {
  google: 'https://www.google.com', youtube: 'https://www.youtube.com', 'youtube music': 'https://music.youtube.com',
  gmail: 'https://mail.google.com', mail: 'https://mail.google.com', drive: 'https://drive.google.com',
  'google drive': 'https://drive.google.com', calendar: 'https://calendar.google.com', 'google calendar': 'https://calendar.google.com',
  docs: 'https://docs.google.com', 'google docs': 'https://docs.google.com', sheets: 'https://sheets.google.com',
  slides: 'https://slides.google.com', meet: 'https://meet.google.com', 'google meet': 'https://meet.google.com',
  maps: 'https://maps.google.com', 'google maps': 'https://maps.google.com', photos: 'https://photos.google.com',
  classroom: 'https://classroom.google.com', translate: 'https://translate.google.com', scholar: 'https://scholar.google.com',
  github: 'https://github.com', gitlab: 'https://gitlab.com', stackoverflow: 'https://stackoverflow.com', 'stack overflow': 'https://stackoverflow.com',
  chatgpt: 'https://chatgpt.com', claude: 'https://claude.ai', gemini: 'https://gemini.google.com', perplexity: 'https://www.perplexity.ai',
  wikipedia: 'https://en.wikipedia.org', reddit: 'https://www.reddit.com', twitter: 'https://x.com', x: 'https://x.com',
  instagram: 'https://www.instagram.com', facebook: 'https://www.facebook.com', linkedin: 'https://www.linkedin.com',
  whatsapp: 'https://web.whatsapp.com', 'whatsapp web': 'https://web.whatsapp.com', telegram: 'https://web.telegram.org',
  netflix: 'https://www.netflix.com', prime: 'https://www.primevideo.com', 'prime video': 'https://www.primevideo.com',
  hotstar: 'https://www.hotstar.com', spotify: 'https://open.spotify.com', 'spotify web': 'https://open.spotify.com',
  amazon: 'https://www.amazon.in', flipkart: 'https://www.flipkart.com', swiggy: 'https://www.swiggy.com', zomato: 'https://www.zomato.com',
  leetcode: 'https://leetcode.com', codeforces: 'https://codeforces.com', codechef: 'https://www.codechef.com', atcoder: 'https://atcoder.jp',
  hackerrank: 'https://www.hackerrank.com', cses: 'https://cses.fi/problemset', kaggle: 'https://www.kaggle.com', colab: 'https://colab.research.google.com',
  notion: 'https://www.notion.so', figma: 'https://www.figma.com', canva: 'https://www.canva.com', vercel: 'https://vercel.com',
  vtop: 'https://vtopcc.vit.ac.in/vtop/', 'vit vtop': 'https://vtopcc.vit.ac.in/vtop/', arxiv: 'https://arxiv.org', nptel: 'https://nptel.ac.in',
  coursera: 'https://www.coursera.org', udemy: 'https://www.udemy.com', 'khan academy': 'https://www.khanacademy.org', desmos: 'https://www.desmos.com/calculator',
  phet: 'https://phet.colorado.edu', visualgo: 'https://visualgo.net', 'hacker news': 'https://news.ycombinator.com', weather: 'https://weather.com',
};

export const APP_ALIASES = {
  chrome: 'Google Chrome', 'google chrome': 'Google Chrome', browser: 'Google Chrome', safari: 'Safari', firefox: 'Firefox',
  spotify: 'Spotify', music: 'Music', 'apple music': 'Music', code: 'Visual Studio Code', vscode: 'Visual Studio Code',
  'vs code': 'Visual Studio Code', 'visual studio': 'Visual Studio Code', terminal: 'Terminal', iterm: 'iTerm', finder: 'Finder',
  notes: 'Notes', calculator: 'Calculator', calendar: 'Calendar', mail: 'Mail', messages: 'Messages', facetime: 'FaceTime',
  photos: 'Photos', preview: 'Preview', settings: 'System Settings', 'system settings': 'System Settings', 'system preferences': 'System Settings',
  slack: 'Slack', teams: 'Microsoft Teams', 'microsoft teams': 'Microsoft Teams', word: 'Microsoft Word', excel: 'Microsoft Excel',
  powerpoint: 'Microsoft PowerPoint', outlook: 'Microsoft Outlook', onenote: 'Microsoft OneNote', whatsapp: 'WhatsApp', telegram: 'Telegram',
  zoom: 'zoom.us', discord: 'Discord', notion: 'Notion', drive: 'Google Drive', 'google drive': 'Google Drive', kiro: 'Kiro',
  xcode: 'Xcode', 'app store': 'App Store', 'activity monitor': 'Activity Monitor', keynote: 'Keynote', pages: 'Pages', numbers: 'Numbers',
};

// Extra spoken names for Windows apps ("word" is "Word" on Windows, "Microsoft Word" on a Mac).
export const WIN_ALIASES = {
  'file explorer': 'File Explorer', explorer: 'File Explorer', files: 'File Explorer', 'my computer': 'File Explorer', 'this pc': 'File Explorer', 'my files': 'File Explorer',
  'task manager': 'Task Manager', 'control panel': 'Control Panel', cmd: 'Command Prompt', 'command prompt': 'Command Prompt', powershell: 'Windows PowerShell',
  terminal: 'Terminal', 'windows terminal': 'Terminal', edge: 'Microsoft Edge', 'microsoft edge': 'Microsoft Edge', store: 'Microsoft Store', 'microsoft store': 'Microsoft Store',
  paint: 'Paint', 'ms paint': 'Paint', 'snipping tool': 'Snipping Tool', 'snip': 'Snipping Tool', camera: 'Camera', photos: 'Photos', clock: 'Clock', alarm: 'Clock', alarms: 'Clock',
  word: 'Word', 'ms word': 'Word', 'microsoft word': 'Word', excel: 'Excel', 'ms excel': 'Excel', powerpoint: 'PowerPoint', ppt: 'PowerPoint', outlook: 'Outlook', onenote: 'OneNote',
  teams: 'Microsoft Teams', calc: 'Calculator', calculator: 'Calculator', settings: 'Settings', 'windows settings': 'Settings', notepad: 'Notepad', vlc: 'VLC media player',
  'vs code': 'Visual Studio Code', vscode: 'Visual Studio Code', code: 'Visual Studio Code', chrome: 'Google Chrome', 'google chrome': 'Google Chrome', copilot: 'Copilot',
  'device manager': 'Device Manager', 'sticky notes': 'Sticky Notes', 'media player': 'Media Player', 'sound recorder': 'Sound Recorder', 'phone link': 'Phone Link',
};

// All plausible apps for a spoken name, best first: [{app, score}]. Scores: 100 exact, 80+ prefix, 60+ contains, <60 fuzzy.
export function rankApps(target, apps, usage = {}) {
  const raw = String(target).toLowerCase().trim().replace(/^(?:the|my|up)\s+/, '').replace(/\s+(?:app|application|program|window)$/, '');
  const spoken = [...new Set([raw, APP_ALIASES[raw], WIN_ALIASES[raw]].filter(Boolean))];
  const wants = spoken.map((x) => [norm(x), words(x)]).filter(([x]) => x);
  const out = [];
  for (const app of apps || []) {
    const n = norm(app), nw = words(app);
    if (!n) continue;
    let best = 0;
    for (const [t, tw] of wants) {
      let s = 0;
      if (n === t) s = 100;
      else if (n.startsWith(t) && t.length >= 2) s = 85 - Math.min(20, (n.length - t.length) * 0.5);
      else if (n.includes(t) && t.length >= 3) s = 66 - Math.min(20, (n.length - t.length) * 0.4);
      else if (n.length >= 4 && ` ${tw} `.includes(` ${nw} `)) s = 55; // "microsoft word" -> Word, but "photoshop" is not Photos
      else {
        const sim = 1 - levenshtein(n, t) / Math.max(n.length, t.length);
        if (sim > 0.72) s = 75 * sim - 5; // "spotfy" -> Spotify
      }
      if (s > best) best = s;
    }
    if (best > 0) out.push({ app, score: best + Math.min(8, (usage[app] || 0) * 0.5) });
  }
  return out.sort((a, b) => b.score - a.score || a.app.length - b.app.length);
}

export const SEARCH_ENGINES = {
  google: 'https://www.google.com/search?q=', youtube: 'https://www.youtube.com/results?search_query=',
  github: 'https://github.com/search?q=', wikipedia: 'https://en.wikipedia.org/w/index.php?search=',
  amazon: 'https://www.amazon.in/s?k=', maps: 'https://www.google.com/maps/search/', scholar: 'https://scholar.google.com/scholar?q=',
  spotify: 'https://open.spotify.com/search/', reddit: 'https://www.reddit.com/search/?q=', images: 'https://www.google.com/search?tbm=isch&q=',
  news: 'https://news.google.com/search?q=', stackoverflow: 'https://stackoverflow.com/search?q=', leetcode: 'https://leetcode.com/problemset/?search=',
};

const words = (s) => String(s).toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
export function norm(s) {
  return String(s).toLowerCase().replace(/[^a-z0-9]/g, '');
}

export function levenshtein(a, b) {
  if (a === b) return 0;
  const m = a.length, n = b.length;
  if (!m) return n;
  if (!n) return m;
  let prev = Array.from({ length: n + 1 }, (_, j) => j);
  for (let i = 1; i <= m; i++) {
    const cur = [i];
    for (let j = 1; j <= n; j++) {
      cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
    }
    prev = cur;
  }
  return prev[n];
}

export function matchApp(target, apps, usage = {}) {
  const r = rankApps(target, apps, usage)[0];
  return r && r.score >= 30 ? r.app : null;
}

// v2 matcher kept for reference in tests.
export function matchAppV2(target, apps, usage = {}) {
  const t = norm(target);
  if (!t || !apps?.length) return null;
  let best = null, bestScore = 0;
  for (const app of apps) {
    const n = norm(app);
    if (!n) continue;
    let s = 0;
    if (n === t) s = 100;
    else if (n.startsWith(t)) s = 80 - (n.length - t.length) * 0.5;
    else if (n.includes(t) && t.length >= 3) s = 62 - (n.length - t.length) * 0.4;
    else if (t.includes(n) && n.length >= 4) s = 50;
    else {
      const sim = 1 - levenshtein(n, t) / Math.max(n.length, t.length);
      if (sim > 0.72) s = 45 * sim;
    }
    if (s > 0) s += Math.min(10, (usage[app] || 0) * 0.5);
    if (s > bestScore) { bestScore = s; best = app; }
  }
  return bestScore >= 30 ? best : null;
}

export function toUrl(target) {
  let t = String(target).trim().toLowerCase().replace(/\s+dot\s+/g, '.').replace(/\s+/g, '');
  if (/^https?:\/\//.test(t)) return t;
  if (/^[a-z0-9-]+(\.[a-z0-9-]+)+(\/\S*)?$/.test(t)) return 'https://' + t;
  return null;
}
