// EV 3: wake-word matching, Windows command scripts, Mastery 2.0, Error DNA, Study Compiler,
// XGBoost and EV-Me parity with Python/TensorFlow, Proof-Carrying Answers, privacy redaction.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { matchWake, endpointDelay } from '../js/core/wake.js';
import { newConcept, applyEvidence, stage, mastery } from '../js/mastery/learner.js';
import { classify, misconceptionMap } from '../js/mastery/errordna.js';
import { compileBlock, prerequisiteXray, knowledgeDebt } from '../js/mastery/compiler.js';
import { loadXgb, predict } from '../js/mastery/xgb.js';
import { nextReview } from '../js/mastery/radar.js';
import { loadGPT, newCache, step } from '../js/ownmodel/gpt.js';
import { NETS } from '../js/core/conceptnets.js';
import { ProviderBandit } from '../js/core/bandit.js';

const DAY = 864e5;

test('"Hey EV" is recognised the way speech engines actually write it', () => {
  for (const t of ['hey EV open Spotify', 'Hey E.V. open Spotify', 'hey Evie open Spotify', 'heavy open Spotify', 'hey Eevee, open Spotify', 'Hi EV open Spotify', 'EV, open Spotify'])
    assert.deepEqual(matchWake(t), { matched: true, rest: 'open Spotify' }, t);
  assert.equal(matchWake('hey EV').rest, '');
  assert.equal(matchWake('I love every movie').matched, false);
  assert.equal(matchWake('the event starts soon').matched, false);
  assert.ok(endpointDelay('open Spotify and') > endpointDelay('open Spotify and YouTube'));
});

test('Windows: every PowerShell script EV can run is generated with user text kept out of the script', async () => {
  process.env.EV_PS_DUMP = '1';
  const W = await import('../companion/platform/win.mjs?test');
  const evil = '"; Remove-Item C:\\ -Recurse; "';
  await W.openUrl(evil); await W.typeText(evil, { target: null }); await W.notify(evil, evil); await W.quitApp(evil).catch(() => {});
  for (const d of W.dumped) assert.ok(!d.script.includes('Remove-Item'), 'user text leaked into a script');
  assert.ok(W.dumped.some((d) => Object.values(d.env).includes(evil)), 'user text travels in environment variables');
  assert.equal((await W.openSettings('bluetooth')).pane, 'bluetooth');
  delete process.env.EV_PS_DUMP;
});

test('Mastery 2.0: stages need independent success on separate days, then transfer, then a week-long gap', () => {
  const t0 = Date.UTC(2026, 0, 5, 10);
  let s = newConcept();
  const ev = (at, o) => ({ id: String(at), course: 'arrays', concept: 'window', kind: 'recall', correct: 1, confidence: 0.7, hints: 0, secs: 40, error: null, at, ...o });
  assert.equal(stage(s), 'new');
  s = applyEvidence(s, ev(t0, { hints: 2, correct: 1 }));
  assert.equal(stage(s), 'exploring');
  s = applyEvidence(s, ev(t0 + 3600e3));
  assert.equal(stage(s), 'practicing');
  s = applyEvidence(s, ev(t0 + DAY));
  assert.equal(stage(s), 'stable');
  s = applyEvidence(s, ev(t0 + 2 * DAY, { kind: 'transfer' }));
  s = applyEvidence(s, ev(t0 + 3 * DAY, { kind: 'transfer' }));
  assert.equal(stage(s), 'transfer-ready');
  s = applyEvidence(s, ev(t0 + 11 * DAY));
  assert.equal(stage(s), 'durable');
  assert.ok(s.dims.durability > 0 && s.dims.transfer > 0.5 && s.dims.calibration > 0.5);
  assert.ok(nextReview(s) > t0 + 11 * DAY + DAY, 'review interval grows with stability');
  assert.ok(mastery(s, t0 + 11 * DAY) > 0.8);
});

test('Error DNA names the cause and finds habits across subjects', () => {
  assert.equal(classify({ answer: 'v = -12 m/s', expected: '12 m/s' }), 'sign');
  assert.equal(classify({ answer: '1200', expected: '1.2 kJ' }), 'unit');
  assert.equal(classify({ answer: '9.6', expected: '9.81' }), 'arithmetic');
  assert.equal(classify({ answer: "I don't know" }), 'recall');
  assert.equal(classify({ answer: 'O(n)', secs: 3 }), 'rushed');
  const evs = ['physics', 'physics', 'maths', 'circuits'].map((course, i) => ({ id: String(i), course, concept: 'x', kind: 'recall', correct: 0, confidence: null, hints: 0, secs: 9, error: 'sign', at: 1 }));
  const mm = misconceptionMap(evs);
  assert.equal(mm.nemesis, 'sign');
  assert.deepEqual(mm.crossCutting, ['sign']);
});

