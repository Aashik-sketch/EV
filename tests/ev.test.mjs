// Tests for EV's learning parts, run on sample data: intent training, self-training, mastery, provider learning, data anomalies.
import test from 'node:test';
import assert from 'node:assert/strict';
import { IntentClassifier, SEED_EXAMPLES } from '../js/core/classifier.js';
import { newState, update, mastery, practise, recommend } from '../js/core/bkt.js';
import { ProviderBandit } from '../js/core/bandit.js';
import { analyseTable, outliers, changePoint } from '../js/core/anomaly.js';
import { summarize } from '../js/core/summarize.js';
import { normalizeCommand, isTamil } from '../js/core/lang.js';
import { NETS, findNet, findNode, gradeAnswer, validateNet } from '../js/core/conceptnets.js';
import { parseIntent } from '../js/core/intents.js';

const HELD_OUT = [
  ['could you tell me what time it is', 'time'], ['is it going to rain later', 'weather'], ["what's on the calendar for tomorrow", 'agenda'],
  ['skip to the next song', 'media_next'], ['make it a bit louder', 'volume_up'], ['read this article out loud for me', 'read_page'],
  ['ask me a really hard question', 'quiz'], ['can i get a clue', 'hint'], ['let us start studying now', 'study_start'],
  ['explain quantum tunnelling', 'ask'], ['how is my learning going', 'study_report'], ['look at what is on my screen', 'analyse_screen'],
  ['thanks buddy', 'thanks'], ['what do i have today', 'agenda'], ['cut the music', 'media_pause'], ['give me todays brain challenge', 'daily'],
];

test('intent network trains on seed phrases and generalises to new phrasings', () => {
  const t0 = performance.now();
  const clf = new IntentClassifier().train(SEED_EXAMPLES);
  const ms = performance.now() - t0;
  const acc = clf.evaluate(SEED_EXAMPLES);
  const held = HELD_OUT.filter(([text, intent]) => clf.predict(text).intent === intent).length / HELD_OUT.length;
  console.log(`  trained on ${SEED_EXAMPLES.length} phrases in ${ms.toFixed(0)} ms · train accuracy ${(acc * 100).toFixed(0)}% · unseen phrasings ${(held * 100).toFixed(0)}%`);
  assert.ok(acc > 0.95);
  assert.ok(held >= 0.75, 'held-out accuracy ' + held);
});

test('self-training: EV learns a new phrasing from your corrections', () => {
  const before = new IntentClassifier().train(SEED_EXAMPLES);
  assert.notEqual(before.predict('tunes onwards').intent, 'media_next');
  const mine = ['tunes onwards', 'onwards with the tunes', 'next tune please'].map((text) => ({ intent: 'media_next', text, weight: 3 }));
  const after = new IntentClassifier().train([...SEED_EXAMPLES, ...mine]);
  assert.equal(after.predict('tunes onwards').intent, 'media_next');
  assert.equal(after.predict('the next tune').intent, 'media_next');
});

test('mastery rises with correct answers, falls with mistakes, and fades with time', () => {
  let s = newState();
  const p0 = mastery(s);
  s = update(s, 1); s = update(s, 1);
  assert.ok(mastery(s) > p0 + 0.3);
  const high = mastery(s);
  s = update(s, 0);
  assert.ok(mastery(s) < high);
  const later = mastery(s, Date.now() + 30 * 864e5);
  assert.ok(later < mastery(s));
});

test('recommendation follows prerequisites (frontier of what you can learn)', () => {
  const g = NETS.arrays;
  let st = {};
  assert.equal(recommend(g, st), 'basics');
  for (let i = 0; i < 4; i++) st = practise(g, st, 'basics', 1);
  for (let i = 0; i < 4; i++) st = practise(g, st, 'sorting', 1);
  const next = recommend(g, st);
  assert.ok(['hashing', 'prefix', 'twoptr', 'binsearch'].includes(next), next);
  assert.ok(mastery(st.basics) > 0.8);
});

test('provider bandit learns the fastest provider and rests rate-limited ones', () => {
  const b = new ProviderBandit();
  for (let i = 0; i < 6; i++) { b.success('groq', 300 + i * 10); b.success('gemini', 900); }
  assert.equal(b.rank(['gemini', 'groq'])[0], 'groq');
  b.failure('groq', { status: 429, retryAfter: 30 });
  assert.deepEqual(b.rank(['gemini', 'groq']), ['gemini']);
  assert.equal(b.rank(['gemini', 'groq'], Date.now() + 31e3)[0], 'groq');
});

const LAB = `trial,mass_kg,time_s,height_m,efficiency_percent,temp_kelvin
1,2.0,1.41,9.8,62,293
2,2.1,1.43,10.0,61,294
3,1.9,1.40,9.6,63,293
4,2.0,1.42,9.9,60,292
5,-2.0,1.41,9.8,62,293
6,2.0,1.39,9.7,130,293
7,2.1,1.44,10.1,61,294
8,2.0,9.80,9.8,62,293
9,2.0,1.41,9.9,63,293
10,1.9,1.42,9.8,62,293
11,2.0,1.40,9.7,61,293
12,2.0,1.43,9.8,62,293`;

