'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');

test('a change is classified by what happened to its lines, in lines of the current text', async () => {
  const { changesBetween } = await import('../src/renderer/quickdiff.mjs');
  assert.deepStrictEqual(changesBetween('a\nb\nc\n', 'a\nB\nc\nd\n'), [
    { kind: 'modified', from: 2, to: 2, baseText: 'b' },
    { kind: 'added', from: 4, to: 4, baseText: '' },
  ]);
  assert.deepStrictEqual(changesBetween('a\nb\nc\n', 'a\nc\n'), [{ kind: 'deleted', from: 2, to: 1, baseText: 'b' }], 'a deletion sits before the line that follows it');
  assert.deepStrictEqual(changesBetween('a\nb\n', 'a\nb\n'), []);
  assert.deepStrictEqual(changesBetween('', 'x\ny\n'), [{ kind: 'added', from: 1, to: 2, baseText: '' }], 'a file git does not know is all new');
  assert.deepStrictEqual(changesBetween('', ''), []);
  assert.deepStrictEqual(changesBetween('one\ntwo\nthree', 'one\ntwo\nthree\nfour'), [{ kind: 'modified', from: 3, to: 4, baseText: 'three' }], 'a last line with no break before is changed too, as git sees it');
  const many = changesBetween(Array.from({ length: 10 }, (_, i) => `l${i}`).join('\n'), Array.from({ length: 10 }, (_, i) => (i % 4 === 1 ? `L${i}` : `l${i}`)).join('\n'));
  assert.deepStrictEqual(many.map((c) => [c.kind, c.from]), [['modified', 2], ['modified', 6], ['modified', 10]]);
  const huge = 'x\n'.repeat(50000);
  assert.deepStrictEqual(changesBetween(huge, `${huge}y`), [], 'past a size, the margin is left out rather than slow');
});

test('next and previous change wrap round', async () => {
  const { nextChange } = await import('../src/renderer/quickdiff.mjs');
  const changes = [{ from: 3 }, { from: 10 }, { from: 20 }];
  assert.strictEqual(nextChange(changes, 1).from, 3);
  assert.strictEqual(nextChange(changes, 3).from, 10, 'the one you are on is not the next');
  assert.strictEqual(nextChange(changes, 20).from, 3, 'after the last, the first');
  assert.strictEqual(nextChange(changes, 10, -1).from, 3);
  assert.strictEqual(nextChange(changes, 3, -1).from, 20, 'before the first, the last');
  assert.strictEqual(nextChange([], 1), null);
});

test('putting a change back restores the original text', async () => {
  const { changesBetween, revertOf } = await import('../src/renderer/quickdiff.mjs');
  const { EditorState } = await import('@codemirror/state');
  const revert = (base, current, index = 0) => {
    const state = EditorState.create({ doc: current });
    const change = changesBetween(base, state.doc)[index];
    return state.update({ changes: revertOf(state, change) }).state.doc.toString();
  };
  assert.strictEqual(revert('a\nb\nc\n', 'a\nB\nc\n'), 'a\nb\nc\n', 'a changed line');
  assert.strictEqual(revert('a\nb\nc\n', 'a\nc\n'), 'a\nb\nc\n', 'a removed line comes back where it was');
  assert.strictEqual(revert('a\nb\nc\n', 'a\nb\nc\nd\n'), 'a\nb\nc\n', 'an added line goes, with its line break');
  assert.strictEqual(revert('a\nb\nc', 'a\nb\nc\nd'), 'a\nb\nc', 'an added last line goes, and the break before it');
  assert.strictEqual(revert('a\nb\nc\n', 'a\nb\n'), 'a\nb\nc\n', 'a removed last line comes back');
  assert.strictEqual(revert('a\nb\nc\nd\ne\n', 'a\nX\nc\nY\ne\n', 1), 'a\nX\nc\nd\ne\n', 'only the chosen change is put back');
  assert.strictEqual(revert('a\nb\nc\n', 'a\nB1\nB2\nc\n'), 'a\nb\nc\n', 'two lines for one');
});

test('git gives the staged text of a file, and says when it does not know the file', async () => {
  const git = require('../src/main/git');
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'qd-'));
  const run = (...args) => execFileSync('git', args, { cwd: root });
  run('init', '-q');
  run('config', 'user.name', 't');
  run('config', 'user.email', 't@t');
  fs.writeFileSync(path.join(root, 'f.txt'), 'one\ntwo\n');
  run('add', '.');
  run('commit', '-qm', 'start');
  assert.deepStrictEqual(await git.baseText(root, 'f.txt'), { tracked: true, text: 'one\ntwo\n' });
  fs.writeFileSync(path.join(root, 'f.txt'), 'one\ntwo\nthree\n');
  assert.strictEqual((await git.baseText(root, 'f.txt')).text, 'one\ntwo\n', 'unstaged edits are not the base');
  run('add', 'f.txt');
  assert.strictEqual((await git.baseText(root, 'f.txt')).text, 'one\ntwo\nthree\n', 'staging moves the base, so the mark clears');
  fs.writeFileSync(path.join(root, 'new.txt'), 'x\n');
  assert.deepStrictEqual(await git.baseText(root, 'new.txt'), { tracked: false, text: '' });
});

test('the changes under a range of lines are picked, and so are the changed lines of git hunks that fall in it', async () => {
  const { changesIn, linesToStage } = await import('../src/renderer/quickdiff.mjs');
  // b changed (line 2), a line added (5), one removed before line 7.
  const changes = [{ kind: 'modified', from: 2, to: 2 }, { kind: 'added', from: 5, to: 5 }, { kind: 'deleted', from: 7, to: 6 }];
  assert.deepStrictEqual(changesIn(changes, 1, 1), [], 'a line with no change');
  assert.deepStrictEqual(changesIn(changes, 2, 2).map((c) => c.kind), ['modified'], 'the cursor on a changed line');
  assert.deepStrictEqual(changesIn(changes, 1, 5).map((c) => c.kind), ['modified', 'added'], 'a selection across two');
  assert.deepStrictEqual(changesIn(changes, 7, 7).map((c) => c.kind), ['deleted'], 'a removal belongs to the line after it');
  assert.deepStrictEqual(changesIn(changes, 6, 6), [], 'the line before a removal is not it');
  assert.strictEqual(changesIn(changes, 1, 9).length, 3);

  // git's hunks for the same edit (-U3 would join them in one; two are enough to count lines).
  const hunks = [
    { newStart: 1, newLines: 5, lines: [{ type: ' ' }, { type: '-' }, { type: '+' }, { type: ' ' }, { type: ' ' }, { type: '+' }] },
    { newStart: 5, newLines: 2, lines: [{ type: ' ' }, { type: '-' }, { type: ' ' }] },
  ];
  assert.deepStrictEqual(linesToStage(hunks, 2, 2), [[0, 1], [0, 2]], 'the old and the new b: both parts of one change');
  assert.deepStrictEqual(linesToStage(hunks, 5, 5), [[0, 5]], 'the added line');
  assert.deepStrictEqual(linesToStage(hunks, 1, 1), [], 'a line with no change');
  assert.deepStrictEqual(linesToStage(hunks, 6, 6), [[1, 1]], 'a removed line is at the one that follows it');
  assert.deepStrictEqual(linesToStage(hunks, 1, 9).length, 4);
  assert.deepStrictEqual(linesToStage([{ newStart: 3, newLines: 0, lines: [{ type: '-' }, { type: '-' }] }], 4, 4), [[0, 0], [0, 1]], 'a hunk that only removes: git numbers it by the line before');
});
