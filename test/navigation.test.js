'use strict';
const test = require('node:test');
const assert = require('node:assert');

test('quick open reads what you type: files, a place in a file, a line, symbols, commands', async () => {
  const { parseQuery } = await import('../src/renderer/quickopen.mjs');
  assert.deepStrictEqual(parseQuery('app'), { mode: 'files', term: 'app' });
  assert.deepStrictEqual(parseQuery('src/app.js:42'), { mode: 'files', term: 'src/app.js', line: 42, col: 1 });
  assert.deepStrictEqual(parseQuery('app.js:42:7'), { mode: 'files', term: 'app.js', line: 42, col: 7 });
  assert.deepStrictEqual(parseQuery(':12'), { mode: 'line', term: '', line: 12, col: 1 });
  assert.deepStrictEqual(parseQuery(':12:3'), { mode: 'line', term: '', line: 12, col: 3 });
  assert.deepStrictEqual(parseQuery(':'), { mode: 'line', term: '' });
  assert.deepStrictEqual(parseQuery('@render'), { mode: 'symbols', term: 'render' });
  assert.deepStrictEqual(parseQuery('#Handler'), { mode: 'workspace', term: 'Handler' });
  assert.deepStrictEqual(parseQuery('> format '), { mode: 'commands', term: 'format' });
  assert.deepStrictEqual(parseQuery(''), { mode: 'files', term: '' });
});

test('quick open lists recent files first, and favours them among equal matches', async () => {
  const { rankFiles } = await import('../src/renderer/quickopen.mjs');
  const files = ['a.js', 'src/app.js', 'src/lib/app-utils.js', 'docs/apple.md', 'z.txt'];
  assert.deepStrictEqual(rankFiles(files, ['z.txt', 'gone.js', 'a.js'], '').map((m) => m.path), ['z.txt', 'a.js', 'src/app.js', 'src/lib/app-utils.js', 'docs/apple.md'],
    'recent first, in the order used, a file that no longer exists is dropped');
  assert.ok(rankFiles(files, ['z.txt'], '').find((m) => m.path === 'z.txt').recent);
  const found = rankFiles(files, [], 'app');
  assert.strictEqual(found[0].path, 'src/app.js', 'the shortest name that starts with it comes first');
  assert.deepStrictEqual(found.map((m) => m.path).sort(), ['docs/apple.md', 'src/app.js', 'src/lib/app-utils.js'], 'every file that has the letters in order');
  assert.deepStrictEqual(found[0].at, [4, 5, 6], 'the matched letters are reported for highlighting');
  const nudged = rankFiles(files, ['docs/apple.md'], 'app');
  assert.strictEqual(nudged[0].path, 'docs/apple.md', 'a file used a moment ago comes first');
  assert.deepStrictEqual(rankFiles(files, [], 'qq'), []);
  assert.strictEqual(rankFiles(Array.from({ length: 500 }, (_, i) => `f${i}.js`), [], 'f', 10).length, 10, 'the list is capped');
});

test('navigation history: back, forward, nearby moves replace, new places drop what was ahead', async () => {
  const { createNavHistory } = await import('../src/renderer/navhistory.mjs');
  const nav = createNavHistory({ limit: 5, near: 10 });
  nav.record({ path: 'a.js', line: 1, col: 0 });
  nav.record({ path: 'a.js', line: 5, col: 0 });
  assert.strictEqual(nav.size(), 1, 'a move within 10 lines is the same place');
  nav.record({ path: 'a.js', line: 100, col: 2 });
  nav.record({ path: 'b.js', line: 3, col: 0 });
  assert.strictEqual(nav.canForward(), false);
  assert.deepStrictEqual(nav.back({ path: 'b.js', line: 8, col: 0 }), { path: 'a.js', line: 100, col: 2 }, 'where you are now is kept, so forward can return');
  assert.deepStrictEqual(nav.back(), { path: 'a.js', line: 5, col: 0 }, 'the nearby move was kept as the latest line');
  assert.strictEqual(nav.back(), null, 'nothing before the first place');
  assert.deepStrictEqual(nav.forward(), { path: 'a.js', line: 100, col: 2 });
  assert.deepStrictEqual(nav.forward(), { path: 'b.js', line: 8, col: 0 });
  assert.strictEqual(nav.forward(), null);
  nav.back();
  nav.record({ path: 'c.js', line: 1, col: 0 });
  assert.strictEqual(nav.canForward(), false, 'a new place drops what was ahead');
  for (let i = 0; i < 20; i++) nav.record({ path: `f${i}.js`, line: 1, col: 0 });
  assert.strictEqual(nav.size(), 5, 'the history is bounded');
});

