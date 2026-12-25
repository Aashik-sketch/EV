# J.A.R.V.I.S.

A fast, voice-first personal AI assistant that runs in your browser, deploys to Vercel as a static site with two small API routes, and optionally controls your Mac through a local companion.

No framework, no build step, no npm dependencies. About 4,000 lines of plain JavaScript.

## Start it (2 minutes)

```bash
cd jarvis
npm start          # starts the companion and serves the app
```

Open **http://127.0.0.1:7777** in Chrome. Press the **`** key (backquote, left of 1) and talk.

The first time:

- Chrome asks for the microphone. Allow it.
- macOS asks for **Accessibility** permission (needed for typing into other apps) and **Screen Recording** (silent screenshots) for the Terminal running the companion. Grant them in System Settings → Privacy & Security, then restart `npm start`.
- Open **Settings** (gear icon): add your name, and paste a free **Groq** key from https://console.groq.com/keys for instant answers.

## How it stays fast

| Stage | What happens | Typical time |
|---|---|---|
| Voice end | Stops listening 850 ms after you pause, instead of the browser's longer default | 0.85 s |
| Commands | Open, close, type, play, remind, timer, weather, maths, calendar and more are understood locally with no AI call | 2 to 5 ms to understand |
| Connection warm-up | While you speak, JARVIS pre-opens connections to your AI providers | saves 100 to 300 ms |
| Provider race | The two fastest configured providers get the question at once. The first token wins, the other is cancelled | Groq: about 0.3 to 0.6 s to first word |
| Instant fallback | For factual questions, Wikipedia and DuckDuckGo are queried in parallel. If the AI has not started answering within 1.5 s, the instant answer is spoken | about 0.5 to 1.5 s |
| Streaming speech | Each sentence is spoken as soon as it arrives | |
| Answer cache | Repeated factual questions are answered from memory | instant |

**Deep think** ("think deeply about…" or the Deep think button) runs plan → solve → verify: three quick calls that check the answer before you hear it. This is a published prompting technique, not Claude Opus itself. It needs a free key; without one, JARVIS gives a single careful answer instead.

## AI providers (all optional)

| Provider | Key | Notes |
|---|---|---|
| Groq | free at console.groq.com | Fastest. Default model `llama-3.3-70b-versatile`; vision `llama-4-scout` |
| Gemini | free at aistudio.google.com | Fast with thinking turned off; vision built in |
| OpenRouter | free at openrouter.ai | Many free models |
| Ollama | none | Runs on your laptop. Start it with `OLLAMA_ORIGINS=http://127.0.0.1:7777 ollama serve` |
| Pollinations | none | Works with no key at all, limited to about one question every 45 seconds |

Keys are stored only in your browser's localStorage and sent only to the provider they belong to.

## What it can do

| Say | Needs |
|---|---|
| "Open Spotify and YouTube", "launch VS Code", "open github.com" | Apps need the companion; websites work everywhere |
| "Close Slack" | Companion |
| "Type hello team, running 5 minutes late" / "start dictation" … "stop dictation" | Companion (otherwise copies to clipboard) |
| "Play lofi beats", "play Interstellar soundtrack on YouTube", "play Arijit on Spotify" | |
| "Pause", "next song", "volume 30", "mute" | Companion |
| "Remind me to call mom at 6:30 pm", "remind me in 20 minutes to stretch", "set a timer for 10 minutes" | |
| "What's on my calendar tomorrow?", "next meeting", "good morning" (briefing) | Calendar address in settings |
| "Search black holes on YouTube", "google best laptops 2026" | |
| "Research papers on graph neural networks", "find books about stoicism", "videos on backpropagation" | A key adds a cited written summary |
| "Analyse my screen", "read my screen and solve this" (or paste an image) | Key for AI vision; without one, on-device OCR |
| "Build a neural network for spiral data", "…that predicts exam results from study hours and sleep" | Built-in patterns instant; custom concepts need a key |
| "Remember that my exam is on Friday", "what do you know about me", "forget my exam" | |
| "When I say focus mode, open Spotify" | Creates a voice shortcut |
| "Think deeply about why ice floats" | Key for full deep think |

## Calendar reminders 5 minutes before events

