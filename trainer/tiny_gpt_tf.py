"""Trains "EV-Me": a small GPT (decoder-only transformer) on your own consented conversations, in TensorFlow.

Byte-level tokens (no tokenizer download), 4 layers, 128 wide, about 0.85 million parameters. One million tokens
take a few minutes per pass on a laptop CPU. The result runs inside EV in a Web Worker (js/ownmodel/gpt.js) and is
used as an offline, on-device brain. It learns your style and recurring topics; it is not a general assistant.

  python3 trainer/prepare.py ev-training.jsonl
  python3 trainer/tiny_gpt_tf.py --steps 2000
  -> models/ev-me.json + models/ev-me.bin   (import both in EV: Memory Vault -> Load my models)
"""
from __future__ import annotations

import argparse
import json
import math
import time
from pathlib import Path

import numpy as np
import tensorflow as tf

ROOT = Path(__file__).resolve().parent.parent
CFG = {"vocab": 259, "ctx": 128, "d": 128, "heads": 4, "layers": 4, "ffn": 512, "eps": 1e-5}
USER, EV, END = 256, 257, 258


def gelu(x):
    return 0.5 * x * (1.0 + tf.tanh(math.sqrt(2.0 / math.pi) * (x + 0.044715 * tf.pow(x, 3))))


class TinyGPT(tf.keras.Model):
    """Every weight is explicit so the browser runtime can reproduce the exact same arithmetic."""

    def __init__(self, cfg):
        super().__init__()
        self.cfg = cfg
        init = tf.keras.initializers.RandomNormal(stddev=0.02)
        V, T, d, F = cfg["vocab"], cfg["ctx"], cfg["d"], cfg["ffn"]
        w = lambda name, shape, initializer=init: self.add_weight(name=name, shape=shape, initializer=initializer, trainable=True)
        ones, zeros = tf.keras.initializers.Ones(), tf.keras.initializers.Zeros()
        self.names = []

        def reg(name, shape, initializer=init):
            v = w(name, shape, initializer)
            self.names.append((name, v))
            return v

        self.tok = reg("tok", (V, d))
        self.pos = reg("pos", (T, d))
        self.blocks = []
        for i in range(cfg["layers"]):
            b = {}
            for n, shp, ini in [("ln1_g", (d,), ones), ("ln1_b", (d,), zeros), ("wq", (d, d), init), ("bq", (d,), zeros), ("wk", (d, d), init), ("bk", (d,), zeros),
                                ("wv", (d, d), init), ("bv", (d,), zeros), ("wo", (d, d), init), ("bo", (d,), zeros), ("ln2_g", (d,), ones), ("ln2_b", (d,), zeros),
                                ("w1", (d, F), init), ("b1", (F,), zeros), ("w2", (F, d), init), ("b2", (d,), zeros)]:
                b[n] = reg(f"h{i}.{n}", shp, ini)
            self.blocks.append(b)
        self.lnf_g = reg("lnf_g", (d,), ones)
        self.lnf_b = reg("lnf_b", (d,), zeros)

    def ln(self, x, g, b):
        m = tf.reduce_mean(x, -1, keepdims=True)
        v = tf.reduce_mean(tf.square(x - m), -1, keepdims=True)
        return (x - m) / tf.sqrt(v + self.cfg["eps"]) * g + b

    def call(self, ids):
        B, T = tf.shape(ids)[0], tf.shape(ids)[1]
        H, d = self.cfg["heads"], self.cfg["d"]
        dh = d // H
        x = tf.gather(self.tok, ids) + self.pos[:T]
        mask = 1.0 - tf.linalg.band_part(tf.ones((T, T)), -1, 0)
        split = lambda t: tf.transpose(tf.reshape(t, (B, T, H, dh)), (0, 2, 1, 3))
        for b in self.blocks:
            h = self.ln(x, b["ln1_g"], b["ln1_b"])
            q, k, v = split(h @ b["wq"] + b["bq"]), split(h @ b["wk"] + b["bk"]), split(h @ b["wv"] + b["bv"])
            att = tf.nn.softmax(q @ tf.transpose(k, (0, 1, 3, 2)) / math.sqrt(dh) - 1e9 * mask, axis=-1)
            o = tf.reshape(tf.transpose(att @ v, (0, 2, 1, 3)), (B, T, d))
            x = x + o @ b["wo"] + b["bo"]
            h2 = self.ln(x, b["ln2_g"], b["ln2_b"])
            x = x + gelu(h2 @ b["w1"] + b["b1"]) @ b["w2"] + b["b2"]
        x = self.ln(x, self.lnf_g, self.lnf_b)
        return x @ tf.transpose(self.tok)


