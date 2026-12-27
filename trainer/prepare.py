"""Turns EV's training export into model-ready data, after validation and privacy scrubbing.

  python3 trainer/prepare.py ev-training.jsonl            # your consented export from EV's Memory Vault
  python3 trainer/prepare.py --demo                        # small built-in corpus to try the pipeline

Writes trainer/data/: corpus.u16 (byte-level tokens for tiny_gpt_tf.py, capped at --max-tokens),
train.jsonl and val.jsonl (chat format for finetune_lora.py).
"""
from __future__ import annotations

import argparse
import json
import random
from array import array
from pathlib import Path

from pydantic import ValidationError

from schemas import Conversation

USER, EV, END = 256, 257, 258  # special tokens after the 256 byte values
DATA = Path(__file__).resolve().parent / "data"


def encode(conv: Conversation) -> list[int]:
    out: list[int] = []
    for m in conv.messages:
        if m.role == "system":
            continue
        out.append(USER if m.role == "user" else EV)
        out.extend(m.content.encode("utf-8"))
        if m.role == "assistant":
            out.append(END)
    return out


def demo_corpus(n: int = 400) -> list[dict]:
    rnd = random.Random(3)
    facts = [
        ("what is a stack", "A stack is last in, first out: you only add or remove at the top, like a pile of plates."),
        ("what is a queue", "A queue is first in, first out, like the mess line: the first to join is served first."),
        ("explain binary search", "Binary search halves a sorted range each step, so a million items need about twenty checks."),
        ("what is ohms law", "Ohm's law says V = I R: voltage pushes, resistance opposes, and current is the flow that results."),
        ("why does ice float", "Ice is less dense than water because hydrogen bonds hold its molecules in an open lattice."),
        ("explain sliding window", "Grow the right end, shrink the left end while the window breaks the rule; each index moves forward at most once."),
        ("what is recursion", "Recursion solves a problem through smaller copies of itself until a base case answers directly."),
        ("give me a study tip", "Close the book and write what you remember. Recall beats rereading."),
    ]
    out = []
    for _ in range(n):
        q, a = rnd.choice(facts)
        q = rnd.choice(["", "hey ev ", "ev, "]) + q + rnd.choice(["", "?", " please"])
        out.append({"messages": [{"role": "user", "content": q}, {"role": "assistant", "content": a}]})
    return out


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("export", nargs="?", help="ev-training.jsonl from EV")
    ap.add_argument("--demo", action="store_true")
    ap.add_argument("--max-tokens", type=int, default=1_000_000)
    args = ap.parse_args()
    rows = demo_corpus() if args.demo or not args.export else [json.loads(l) for l in Path(args.export).read_text(encoding="utf-8").splitlines() if l.strip()]
    good, bad, seen = [], 0, set()
    for r in rows:
        try:
            c = Conversation.model_validate(r)
        except ValidationError:
            bad += 1
            continue
        key = json.dumps([m.content for m in c.messages])
        if key in seen and not args.demo:
            continue
        seen.add(key)
        good.append(c)
    random.Random(1).shuffle(good)
    tokens = array("H")
    used = 0
    for c in good:
        enc = encode(c)
        if len(tokens) + len(enc) > args.max_tokens:
            break
        tokens.extend(enc)
        used += 1
    DATA.mkdir(exist_ok=True)
    (DATA / "corpus.u16").write_bytes(tokens.tobytes())
    split = max(1, int(used * 0.95))
    for name, part in (("train.jsonl", good[:split]), ("val.jsonl", good[split:used])):
        with open(DATA / name, "w", encoding="utf-8") as f:
            for c in part:
                f.write(c.model_dump_json() + "\n")
    print(json.dumps({"conversations": used, "rejected": bad, "tokens": len(tokens), "cap": args.max_tokens, "out": str(DATA)}))


if __name__ == "__main__":
    main()