1. Google Calendar on a computer → Settings → your calendar → **Integrate calendar** → copy **Secret address in iCal format**.
2. JARVIS Settings → Calendar → paste it. Click **Enable desktop notifications**.

JARVIS checks every 20 seconds (no network) and refreshes the calendar every 15 minutes. It speaks the reminder, shows a notification, and, if the companion runs, shows a macOS banner. Keep the JARVIS tab open (it can be in the background), or install it as an app from Chrome's address bar.

The secret address is a credential: anyone who has it can read your calendar. It stays in your browser and passes through the `/api/ics` route only to work around missing CORS headers; nothing is stored or logged by the code.

## Global hotkey (talk from any app)

Browsers only receive keys while their tab is focused. For one key that works everywhere:

1. Chrome → `chrome://extensions` → turn on Developer mode → **Load unpacked** → choose the `extension` folder.
2. Open `chrome://extensions/shortcuts`, find **J.A.R.V.I.S. Hotkey**, keep **⌘⇧1** or set your own key, and change its scope to **Global**.

Pressing it remembers which app you were in, brings JARVIS forward and starts listening. Dictated text is typed back into the app you came from.

## Deploy to Vercel

```bash
cd jarvis
vercel            # first time: log in and accept the defaults (framework: Other, no build command)
vercel --prod
```

Then let the companion accept requests from your deployed site:

```bash
JARVIS_ORIGINS=https://your-app.vercel.app npm start
```

Chrome will ask whether the site may access devices on your local network. Allow it so the hosted page can reach the companion. Everything except desktop control works on the hosted site from any device, including your phone.

The deployment is a public static site: it holds no keys and no personal data. Memory, settings and keys live in each visitor's own browser. The two API routes only fetch public search results (`/api/research`, fixed hosts: Bing, DuckDuckGo, YouTube, arXiv) and calendar feeds from Google or Outlook (`/api/ics`, fixed hosts, redirects refused).

## Battery

- No framework and no polling loops. The only timer is a 20-second reminder check over an in-memory list.
- The microphone is on only while you are talking (push-to-talk, no always-on wake word).
- The reactor animation uses only GPU-composited transforms, pauses after 25 seconds of inactivity, and switches off entirely in low-power mode (automatic below 30% battery when unplugged, or set in Settings).
- Neural network training runs in a Web Worker and stops when finished.
- The OCR engine (about 4 MB) loads only the first time you analyse a screen without an AI key.

## Security

- The companion listens on **127.0.0.1 only**. It rejects requests whose `Host` header is not loopback (DNS-rebinding defence), and desktop actions need an allow-listed `Origin` (the local app, the bundled extension, and anything you add in `JARVIS_ORIGINS`) plus a JSON body, which forces a browser preflight.
- It never runs a shell. It accepts a fixed list of actions; app names must match an installed (or running, for quit) app exactly, URLs must be http(s) or Spotify links, and typed text is passed to AppleScript as an argument rather than inserted into a script.
- Pages are served with a strict Content-Security-Policy. All AI and web text is rendered as text, never as HTML.
- Actions proposed by the AI are limited to open, search, play, remind, research and build-network. Quitting apps and typing only happen from your own commands. Screen text and research results are treated as data.

## Tests

```bash
npm test
```

Covers command understanding, reminder time parsing, the maths parser, memory search, calendar recurrence and time zones, fuzzy app matching, and neural-network training.

## Files

```
index.html, css/jarvis.css      HUD interface
js/app.js                       pipeline: hear → understand → act or ask
js/brain.js                     provider racing, streaming, instant answers, deep think
js/voice.js                     speech in/out, sentence-by-sentence streaming speech
js/actions.js                   every command's behaviour
js/memory.js                    IndexedDB memory with BM25 retrieval and fact learning
js/calendar.js, js/core/ics.js  calendar feed, RRULE expansion, reminders
js/research.js                  web, papers, books, videos, code, discussions
js/vision.js                    screen capture, AI vision, OCR fallback
js/nn/*                         neural network engine, datasets, studio, worker
js/core/*                       intent parser, maths, search index, site lists
api/research.js, api/ics.js     Vercel functions (also served by the companion)
companion/jarvis-companion.mjs  local desktop bridge
extension/                      optional global hotkey
```
