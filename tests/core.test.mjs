import test from 'node:test';
import assert from 'node:assert/strict';
import { parseIntent, parseWhen, parseDuration } from '../js/core/intents.js';
import { tryMath } from '../js/core/mathx.js';
import { BM25 } from '../js/core/bm25.js';
import { parseICS, expand } from '../js/core/ics.js';
import { matchApp, toUrl } from '../js/core/sites.js';
import { MLP, accuracy } from '../js/nn/engine.js';
import { makeDataset } from '../js/nn/datasets.js';
import { localSpec, validateSpec, exportPyTorch } from '../js/nn/spec.js';

const NOW = new Date(2026, 0, 15, 14, 0, 0); // 15 Jan 2026, 2:00 pm local

test('commands are understood without AI', () => {
  assert.deepEqual(parseIntent('Hey Jarvis, open Spotify please'), { type: 'open', target: 'spotify' });
  assert.deepEqual(parseIntent('Hey EV, open Spotify'), { type: 'open', target: 'spotify' });
  assert.equal(parseIntent('close chrome').type, 'close');
  assert.deepEqual(parseIntent('search for black holes on youtube'), { type: 'search', query: 'black holes', engine: 'youtube' });
  assert.deepEqual(parseIntent('play lofi beats on spotify'), { type: 'play', query: 'lofi beats', on: 'spotify' });
  assert.deepEqual(parseIntent('pause the music'), { type: 'media', cmd: 'pause' });
  assert.deepEqual(parseIntent('set volume to 40'), { type: 'volume', level: 40 });
  assert.equal(parseIntent('type Hello World').text, 'Hello World');
  assert.equal(parseIntent("what's on my calendar tomorrow").day, 'tomorrow');
  assert.equal(parseIntent('build a neural network for spiral data').concept, 'spiral data');
  assert.equal(parseIntent('analyse my screen').type, 'lens');
  assert.equal(parseIntent('research papers on graph neural networks').focus, 'papers');
  assert.equal(parseIntent('what is 25 times 4').value, 100);
  assert.equal(parseIntent('who invented the telephone').factual, true);
  assert.equal(parseIntent('think deeply about why the sky is blue').deep, true);
  assert.deepEqual(parseIntent('when I say focus mode open spotify'), { type: 'alias', phrase: 'focus mode', command: 'open spotify' });
});

test('reminders and times', () => {
  const r = parseIntent('remind me to call mom at 5:30 pm', NOW);
  assert.equal(r.text, 'call mom');
  assert.equal(new Date(r.at).getHours(), 17);
  assert.equal(new Date(r.at).getMinutes(), 30);
  const r2 = parseIntent('remind me in 10 minutes to stretch', NOW);
  assert.equal(r2.text, 'stretch');
  assert.equal(r2.at - NOW.getTime(), 600000);
  const r3 = parseIntent('remind me to check in at the hotel at 9 tomorrow', NOW);
  assert.equal(r3.text, 'check in at the hotel');
  assert.equal(new Date(r3.at).getDate(), 16);
  assert.equal(new Date(parseWhen('at 3', NOW)).getHours(), 15);  // 3 means 3 pm when it is 2 pm
  assert.equal(new Date(parseWhen('at 1', NOW)).getDate(), 16);   // 1 pm has passed, 1 am tomorrow
  assert.equal(parseDuration('1 hour 30 minutes'), 5400000);
  assert.equal(parseIntent('set a timer for 5 minutes').ms, 300000);
});

test('maths parser is safe and correct', () => {
  assert.equal(tryMath('2 + 3 * 4').value, 14);
  assert.equal(tryMath('square root of 144').value, 12);
  assert.equal(tryMath('2 to the power of 10').value, 1024);
  assert.equal(tryMath('20 percent of 50').value, 10);
  assert.equal(tryMath('5!').value, 120);
  assert.equal(tryMath('what is the capital of france'), null);
  assert.equal(tryMath('alert(1)+2'), null);
});

test('memory search ranks relevant messages first', () => {
  const ix = new BM25();
  ix.add(1, 'My favourite language is C++ for competitive programming');
  ix.add(2, 'I have a physics exam on Friday');
  ix.add(3, 'Play some lofi music');
  assert.equal(ix.search('when is my physics exam')[0].id, 2);
  assert.equal(ix.search('which programming language do I like')[0].id, 1);
});

