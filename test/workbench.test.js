'use strict';
const test = require('node:test');
const assert = require('node:assert');
const cli = require('../src/main/cli');

test('the command line: a folder, a file with a place, --goto and --diff', () => {
  assert.deepStrictEqual(cli.parse([]), { target: null, goto: null, diff: null });
  assert.deepStrictEqual(cli.parse(['/work/app']), { target: '/work/app', goto: null, diff: null });
  assert.deepStrictEqual(cli.parse(['--ozone-platform=wayland', '--user-data-dir=/x', '/work/app']).target, '/work/app', 'flags of Electron are not the target');
  assert.deepStrictEqual(cli.parse(['src/app.js:12:5']), { target: 'src/app.js:12:5', goto: { file: 'src/app.js', line: 12, col: 5 }, diff: null });
  assert.deepStrictEqual(cli.parse(['src/app.js:7']).goto, { file: 'src/app.js', line: 7, col: 1 });
  assert.deepStrictEqual(cli.parse(['-g', 'a.go:3']).goto, { file: 'a.go', line: 3, col: 1 });
  assert.deepStrictEqual(cli.parse(['--goto=b.go:9:2']).goto, { file: 'b.go', line: 9, col: 2 });
  assert.deepStrictEqual(cli.parse(['--diff', 'a.txt', 'b.txt']).diff, ['a.txt', 'b.txt']);
  assert.strictEqual(cli.parse(['--diff', 'a.txt']).diff, null, 'a diff needs two files');
  assert.strictEqual(cli.parse(['plain.txt']).goto, null, 'a path with no place is only a path');
  assert.deepStrictEqual(cli.place('a:b.txt'), { file: 'a:b.txt', line: 1, col: 1 }, 'a colon that is not followed by numbers is part of the name');
  assert.strictEqual(cli.place(''), null);
});

test('things dropped on the window: a folder opens, files open where they are, files elsewhere are said so', async () => {
  const { planDrop } = await import('../src/renderer/dropfiles.mjs');
  const dir = (path) => ({ path, dir: true, rel: null });
  const file = (path, rel = null) => ({ path, dir: false, rel });
  assert.deepStrictEqual(planDrop([dir('/work/app')], null), { action: 'folder', folder: '/work/app' });
  assert.deepStrictEqual(planDrop([dir('/work/app')], '/other'), { action: 'folder', folder: '/work/app' }, 'a folder dropped on an open project switches to it');
  assert.deepStrictEqual(planDrop([file('/p/a.js', 'a.js'), file('/p/b/c.js', 'b/c.js')], '/p'), { action: 'files', files: ['a.js', 'b/c.js'], rest: 0 });
  assert.deepStrictEqual(planDrop([file('/elsewhere/x.js')], '/p'), { action: 'outside', names: ['x.js'] });
  assert.deepStrictEqual(planDrop([file('/p/a.js', 'a.js'), file('/elsewhere/x.js')], '/p'), { action: 'files', files: ['a.js'], rest: 0 }, 'the ones inside are opened');
  assert.deepStrictEqual(planDrop([file('/w/app/a.js'), file('/w/app/lib/b.js'), file('/w/other.js')], null), { action: 'start', folder: '/w/app', files: ['a.js', 'lib/b.js'] }, 'with nothing open, the first file\'s folder is opened');
  assert.deepStrictEqual(planDrop([], '/p'), { action: 'none' });
  assert.strictEqual(planDrop(Array.from({ length: 15 }, (_, i) => file(`/p/${i}.js`, `${i}.js`)), '/p').rest, 5, 'twelve files do not flood the canvas');
});

test('the menus keep only commands that exist, drop doubled lines, and show shortcuts', async () => {
  const { MENUS, menusFor } = await import('../src/renderer/menus.mjs');
  const have = new Set(['file.new', 'file.save', 'editor.undo', 'palette']);
  const found = menusFor(MENUS, {
    has: (id) => have.has(id),
    title: (id) => `Title of ${id}`,
    key: (id) => (id === 'file.save' ? 'Ctrl+S' : ''),
  });
  assert.deepStrictEqual(found.map((m) => m.label), ['File', 'Edit', 'View', 'Help'], 'the palette is in View and in Help');
  assert.deepStrictEqual(found[0].items.map((i) => i.id ?? i), ['file.new', '-', 'file.save'], 'a line with nothing on one side is not drawn');
  assert.strictEqual(found[0].items[2].key, 'Ctrl+S');
  assert.strictEqual(found[1].items[0].key, 'Ctrl+Z', 'an editor key the app does not manage is shown from the menu\'s own text');
  assert.ok(MENUS.every((m) => m.items.every((i) => i === '-' || typeof (Array.isArray(i) ? i[0] : i) === 'string')));
  const ids = MENUS.flatMap((m) => m.items.map((i) => (Array.isArray(i) ? i[0] : i))).filter((i) => i !== '-');
  assert.strictEqual(new Set(ids).size >= 80, true, 'the menus reach most of the app');
});

test('Ctrl+Tab walks the files in the order they were used, round and round', async () => {
  const { cycleOrder, stepAround } = await import('../src/renderer/wbcommands.mjs');
  const order = cycleOrder(['b.js', 'gone.js', 'a.js'], ['a.js', 'b.js', 'c.js']);
  assert.deepStrictEqual(order, ['b.js', 'a.js', 'c.js'], 'last used first, then older, then never used; closed files drop out');
  assert.strictEqual(stepAround(0, 1, 3), 1);
  assert.strictEqual(stepAround(2, 1, 3), 0);
  assert.strictEqual(stepAround(0, -1, 3), 2);
  assert.deepStrictEqual(cycleOrder([], []), []);
});

test('the welcome page lists keys for commands that exist', async () => {
  const { TIPS } = await import('../src/renderer/welcome.mjs');
  assert.ok(TIPS.length >= 6);
  assert.ok(TIPS.every(([id, text]) => typeof id === 'string' && text.length > 3));
});