test('Study Compiler, Prerequisite X-ray and Knowledge Debt', () => {
  const g = NETS.arrays;
  const strong = { ...newConcept(0.95), attempts: 3, correct: 3, last: Date.now(), stability: 30 };
  const st = { basics: strong, sorting: strong };
  const plan = compileBlock(g, st, { minutes: 30, due: ['basics'] });
  assert.equal(plan[0].kind, 'warmup');
  assert.ok(plan.some((b) => b.kind === 'teach') && plan.at(-1).kind === 'reflect');
  assert.ok(plan.at(-1).minute + plan.at(-1).minutes <= 30);
  assert.deepEqual(prerequisiteXray(g, { basics: strong }, 'window'), ['sorting', 'hashing', 'twoptr'].filter((x) => x !== 'basics').sort((a, b) => g.nodes[a].layer - g.nodes[b].layer));
  const evs = [0, 1, 2].map((i) => ({ id: String(i), course: 'arrays', concept: 'prefix', kind: 'recall', correct: 0.2, confidence: 0.2, hints: 2, secs: 60, error: 'concept', at: i }));
  const debt = knowledgeDebt(g, evs, 'arrays');
  assert.equal(debt[0].id, 'prefix');
  assert.ok(debt[0].atRisk >= 2, 'kadane and difference array depend on prefix sums');
});

test('XGBoost Forgetting Radar: browser predictions match Python exactly', () => {
  const m = loadXgb(JSON.parse(fs.readFileSync(new URL('./fixtures/xgb-recall.json', import.meta.url))));
  const fx = JSON.parse(fs.readFileSync(new URL('./fixtures/xgb-recall.fixture.json', import.meta.url)));
  const diff = Math.max(...fx.X.map((x, i) => Math.abs(predict(m, x) - fx.p[i])));
  assert.ok(diff < 1e-5, 'max difference ' + diff);
});

test('EV-Me (tiny GPT trained in TensorFlow) runs in the browser with the same outputs', () => {
  const man = JSON.parse(fs.readFileSync(new URL('./fixtures/ev-me-small.json', import.meta.url)));
  const bin = fs.readFileSync(new URL('./fixtures/ev-me-small.bin', import.meta.url));
  const model = loadGPT(man, bin.buffer.slice(bin.byteOffset, bin.byteOffset + bin.byteLength));
  const fx = JSON.parse(fs.readFileSync(new URL('./fixtures/ev-me-small.fixture.json', import.meta.url)));
  const cache = newCache(model);
  let logits;
  for (const id of fx.ids) logits = step(model, cache, id);
  const diff = Math.max(...fx.logits.map((v, i) => Math.abs(v - logits[i])));
  assert.ok(diff < 1e-3, 'max logit difference ' + diff);
});

test('Router v2: task-specific learning and racing only when it saves time', () => {
  const b = new ProviderBandit();
  for (let i = 0; i < 4; i++) { b.successFor('coder', 'gemini', 400); b.successFor('coder', 'groq', 1500); b.successFor('teacher', 'groq', 300); b.successFor('teacher', 'gemini', 1200); }
  assert.equal(b.rankFor('coder', ['groq', 'gemini'])[0], 'gemini');
  assert.equal(b.rankFor('teacher', ['groq', 'gemini'])[0], 'groq');
  for (let i = 0; i < 6; i++) b.success('fast', 300);
  assert.equal(b.shouldRace('fast'), false);
  assert.equal(b.shouldRace('new-route'), true);
});

test('Proof-carrying answers recompute arithmetic claims; privacy filter removes secrets', async () => {
  globalThis.localStorage = { getItem: () => null, setItem() {}, removeItem() {} };
  globalThis.document = { addEventListener() {}, hidden: false, querySelector: () => null, head: { append() {} }, body: { dataset: {}, classList: { toggle() {} } } };
  globalThis.matchMedia = () => ({ matches: false });
  if (!globalThis.navigator) globalThis.navigator = { onLine: true };
  const { localChecks } = await import('../js/verify.js');
  const good = localChecks('A 2 kg mass at 3 m/s: kinetic energy?', 'KE = 0.5 * 2 * 3^2 = 9 J');
  assert.ok(good.every((c) => c.passed), JSON.stringify(good));
  const bad = localChecks('What is 17 times 23?', '17 × 23 = 381');
  assert.equal(bad[0].passed, false);
  const { redact } = await import('../js/privacy.js');
  const r = redact('my key is gsk_abcdefghijklmnopqrstuv1234 and password: hunter2, call 9876543210 or a@b.com');
  assert.ok(!/gsk_|hunter2|9876543210|a@b\.com/.test(r), r);
});
