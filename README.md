# E.V. 3.0

A voice-first AI study partner with a Spider-Man suit-style interface. It runs on **Windows 11** and macOS as a desktop app, in any browser, and on phones as an installable web app (deployable on Vercel).

## Windows 11 (ASUS Vivobook S16): set up in 5 minutes

1. Install **Node.js LTS** from https://nodejs.org (accept the defaults) and **Google Chrome** (Microsoft Edge also works).
2. Download this repository (green **Code** button → **Download ZIP**, then extract it), or `git clone` it.
3. Double-click **`EV.cmd`**. It starts the EV companion and opens EV in its own window.
4. Allow the microphone when asked. Press the **`** key (left of 1) and say **"open Spotify"**.
5. To talk without touching the keyboard, say or type **"start wake word"** once. From then on, say **"Hey EV, close Chrome"** at any time. EV opens itself if it is closed.
6. Optional, recommended: in a terminal in the EV folder run `npm run app -- -Login`. This adds a Start-menu and desktop shortcut and starts the companion when you sign in, so "Hey EV" works after every restart.

### Voice control on Windows

| Say | What happens |
|---|---|
| "Open Spotify", "open Chrome and YouTube", "launch VS Code", "open Word" | Opens any app in your Start menu, or a website |
| "Close Spotify", "close Calculator", "quit Notepad" | Closes the app normally (unsaved-work prompts still appear) |
| "Open Bluetooth settings", "Wi-Fi settings", "display settings", "open settings" | Opens the right page in Windows Settings |
| "Turn on dark mode", "lock my screen", "battery", "volume 40", "next song", "pause" | System controls |
| "Type I'll be 5 minutes late", "start dictation" … "stop dictation" | Types into the app you were using |
| "Analyse the highlighted", "analyse my last screenshot", "explain this region of my screen" | Grabs your selection, screenshot or a snipped region and explains it |
| Tamil: "Spotify open pannu", "Chrome close pannunga", "neram enna" | Same, in Tamil or Tanglish |

How "Hey EV" works on Windows: the companion uses the **offline Windows speech recogniser** built into Windows (System.Speech) with a tiny grammar. That takes very little CPU, and no audio leaves the laptop until EV is awake. When it hears "Hey EV", it remembers which app you were in, brings EV forward (or opens it), and EV listens to your whole sentence. It waits through pauses such as "open… Spotify and…", and then acts.

If "Hey EV" says no recogniser is installed, add an English speech pack: **Settings → Time & language → Speech → Manage voices / Add languages**, then restart EV.

## What's new in 3.0

- **Windows companion.** A full Windows adapter: Start-menu apps, closing apps (including Store apps), Settings pages, typing, selection grab, screenshots and the Snipping region, media, volume, dark mode, Wi-Fi, lock, sleep and battery. It uses fixed PowerShell scripts, and anything you say is passed as data, never as code.
- **"Hey EV" fixed.**
  - **The bug:** v2 started listening only after it heard sound, so it missed the start of "Hey EV".
  - **The fix:** v3 keeps one recognition session ready, uses the Windows recogniser where available, understands how speech engines actually write the name ("hey Evie", "heavy", "E.V."), and listens until you finish your sentence.
- **Mastery 2.0 (TypeScript, `src/mastery/`):**
  - **Seven dimensions per concept:** recall, understanding, procedure, transfer, calibration, durability and efficiency.
  - **Six evidence-based stages**, from *new* to *durable*.
  - **Error DNA ("villain files")** names the cause of each mistake and finds habits that repeat across subjects.
  - **Study Compiler, Prerequisite X-ray and Knowledge Debt.**
  - **Mastery Passport**, with a SHA-256 fingerprint of the evidence behind it.
- **Spider-Sense (Forgetting Radar):** predicts what you are about to forget. It uses an **XGBoost** model you train on your own study data (`trainer/mastery_xgb.py`); the browser runs it with results identical to Python.
- **Recall Arena:** you state how sure you are before answering. Clues cost credit ("training wheels"). Multiverse variants change the numbers, the representation or the context. Exam rehearsal unlocks a timer only once a concept is stable.
- **Web City 3D:** your course as a city. Towers are concepts, webs are prerequisites, and fading concepts get a red ring. It draws only when something changes, and releases the GPU when closed.
- **Router v2:**
  - **Per-task learning:** picks the fastest provider for coding, maths and teaching separately.
  - **Races only when it saves time**, and recovers mid-answer if a provider fails, without repeating text.
  - **Local options:** Chrome's built-in on-device AI when available, and your own model.
- **Proof-carrying answers:** arithmetic claims in an answer are recomputed exactly and units are checked. An independent route can also audit maths and code answers.
- **Train your own models (Python):**
  - **Validation and privacy:** Pydantic schemas check the data, and private details are removed first.
  - **XGBoost:** trains the Forgetting Radar.
  - **TensorFlow:** trains **EV-Me**, a 0.85M-parameter GPT trained on up to 1 million tokens of your consented conversations. It runs in the browser.
  - **LoRA (Colab):** fine-tunes a real 0.5B-parameter open model for Ollama.
- **Trust kernel:** API keys, passwords, OTPs, emails, phone and card numbers are removed before anything is stored. Facts are only suggested; nothing about you is saved until you approve it. You choose a memory mode with automatic expiry, and can export or erase everything from the **Memory Vault**.
- **Battery constitution:**
  - **Power modes as suits:** *Stealth* (Eco), *Classic*, *Iron Spider*. Stealth is used automatically on battery.
  - **One scheduler** sleeps until real work is due.
  - **Wake word** is opt-in; app tracking is off by default; models are unloaded after use.
  - **Power Console** shows every background job.
- **Supabase sync (optional):** an end-to-end encrypted backup to your own free Supabase project (PostgreSQL with row-level security, `supabase/schema.sql`).
- **More:** Syllabus Compiler, Counterexample Forge, Explain-it-three-ways, Spider-Verse time machine, oral viva simulator.

## Train your own models

```bash
python -m venv .venv && .venv\Scripts\activate          # Windows (macOS: source .venv/bin/activate)
pip install "pydantic>=2.5" numpy xgboost scikit-learn tensorflow
# 1. Forgetting Radar: export "learning evidence" from EV's Memory Vault, then
python trainer/mastery_xgb.py --evidence ev-evidence.json     # -> models/xgb-recall.json
# 2. EV-Me: set Memory mode to Full, export "training conversations", then
python trainer/prepare.py ev-training.jsonl                    # validate, redact, cap at 1M tokens
python trainer/tiny_gpt_tf.py --steps 2000                     # -> models/ev-me.json + .bin
```

EV picks up files in `models/` automatically, or load them in Memory Vault → **Load my models**. The quality path is `trainer/finetune_lora.py` on a free Colab GPU.

## AI keys

Say **"save key"** and paste a key; EV detects the provider and keeps the key only in this browser. Free keys work from Groq, Cerebras, Gemini, Mistral and OpenRouter, and you can add several per provider. With no key, EV still answers instantly from Wikipedia and DuckDuckGo, uses Chrome's on-device model or your EV-Me model, and runs all local commands.

## Deploy to Vercel (phone and any browser)

```bash
vercel --prod
EV_ORIGINS=https://your-app.vercel.app npm start    # let the hosted app control this laptop
```

## Development

```bash
npm install     # TypeScript and three.js (dev only; EV itself has no runtime dependencies)
npm test        # compiles TypeScript, then 27 test groups
```

The tests cover:
- **Voice and commands:** commands in English and Tamil, and "Hey EV" matching.
- **Windows scripts:** that user text never enters a script.
- **Learning models:** mastery stages, Error DNA, Study Compiler, the provider router, and proof checks.
- **Model parity:** XGBoost and EV-Me results match Python and TensorFlow.
- **Privacy:** redaction of keys, passwords and contact details.
- **Core:** calendar recurrence, maths, the neural network engine, and anomaly detection.

## Security

- **Network:** the companion listens on 127.0.0.1 only. It rejects non-local `Host` headers (DNS-rebinding defence) and unknown origins, and requires a JSON body.
- **Commands:** it has no shell and no arbitrary commands. User text reaches PowerShell or AppleScript only as environment variables or arguments.
- **Browser:** the app has a strict Content-Security-Policy and renders all text safely.
- **Sync:** data is end-to-end encrypted, and row-level security is enforced in the database.
