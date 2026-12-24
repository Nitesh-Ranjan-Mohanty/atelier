'use strict';
const test = require('node:test');
const assert = require('node:assert');

const FILE = [
  'header',
  '<<<<<<< HEAD',
  'mine 1',
  '=======',
  'theirs 1',
  '>>>>>>> feature',
  'middle',
  '<<<<<<< HEAD',
  'mine 2a',
  'mine 2b',
  '||||||| base',
  'old 2',
  '=======',
  'theirs 2',
  '>>>>>>> feature',
  'footer',
].join('\n');

test('the two sides of a conflicted file are texts of their own, with where each conflict lies in them', async () => {
  const { sides, toLines } = await import('../src/renderer/mergemodel.mjs');
  const s = sides(toLines(FILE));
  assert.deepStrictEqual(s.current, ['header', 'mine 1', 'middle', 'mine 2a', 'mine 2b', 'footer']);
  assert.deepStrictEqual(s.incoming, ['header', 'theirs 1', 'middle', 'theirs 2', 'footer']);
  assert.deepStrictEqual(s.conflicts.map((c) => [c.current, c.currentLines, c.incoming, c.incomingLines]), [[1, 1, 1, 1], [3, 2, 3, 1]]);
  assert.deepStrictEqual(s.conflicts.map((c) => c.base), [null, ['old 2']]);
  assert.deepStrictEqual([s.conflicts[0].currentName, s.conflicts[0].incomingName], ['HEAD', 'feature']);
  assert.deepStrictEqual(sides(toLines('no conflicts\nhere')).conflicts, []);
});

test('a conflict is settled with the current side, the incoming one, both either way round, or the base', async () => {
  const { settle, toLines, fromLines } = await import('../src/renderer/mergemodel.mjs');
  const text = (n, choice) => fromLines(settle(toLines(FILE), n, choice));
  assert.strictEqual(text(0, 'current'), ['header', 'mine 1', 'middle', ...FILE.split('\n').slice(7)].join('\n'));
  assert.strictEqual(text(0, 'incoming').split('\n')[1], 'theirs 1');
  assert.deepStrictEqual(text(1, 'both').split('\n').slice(-4), ['mine 2a', 'mine 2b', 'theirs 2', 'footer']);
  assert.deepStrictEqual(text(1, 'bothReverse').split('\n').slice(-4), ['theirs 2', 'mine 2a', 'mine 2b', 'footer']);
  assert.deepStrictEqual(text(1, 'base').split('\n').slice(-2), ['old 2', 'footer']);
  assert.strictEqual(text(0, 'base').split('\n')[1], 'middle', 'a conflict with no base settles to nothing');
  assert.strictEqual(settle(toLines(FILE), 2, 'current'), null);
  assert.throws(() => settle(toLines(FILE), 0, 'neither'), /Unknown choice/);
  // The other conflict is untouched.
  assert.ok(text(0, 'current').includes('<<<<<<< HEAD') && text(0, 'current').includes('||||||| base'));
});

test('every conflict can be settled at once, and the ones left are matched with the originals', async () => {
  const { settleAll, settle, originals, toLines, fromLines } = await import('../src/renderer/mergemodel.mjs');
  const all = fromLines(settleAll(toLines(FILE), 'incoming'));
  assert.strictEqual(all, 'header\ntheirs 1\nmiddle\ntheirs 2\nfooter');
  assert.ok(!/^[<=>|]{7}/m.test(all));
  const original = toLines(FILE);
  assert.deepStrictEqual(originals(original, original), [0, 1]);
  assert.deepStrictEqual(originals(original, settle(original, 0, 'current')), [1], 'the second is the second even when it is the only one left');
  assert.deepStrictEqual(originals(original, settle(original, 1, 'both')), [0]);
  assert.deepStrictEqual(originals(original, settleAll(original, 'current')), []);
  // Two conflicts that say the same are told apart by order.
  const twin = toLines('<<<<<<< a\nx\n=======\ny\n>>>>>>> b\nmid\n<<<<<<< a\nx\n=======\ny\n>>>>>>> b');
  assert.deepStrictEqual(originals(twin, twin), [0, 1]);
  assert.deepStrictEqual(originals(twin, settle(twin, 0, 'current')), [0], 'one of two alike is left: the earliest it could be');
  // Edited by hand into something else: not an original.
  assert.deepStrictEqual(originals(original, toLines(FILE.replace('theirs 1', 'edited'))), [-1, 1]);
});