def export(model: TinyGPT, out: Path):
    """float16 weights (half the size) + a JSON manifest of names, shapes and offsets."""
    blobs, tensors, off = [], {}, 0
    for name, v in model.names:
        a = v.numpy().astype(np.float16)
        v.assign(a.astype(np.float32))  # keep the in-memory model identical to what was exported
        tensors[name] = {"offset": off, "shape": list(a.shape)}
        blobs.append(a.tobytes())
        off += a.size
    out.parent.mkdir(parents=True, exist_ok=True)
    out.with_suffix(".bin").write_bytes(b"".join(blobs))
    manifest = {"format": "ev-me/1", "dtype": "float16", "config": model.cfg, "tensors": tensors, "params": int(off), "special": {"user": USER, "ev": EV, "end": END}}
    out.with_suffix(".json").write_text(json.dumps(manifest))
    return manifest


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--data", default=str(Path(__file__).resolve().parent / "data" / "corpus.u16"))
    ap.add_argument("--steps", type=int, default=1500)
    ap.add_argument("--batch", type=int, default=32)
    ap.add_argument("--lr", type=float, default=2e-3)
    ap.add_argument("--out", default=str(ROOT / "models" / "ev-me"))
    ap.add_argument("--fixture", help="also write a parity fixture for the browser runtime test")
    ap.add_argument("--small", action="store_true", help="1 layer, 32 wide: only for tests")
    args = ap.parse_args()
    if args.small:
        CFG.update(d=32, heads=2, layers=1, ffn=64, ctx=48)
    data = np.frombuffer(Path(args.data).read_bytes(), dtype=np.uint16).astype(np.int32)
    T = CFG["ctx"]
    if len(data) < T + 2:
        raise SystemExit("Corpus too small. Run prepare.py first.")
    model = TinyGPT(CFG)
    model(tf.zeros((1, T), tf.int32))
    opt = tf.keras.optimizers.Adam(learning_rate=tf.keras.optimizers.schedules.CosineDecay(args.lr, args.steps, alpha=0.1))
    rng = np.random.default_rng(0)

    @tf.function
    def step(x, y):
        with tf.GradientTape() as tape:
            logits = model(x)
            loss = tf.reduce_mean(tf.keras.losses.sparse_categorical_crossentropy(y, logits, from_logits=True))
        grads = tape.gradient(loss, model.trainable_variables)
        grads, _ = tf.clip_by_global_norm(grads, 1.0)
        opt.apply_gradients(zip(grads, model.trainable_variables))
        return loss

    t0, first = time.time(), None
    for s in range(1, args.steps + 1):
        idx = rng.integers(0, len(data) - T - 1, args.batch)
        x = np.stack([data[i:i + T] for i in idx])
        y = np.stack([data[i + 1:i + T + 1] for i in idx])
        loss = float(step(tf.constant(x), tf.constant(y)))
        first = first if first is not None else loss
        if s % max(1, args.steps // 10) == 0 or s == args.steps:
            print(f"step {s}/{args.steps}  loss {loss:.3f}  tokens seen {s * args.batch * T:,}  {time.time() - t0:.0f}s", flush=True)
    manifest = export(model, Path(args.out))
    if args.fixture:
        ids = data[:40].tolist()
        logits = model(tf.constant([ids], tf.int32)).numpy()[0, -1]
        Path(args.fixture).write_text(json.dumps({"ids": ids, "logits": logits.tolist()}))
    print(json.dumps({"params": manifest["params"], "first_loss": round(first, 3), "final_loss": round(loss, 3), "size_mb": round(manifest["params"] * 2 / 1e6, 2), "out": args.out}))


if __name__ == "__main__":
    main()