test('calendar: timezones, weekly recurrence, exceptions', () => {
  const ics = [
    'BEGIN:VCALENDAR', 'BEGIN:VEVENT', 'UID:a', 'SUMMARY:Physics lab', 'DTSTART;TZID=Asia/Kolkata:20260105T090000',
    'DTEND;TZID=Asia/Kolkata:20260105T103000', 'RRULE:FREQ=WEEKLY;BYDAY=MO,TH', 'EXDATE;TZID=Asia/Kolkata:20260115T090000',
    'BEGIN:VALARM', 'TRIGGER:-PT10M', 'END:VALARM', 'END:VEVENT',
    'BEGIN:VEVENT', 'UID:b', 'SUMMARY:Contest', 'DTSTART:20260117T143500Z', 'DTEND:20260117T163500Z', 'END:VEVENT',
    'BEGIN:VEVENT', 'UID:c', 'SUMMARY:Holiday', 'DTSTART;VALUE=DATE:20260116', 'DTEND;VALUE=DATE:20260117', 'END:VEVENT',
    'END:VCALENDAR'].join('\r\n');
  const ev = parseICS(ics);
  assert.equal(ev.length, 3);
  const from = Date.UTC(2026, 0, 12), to = Date.UTC(2026, 0, 20);
  const occ = expand(ev, from, to);
  const labs = occ.filter((o) => o.title === 'Physics lab').map((o) => new Date(o.start).toISOString());
  assert.deepEqual(labs, ['2026-01-12T03:30:00.000Z', '2026-01-19T03:30:00.000Z']); // Thu 15th excluded
  assert.equal(occ.find((o) => o.title === 'Contest').start, Date.UTC(2026, 0, 17, 14, 35));
  assert.equal(occ.find((o) => o.title === 'Holiday').allDay, true);
  const monthly = parseICS('BEGIN:VEVENT\nUID:m\nSUMMARY:Club\nDTSTART:20250103T120000Z\nRRULE:FREQ=MONTHLY;BYDAY=1FR\nEND:VEVENT');
  const m = expand(monthly, Date.UTC(2026, 0, 1), Date.UTC(2026, 1, 28)).map((o) => new Date(o.start).getUTCDate());
  assert.deepEqual(m, [2, 6]); // first Fridays of Jan and Feb 2026
});

test('fuzzy app matching and URLs', () => {
  const apps = ['Google Chrome', 'Spotify', 'Visual Studio Code', 'Slack', 'Safari'];
  assert.equal(matchApp('chrome', apps), 'Google Chrome');
  assert.equal(matchApp('spotfy', apps), 'Spotify');
  assert.equal(matchApp('visual studio', apps), 'Visual Studio Code');
  assert.equal(matchApp('photoshop', apps), null);
  assert.equal(toUrl('github dot com'), 'https://github.com');
  assert.equal(toUrl('spotify'), null);
});

test('neural engine learns XOR and the spiral', () => {
  const xor = makeDataset('xor', 200);
  const net = new MLP([2, 8, 2], { activation: 'tanh' });
  for (let i = 0; i < 250; i++) net.trainEpoch(xor.X, xor.Y, { lr: 0.03 });
  assert.ok(accuracy(net, xor.X, xor.Y) > 0.9);
  const spec = localSpec('make a neural net that separates a spiral');
  assert.equal(spec.data.name, 'spiral');
  const sp = new MLP([2, 16, 16, 2], { activation: 'tanh' });
  for (let i = 0; i < spec.epochs; i++) sp.trainEpoch(spec.data.X, spec.data.Y, { lr: spec.lr });
  assert.ok(accuracy(sp, spec.data.X, spec.data.Y) > 0.9);
});

test('AI specs are validated and exported', () => {
  const rows = [];
  for (let i = 0; i < 40; i++) rows.push([i % 10, (i * 7) % 9, i % 10 + (i * 7) % 9 > 9 ? 'pass' : 'fail']);
  const s = validateSpec({ title: 'Exam', task: 'classification', features: ['hours', 'sleep'], classes: ['fail', 'pass'], rows, hidden: [8, 999], epochs: 99999 }, 'exam');
  assert.deepEqual(s.hidden, [8, 64]);
  assert.equal(s.epochs, 3000);
  assert.equal(s.kind, '2d');
  assert.match(exportPyTorch(s), /nn\.Linear\(2, 8\)/);
  assert.throws(() => validateSpec({ features: [], rows: [] }));
});
