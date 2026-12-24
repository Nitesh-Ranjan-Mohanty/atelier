'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const themes = require('../src/main/themes');
const themeCss = require('../themecss');

test('a colour is read, mixed, laid over a background, and its contrast measured', async () => {
  const { parseHex, toHex, mix, flatten, contrast } = await import('../src/renderer/themes.mjs');
  assert.deepStrictEqual(parseHex('#abc'), { r: 170, g: 187, b: 204, a: 1 });
  assert.strictEqual(parseHex('#11223380').a.toFixed(2), '0.50');
  assert.strictEqual(parseHex('red'), null);
  assert.strictEqual(toHex({ r: 255, g: 0, b: 128 }), '#ff0080');
  assert.strictEqual(mix('#000000', '#ffffff', 0.5), '#808080');
  assert.strictEqual(flatten('#ffffff80', '#000000'), '#808080', 'transparency is laid over what is behind');
  assert.strictEqual(flatten('#123456', '#000000'), '#123456');
  assert.ok(contrast('#000000', '#ffffff') > 20 && contrast('#777777', '#777777') === 1);
});

test('the interface\'s colours come from a theme\'s, and what it leaves out is made from what it has', async () => {
  const { rolesFrom, contrast } = await import('../src/renderer/themes.mjs');
  const monokai = rolesFrom({ 'editor.background': '#272822', 'sideBar.background': '#1e1f1c', foreground: '#f8f8f2', 'list.hoverBackground': '#3e3d32', focusBorder: '#a6e22e' }, 'dark');
  assert.strictEqual(monokai.bg, '#1e1f1c');
  assert.strictEqual(monokai.editorBg, '#272822');
  assert.strictEqual(monokai.hover, '#3e3d32');
  assert.strictEqual(monokai.accent, '#a6e22e');
  assert.strictEqual(monokai.link, '#a6e22e', 'a link is the accent when the theme has no link colour');
  for (const role of ['border', 'borderStrong', 'inputBg', 'selected', 'activeSelection', 'panelBg', 'fgMuted', 'fgDim']) assert.match(monokai[role], /^#[\da-f]{6}$/, `${role} was made up`);
  assert.ok(contrast(monokai.fgMuted, monokai.bg) >= 3, 'dimmer text is still readable');
  const bare = rolesFrom({}, 'light');
  assert.strictEqual(bare.editorBg, '#ffffff');
  assert.strictEqual(bare.fg, '#3b3b3b');
  const poor = rolesFrom({ 'editor.background': '#000000', foreground: '#ffffff', descriptionForeground: '#050505' }, 'dark');
  assert.ok(contrast(poor.fgMuted, poor.bg) >= 3, 'a description colour nobody could read is replaced');
});

test('token colours: the most specific scope wins, as in VS Code', async () => {
  const { tokenStyles } = await import('../src/renderer/themes.mjs');
  const styles = tokenStyles([
    { settings: { foreground: '#cccccc' } },
    { scope: 'keyword', settings: { foreground: '#ff0000' } },
    { scope: 'keyword.control', settings: { foreground: '#00ff00', fontStyle: 'bold italic' } },
    { scope: ['comment', 'punctuation.definition.comment'], settings: { foreground: '#888888', fontStyle: 'italic' } },
    { scope: 'string, string.quoted', settings: { foreground: '#ffff00' } },
    { scope: 'entity.name.function', settings: { foreground: 'not a colour', fontStyle: 'underline' } },
    { scope: 'support.nothing.here', settings: { foreground: '#123456' } },
  ]);
  assert.deepStrictEqual(styles.keyword, { color: '#ff0000' });
  assert.deepStrictEqual(styles.control, { color: '#00ff00', bold: true, italic: true, underline: false }, 'keyword.control is its own');
  assert.deepStrictEqual(styles.operator, { color: '#ff0000' }, 'keyword.operator inherits keyword');
  assert.deepStrictEqual(styles.comment, { color: '#888888', bold: false, italic: true, underline: false });
  assert.strictEqual(styles.string.color, '#ffff00');
  assert.deepStrictEqual(styles.function, { bold: false, italic: false, underline: true }, 'a colour that is not one is ignored, the font style is kept');
  assert.strictEqual(styles.number, undefined, 'nothing says how a number looks');
  assert.deepStrictEqual(tokenStyles('./file.tmTheme'), {});
});

test('a theme file is read as VS Code writes it, and what is not understood is said', async () => {
  const { readTheme, terminalColors, editorColors, BUILTIN, themeById, allThemes } = await import('../src/renderer/themes.mjs');
  const found = readTheme({ name: 'My Night', type: 'dark', colors: { 'editor.background': '#101010', 'terminal.ansiRed': '#ff0000', 'bad': 'nope' }, tokenColors: [{ scope: 'comment', settings: { foreground: '#666666' } }] });
  assert.strictEqual(found.theme.label, 'My Night');
  assert.strictEqual(found.theme.id, 'user:my-night');
  assert.strictEqual(found.theme.type, 'dark');
  assert.deepStrictEqual(Object.keys(found.theme.colors).sort(), ['editor.background', 'terminal.ansiRed'], 'a value that is not a colour is dropped');
  assert.strictEqual(readTheme({ colors: { 'editor.background': '#fafafa' } }).theme.type, 'light', 'with no type, the background says');
  assert.strictEqual(readTheme({ type: 'hc', colors: { 'editor.background': '#000000' } }).theme.type, 'hc-dark');
  assert.strictEqual(readTheme({ type: 'hc-light', colors: { 'editor.background': '#ffffff' } }).theme.type, 'hc-light');
  assert.match(readTheme({ include: './base.json', colors: { 'editor.background': '#000000' } }).problems[0], /includes .\/base\.json/);
  assert.match(readTheme({ tokenColors: './x.tmTheme', colors: { foreground: '#ffffff' } }).problems[0], /\.tmTheme/);
  assert.strictEqual(readTheme({}).theme, null);
  assert.strictEqual(readTheme([]).theme, null);
  assert.strictEqual(readTheme({ colors: {} , tokenColors: [] }).theme, null);
  assert.strictEqual(terminalColors({ 'terminal.ansiRed': '#ff0000', 'terminal.background': '#101010' }, 'dark').red, '#ff0000');
  assert.strictEqual(terminalColors({ 'editor.background': '#101010' }).background, '#101010');
  assert.strictEqual(terminalColors({}), null);
  assert.strictEqual(editorColors({}, 'dark').dark, true);
  assert.strictEqual(editorColors({ 'editor.background': '#fff' }, 'light').dark, false);
  // The built-in themes are complete enough to be one theme each.
  const ids = BUILTIN.map((t) => t.id);
  assert.strictEqual(new Set(ids).size, ids.length);
  for (const id of ['dark-modern', 'light-modern', 'monokai', 'solarized-dark', 'solarized-light', 'dracula', 'one-dark', 'github-dark', 'github-light', 'nord', 'hc-dark', 'hc-light']) assert.ok(themeById(id), id);
  for (const t of BUILTIN.filter((b) => !b.default)) {
    assert.ok(t.colors['editor.background'] && t.colors.foreground && t.tokenColors.length > 10, `${t.id} says what it looks like`);
    assert.match(t.type, /^(dark|light|hc-dark|hc-light)$/);
  }
  assert.strictEqual(allThemes([{ id: 'user:x' }]).at(-1).id, 'user:x');
});

test('every built-in theme gives text that can be read on every surface', async () => {
  const { BUILTIN, rolesFrom, contrast } = await import('../src/renderer/themes.mjs');
  for (const t of BUILTIN.filter((b) => !b.default)) {
    const r = rolesFrom(t.colors, t.type);
    for (const surface of ['bg', 'editorBg', 'panelBg', 'hover', 'selected']) {
      const ratio = contrast(r.fg, r[surface]);
      assert.ok(ratio >= (t.type.startsWith('hc') ? 7 : 4.5), `${t.id}: text on ${surface} is ${ratio.toFixed(1)}`);
    }
    assert.ok(contrast(r.fgMuted, r.bg) >= 3, `${t.id}: dim text`);
  }
});

test('the style sheets give a variable to every colour of the palette, and light themes fall back to light colours', () => {
  const rules = themeCss.convert('#side { background: #181818; color: #ccc; border: 1px solid #2b2b2b; }\n.x { color: #f88070; }\n@keyframes k { from { color: #181818; } }\n#b:hover { background: #0078d4 url(x.png); }\nbody { background: #1f1f1f; }');
  assert.match(rules, /body\[data-theme\] #side \{ background: var\(--t-bg, #181818\); color: var\(--t-fg, #ccc\); border: 1px solid var\(--t-border, #2b2b2b\); \}/);
  assert.doesNotMatch(rules, /\.x/, 'a colour that is not the palette is left to the sheet');
  assert.doesNotMatch(rules, /keyframes/);
  assert.doesNotMatch(rules, /url\(/, 'a declaration with an image is left alone');
  assert.match(rules, /body\[data-theme\] \{ background: var\(--t-editorBg, #1f1f1f\); \}/);
  const light = rules.split('\n').find((l) => l.startsWith('body[data-theme].light #side'));
  assert.ok(light && /--t-bg, #[\da-f]{6}\)/.test(light) && !light.includes('#181818'), 'the fallback for a light theme is the light colour');
  assert.ok(themeCss.ROLES.includes('accent') && themeCss.ROLES.length === 14);
  const real = themeCss.convert(fs.readFileSync(path.join(__dirname, '..', 'src/renderer/style.css'), 'utf8'));
  assert.ok((real.match(/var\(--t-/g) ?? []).length > 100, 'the real style sheet has many places a theme can repaint');
});

test('theme files in the folder are read, bad ones are named, and a file can be added', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'themes-'));
  const themeDir = path.join(dir, 'themes');
  fs.mkdirSync(themeDir);
  fs.writeFileSync(path.join(themeDir, 'good.json'), '{\n // a comment\n "name": "Good", "colors": {"editor.background": "#101010"},\n}');
  fs.writeFileSync(path.join(themeDir, 'broken.json'), '{ nope');
  fs.writeFileSync(path.join(themeDir, 'notes.txt'), 'ignored');
  const found = await themes.load(themeDir);
  assert.deepStrictEqual(found.themes.map((t) => t.file), ['good.json']);
  assert.deepStrictEqual(found.problems.map((p) => p.file), ['broken.json']);
  assert.deepStrictEqual(await themes.load(path.join(dir, 'missing')), { themes: [], problems: [] });
  const source = path.join(dir, 'Sunset Colors (v2).json');
  fs.writeFileSync(source, '{"name": "Sunset", "colors": {"foreground": "#ffddaa"}}');
  const name = await themes.add(themeDir, source);
  assert.strictEqual(name, 'Sunset-Colors-v2-.json', 'the name is made safe');
  assert.ok(fs.existsSync(path.join(themeDir, name)));
  fs.writeFileSync(path.join(dir, 'other.json'), '{"name": "no colours"}');
  await assert.rejects(themes.add(themeDir, path.join(dir, 'other.json')), /no "colors" or "tokenColors"/);
  fs.writeFileSync(path.join(dir, 'bad.json'), 'not json');
  await assert.rejects(themes.add(themeDir, path.join(dir, 'bad.json')), /Not a theme file/);
});
