'use strict';
const test = require('node:test');
const assert = require('node:assert');

const load = () => import('../src/renderer/keybindings.mjs');

test('a shortcut is written one way, whatever way it was typed', async () => {
  const { normalizeKey } = await load();
  const cases = {
    'ctrl+shift+p': 'Ctrl+Shift+P', 'Ctrl-Shift-P': 'Ctrl+Shift+P', 'Shift+Control+P': 'Ctrl+Shift+P', 'cmd+k': 'Meta+K', 'f5': 'F5', 'Ctrl+F12': 'Ctrl+F12',
    'alt+left': 'Alt+ArrowLeft', 'esc': 'Escape', 'Ctrl+Space': 'Ctrl+Space', 'Ctrl+-': 'Ctrl+-', 'Ctrl++': 'Ctrl++', 'Ctrl+Alt+-': 'Ctrl+Alt+-',
    'Ctrl+Shift+[': 'Ctrl+Shift+[', 'Alt+Z': 'Alt+Z', 'ctrl+1': 'Ctrl+1', 'Ctrl+PageDown': 'Ctrl+PageDown', 'ctrl+enter': 'Ctrl+Enter',
  };
  for (const [text, want] of Object.entries(cases)) assert.strictEqual(normalizeKey(text), want, text);
  for (const bad of ['', 'ctrl+', 'ctrl+x+y', 'shift', 'banana', 'Ctrl+Nope', '  ', null, undefined]) assert.strictEqual(normalizeKey(bad), null, String(bad));
});

test('a key event is named as the same shortcut', async () => {
  const { eventKey, normalizeKey, isModifierOnly } = await load();
  const e = (code, key, mods = {}) => ({ code, key, ctrlKey: false, altKey: false, shiftKey: false, metaKey: false, ...mods });
  assert.strictEqual(eventKey(e('KeyP', 'P', { ctrlKey: true, shiftKey: true })), 'Ctrl+Shift+P');
  assert.strictEqual(eventKey(e('Digit1', '!', { ctrlKey: true, shiftKey: true })), 'Ctrl+Shift+1', 'the shifted symbol does not matter');
  assert.strictEqual(eventKey(e('Minus', '_', { ctrlKey: true, shiftKey: true })), 'Ctrl+Shift+-');
  assert.strictEqual(eventKey(e('ArrowRight', 'ArrowRight', { altKey: true, shiftKey: true })), 'Alt+Shift+ArrowRight');
  assert.strictEqual(eventKey(e('F5', 'F5')), 'F5');
  assert.strictEqual(eventKey(e('Space', ' ', { ctrlKey: true })), 'Ctrl+Space');
  for (const text of ['Ctrl+Shift+P', 'Alt+Shift+ArrowRight', 'Ctrl+Space', 'Ctrl+Alt+-', 'F5']) assert.strictEqual(normalizeKey(text), text, 'what the app writes is what it reads');
  assert.strictEqual(isModifierOnly({ key: 'Control' }), true);
  assert.strictEqual(isModifierOnly({ key: 'a' }), false);
});

test('the person\'s own shortcuts add to the defaults, take them away, and the last one wins', async () => {
  const { resolveBindings } = await load();
  const commands = [{ id: 'a', key: 'Ctrl+A' }, { id: 'b', key: 'Ctrl+B' }, { id: 'c' }, { id: 'd', key: 'Ctrl+Shift+K', when: 'editor' }];
  const keys = (r) => r.bindings.map((b) => `${b.id}=${b.key}${b.when ? `@${b.when}` : ''}`).sort();
  assert.deepStrictEqual(keys(resolveBindings(commands)), ['a=Ctrl+A', 'b=Ctrl+B', 'd=Ctrl+Shift+K@editor']);
  const r = resolveBindings(commands, {}, [
    { key: 'ctrl+b', command: '-b' },
    { key: 'ctrl+alt+b', command: 'b' },
    { key: 'f2', command: 'c', when: '!editor' },
    { key: 'ctrl+9', command: 'c' },
  ]);
  assert.deepStrictEqual(keys(r), ['a=Ctrl+A', 'b=Ctrl+Alt+B', 'c=Ctrl+9', 'c=F2@!editor', 'd=Ctrl+Shift+K@editor']);
  assert.deepStrictEqual(r.bindings.filter((b) => b.source === 'user').length, 3);
  assert.deepStrictEqual(r.problems, []);
  const old = resolveBindings(commands, { a: 'Ctrl+Q', c: 'Alt+C' });
  assert.deepStrictEqual(keys(old), ['a=Ctrl+Q', 'b=Ctrl+B', 'c=Alt+C', 'd=Ctrl+Shift+K@editor'], 'the older setting replaces a default');
  assert.strictEqual(resolveBindings(commands, { a: '' }).bindings.some((b) => b.id === 'a'), false, 'an empty key takes the shortcut away');
});

