'use strict';
// The editor features VS Code has that come from settings and the status line, in the real app:
// quick open, go to line, going back, text commands, bracket colours, whitespace, rulers, relative
// line numbers, sticky scroll, status line pickers, encodings, large files and saving as settings say.
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const launchApp = require('./launch');

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ce-vscode-editor-'));
const root = path.join(tmp, 'project');
const file = (name) => path.join(root, name);
const step = (text) => console.log('-', text);
const card = (page, name) => page.locator('.card', { has: page.locator(`.title[title="${name}"]`) });
const palette = async (page, command) => {
  await page.keyboard.press('Control+Shift+P');
  await page.locator('#palette input').fill(command);
  await page.keyboard.press('Enter');
};
const open = async (page, name) => {
  await page.keyboard.press('Control+Shift+E');
  await page.click(`#files li[data-path="${name}"]`);
  await card(page, name).waitFor();
  return card(page, name);
};
const text = (page, name) => card(page, name).locator('.cm-content').innerText();
const position = (page, name) => card(page, name).locator('[data-status=position]').textContent();
const stop = (app) => { try { app.process().kill('SIGKILL'); } catch { /* already closed */ } };
const pick = (page, label) => page.locator('dialog.ask:not(#quickopen) li', { hasText: label }).first().click();

