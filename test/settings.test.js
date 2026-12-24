'use strict';
// How the settings dialog words and groups what it lists.
const test = require('node:test');
const assert = require('node:assert');

const load = () => import('../src/renderer/settings.mjs');

test('a setting\'s words split into a name and an explanation', async () => {
  const { splitText } = await load();
  assert.deepStrictEqual(splitText('Tab size (columns a tab is drawn as)'), { name: 'Tab size', hint: 'Columns a tab is drawn as' });
  assert.deepStrictEqual(splitText('Rulers: columns for a vertical line, e.g. 80, 120'), { name: 'Rulers', hint: 'Columns for a vertical line, e.g. 80, 120' });
  assert.deepStrictEqual(splitText('Line height (0: automatic; under 8 times the font size, otherwise pixels)'), { name: 'Line height', hint: '0: automatic; under 8 times the font size, otherwise pixels' });
  assert.deepStrictEqual(splitText('Show minimap'), { name: 'Show minimap', hint: '' });
  assert.deepStrictEqual(splitText('Quality gate: integration tests that were run must match the code'), { name: 'Quality gate', hint: 'Integration tests that were run must match the code' });
  // A colon inside brackets, or in an address, is not where the name ends.
  assert.deepStrictEqual(splitText('Pick one (empty: any)'), { name: 'Pick one', hint: 'Empty: any' });
  assert.strictEqual(splitText('Open https://example.com/a now').hint, '');
  // Brackets in the middle of the words, or a name too long to be one, leave it whole.
  assert.strictEqual(splitText('Mind the (gap) between trains').hint, '');
  const long = `${'word '.repeat(20)}(and more)`;
  assert.deepStrictEqual(splitText(long), { name: long, hint: '' });
  assert.deepStrictEqual(splitText(''), { name: '', hint: '' });
});

test('every setting has a name, and a name and its hint lose nothing', async () => {
  const { FIELDS, splitText } = await load();
  assert.ok(FIELDS.length > 100);
  const keys = new Set();
  for (const [key, text, type, choices] of FIELDS) {
    assert.ok(!keys.has(key), `${key} is listed once`);
    keys.add(key);
    const { name, hint } = splitText(text);
    assert.ok(name.length >= 3, `${key} has a name`);
    assert.ok(`${name} ${hint}`.toLowerCase().replace(/[^a-z0-9]/g, '').length >= text.toLowerCase().replace(/[^a-z0-9]/g, '').length - 2, `${key}: nothing lost`);
    assert.ok(['boolean', 'number', 'text', 'list', 'choice'].includes(type), `${key} has a kind`);
    if (type === 'choice') assert.ok(Array.isArray(choices) && choices.length >= 2 && choices.every(([v, l]) => typeof v === 'string' && l), `${key} has choices`);
  }
});

test('settings are grouped once under each heading, in the order a person reaches for them', async () => {
  const { FIELDS, groupFields, categoryOf } = await load();
  const groups = groupFields(FIELDS);
  assert.strictEqual([...groups.values()].reduce((n, f) => n + f.length, 0), FIELDS.length, 'every setting is in one group');
  const names = [...groups.keys()];
  assert.strictEqual(new Set(names).size, names.length);
  assert.strictEqual(names[0], 'Editor');
  assert.ok(names.indexOf('Editor') < names.indexOf('Terminal') && names.indexOf('Terminal') < names.indexOf('Kubernetes') && names.indexOf('Kubernetes') < names.indexOf('Security'));
  assert.ok(!names.includes('Other'), 'nothing is left without a heading');
  for (const [category, fields] of groups) assert.ok(fields.every(([key]) => categoryOf(key) === category));
  // Headings it does not know come last.
  const mixed = groupFields([['zzz.one', 'x', 'boolean'], ['editor.fontSize', 'y', 'number']]);
  assert.deepStrictEqual([...mixed.keys()], ['Editor', 'Other']);
  assert.strictEqual(categoryOf('mcp.enabled'), 'MCP servers');
  assert.strictEqual(categoryOf('explorer.sortOrder'), 'Files');
});