test('data detective finds planted anomalies in a sample physics lab table', () => {
  const r = analyseTable(LAB);
  const text = r.findings.map((f) => f.text).join('\n');
  console.log('  findings:\n   ' + r.findings.slice(0, 6).map((f) => f.text).join('\n   '));
  assert.match(text, /mass_kg.*negative mass/);
  assert.match(text, /efficiency_percent.*between 0 and 100/);
  assert.ok(r.findings.some((f) => f.kind === 'outlier' && f.column === 'time_s' && f.row === 8));
  assert.equal(outliers([10, 11, 10, 12, 11, 10, 95])[0].index, 6);
  assert.equal(changePoint([5, 5.1, 4.9, 5, 5.2, 4.8, 5, 5.1, 9, 9.2, 8.9, 9.1, 9, 9.3]), 8);
});

test('offline summariser keeps the sentences that matter', () => {
  const text = 'Binary search halves the search space at every step. It needs the data to be sorted or the condition to be monotone. '
    + 'Bananas are yellow and grow in bunches. The running time is logarithmic, so a million items need about twenty checks. '
    + 'Many contest problems hide a binary search on the answer.';
  const s = summarize(text, { k: 2, query: 'binary search running time' });
  assert.equal(s.length, 2);
  assert.ok(!s.some((x) => /Bananas/.test(x)));
});

test('Tamil and Tanglish commands are understood', () => {
  assert.equal(normalizeCommand('Spotify open pannu'), 'open Spotify');
  assert.equal(normalizeCommand('Spotify-ஐ திற'), 'open Spotify');
  assert.equal(normalizeCommand('Chrome close pannunga'), 'close Chrome');
  assert.equal(normalizeCommand('neram enna'), 'what time is it');
  assert.equal(parseIntent(normalizeCommand('YouTube open pannu')).type, 'open');
  assert.ok(isTamil('வணக்கம்'));
});

test('concept networks: lookup, grading and AI validation', () => {
  assert.equal(findNet('make a neural network of arrays'), 'arrays');
  assert.deepEqual(findNode('sliding window'), { net: 'arrays', id: 'window', label: 'Sliding window' });
  assert.equal(findNode("kadane's algorithm").id, 'kadane');
  assert.equal(findNode('quantum chromodynamics'), null);
  const q = NETS.arrays.nodes.window.q;
  assert.equal(gradeAnswer('each pointer moves forward only, so in total at most 2n steps', q.keys), 1);
  assert.equal(gradeAnswer('because it is fast', q.keys), 0);
  const net = validateNet({ nodes: { a: { label: 'A', layer: 0 }, b: { label: 'B', layer: 1, prereq: ['a', 'zzz'] }, c: { label: 'C', layer: 0, prereq: ['b'] } } });
  assert.deepEqual(net.nodes.b.prereq, ['a']);
  assert.deepEqual(net.nodes.c.prereq, []);
});

test('EV commands: settings, system, lens, reading, tutor, creation, study, agents, keys', () => {
  const P = (t) => parseIntent(t);
  assert.deepEqual(P('open bluetooth settings'), { type: 'settings', pane: 'bluetooth' });
  assert.deepEqual(P('turn on dark mode'), { type: 'system', cmd: 'dark', value: true });
  assert.deepEqual(P('turn off wifi'), { type: 'system', cmd: 'wifi', value: false });
  assert.equal(P('lock my screen').cmd, 'lock');
  assert.equal(P('Hey EV analyse the highlighted part').source, 'selection');
  assert.equal(P('analyse my last screenshot').source, 'last');
  assert.equal(P('explain this region of my screen').source, 'region');
  assert.equal(P('analyse my screen').source, 'screen');
  assert.deepEqual(P('read this page aloud'), { type: 'read', what: 'page' });
  assert.deepEqual(P('read the highlighted text'), { type: 'read', what: 'selection' });
  assert.deepEqual(P('quiz me on sliding window'), { type: 'quiz', topic: 'sliding window' });
  assert.equal(P('give me a clue').type, 'hint');
  assert.deepEqual(P('connect entropy and information'), { type: 'connect', a: 'entropy', b: 'information' });
  assert.deepEqual(P('how is calculus related to physics?'), { type: 'connect', a: 'calculus', b: 'physics' });
  assert.deepEqual(P('make a nn of arrays'), { type: 'cnet', topic: 'arrays' });
  assert.deepEqual(P('build a concept network of thermodynamics'), { type: 'cnet', topic: 'thermodynamics' });
  assert.equal(P('build a neural network for spiral data').type, 'nn');
  assert.equal(P('find anomalies in my lab data').type, 'datalab');
  assert.deepEqual(P('create an image of a black hole'), { type: 'image', prompt: 'a black hole' });
  assert.deepEqual(P('make a video about recursion'), { type: 'video', topic: 'recursion' });
  assert.deepEqual(P('start study session on calculus'), { type: 'study', cmd: 'start', topic: 'calculus' });
  assert.equal(P('how fast am i learning').cmd, 'report');
  assert.equal(P('train me').type, 'daily');
  assert.deepEqual(P('use agents to plan my semester'), { type: 'agents', task: 'plan my semester' });
  assert.equal(P('send my screen to claude and ask what is wrong').type, 'claude');
  assert.equal(P('send my screen to claude and ask what is wrong').withScreen, true);
  assert.equal(P('save groq key gsk_abcdefghijklmnopqrstuvwxyz123456').type, 'savekey');
  assert.equal(P(normalizeCommand('Tamil la pesu')).type, 'lang');
  assert.equal(P('start wake word').on, true);
});
