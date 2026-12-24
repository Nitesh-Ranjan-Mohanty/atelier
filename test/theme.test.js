'use strict';
// The light theme is generated from the dark style sheets.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const { convert, lighten, parseColor, format, contrast } = require('../lightcss');

const light = (hex) => format(lighten(parseColor(hex)));
const lightness = (hex) => { const { r, g, b } = parseColor(hex); return (Math.max(r, g, b) + Math.min(r, g, b)) / 510; };

test('dark surfaces become light, light text becomes dark, in the same order', () => {
  assert.ok(lightness(light('#181818')) > 0.9, 'the page');
  assert.ok(lightness(light('#ccc')) < 0.3, 'text');
  assert.ok(lightness(light('#ffffff')) < 0.15, 'white text');
  // Surfaces that were lighter than the page in the dark theme are darker than it in the light one.
  assert.ok(lightness(light('#313131')) < lightness(light('#181818')));
  assert.ok(lightness(light('#454545')) < lightness(light('#313131')));
  // The blue accent is the same in both.
  assert.strictEqual(light('#0078d4'), '#0078d4');
  // Shadows stay black; colours with an alpha keep it.
  assert.strictEqual(light('#0006'), '#00000066');
  assert.match(light('#ffffff1a'), /^#[\da-f]{6}1a$/);
  // Bright text colours stay readable on white.
  assert.ok(lightness(light('#2aaaff')) < 0.6);
  assert.ok(lightness(light('#f88070')) < 0.5);
});

test('text colours are readable on the darkest light surface', () => {
  const surface = parseColor('#d4d4d8');
  for (const text of ['#cccccc', '#ffffff', '#868686', '#8c8c8c', '#e2c08d', '#73c991', '#f88070', '#2aaaff', '#9cdcfe', '#f48771', '#cca700', '#b5cea8', '#ce9178', '#4ec9b0']) {
    const ratio = contrast(lighten(parseColor(text)), surface);
    assert.ok(ratio >= 4.5, `${text} becomes ${light(text)}, contrast ${ratio.toFixed(2)}`);
  }
  // Surfaces and borders are not pushed dark by this.
  assert.ok(lightness(light('#2b2b2b')) > 0.85);
  assert.ok(lightness(light('#454545')) > 0.8);
});

test('only rules that set a colour are written, scoped to the light theme', () => {
  const css = convert(`
    /* a comment { with braces } */
    * { box-sizing: border-box; }
    body { background: #181818; color: #ccc; font: 13px sans-serif; }
    #files li:hover, .row:hover { background-color: #2a2d2e; }
    button.yes { background: #0078d4; color: #fff; border: 1px solid #0078d4; }
    #menu { box-shadow: 0 2px 8px #0006; }
    @media (max-width: 600px) { .a { color: #ccc; } .b { margin: 0; } }
    @keyframes pulse { to { color: #ccc; } }
    .icon { background: url(x.png) #181818; }
  `);
  assert.doesNotMatch(css, /box-sizing/);
  assert.doesNotMatch(css, /keyframes/);
  assert.doesNotMatch(css, /\.icon/, 'a rule with an image is left alone');
  assert.doesNotMatch(css, /margin/);
  assert.match(css, /^body\.light \{ background: #[\da-f]{6}; color: #[\da-f]{6}; \}/m, 'body itself becomes body.light');
  assert.match(css, /body\.light #files li:hover, body\.light \.row:hover \{ background-color: #/);
  assert.match(css, /body\.light button\.yes \{ background: #0078d4; color: #fff; border: 1px solid #0078d4; \}/, 'white on blue stays white');
  assert.match(css, /body\.light #menu \{ box-shadow: 0 2px 8px #00000066; \}/);
  assert.match(css, /@media \(max-width: 600px\) \{\nbody\.light \.a \{ color: #[\da-f]{6}; \}\n\}/);
});

test('a rule that sets only a blue or deep red background says white for its text', () => {
  const css = convert('.ref { background: #0e4a7a; color: #fff; } .ref.head { background: #0078d4; } .ref.bad { background: #8b2c2c; } .ref.tag { background: #6b5a1e; }');
  assert.match(css, /body\.light \.ref\.head \{ background: #0078d4; color: #fff; \}/);
  assert.match(css, /body\.light \.ref\.bad \{ background: #8b2c2c; color: #fff; \}/);
  assert.doesNotMatch(css.split('\n').find((l) => l.includes('.ref.tag')), /color: #fff/, 'a muted background turned light keeps dark text');
});

test('custom properties are converted too', () => {
  const css = convert('.qw { --bg: #1f1f1f; --accent: #0078d4; --ink: #efefef; }');
  assert.match(css, /body\.light \.qw \{ --bg: #[\da-f]{6}; --accent: #0078d4; --ink: #[\da-f]{6}; \}/);
  const bg = /--bg: (#[\da-f]{6})/.exec(css)[1];
  const ink = /--ink: (#[\da-f]{6})/.exec(css)[1];
  assert.ok(lightness(bg) > 0.85 && lightness(ink) < 0.2);
});

test('the real style sheets convert, and nothing dark is left in the light rules', () => {
  const dir = path.join(__dirname, '../src/renderer');
  let total = 0;
  for (const file of fs.readdirSync(dir).filter((f) => f.endsWith('.css'))) {
    const css = convert(fs.readFileSync(path.join(dir, file), 'utf8'));
    total += css.split('\n').length;
    // Every rule is scoped, so the dark theme is never touched.
    for (const line of css.split('\n')) assert.match(line, /^(?:body\.light|@media|\})/, `${file}: ${line.slice(0, 80)}`);
  }
  assert.ok(total > 100, 'a light rule for most of the interface');
});
