'use strict';
const test = require('node:test');
const assert = require('node:assert');
const shells = require('../src/main/shells');

test('profiles are read as name=command and arguments, with quotes', () => {
  assert.deepStrictEqual(shells.parseProfile('zsh=/bin/zsh'), { name: 'zsh', file: '/bin/zsh', args: [] });
  assert.deepStrictEqual(shells.parseProfile('pwsh = pwsh -NoLogo -NoProfile'), { name: 'pwsh', file: 'pwsh', args: ['-NoLogo', '-NoProfile'] });
  assert.deepStrictEqual(shells.parseProfile('git bash="C:\\Program Files\\Git\\bin\\bash.exe" --login'), { name: 'git bash', file: 'C:\\Program Files\\Git\\bin\\bash.exe', args: ['--login'] });
  for (const bad of ['', 'nothing', '=bash', 'name=', null, undefined]) assert.strictEqual(shells.parseProfile(bad), null, String(bad));
});

test('the shells on the system are the ones listed that exist, once each', () => {
  const list = '# a comment\n/bin/sh\n/bin/bash\n/usr/bin/bash\n/usr/bin/zsh\n/usr/bin/gone\n\nnotpath\n';
  const exists = (f) => f !== '/usr/bin/gone';
  const found = shells.detect({ platform: 'linux', read: () => list, exists, env: { SHELL: '/usr/bin/fish' } });
  assert.deepStrictEqual(found.map((s) => s.name), ['sh', 'bash', 'zsh', 'fish'], 'bash once, a missing one dropped, the login shell added');
  assert.strictEqual(found.find((s) => s.name === 'bash').file, '/bin/bash');
  assert.deepStrictEqual(shells.detect({ platform: 'linux', read: () => { throw new Error('no file'); }, exists: () => true, env: {} }), [], 'no list and no login shell');
  const win = shells.detect({ platform: 'win32', exists: (f) => /powershell|cmd/.test(f), env: { SystemRoot: 'C:\\Windows' } });
  assert.deepStrictEqual(win.map((s) => s.name), ['powershell', 'cmd']);
});

test('a name picks the person\'s profile before a system shell, and an unknown name picks nothing', () => {
  const found = [{ name: 'bash', file: '/bin/bash', args: [] }, { name: 'zsh', file: '/bin/zsh', args: [] }];
  assert.strictEqual(shells.pick('zsh', [], found).file, '/bin/zsh');
  assert.deepStrictEqual(shells.pick('zsh', ['zsh=/opt/zsh -l'], found), { name: 'zsh', file: '/opt/zsh', args: ['-l'] }, 'the person\'s own wins');
  assert.strictEqual(shells.pick('nope', ['x=/bin/x'], found), null);
  assert.strictEqual(shells.pick('', ['x=/bin/x'], found), null);
});

test('environment variables are read as KEY=value', () => {
  assert.deepStrictEqual(shells.parseEnv(['A=1', 'B=two words', 'C=', 'bad name=x', '1X=y', 'D=a=b']), { A: '1', B: 'two words', C: '', D: 'a=b' });
  assert.deepStrictEqual(shells.parseEnv(undefined), {});
});

test('a terminal PATH includes the Cursor CLI folder even when the app was launched without it', () => {
  if (process.platform !== 'win32') return;
  const fs = require('node:fs');
  const path = require('node:path');
  const dir = path.join(process.env.LOCALAPPDATA || '', 'cursor-agent');
  if (!dir || !fs.existsSync(dir)) return;
  const { cleanEnv } = require('../src/main/terminal');
  const previous = process.env.PATH;
  process.env.PATH = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32');
  try {
    const env = cleanEnv();
    assert.ok(env.PATH.split(path.delimiter).some((part) => part.replace(/[\\/]+$/, '').toLowerCase() === dir.toLowerCase()), env.PATH);
  } finally {
    process.env.PATH = previous;
  }
});

test('searching a terminal\'s text finds the next and the previous match, wrapping round', async () => {
  const { findIn } = await import('../src/renderer/termfind.mjs');
  const lines = ['$ npm test', 'Error: boom', 'at app.js:3', 'error again', ''];
  const get = (i) => lines[i];
  const at = (found) => found && [found.row, found.col, found.length];
  assert.deepStrictEqual(at(findIn(get, lines.length, 'error', { from: { row: 0, col: 0 }, direction: 1 })), [1, 0, 5], 'ignoring case by default');
  assert.deepStrictEqual(at(findIn(get, lines.length, 'error', { from: { row: 1, col: 1 }, direction: 1 })), [3, 0, 5], 'the next one');
  assert.deepStrictEqual(at(findIn(get, lines.length, 'error', { from: { row: 3, col: 1 }, direction: 1 })), [1, 0, 5], 'after the last, the first');
  assert.deepStrictEqual(at(findIn(get, lines.length, 'error', { from: { row: 3, col: 0 }, direction: -1 })), [1, 0, 5], 'the one before');
  assert.deepStrictEqual(at(findIn(get, lines.length, 'error', { from: { row: 1, col: 0 }, direction: -1 })), [3, 0, 5], 'before the first, the last');
  assert.deepStrictEqual(at(findIn(get, lines.length, 'Error', { from: { row: 0, col: 0 }, direction: 1, matchCase: true })), [1, 0, 5]);
  assert.strictEqual(findIn(get, lines.length, 'ERROR', { from: { row: 0, col: 0 }, direction: 1, matchCase: true }), null);
  assert.deepStrictEqual(at(findIn(get, lines.length, 'app\\.js:\\d', { from: { row: 0, col: 0 }, direction: 1, regex: true })), [2, 3, 8]);
  assert.strictEqual(findIn(get, lines.length, '(', { from: { row: 0, col: 0 }, direction: 1, regex: true }), null, 'a pattern that is not one finds nothing');
  assert.strictEqual(findIn(get, lines.length, '', { from: { row: 0, col: 0 }, direction: 1 }), null);
  assert.strictEqual(findIn(get, lines.length, 'zzz', { from: { row: 0, col: 0 }, direction: 1 }), null);
});

test('a file is run with the command for its language, quoted for the shell', async () => {
  const { runCommandFor, shellQuote } = await import('../src/renderer/termfind.mjs');
  assert.strictEqual(shellQuote('src/a b.js'), "'src/a b.js'");
  assert.strictEqual(shellQuote("it's.js"), "'it'\\''s.js'");
  assert.strictEqual(shellQuote('plain.js'), 'plain.js');
  assert.strictEqual(runCommandFor('src/app.js'), 'node src/app.js');
  assert.strictEqual(runCommandFor('app.mjs'), 'node app.mjs');
  assert.strictEqual(runCommandFor('main.py'), 'python3 main.py');
  assert.strictEqual(runCommandFor('cmd/main.go'), 'go run cmd/main.go');
  assert.strictEqual(runCommandFor('run.sh'), 'bash run.sh');
  assert.strictEqual(runCommandFor('x y.ts'), "node 'x y.ts'");
  assert.strictEqual(runCommandFor('Main.java'), 'java Main.java');
  assert.strictEqual(runCommandFor('notes.txt'), null);
  assert.strictEqual(runCommandFor('script.rb'), 'ruby script.rb');
});
