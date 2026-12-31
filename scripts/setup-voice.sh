#!/bin/sh
# Offline voice engine for macOS: Python venv + faster-whisper + Vosk in ~/.ev/voice.
set -e
DIR="$(cd "$(dirname "$0")/.." && pwd)"
V="$HOME/.ev/voice"; M="$V/models"
mkdir -p "$M"
PY="$(command -v python3.12 || command -v python3.11 || command -v python3.10 || command -v python3)"
[ -d "$V/venv" ] || "$PY" -m venv "$V/venv"
"$V/venv/bin/pip" install -q --upgrade pip
"$V/venv/bin/pip" install -q "faster-whisper>=1.0" "vosk>=0.3.45" "sounddevice>=0.4.6" numpy psutil
if ! ls -d "$M"/vosk-model* >/dev/null 2>&1; then
  curl -sL -o /tmp/vosk.zip https://alphacephei.com/vosk/models/vosk-model-small-en-us-0.15.zip && unzip -q -o /tmp/vosk.zip -d "$M" && rm /tmp/vosk.zip
fi
"$V/venv/bin/python" "$DIR/voice/ev_voice.py" --download --stt "${1:-base}" --models-dir "$M"
mkdir -p "$HOME/.ev" && printf '{"wake":"on","engine":"local","stt":"%s","lang":"auto"}\n' "${1:-base}" > "$HOME/.ev/config.json"
echo "Offline voice installed. Restart EV (npm start) and say \"Hey EV\". macOS will ask for microphone access for Terminal."
