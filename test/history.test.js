'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createHistory } = require('../src/main/history');

test('each save is kept, newest first, and a save that changes nothing is not', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hist-'));
  const h = createHistory(dir);
  assert.deepStrictEqual(await h.list('/p', 'a.txt'), []);
  const one = await h.record('/p', 'a.txt', 'one', 1_700_000_000_000);
  const two = await h.record('/p', 'a.txt', 'two', 1_700_000_001_000);
  assert.strictEqual(await h.record('/p', 'a.txt', 'two', 1_700_000_002_000), null, 'the same text again adds nothing');
  const same = await h.record('/p', 'a.txt', 'three', 1_700_000_001_000);
  assert.ok(Number(same) > Number(two), 'two saves in the same instant still get two names');
  const list = await h.list('/p', 'a.txt');
  assert.deepStrictEqual(list.map((e) => e.id), [same, two, one]);
  assert.strictEqual(list[2].size, 3);
  assert.strictEqual(await h.read('/p', 'a.txt', one), 'one');
  assert.deepStrictEqual(await h.list('/p', 'b.txt'), [], 'another file has its own');
  assert.deepStrictEqual(await h.list('/q', 'a.txt'), [], 'and another folder');
  await assert.rejects(h.read('/p', 'a.txt', '../../etc/passwd'), /Not a history entry/);
  await assert.rejects(h.read('/p', 'a.txt', '1'), /Not a history entry/);
});

test('only the latest entries are kept, and big files are left out', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hist-'));
  const h = createHistory(dir);
  for (let i = 0; i < h.MAX_ENTRIES + 7; i++) await h.record('/p', 'a.txt', `v${i}`, 1_700_000_000_000 + i * 1000);
  const list = await h.list('/p', 'a.txt');
  assert.strictEqual(list.length, h.MAX_ENTRIES);
  assert.strictEqual(await h.read('/p', 'a.txt', list[0].id), `v${h.MAX_ENTRIES + 6}`);
  assert.strictEqual(await h.read('/p', 'a.txt', list.at(-1).id), 'v7', 'the oldest were dropped');
  assert.strictEqual(await h.record('/p', 'big.txt', 'x'.repeat(1024 * 1024 + 1)), null);
  assert.strictEqual(await h.record('/p', 'a.txt', 42), null, 'only text');
});

test('the timeline puts saves and commits in one list, and says how long ago', async () => {
  const { merge, ago } = await import('../src/renderer/timeline.mjs');
  const entries = merge([{ id: '2000', time: 2000, size: 5 }, { id: '500', time: 500, size: 3 }], [{ hash: 'abc1234', subject: 'fix it', author: 'Ann', time: 1000 }, { hash: 'def5678', subject: 'start', author: 'Bo', time: 3000 }]);
  assert.deepStrictEqual(entries.map((e) => `${e.kind}:${e.time}`), ['commit:3000', 'local:2000', 'commit:1000', 'local:500']);
  assert.strictEqual(entries[1].label, 'Saved');
  assert.strictEqual(entries[0].detail, 'Bo');
  const now = 1_700_000_000_000;
  assert.strictEqual(ago(now - 5000, now), 'just now');
  assert.strictEqual(ago(now - 5 * 60_000, now), '5 minutes ago');
  assert.strictEqual(ago(now - 60_000, now), '1 minute ago');
  assert.strictEqual(ago(now - 3 * 3600_000, now), '3 hours ago');
  assert.strictEqual(ago(now - 2 * 86400_000, now), '2 days ago');
  assert.match(ago(now - 90 * 86400_000, now), /^\d{4}-\d{2}-\d{2}$/);
});

test('a picture fits its box, and zoom goes step by step', async () => {
  const { fitScale, zoomStep } = await import('../src/renderer/imageview.mjs');
  assert.strictEqual(fitScale(100, 100, 500, 500), 1, 'a small picture is not enlarged to fit');
  assert.strictEqual(fitScale(1000, 500, 500, 500), 0.5);
  assert.strictEqual(fitScale(400, 2000, 800, 500), 0.25);
  assert.strictEqual(fitScale(0, 0, 500, 500), 1);
  assert.ok(fitScale(100000, 100000, 100, 100) >= 0.02);
  assert.strictEqual(zoomStep(1, 1), 1.25);
  assert.strictEqual(zoomStep(1, -1), 0.75);
  assert.strictEqual(zoomStep(0.3, 1), 0.33);
  assert.strictEqual(zoomStep(32, 1), 32, 'there is an end');
  assert.strictEqual(zoomStep(0.02, -1), 0.02);
});
