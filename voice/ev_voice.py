#!/usr/bin/env python3
"""EV voice engine: offline "Hey EV" + speech-to-text, started by the EV companion.

Everything runs on your laptop; no audio leaves it.
  Wake word : Vosk with a tiny grammar ("hey e v", "hey evie", ...) or, if you trained one, an openWakeWord model
              (models/hey_ev.onnx). Recognition runs only on blocks that contain speech energy.
  Commands  : faster-whisper (int8 on CPU). Loaded on the first command, unloaded after 10 idle minutes.
  Protocol  : JSON lines. stdout -> {"type": "ready"|"wake"|"listening"|"final"|"status"|"error", ...}
              stdin  <- {"cmd": "listen"|"pause"|"resume"|"hotwords"|"quit", ...}
Test without a microphone:  python ev_voice.py --test-file sample.wav
"""
from __future__ import annotations

import argparse
import collections
import gc
import json
import os
import queue
import re
import sys
import threading
import time
import wave

import numpy as np

RATE = 16000
BLOCK = 1280  # 80 ms, the frame size openWakeWord expects

WAKE_RE = re.compile(r"^\W*(?:(?:hey|hay|hi|ok(?:ay)?|a|he|yo)[\s,.!-]+)?(?:e\.?\s?v\.?|ev|eve|evie|eevee|evey|evi|eva|ivy|ebay|heavy|hey\s?v)\b[\s,.!?-]*", re.I)
VOSK_GRAMMAR = ["hey e v", "hey eve", "hey evie", "hey eevee", "hey heavy", "heavy", "okay e v", "hi e v", "hey v", "[unk]"]
WAKE_WORDS = {"hey e v", "hey eve", "hey evie", "hey eevee", "hey heavy", "heavy", "okay e v", "hi e v", "hey v"}


def emit(**kw):
    sys.stdout.write(json.dumps(kw, ensure_ascii=False) + "\n")
    sys.stdout.flush()


def strip_wake(text: str) -> str:
    t = text.strip()
    m = WAKE_RE.match(t)
    return t[m.end():].strip() if m else t


