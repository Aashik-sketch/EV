"""Trains EV's Forgetting Radar: an XGBoost model that predicts "will you recall this concept right now?".

Input: the evidence file EV exports (Memory Vault -> Export learning evidence), or --synthetic for a demo.
Output: models/xgb-recall.json, which EV loads automatically and evaluates in the browser in microseconds.

  python3 trainer/mastery_xgb.py --evidence ev-evidence.json
  python3 trainer/mastery_xgb.py --synthetic 6000
"""
from __future__ import annotations

import argparse
import json
import math
import random
from collections import defaultdict
from pathlib import Path

import numpy as np
import xgboost as xgb
from sklearn.metrics import roc_auc_score

from schemas import EvidenceExport

DAY = 86_400_000
# Same order as FEATURES in src/mastery/radar.ts.
FEATURES = ["days_since_last", "stability", "attempts", "success_rate", "last_hints", "last_confidence", "p_known", "hour", "last_secs"]
ROOT = Path(__file__).resolve().parent.parent


def replay(events):
    """Rebuilds the state EV had before each event (same update rules as learner.ts), so every event becomes one example."""
    state = defaultdict(lambda: {"p": 0.2, "stability": 1.5, "last": 0, "attempts": 0, "correct": 0, "hints": 0, "conf": 0.5, "secs": 0})
    X, y = [], []
    for e in sorted(events, key=lambda e: e["at"]):
        s = state[(e["course"], e["concept"])]
        if s["attempts"]:
            X.append([(e["at"] - s["last"]) / DAY, s["stability"], s["attempts"], s["correct"] / s["attempts"], s["hints"], s["conf"], s["p"],
                      (e["at"] // 3_600_000 + 5) % 24, min(600, s["secs"])])
            y.append(1 if e["correct"] >= 0.5 and e["hints"] == 0 else 0)
        credit = e["correct"]
        indep = max(0.0, min(1.0, credit * (1 - 0.25 * e["hints"])))
        gap = (e["at"] - s["last"]) / DAY if s["last"] else 0
        pl = s["p"] * (0.35 + 0.65 * (math.exp(-gap / s["stability"]) if s["last"] else 1))
        right = pl * 0.9 / (pl * 0.9 + (1 - pl) * 0.2)
        wrong = pl * 0.1 / (pl * 0.1 + (1 - pl) * 0.8)
        post = credit * right + (1 - credit) * wrong
        s["p"] = min(1.0, post + (1 - post) * 0.15 * credit)
        s["stability"] = min(365, s["stability"] * (1.6 + indep) * (1.25 if gap > s["stability"] else 1)) if indep >= 0.5 else max(0.5, s["stability"] * (0.9 if credit >= 0.5 else 0.5))
        s.update(last=e["at"], attempts=s["attempts"] + 1, correct=s["correct"] + (credit >= 0.5), hints=e["hints"], conf=e["confidence"] if e["confidence"] is not None else s["conf"], secs=e["secs"])
    return np.array(X, dtype=np.float32), np.array(y, dtype=np.int32)


def synthetic(n: int, seed: int = 7):
    """A simulated student whose true memory follows a power-law forgetting curve with per-concept difficulty."""
    rnd = random.Random(seed)
    events, t0 = [], 1_767_000_000_000
    concepts = [(f"c{i}", rnd.uniform(0.3, 3.0)) for i in range(40)]
    weights = [1 / (i + 1) for i in range(40)]  # some concepts are reviewed daily, others once a month
    strength = {c: 0.0 for c, _ in concepts}
    last = {c: None for c, _ in concepts}
    t = t0
    for k in range(n):
        c, diff = rnd.choices(concepts, weights)[0]
        t += int(rnd.expovariate(1 / 3) * 3_600_000)
        gap = (t - last[c]) / DAY if last[c] else 99
        p_true = 0.15 if last[c] is None else 0.9 * (1 + gap / (1 + 4 * strength[c])) ** (-diff)
        ok = rnd.random() < p_true
        hints = 0 if ok or rnd.random() < 0.4 else rnd.randint(1, 3)
        conf = max(0.0, min(1.0, p_true + rnd.gauss(0, 0.2)))
        events.append({"id": str(k), "course": "sim", "concept": c, "kind": "recall", "correct": 1.0 if ok else 0.0, "confidence": round(conf, 2),
                       "hints": hints, "secs": rnd.uniform(5, 90), "error": None, "at": t})
        strength[c] += 1.0 if ok else 0.3
        last[c] = t
    return events


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--evidence", help="ev-evidence.json exported from EV")
    ap.add_argument("--synthetic", type=int, default=0)
    ap.add_argument("--out", default=str(ROOT / "models" / "xgb-recall.json"))
    args = ap.parse_args()
    if args.evidence:
        bundle = EvidenceExport.model_validate_json(Path(args.evidence).read_text())
        events = [e.model_dump() for e in bundle.evidence]
    else:
        events = synthetic(args.synthetic or 6000)
    X, y = replay(events)
    if len(y) < 50 or len(set(y.tolist())) < 2:
        raise SystemExit(f"Need at least 50 repeat attempts with both outcomes; have {len(y)}. Keep studying with EV and export again.")
    cut = int(len(y) * 0.8)  # time-ordered split: train on the past, test on the future
    model = xgb.XGBClassifier(n_estimators=80, max_depth=4, learning_rate=0.12, subsample=0.9, colsample_bytree=0.9, objective="binary:logistic", eval_metric="logloss")
    model.fit(X[:cut], y[:cut])
    p = model.predict_proba(X[cut:])[:, 1]
    baseline = X[cut:, 6] * (0.35 + 0.65 * np.exp(-X[cut:, 0] / X[cut:, 1]))
    auc, base_auc = roc_auc_score(y[cut:], p), roc_auc_score(y[cut:], baseline)
    model.get_booster().feature_names = FEATURES
    out = Path(args.out)
    out.parent.mkdir(parents=True, exist_ok=True)
    model.get_booster().save_model(str(out))
    fixture = {"X": X[cut:cut + 20].tolist(), "p": p[:20].tolist()}
    (out.parent / "xgb-recall.fixture.json").write_text(json.dumps(fixture))
    print(json.dumps({"examples": int(len(y)), "test_auc": round(float(auc), 4), "baseline_auc": round(float(base_auc), 4), "model": str(out), "size_kb": round(out.stat().st_size / 1024, 1)}))


if __name__ == "__main__":
    main()
