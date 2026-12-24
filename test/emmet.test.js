'use strict';
const test = require('node:test');
const assert = require('node:assert');

test('markup abbreviations expand into nested elements with places to type', async () => {
  const { expandMarkup } = await import('../src/renderer/emmet.mjs');
  assert.strictEqual(expandMarkup('div'), '<div>${1}</div>');
  assert.strictEqual(expandMarkup('div#app.container.wide'), '<div id="app" class="container wide">${1}</div>');
  assert.strictEqual(expandMarkup('.box'), '<div class="box">${1}</div>', 'a bare class means a div');
  assert.strictEqual(expandMarkup('ul>li*3'), '<ul>\n  <li>${1}</li>\n  <li>${2}</li>\n  <li>${3}</li>\n</ul>');
  assert.strictEqual(expandMarkup('li.item$*2'), '<li class="item1">${1}</li>\n<li class="item2">${2}</li>');
  assert.strictEqual(expandMarkup('h1{Hello}+p{World}'), '<h1>Hello</h1>\n<p>World</p>');
  assert.strictEqual(expandMarkup('nav>ul>li>a{Home}^^^footer'), '<nav>\n  <ul>\n    <li>\n      <a href="${1}">Home</a>\n    </li>\n  </ul>\n</nav>\n<footer>${2}</footer>', 'each ^ climbs one level');
  assert.strictEqual(expandMarkup('nav>ul>li>a{Home}^^footer'), '<nav>\n  <ul>\n    <li>\n      <a href="${1}">Home</a>\n    </li>\n  </ul>\n  <footer>${2}</footer>\n</nav>');
  assert.strictEqual(expandMarkup('a[href=/x target=_blank]{go}'), '<a href="/x" target="_blank">go</a>');
  assert.strictEqual(expandMarkup('img'), '<img src="${1}" alt="${2}">');
  assert.strictEqual(expandMarkup('input[name=q]'), '<input name="q" type="text">');
  assert.strictEqual(expandMarkup('table>tr>td*2'), '<table>\n  <tr>\n    <td>${1}</td>\n    <td>${2}</td>\n  </tr>\n</table>');
  assert.strictEqual(expandMarkup('ul>.row*2'), '<ul>\n  <li class="row">${1}</li>\n  <li class="row">${2}</li>\n</ul>', 'a list holds list items');
  assert.strictEqual(expandMarkup('(dt+dd)*2'), '<dt>${1}</dt>\n<dd>${2}</dd>\n<dt>${3}</dt>\n<dd>${4}</dd>');
  assert.strictEqual(expandMarkup('div.a', { jsx: true }), '<div className="a">${1}</div>');
  assert.strictEqual(expandMarkup('br', { jsx: true }), '<br />');
});

test('text that is not an abbreviation is left alone, and braces in text cannot break the template', async () => {
  const { expandMarkup } = await import('../src/renderer/emmet.mjs');
  for (const text of ['', 'hello', 'foo', 'x = 1', 'ul>', '>li', 'div*0', 'div*1000', 'ul>(li', 'a b']) assert.strictEqual(expandMarkup(text), null, text);
  assert.strictEqual(expandMarkup('p{hi there}'), '<p>hi there</p>');
  assert.strictEqual(expandMarkup('p{a\\c}'), '<p>a\\\\c</p>', 'a backslash must not escape the next template character');
});

test('CSS abbreviations', async () => {
  const { expandCss } = await import('../src/renderer/emmet.mjs');
  assert.strictEqual(expandCss('p10'), 'padding: 10px;');
  assert.strictEqual(expandCss('m10-20'), 'margin: 10px 20px;');
  assert.strictEqual(expandCss('mt-4'), 'margin-top: -4px;');
  assert.strictEqual(expandCss('w100p'), 'width: 100%;');
  assert.strictEqual(expandCss('fz1.5r'), 'font-size: 1.5rem;');
  assert.strictEqual(expandCss('z10'), 'z-index: 10;');
  assert.strictEqual(expandCss('m0'), 'margin: 0;');
  assert.strictEqual(expandCss('d:f'), 'display: flex;');
  assert.strictEqual(expandCss('jc:sb'), 'justify-content: space-between;');
  assert.strictEqual(expandCss('df'), 'display: flex;');
  assert.strictEqual(expandCss('nonsense'), null);
  assert.strictEqual(expandCss('zz5'), null);
});

test('the abbreviation before the cursor is found after spaces and closed tags', async () => {
  const { abbreviationBefore } = await import('../src/renderer/emmet.mjs');
  assert.deepStrictEqual(abbreviationBefore('ul>li*3', 7), { text: 'ul>li*3', from: 0 });
  assert.deepStrictEqual(abbreviationBefore('  div.a', 7), { text: 'div.a', from: 2 });
  assert.deepStrictEqual(abbreviationBefore('<p>ul>li', 8), { text: 'ul>li', from: 3 });
  assert.deepStrictEqual(abbreviationBefore('p{hi there}', 11), { text: 'p{hi there}', from: 0 }, 'spaces are allowed inside braces');
  assert.strictEqual(abbreviationBefore('   ', 3), null);
});
