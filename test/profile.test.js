'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const profile = require('../src/main/profile');
const store = require('../src/main/store');

const { clean } = store;

test('a profile holds settings, shortcuts and snippets, and reads back as the same', () => {
  const text = profile.bundle({ settings: { 'editor.tabSize': 2 }, keybindings: [{ key: 'ctrl+b', command: '-view.sidebar' }], snippets: { 'go.json': '{}' } });
  const back = profile.read(text, clean);
  assert.deepStrictEqual(back.settings, { 'editor.tabSize': 2 });
  assert.deepStrictEqual(back.keybindings, [{ key: 'ctrl+b', command: '-view.sidebar' }]);
  assert.deepStrictEqual(back.snippets, { 'go.json': '{}' });
  assert.deepStrictEqual(back.problems, []);
});

test('what is wrong in a profile is left out and named, and a file that is not one is refused', () => {
  const text = JSON.stringify({
    format: 'atelier-profile', version: 1,
    settings: { 'editor.tabSize': 8, 'not.a.setting': 1, 'editor.wordWrap': 'yes' },
    keybindings: [{ key: 'a', command: 'x' }, { key: 5 }, 'text'],
    snippets: { 'ok.json': '{}', '../escape.json': '{}', 'notes.txt': 'x', 'big.json': 'x'.repeat(600 * 1024) },
  });
  const back = profile.read(text, clean);
  assert.deepStrictEqual(back.settings, { 'editor.tabSize': 8 });
  assert.strictEqual(back.keybindings.length, 1);
  assert.deepStrictEqual(Object.keys(back.snippets), ['ok.json'], 'a name that leaves the folder, the wrong kind and a huge file are dropped');
  assert.ok(back.problems.some((p) => /2 settings were not taken/.test(p)));
  assert.strictEqual(back.problems.filter((p) => /snippet file/.test(p)).length, 3);
  assert.throws(() => profile.read('{"format": "other"}', clean), /Not an Atelier settings file/);
  assert.throws(() => profile.read('nonsense', clean), /Not a settings file/);
  assert.throws(() => profile.read(JSON.stringify({ format: 'atelier-profile', version: 9 }), clean), /version 9/);
});

test('settings can be written by hand with comments, and a file with mistakes is described', () => {
  const found = store.checkSettings('{\n // mine\n "editor.tabSize": 2,\n "editor.nope": true,\n "editor.wordWrap": "yes",\n}');
  assert.deepStrictEqual(found, { error: null, ignored: ['editor.nope'], invalid: ['editor.wordWrap'] });
  assert.match(store.checkSettings('{"a": }').error, /./);
  assert.match(store.checkSettings('[1]').error, /one object/);
});

test('settings saved with resets go back to their defaults, and a hand-written file is read', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'prof-'));
  const s = store.createStore(dir, path.join(dir, 'policy.json'));
  fs.writeFileSync(path.join(dir, 'settings.json'), '{\n // my own\n "editor.tabSize": 2, "editor.wordWrap": true,\n}');
  assert.strictEqual((await s.settings()).values['editor.tabSize'], 2, 'comments and a trailing comma are fine');
  await s.saveSettings({ 'editor.fontSize': 15 }, ['editor.wordWrap']);
  const now = JSON.parse(fs.readFileSync(path.join(dir, 'settings.json'), 'utf8'));
  assert.deepStrictEqual(now, { 'editor.tabSize': 2, 'editor.fontSize': 15 }, 'the reset one is gone from the file');
  assert.strictEqual((await s.settings()).values['editor.wordWrap'], false);
  assert.strictEqual((await s.settings()).defaults['editor.tabSize'], 4, 'the dialog is told the defaults');
});