(async () => {
  fs.mkdirSync(root);
  fs.mkdirSync(path.join(root, 'nested/deep'), { recursive: true });
  fs.mkdirSync(path.join(tmp, 'data'));
  fs.writeFileSync(path.join(tmp, 'data', 'settings.json'), JSON.stringify({
    'editor.lineNumbers': 'relative',
    'editor.rulers': ['40'],
    'editor.renderWhitespace': 'all',
    'editor.stickyScroll': true,
    'files.trimTrailingWhitespace': true,
    'files.insertFinalNewline': true,
    'editor.cursorStyle': 'block',
    'quality.enabled': false,
  }));
  fs.writeFileSync(file('a.js'), 'one\ntwo\nthree\nfour\nfive\n');
  fs.writeFileSync(file('b.js'), 'bee\n');
  fs.writeFileSync(file('nested/deep/target.js'), 'export const target = 1;\n');
  fs.writeFileSync(file('sort.txt'), 'pear\napple\nbanana\n');
  fs.writeFileSync(file('case.txt'), 'hello world\nsecond line\nthird line\n');
  fs.writeFileSync(file('legacy.txt'), Buffer.from([0x63, 0x61, 0x66, 0xe9, 0x0a]));
  fs.writeFileSync(file('trail.txt'), 'a  \nb\t\nc');
  fs.writeFileSync(file('ws.txt'), 'a  b\n\tc \n');
  const nest = ['function f() {', ...Array.from({ length: 60 }, (_, i) => `  const v${i} = [${i}, (${i}), {k: "(not a bracket)"}];`), '}', ''];
  fs.writeFileSync(file('nest.js'), nest.join('\n'));
  fs.writeFileSync(file('big.txt'), Array.from({ length: 220000 }, (_, i) => `line ${i}`).join('\n'));
  fs.writeFileSync(file('crlf.txt'), 'one\ntwo\n');
  fs.writeFileSync(file('links.txt'), 'see http://127.0.0.1:9/page, then go on\n');
  fs.writeFileSync(file('tags.html'), '<div><p>hi</p></div>\n');
  fs.mkdirSync(path.join(tmp, 'data/snippets'));
  fs.writeFileSync(path.join(tmp, 'data/snippets/javascript.json'), '{\n  // mine\n  "Log it": { "prefix": ["mylog", "ml"], "body": ["// $TM_FILENAME_BASE", "console.log(\'$1\');"], "description": "my log" },\n}\n');

  const app = await launchApp({ args: [root, `--user-data-dir=${tmp}/data`], env: { XDG_DATA_HOME: `${tmp}/xdg` } });
  // What the main process complains about (apart from the graphics noise of a headless run) is part of the result.
  app.process().stderr.on('data', (d) => { for (const line of String(d).split('\n')) if (line.trim() && !/EGL|gpu|GPU|viz_main|GLContext|dbus|ozone|vaapi|Fontconfig/i.test(line)) console.log('main:', line.slice(0, 300)); });
  const page = await app.firstWindow();
  page.setDefaultTimeout(30000);
  page.on('pageerror', (e) => { console.error('page error:', e); process.exitCode = 1; });
  page.on('crash', () => console.error('the page crashed'));
  page.on('close', () => console.error('the page closed', new Date().toISOString()));
  page.on('console', (m) => { if (m.type() === 'error') console.error('page console error:', m.text().slice(0, 300)); });
  try {
    await page.waitForSelector('#files li');

    step('quick open finds a file by a few letters and opens it');
    await page.keyboard.press('Control+p');
    await page.locator('#quickopen input').fill('target');
    await page.locator('#quickopen li', { hasText: 'target.js' }).first().waitFor();
    assert.match(await page.locator('#quickopen li').first().textContent(), /target\.js/);
    await page.keyboard.press('Enter');
    await card(page, 'nested/deep/target.js').waitFor();

    step('with nothing typed, the files used last come first');
    await open(page, 'a.js');
    await page.keyboard.press('Control+p');
    await page.locator('#quickopen li').first().waitFor();
    assert.match(await page.locator('#quickopen li').first().textContent(), /a\.js/, 'the one used last');
    assert.match(await page.locator('#quickopen li').nth(1).textContent(), /target\.js/);
    await page.keyboard.press('Escape');

    step('file:line opens a file at that line, and :line goes to a line in the file in front');
    await page.keyboard.press('Control+p');
    await page.locator('#quickopen input').fill('b.js:1');
    await page.keyboard.press('Enter');
    await card(page, 'b.js').waitFor();
    await page.keyboard.press('Control+g');
    assert.strictEqual(await page.locator('#quickopen input').inputValue(), ':', 'Ctrl+G starts a line number');
    await page.keyboard.press('Escape');
    await open(page, 'a.js');
    await page.keyboard.press('Control+g');
    await page.locator('#quickopen input').fill(':4');
    assert.match(await page.locator('#quickopen li.hint').textContent(), /line 4/);
    await page.keyboard.press('Enter');
    await page.waitForFunction(() => [...document.querySelectorAll('[data-status=position]')].some((n) => n.textContent.includes('Ln 4')));
    assert.match(await position(page, 'a.js'), /Ln 4, Col 1/);

    step('> in quick open turns into the command palette');
    await page.keyboard.press('Control+p');
    await page.locator('#quickopen input').fill('>sort lines');
    await page.keyboard.press('Enter');
    await page.locator('#palette[open] li', { hasText: 'Sort lines ascending' }).first().waitFor();
    await page.keyboard.press('Escape');

    step('text commands: sort, upper case, delete line (and Ctrl+Shift+K still opens Kubernetes outside an editor)');
    await open(page, 'sort.txt');
    await card(page, 'sort.txt').locator('.cm-content').click();
    await palette(page, 'Sort lines ascending');
    await page.waitForFunction(() => [...document.querySelectorAll('.card.code')].some((c) => c.querySelector('.title[title="sort.txt"]') && c.querySelector('.cm-content').innerText.startsWith('apple')));
    assert.strictEqual((await text(page, 'sort.txt')).trim().replace(/\n+/g, ','), 'apple,banana,pear');
    await open(page, 'case.txt');
    await card(page, 'case.txt').locator('.cm-content').click();
    await page.keyboard.press('Control+Home');
    await page.keyboard.press('ArrowRight');
    await palette(page, 'Transform to uppercase');
    await page.waitForFunction(() => [...document.querySelectorAll('.card.code')].some((c) => c.querySelector('.title[title="case.txt"]') && c.querySelector('.cm-content').innerText.startsWith('HELLO')));
    await page.keyboard.press('Control+Shift+K');
    await page.waitForFunction(() => ![...document.querySelectorAll('.card.code')].find((c) => c.querySelector('.title[title="case.txt"]'))?.querySelector('.cm-content').innerText.includes('HELLO'));
    assert.strictEqual(await page.locator('.card.tool-kube').count(), 0, 'in an editor the key deletes the line');
    await page.keyboard.press('Control+Shift+E');
    await page.locator('#files').focus();
    await page.keyboard.press('Control+Shift+K');
    await page.locator('.card.tool-kube').waitFor();
    await page.locator('.card.tool-kube header button[title="Close"]').click();

    step('going back returns to the earlier place, and forward comes again');
    await open(page, 'a.js');
    await card(page, 'a.js').locator('.cm-content').click();
    await open(page, 'b.js');
    await card(page, 'b.js').locator('.cm-content').click();
    await palette(page, 'Go back');
    await page.waitForFunction(() => document.activeElement?.closest('.card')?.querySelector('.title')?.title === 'a.js', null, { timeout: 8000 });
    await palette(page, 'Go forward');
    await page.waitForFunction(() => document.activeElement?.closest('.card')?.querySelector('.title')?.title === 'b.js', null, { timeout: 8000 });

    step('bracket pairs are coloured by depth, and brackets in strings are not brackets');
    const nestCard = await open(page, 'nest.js');
    await nestCard.locator('.cm-bracket-0').first().waitFor();
    assert.ok((await nestCard.locator('.cm-bracket-1').count()) > 0, 'a second level');
    assert.ok((await nestCard.locator('.cm-bracket-2').count()) > 0, 'a third level');
    assert.strictEqual(await nestCard.locator('.cm-bracket-bad').count(), 0, 'every bracket in the strings was skipped');

    step('relative line numbers, a ruler and visible whitespace come from settings');
    assert.ok((await nestCard.locator('.cm-relativeNumbers .cm-gutterElement').count()) > 3, 'the relative gutter is drawn');
    assert.match(await nestCard.locator('.cm-content').evaluate((n) => getComputedStyle(n).backgroundImage), /linear-gradient/, 'the ruler');
    const ws = await open(page, 'ws.txt');
    await ws.locator('.cm-ws-space').first().waitFor();
    assert.ok((await ws.locator('.cm-ws-tab').count()) >= 1, 'a tab is marked');
    assert.strictEqual(await ws.locator('.cm-cursor').count() > 0 ? await ws.locator('.cm-cursor').first().evaluate((n) => getComputedStyle(n).borderLeftStyle) : 'none', 'none', 'the cursor is a block, so it has no left border');

    step('sticky scroll pins the function you are inside');
    await nestCard.locator('.cm-scroller').evaluate((n) => { n.scrollTop = n.scrollHeight; });
    await nestCard.locator('.cm-sticky div', { hasText: 'function f' }).waitFor();

    step('Alt+Z wraps long lines');
    await open(page, 'nest.js'); // flies back to the card
    await nestCard.locator('.cm-content').click();
    assert.strictEqual(await nestCard.locator('.cm-lineWrapping').count(), 0);
    await page.keyboard.press('Alt+z');
    await nestCard.locator('.cm-lineWrapping').waitFor();
    await page.keyboard.press('Alt+z');
    await nestCard.locator('.cm-lineWrapping').waitFor({ state: 'detached' });

    step('the status line: indentation can be changed, and Tab then inserts what was chosen');
    await nestCard.locator('[data-status=indentation]').click();
    await pick(page, 'Indent using tabs');
    await pick(page, '4');
    await page.waitForFunction(() => [...document.querySelectorAll('[data-status=indentation]')].some((n) => n.textContent === 'Tab Size: 4'));
    await nestCard.locator('.cm-content').click();
    await page.keyboard.press('Control+End');
    await page.keyboard.press('Enter');
    await page.keyboard.press('Tab');
    await page.keyboard.type('x');
    assert.match(await text(page, 'nest.js'), /\n\tx\s*$/, 'a tab character');

    step('the status line: line endings, saved as chosen');
    const crlf = await open(page, 'crlf.txt');
    assert.strictEqual(await crlf.locator('[data-status=eol]').textContent(), 'LF');
    await crlf.locator('[data-status=eol]').click();
    await pick(page, 'CRLF');
    await page.waitForFunction(() => document.querySelector('.card.dirty .title[title="crlf.txt"]'));
    await page.keyboard.press('Control+s');
    await page.waitForFunction(() => document.getElementById('status').textContent.includes('Saved crlf.txt'));
    assert.strictEqual(fs.readFileSync(file('crlf.txt'), 'utf8'), 'one\r\ntwo\r\n');

    step('the status line: language mode, for one file');
    const plain = await open(page, 'case.txt');
    assert.match(await plain.locator('[data-status=language]').textContent(), /Plain Text/);
    await plain.locator('[data-status=language]').click();
    await pick(page, 'JSON');
    await pick(page, 'Only this file');
    await page.waitForFunction(() => [...document.querySelectorAll('[data-status=language]')].some((n) => n.textContent === 'JSON'));

    step('a file in an old code page opens as itself and is saved the same way');
    const legacy = await open(page, 'legacy.txt');
    assert.strictEqual(await legacy.locator('[data-status=encoding]').textContent(), 'Western (Windows 1252)');
    assert.match(await text(page, 'legacy.txt'), /café/);
    await legacy.locator('.cm-content').click();
    await page.keyboard.press('Control+End');
    await page.keyboard.type('é');
    await page.keyboard.press('Control+s');
    await page.waitForFunction(() => document.getElementById('status').textContent.includes('Saved legacy.txt'));
    assert.deepStrictEqual([...fs.readFileSync(file('legacy.txt'))].slice(0, 5), [0x63, 0x61, 0x66, 0xe9, 0x0a], 'still one byte for é');
    await legacy.locator('[data-status=encoding]').click();
    await pick(page, 'Reopen with encoding');
    await pick(page, 'Cyrillic (Windows 1251)');
    await page.waitForFunction(() => [...document.querySelectorAll('[data-status=encoding]')].some((n) => n.textContent.includes('1251')));
    assert.match(await text(page, 'legacy.txt'), /caf[ий]/i, 'the same byte, read as another code page');

    step('saving trims spaces at line ends and ends the file with a line break, as settings say');
    const trail = await open(page, 'trail.txt');
    await trail.locator('.cm-content').click();
    await page.keyboard.press('Control+End');
    await page.keyboard.type('X');
    await page.keyboard.press('Control+s');
    await page.waitForFunction(() => document.getElementById('status').textContent.includes('Saved trail.txt'));
    assert.strictEqual(fs.readFileSync(file('trail.txt'), 'utf8'), 'a\nb\ncX\n');

    step('the person\'s own snippets are offered while typing, with variables filled in');
    await palette(page, 'Configure user snippets');
    await page.locator('dialog.ask:not(#quickopen) li', { hasText: 'javascript' }).first().click();
    await card(page, 'user:snippets/javascript.json').waitFor();
    assert.match(await text(page, 'user:snippets/javascript.json'), /Log it/, 'the file in the settings folder opens in an editor');
    const js = await open(page, 'b.js');
    await js.locator('.cm-content').click();
    await page.keyboard.press('Control+End');
    await page.keyboard.type('mylo');
    await page.locator('.cm-tooltip-autocomplete li', { hasText: 'mylog' }).first().waitFor();
    await page.keyboard.press('Enter');
    await page.waitForFunction(() => [...document.querySelectorAll('.card.code')].some((c) => c.querySelector('.title[title="b.js"]') && c.querySelector('.cm-content').innerText.includes('// b')));
    assert.match(await text(page, 'b.js'), /\/\/ b\s*\n\s*console\.log\(''\);/, 'the file name was put in, and the cursor is inside the quotes');
    await page.keyboard.type('hello');
    assert.match(await text(page, 'b.js'), /console\.log\('hello'\)/);
    await palette(page, 'Insert snippet');
    await page.locator('dialog.ask:not(#quickopen) li', { hasText: 'ml' }).first().waitFor();
    await page.keyboard.press('Escape');

    step('renaming a tag renames the other one, Emmet wraps a selection, and a tag can be removed with its content kept');
    const tags = await open(page, 'tags.html');
    await tags.locator('.cm-content').click();
    await page.keyboard.press('Control+Home');
    for (let i = 0; i < 7; i++) await page.keyboard.press('ArrowRight');
    await page.keyboard.type('x');
    await page.waitForFunction(() => [...document.querySelectorAll('.card.code')].some((c) => c.querySelector('.title[title="tags.html"]') && c.querySelector('.cm-content').innerText.includes('</px>')));
    assert.match(await text(page, 'tags.html'), /<div><px>hi<\/px><\/div>/);
    await page.keyboard.press('ArrowRight');
    await page.keyboard.press('Shift+ArrowRight');
    await page.keyboard.press('Shift+ArrowRight');
    await palette(page, 'Wrap with abbreviation');
    await page.locator('dialog.ask:not(#quickopen) input').fill('b');
    await page.keyboard.press('Enter');
    await page.waitForFunction(() => [...document.querySelectorAll('.card.code')].some((c) => c.querySelector('.title[title="tags.html"]') && c.querySelector('.cm-content').innerText.includes('<b>hi</b>')));
    for (let i = 0; i < 4; i++) await page.keyboard.press('ArrowLeft'); // inside the b, before its closing tag
    await palette(page, 'Emmet: Remove tag');
    await page.waitForFunction(() => ![...document.querySelectorAll('.card.code')].find((c) => c.querySelector('.title[title="tags.html"]'))?.querySelector('.cm-content').innerText.includes('<b>'));
    assert.match(await text(page, 'tags.html'), /<div><px>hi<\/px><\/div>/, 'the b around hi is gone, hi stays');

    step('a web address is a link: Ctrl+click opens it in a browser card');
    const links = await open(page, 'links.txt');
    await links.locator('.cm-url').waitFor();
    assert.strictEqual(await page.locator('.card webview').count(), 0);
    await links.locator('.cm-url').click({ modifiers: ['Control'] });
    await page.locator('.card webview').waitFor({ state: 'attached' });
    assert.match(await page.locator('.card header input').first().inputValue(), /127\.0\.0\.1:9\/page$/, 'without the comma after it');

    step('a file over 1 MB opens, as a large file with the slow features off');
    const big = await open(page, 'big.txt');
    await big.locator('.cm-content').waitFor();
    assert.match(await big.locator('[data-status=language]').textContent(), /Large file/);
    assert.match(await page.locator('#status').textContent(), /big\.txt is large/);
    assert.strictEqual(await big.locator('.cm-minimap-gutter, .cm-minimap-overlay').count(), 0);
    await page.waitForTimeout(6000); // the window stays up
    assert.strictEqual(await page.locator('#status').count(), 1);

    // Files with unsaved edits make the window ask before it closes; say yes.
    await page.evaluate(() => window.api.closeConfirmed()).catch(() => {});
    await Promise.race([app.close(), new Promise((ok) => setTimeout(ok, 10000))]);
    stop(app);
    console.log('e2e passed');
  } catch (err) {
    // A failed step can leave close() waiting for ever; say what failed, then stop the app by force.
    console.error(err);
    stop(app);
    process.exit(1);
  }
})();
