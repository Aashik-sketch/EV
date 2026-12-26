# E.V.

A voice-first AI study partner with a Spider-Man suit-style interface. It runs as an installable app on your laptop and phone (PWA), deploys to Vercel, and controls your Mac through a small local companion.

No framework, no build step, no npm dependencies. Plain JavaScript, about 6,000 lines.

## Start

```bash
npm start            # starts the companion and serves EV at http://127.0.0.1:7777
npm run app          # optional: creates ~/Applications/EV.app (own window, Spotlight "EV")
npm run app -- --login   # optional: also start the companion at login
```

Open http://127.0.0.1:7777 in Chrome, allow the microphone, and say **"Hey EV"** (or press **`**).
Chrome's address bar also offers **Install app**, which gives EV its own window and Dock icon.

Then say **"save key"** and paste a free [Groq key](https://console.groq.com/keys). EV is instant with a key and still useful without one.

macOS asks once for **Accessibility** (typing, grabbing highlighted text) and **Screen Recording** (screenshots) for the Terminal running the companion.

## What you can say

| Area | Examples |
|---|---|
| Apps, settings, websites | "Open Spotify and YouTube", "close Slack", "open Bluetooth settings", "turn on dark mode", "Wi-Fi off", "lock my screen", "battery" |
| Tamil / Tanglish | "Spotify open pannu", "Chrome close pannunga", "neram enna", "Tamil la pesu", "vanakkam" |
| Typing into any app | "type running late, start without me", "start dictation" … "stop dictation" |
| Lens (side-by-side research) | "analyse the highlighted", "analyse my last screenshot", "explain this region of my screen", or paste an image or text |
| Read aloud | "read this page", "read the highlighted text" (click any sentence to explain it) |
| Tutor | "quiz me on sliding window", "clue", "connect entropy and information", "train me" |
| Concept networks | "make a nn of arrays", "concept network of thermodynamics" |
| Data detective | "find anomalies in my data", or paste a CSV |
| Create | "create an image of a black hole", "make a video about recursion" |
| Study tracking | "start study session on calculus", "how fast am I learning", "stop study session" |
| Hard tasks | "use agents to plan my semester", "think deeply about why ice floats" |
| Claude | "send my screen to Claude and ask what's wrong" |
| Life | reminders, timers, calendar, weather, notes, "remember that…", "when I say focus mode, open Spotify" |

## How EV stays fast

1. **Local first.** About 40 kinds of command are understood on the laptop in 1 to 5 ms, with no AI call.
2. **A trained intent network.** A small neural network (word, word-pair and character features) learns the slot-free commands. It trains in the browser in about 50 ms and retrains on your own phrasings as you use EV.
3. **Key pools and a learning router.** Each free key is a separate route. EV measures time-to-first-word and success for each one (a UCB-style bandit), races the two best, rests any that hit a rate limit, and fails over to the next automatically.
4. **Instant fallback.** If no AI has answered within 1.5 s, EV speaks an answer from Wikipedia or DuckDuckGo instead, like a classic voice assistant.
5. **Streaming speech** sentence by sentence, connection warm-up while you are still talking, and a cache for repeated questions.

## How EV thinks

These are published reasoning techniques implemented on top of the free models. They are not Anthropic's Opus training, which isn't available to anyone outside Anthropic.

- **Context modes:** EV detects coder, solver, teacher, friend and creative questions and changes how it answers.
- **Deep think:** plan, then solve, then verify. Each step runs on a different provider.
- **Sub-agents:** a planner splits the task. Researcher, analyst, teacher, skeptic, inventor or engineer agents run in parallel, a critic checks them, and a synthesiser writes the answer with citations.
- **Memory:** every message is stored and indexed with BM25. Relevant past moments and learned facts go into each prompt. Facts are extracted automatically every few turns.

## What EV trains on your data

| Model | Algorithm | Tested on sample data (`npm test`) |
|---|---|---|
| Intent network | Hashed features → 32 hidden units → softmax, trained by SGD | 100% on 16 unseen phrasings; learns "tunes onwards" = next song after 3 examples |
| Concept mastery | Bayesian Knowledge Tracing with a forgetting curve and prerequisite propagation | Mastery rises with correct answers, falls with mistakes, fades over 30 days; recommends the next concept |
| Provider router | Latency-and-reliability bandit with cooldowns | Picks the faster provider; rests a rate-limited one; brings it back after the cooldown |
| Data detective | Robust z-scores (MAD), change points by least-absolute-deviation split, Benford's law, physical plausibility rules | Finds a negative mass, 130% efficiency and a 9.8 s timing outlier in a lab table |
| Neural Studio | Multilayer perceptron with Adam, in a Web Worker | XOR and spirals to 100% accuracy in under a second |

## Battery and storage

- **Hologram:** drawn only while EV is listening, thinking or speaking, at most 30 fps, at limited resolution. When idle, nothing is redrawn.
- **Tower and Ghost Gallery:** CSS 3D with scroll-driven animations, which the GPU composites without running any script.
- **Low-power mode:** switches on automatically below 30% battery when unplugged and turns off every animation.
- **"Hey EV":** the microphone stays open, but EV only checks sound energy 8 times a second. Speech recognition starts only when someone speaks. In auto mode the wake word is on only while charging or above 40% battery. Install on-device recognition in Settings to keep audio on the laptop.
- **Background work:** one 20-second reminder check and a 15-minute calendar refresh. During a study session, EV samples the front app every 20 seconds.
- **Storage:** memory is capped at about 6,000 messages, and the OCR engine (~4 MB) downloads only on first use without a key. The whole app is about 380 KB.

## Global hotkeys (Chrome extension)

Load the `extension` folder in `chrome://extensions` (Developer mode → Load unpacked). Then set each shortcut's scope to **Global** in `chrome://extensions/shortcuts`.

| Keys | Action |
|---|---|
| ⌘⇧1 | Talk to EV from any app |
| ⌘⇧2 | Analyse what is highlighted in the current Chrome tab, or in any app via the companion |
| ⌘⇧3 | Read the current page or selection aloud |

## Calendar

Paste your Google Calendar **secret iCal address** in Settings → Calendar. EV speaks and notifies **10 minutes** before each event. Google Tasks are not part of that feed; only calendar events are.

## Deploy

```bash
vercel --prod
EV_ORIGINS=https://your-app.vercel.app npm start   # let the hosted app reach your laptop's companion
```

Open the Vercel URL on your phone and choose **Add to Home Screen**. Everything except laptop control works there.

## Security

- **Network:** the companion listens on 127.0.0.1 only. It rejects non-loopback `Host` headers and unknown `Origin`s, and it requires a JSON body, which forces a browser preflight.
- **Commands:** it never runs a shell. It accepts a fixed list of actions with validated arguments, and passes user text to AppleScript as arguments, never inside the script. Settings panes and system toggles come from fixed lists.
- **Rendering and AI:** a strict Content-Security-Policy applies, and all AI and web text is rendered as text. Screen text, pages and research results are treated as data. AI-proposed actions are limited to open, search, play, remind, research, quiz, image and nn. Quitting Chrome, sleeping the laptop and turning off Wi-Fi ask for confirmation.
- **Keys and memory:** stored only in your browser.

## Tests

```bash
npm test   # 18 test groups: commands (English, Tamil), dates, maths, memory search, calendar, apps, neural networks, learning models, anomalies
```