test('navigation history follows renames and forgets deleted files', async () => {
  const { createNavHistory } = await import('../src/renderer/navhistory.mjs');
  const nav = createNavHistory();
  for (const path of ['src/a.js', 'src/b.js', 'lib/c.js']) nav.record({ path, line: 1, col: 0 });
  nav.rename('src', 'app');
  assert.deepStrictEqual(nav.back(), { path: 'app/b.js', line: 1, col: 0 }, 'a folder rename carries what is inside it');
  nav.forget('app');
  assert.strictEqual(nav.size(), 1);
  assert.deepStrictEqual(nav.current(), { path: 'lib/c.js', line: 1, col: 0 });
  assert.strictEqual(nav.back(), null);
  nav.clear();
  assert.strictEqual(nav.current(), null);
});

test('the breadcrumbs name the symbols the cursor is inside', async () => {
  const { enclosingSymbols } = await import('../src/renderer/crumbs.mjs');
  const list = [
    { name: 'Widget', line: 1, depth: 0, endLine: 20 },
    { name: 'render', line: 3, depth: 1, endLine: 8 },
    { name: 'helper', line: 5, depth: 2, endLine: 6 },
    { name: 'update', line: 10, depth: 1, endLine: 15 },
    { name: 'standalone', line: 22, depth: 0, endLine: 30 },
  ];
  const names = (line) => enclosingSymbols(list, line).map((s) => s.name);
  assert.deepStrictEqual(names(1), ['Widget']);
  assert.deepStrictEqual(names(5), ['Widget', 'render', 'helper']);
  assert.deepStrictEqual(names(7), ['Widget', 'render'], 'helper ended on line 6');
  assert.deepStrictEqual(names(9), ['Widget'], 'between two methods, only the class');
  assert.deepStrictEqual(names(12), ['Widget', 'update']);
  assert.deepStrictEqual(names(21), [], 'after the class and before the next symbol, nothing');
  assert.deepStrictEqual(names(25), ['standalone']);
  // Without end lines, a symbol runs until the next one at its depth or shallower.
  const rough = [{ name: 'A', line: 1, depth: 0 }, { name: 'm', line: 2, depth: 1 }, { name: 'n', line: 6, depth: 1 }, { name: 'B', line: 10, depth: 0 }];
  assert.deepStrictEqual(enclosingSymbols(rough, 4).map((s) => s.name), ['A', 'm']);
  assert.deepStrictEqual(enclosingSymbols(rough, 7).map((s) => s.name), ['A', 'n']);
  assert.deepStrictEqual(enclosingSymbols(rough, 11).map((s) => s.name), ['B']);
  assert.deepStrictEqual(enclosingSymbols([], 3), []);
});

test('web addresses in text are found, without the punctuation of the sentence around them', async () => {
  const { findUrls } = await import('../src/renderer/links.mjs');
  const urls = (t) => findUrls(t).map((u) => u.url);
  assert.deepStrictEqual(urls('see https://example.com/a?b=1#c, and http://localhost:3000/x.'), ['https://example.com/a?b=1#c', 'http://localhost:3000/x']);
  assert.deepStrictEqual(urls('(https://example.com/page)'), ['https://example.com/page'], 'a bracket around it is not part of it');
  assert.deepStrictEqual(urls('https://en.wikipedia.org/wiki/Foo_(bar)'), ['https://en.wikipedia.org/wiki/Foo_(bar)'], 'a bracket inside it is');
  assert.deepStrictEqual(urls('"https://a.example/q" and `https://b.example`'), ['https://a.example/q', 'https://b.example']);
  assert.deepStrictEqual(urls('ftp://nope and javascript:alert(1) and https://'), [], 'only http and https, and an address needs a host');
  assert.deepStrictEqual(findUrls('x https://a.io y')[0], { from: 2, to: 14, url: 'https://a.io' });
});