class Engine:
    def __init__(self, args):
        self.args = args
        self.models_dir = args.models_dir
        self.hotwords: list[str] = []
        self.ring = collections.deque(maxlen=int(1.8 * RATE / BLOCK))
        self.floor = 120.0
        self.last_voiced = 0.0
        self.capture = None  # dict while recording a command
        self.whisper = None
        self.whisper_used = 0.0
        self.paused = False
        self.t = 0.0  # audio clock in seconds
        self.wake_kind = None
        self.oww = None
        self.vosk = None
        self._load_wake()

    # ---------- wake word ----------
    def _load_wake(self):
        if self.args.wake == "none":
            return
        custom = os.path.join(self.models_dir, "hey_ev.onnx")
        if self.args.wake in ("auto", "oww") and (os.path.exists(custom) or self.args.oww_model):
            try:
                from openwakeword.model import Model
                path = self.args.oww_model or custom
                self.oww = Model(wakeword_models=[path], inference_framework="onnx")
                self.wake_kind = "openwakeword"
                return
            except Exception as e:  # fall back to Vosk
                emit(type="status", warning=f"openWakeWord unavailable: {e}")
        vdir = self.args.vosk_model or next((os.path.join(self.models_dir, d) for d in sorted(os.listdir(self.models_dir)) if d.startswith("vosk-model")), None) if os.path.isdir(self.models_dir) else None
        if not vdir or not os.path.isdir(vdir):
            raise SystemExit(json.dumps({"type": "error", "error": "Vosk model not found. Run EV-voice-setup again."}))
        from vosk import KaldiRecognizer, Model, SetLogLevel
        SetLogLevel(-1)
        self.vosk_model = Model(vdir)
        self.vosk = KaldiRecognizer(self.vosk_model, RATE, json.dumps(VOSK_GRAMMAR))
        self.vosk.SetWords(True)
        self.wake_kind = "vosk"

    def _wake_check(self, block: bytes) -> float:
        if self.oww is not None:
            scores = self.oww.predict(np.frombuffer(block, dtype=np.int16))
            return max(scores.values()) if scores else 0.0
        if self.vosk is None:
            return 0.0
        if self.vosk.AcceptWaveform(block):
            r = json.loads(self.vosk.Result())
        else:
            r = json.loads(self.vosk.PartialResult())
            p = r.get("partial", "")
            # React on the partial result only for unambiguous two-word phrases.
            return 0.75 if p in WAKE_WORDS and p != "heavy" else 0.0
        text = r.get("text", "")
        if text not in WAKE_WORDS:
            return 0.0
        conf = [w.get("conf", 0) for w in r.get("result", [])] or [0]
        return float(sum(conf) / len(conf))

    # ---------- speech to text ----------
    def _ensure_whisper(self):
        if self.whisper is None:
            from faster_whisper import WhisperModel
            threads = max(2, min(4, (os.cpu_count() or 4) // 2))
            self.whisper = WhisperModel(self.args.stt, device="cpu", compute_type="int8", cpu_threads=threads, download_root=self.models_dir)
        self.whisper_used = time.time()
        return self.whisper

    def maybe_unload(self):
        if self.whisper is not None and time.time() - self.whisper_used > self.args.unload_after:
            self.whisper = None
            gc.collect()
            emit(type="status", stt="unloaded")

    def transcribe(self, pcm: np.ndarray) -> dict:
        m = self._ensure_whisper()
        audio = pcm.astype(np.float32) / 32768.0
        prompt = "Hey EV. Open Spotify. Close Chrome. Open Bluetooth settings. Type hello. " + ", ".join(self.hotwords[:60])
        english_only = self.args.stt.endswith(".en")
        lang = "en" if english_only or self.args.lang == "en" else ("ta" if self.args.lang == "ta" else None)
        t0 = time.time()
        segs, info = m.transcribe(audio, language=lang, beam_size=1, vad_filter=False, condition_on_previous_text=False, initial_prompt=prompt[:600], without_timestamps=True)
        text = " ".join(s.text for s in segs).strip()
        if lang is None and info.language not in ("en", "ta"):
            segs, info = m.transcribe(audio, language="en", beam_size=1, vad_filter=False, initial_prompt=prompt[:600], without_timestamps=True)
            text = " ".join(s.text for s in segs).strip()
        # Whisper sometimes repeats the prompt on silence: drop that.
        if text and prompt.lower().startswith(text.lower()[:30]) and len(text) > 25:
            text = ""
        return {"text": text, "lang": getattr(info, "language", lang or "en"), "ms": int((time.time() - t0) * 1000)}

    # ---------- capture ----------
    def start_capture(self, preroll=True, reason="wake"):
        self.capture = {"blocks": list(self.ring) if preroll else [], "start": self.t, "speech_after": False, "last_speech": self.t, "reason": reason}
        if self.vosk is not None:
            self.vosk.Reset()
        if self.oww is not None:
            self.oww.reset()
        emit(type="listening", reason=reason)

    def finish_capture(self):
        cap, self.capture = self.capture, None
        pcm = np.frombuffer(b"".join(cap["blocks"]), dtype=np.int16)
        if not cap["speech_after"] and cap["reason"] == "wake":
            emit(type="final", text="", raw="", ms=0, reason="wake-only")
            return
        try:
            r = self.transcribe(pcm)
        except Exception as e:
            emit(type="error", error=f"speech recognition failed: {e}")
            return
        emit(type="final", text=strip_wake(r["text"]), raw=r["text"], lang=r["lang"], ms=r["ms"], reason=cap["reason"])

    def process(self, block: bytes):
        self.t += BLOCK / RATE
        x = np.frombuffer(block, dtype=np.int16).astype(np.float32)
        rms = float(np.sqrt(np.mean(x * x))) if x.size else 0.0
        thr = max(self.floor * 2.8, 220.0)
        voiced = rms > thr
        if voiced:
            self.last_voiced = self.t
        else:
            self.floor = 0.97 * self.floor + 0.03 * rms
        self.ring.append(block)
        if self.capture is not None:
            c = self.capture
            c["blocks"].append(block)
            if voiced and self.t - c["start"] > 0.15:
                c["speech_after"] = True
                c["last_speech"] = self.t
            elapsed = self.t - c["start"]
            if (c["speech_after"] and self.t - c["last_speech"] > self.args.end_silence) or (not c["speech_after"] and elapsed > 4.0) or elapsed > 15.0:
                self.finish_capture()
            return
        if self.wake_kind is None or self.paused:
            return
        # Recognise only while there is speech (plus a short tail): almost no CPU in a quiet room.
        if self.t - self.last_voiced > 1.2:
            return
        score = self._wake_check(block)
        if score >= self.args.threshold:
            emit(type="wake", score=round(score, 3), engine=self.wake_kind)
            self.start_capture(preroll=True, reason="wake")


def battery_low() -> bool:
    try:
        import psutil
        b = psutil.sensors_battery()
        return bool(b and not b.power_plugged and b.percent < 30)
    except Exception:
        return False


def run_file(engine: Engine, path: str):
    with wave.open(path, "rb") as w:
        assert w.getframerate() == RATE and w.getnchannels() == 1 and w.getsampwidth() == 2, "need 16 kHz mono 16-bit WAV"
        data = w.readframes(w.getnframes())
    data += b"\x00\x00" * int(RATE * 2.0)  # trailing silence so the last command ends
    if engine.args.push:
        engine.start_capture(preroll=False, reason="push")
    for i in range(0, len(data) - BLOCK * 2 + 1, BLOCK * 2):
        engine.process(data[i:i + BLOCK * 2])
    if engine.capture is not None:
        engine.finish_capture()


def run_mic(engine: Engine):
    import sounddevice as sd
    q: "queue.Queue[bytes]" = queue.Queue()
    stream_holder = {"s": None}

    def callback(indata, frames, t, status):
        q.put(bytes(indata))

    def open_stream():
        s = sd.RawInputStream(samplerate=RATE, blocksize=BLOCK, dtype="int16", channels=1, device=engine.args.device, callback=callback, latency="high")
        s.start()
        stream_holder["s"] = s

    def close_stream():
        if stream_holder["s"] is not None:
            stream_holder["s"].stop(); stream_holder["s"].close(); stream_holder["s"] = None

    def stdin_loop():
        for line in sys.stdin:
            try:
                msg = json.loads(line)
            except Exception:
                continue
            cmd = msg.get("cmd")
            if cmd == "listen":
                q.put(b"__LISTEN__")
            elif cmd == "pause":
                q.put(b"__PAUSE__")
            elif cmd == "resume":
                q.put(b"__RESUME__")
            elif cmd == "hotwords":
                engine.hotwords = [str(w)[:40] for w in msg.get("words", [])][:200]
            elif cmd == "quit":
                q.put(b"__QUIT__")
        q.put(b"__QUIT__")

    threading.Thread(target=stdin_loop, daemon=True).start()
    open_stream()
    dev = sd.query_devices(engine.args.device, "input")
    emit(type="ready", wake=engine.wake_kind, stt=engine.args.stt, device=dev.get("name"), lang=engine.args.lang)
    last_check = time.time()
    while True:
        try:
            item = q.get(timeout=5)
        except queue.Empty:
            item = None
        if item == b"__QUIT__":
            break
        if item == b"__LISTEN__":
            if stream_holder["s"] is None:
                open_stream()
            engine.start_capture(preroll=False, reason="push")
            continue
        if item == b"__PAUSE__":
            engine.paused = True; close_stream(); emit(type="status", paused=True); continue
        if item == b"__RESUME__":
            engine.paused = False
            if stream_holder["s"] is None:
                open_stream()
            emit(type="status", paused=False); continue
        if item:
            engine.process(item)
        if time.time() - last_check > 60:
            last_check = time.time()
            engine.maybe_unload()
            if engine.args.mode == "auto":
                low = battery_low()
                if low and stream_holder["s"] is not None and engine.capture is None:
                    close_stream(); emit(type="status", paused=True, reason="low battery")
                elif not low and stream_holder["s"] is None and not engine.paused:
                    open_stream(); emit(type="status", paused=False)
    close_stream()


def main():
    here = os.path.dirname(os.path.abspath(__file__))
    ap = argparse.ArgumentParser()
    ap.add_argument("--models-dir", default=os.path.join(here, "models"))
    ap.add_argument("--wake", default="auto", choices=["auto", "vosk", "oww", "none"])
    ap.add_argument("--oww-model", default="")
    ap.add_argument("--vosk-model", default="")
    ap.add_argument("--stt", default="base", help="tiny, base, small (multilingual) or tiny.en, base.en, small.en")
    ap.add_argument("--lang", default="auto", choices=["auto", "en", "ta"])
    ap.add_argument("--mode", default="on", choices=["on", "auto"])
    ap.add_argument("--threshold", type=float, default=0.55)
    ap.add_argument("--end-silence", type=float, default=1.0)
    ap.add_argument("--unload-after", type=float, default=600)
    ap.add_argument("--device", default=None)
    ap.add_argument("--test-file", default="")
    ap.add_argument("--push", action="store_true", help="with --test-file: treat the file as push-to-talk (no wake word)")
    ap.add_argument("--download", action="store_true", help="download the speech model now, then exit")
    args = ap.parse_args()
    if args.device is not None and str(args.device).isdigit():
        args.device = int(args.device)
    os.makedirs(args.models_dir, exist_ok=True)
    if args.download:
        from faster_whisper import WhisperModel
        WhisperModel(args.stt, device="cpu", compute_type="int8", download_root=args.models_dir)
        emit(type="status", downloaded=args.stt)
        return
    engine = Engine(args)
    if args.test_file:
        emit(type="ready", wake=engine.wake_kind, stt=args.stt, device="file")
        run_file(engine, args.test_file)
    else:
        run_mic(engine)


if __name__ == "__main__":
    try:
        main()
    except SystemExit as e:
        if e.code and str(e.code).startswith("{"):
            sys.stdout.write(str(e.code) + "\n")
        raise
    except Exception as e:
        emit(type="error", error=str(e))
        sys.exit(1)