test('mistakes in the person\'s file are reported, and do not stop the rest', async () => {
  const { resolveBindings } = await load();
  const commands = [{ id: 'a', key: 'Ctrl+A' }];
  const r = resolveBindings(commands, { a: 'nonsense+' }, [
    { key: 'ctrl+1', command: 'missing' },
    { key: 'ctrl+x+y', command: 'a' },
    { command: 'a' },
    { key: 'ctrl+2', command: 'a', when: 'somethingElse' },
    'text',
    { key: 'ctrl+3', command: 'a' },
  ]);
  assert.deepStrictEqual(r.bindings.map((b) => `${b.id}=${b.key}`), ['a=Ctrl+3']);
  assert.strictEqual(r.problems.length, 6);
  assert.match(r.problems[0], /"nonsense\+" is not a shortcut/);
  assert.match(r.problems.join('\n'), /entry 1: there is no command missing/);
  assert.match(r.problems.join('\n'), /entry 4: the condition "somethingElse"/);
  assert.match(resolveBindings(commands, {}, { not: 'a list' }).problems[0], /should hold a list/);
});

test('two commands on one shortcut clash, unless one is for editors and the other is not', async () => {
  const { conflictsOf, resolveBindings } = await load();
  const commands = [{ id: 'a', key: 'Ctrl+K' }, { id: 'b', key: 'Ctrl+K' }, { id: 'c', key: 'Ctrl+L', when: 'editor' }, { id: 'd', key: 'Ctrl+L', when: '!editor' }, { id: 'e', key: 'Ctrl+M', when: 'editor' }, { id: 'f', key: 'Ctrl+M' }];
  const clashes = conflictsOf(resolveBindings(commands).bindings);
  assert.deepStrictEqual([...clashes.keys()].sort(), ['Ctrl+K', 'Ctrl+M']);
  assert.deepStrictEqual(clashes.get('Ctrl+K').sort(), ['a', 'b']);
  assert.deepStrictEqual(clashes.get('Ctrl+M').sort(), ['e', 'f'], 'one that always applies clashes with one that sometimes does');
});

test('the changes that make a set of shortcuts are written as a keybindings file', async () => {
  const { entriesFor, resolveBindings } = await load();
  const commands = [{ id: 'a', key: 'Ctrl+A' }, { id: 'b', key: 'Ctrl+B' }, { id: 'c' }];
  const wanted = [{ id: 'a', key: 'Ctrl+Q', when: '' }, { id: 'b', key: 'Ctrl+B', when: '' }, { id: 'c', key: 'F2', when: 'editor' }];
  const entries = entriesFor(commands, wanted);
  assert.deepStrictEqual(entries, [{ key: 'Ctrl+A', command: '-a' }, { key: 'Ctrl+Q', command: 'a' }, { key: 'F2', command: 'c', when: 'editor' }]);
  assert.deepStrictEqual(entriesFor(commands, resolveBindings(commands).bindings), [], 'no change, no entries');
  const back = resolveBindings(commands, {}, entries).bindings.map((b) => `${b.id}=${b.key}`).sort();
  assert.deepStrictEqual(back, ['a=Ctrl+Q', 'b=Ctrl+B', 'c=F2'], 'reading the file gives the same shortcuts');
});
