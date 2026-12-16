'use strict';
// Drives the real app: needs a display (WSLg is enough).
const assert = require('node:assert');
const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const { _electron } = require('playwright-core');

(async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ce-e2e-'));
  const root = path.join(tmp, 'project');
  fs.mkdirSync(path.join(root, 'lib', 'deep'), { recursive: true });
  fs.writeFileSync(path.join(root, 'lib', 'deep', 'thing.ts'), 'export const thing = 1;\n');
  require('node:child_process').execFileSync('git', ['init', '-q'], { cwd: root });
  fs.writeFileSync(path.join(root, 'main.js'), "import { hi } from './hello.js';\nhi();\n");
  fs.writeFileSync(path.join(root, 'hello.js'), "export const hi = () => console.log('hi');\n");
  const server = http.createServer((_q, r) => r.end('<title>preview ok</title><h1>preview ok</h1><div style="height:3000px"></div>'));
  await new Promise((ok) => server.listen(0, '127.0.0.1', ok));

  const launch = async () => {
    const app = await _electron.launch({
      executablePath: require('electron'),
      args: ['.', root, `--user-data-dir=${tmp}/data`],
      cwd: path.join(__dirname, '..'),
      env: { ...process.env, XDG_DATA_HOME: `${tmp}/xdg` }, // trash stays in the temp folder
    });
    const page = await app.firstWindow();
    page.on('pageerror', (e) => { console.error('page error:', e); process.exitCode = 1; });
    page.on('console', (m) => m.type() === 'error' && console.error('console:', m.text()));
    await page.waitForSelector('#files li');
    return { app, page };
  };

  let { app, page } = await launch();
  await page.click('#files li[data-path="main.js"]');
  await page.click('#files li[data-path="hello.js"]');
  await page.waitForSelector('#links path[data-link="main.js > hello.js"]', { state: 'attached' });
  await page.click('#tidy');

  await page.click('#add-browser');
  const address = page.locator('.card header input[placeholder="localhost:5173"]');
  await address.fill(`127.0.0.1:${server.address().port}`);
  await address.press('Enter');
  await page.waitForFunction(() => document.querySelector('webview').getTitle() === 'preview ok');
  await page.click('#tidy');

  await page.waitForTimeout(500);
  const bar = await page.evaluate(() => document.querySelector('webview').executeJavaScript('innerWidth - document.documentElement.clientWidth'));
  assert.strictEqual(bar, 10, 'preview scrollbar is thin');

  // Zoom out, then click the end of line 2: the caret must land there despite the CSS scale.
  await page.mouse.move(700, 500);
  await page.keyboard.down('Control');
  await page.mouse.wheel(0, 250);
  await page.keyboard.up('Control');
  await page.waitForTimeout(300);
  console.log('zoom', await page.textContent('#zoom'));
  const main = page.locator('.card', { has: page.locator('.title[title="main.js"]') });
  const line = main.locator('.cm-line').nth(1);
  const box = await line.boundingBox();
  await page.mouse.click(box.x + box.width - 3, box.y + box.height / 2);
  await page.keyboard.type('//ok');
  assert.strictEqual(await line.textContent(), 'hi();//ok');
  await page.keyboard.press('Control+s');
  await page.waitForFunction(() => document.getElementById('status').textContent === 'Saved main.js');
  assert.match(await main.locator('footer').textContent(), /^Ln 2, Col \d+.*LF.*JavaScript$/);
  assert.match(fs.readFileSync(path.join(root, 'main.js'), 'utf8'), /hi\(\);\/\/ok/);

  // An edit made outside the app shows up.
  fs.writeFileSync(path.join(root, 'hello.js'), 'export const hi = () => 42;\n');
  await page.waitForFunction(() => document.body.textContent.includes('=> 42'), null, { timeout: 8000 });

  await page.waitForTimeout(800);
  await page.screenshot({ path: path.join(__dirname, '..', 'dist', 'smoke.png') });
  await app.close();

  ({ app, page } = await launch());
  await page.waitForFunction(() => document.querySelectorAll('.card').length === 3);
  await page.waitForSelector('#links path', { state: 'attached' });

  const row = (p) => page.locator(`#files li[data-path="${p}"]`);
  const exists = (p) => fs.existsSync(path.join(root, p));
  await row('lib').click();
  await row('lib/deep').click();
  await row('lib/deep/thing.ts').click();
  await page.waitForSelector('.title[title="lib/deep/thing.ts"]');
  assert.strictEqual(await row('lib/deep/thing.ts').locator('.badge').textContent(), 'U');

  // Keyboard: rename the open file; its card follows.
  await page.focus('#files');
  await page.keyboard.press('F2');
  await page.locator('#files input').fill('other.ts');
  await page.keyboard.press('Enter');
  await page.waitForSelector('.title[title="lib/deep/other.ts"]');
  assert.ok(exists('lib/deep/other.ts') && !exists('lib/deep/thing.ts'));

  await row('lib').click({ button: 'right' });
  await page.click('#menu li:has-text("New file")');
  await page.locator('#files input').fill('made.js');
  await page.keyboard.press('Enter');
  await page.waitForSelector('.title[title="lib/made.js"]');
  assert.ok(exists('lib/made.js'));

  await page.click('#collapse');
  assert.strictEqual(await row('lib/deep').count(), 0);
  await page.fill('#filter', 'othts');
  await row('lib/deep/other.ts').waitFor();
  await page.fill('#filter', '');
  await row('lib').click();
  assert.ok(await page.evaluate(() => [...document.images].every((i) => i.complete && i.naturalWidth)), 'icons load');
  assert.ok(await page.evaluate(() => document.fonts.check('16px codicon')), 'codicon font loads');
  fs.writeFileSync(path.join(root, 'long.js'), `// ${'long '.repeat(100)}\n`.repeat(200));
  for (let i = 0; i < 60; i++) fs.writeFileSync(path.join(root, `z${i}.js`), '');
  await page.click('#refresh');
  await row('long.js').click();
  await page.waitForSelector('.title[title="long.js"]');
  const widths = await page.evaluate(() => {
    const scroller = [...document.querySelectorAll('.card')].at(-1).querySelector('.cm-scroller');
    return [document.getElementById('files'), scroller].map((n) => n.offsetWidth - n.clientWidth);
  });
  assert.deepStrictEqual(widths, [10, 10], 'thin scrollbars in explorer and editor');
  await page.click('#fit');
  await page.waitForTimeout(500);
  await page.screenshot({ path: path.join(__dirname, '..', 'dist', 'scrollbars.png') });
  // Maximize, check the editor chrome, search, and restore.
  fs.writeFileSync(path.join(root, 'crlf.go'), 'package x\r\n\r\nfunc f() {\r\n\treturn\r\n}\r\n');
  await page.click('#refresh');
  await row('crlf.go').click();
  const card = page.locator('.card', { has: page.locator('.title[title="crlf.go"]') });
  await card.waitFor();
  const before = await card.evaluate((n) => n.style.cssText.replace(/z-index: \d+;/, ''));
  await card.locator('.maximize').click();
  assert.strictEqual(await page.textContent('#zoom'), '100%');
  assert.match(await card.locator('footer').textContent(), /Tab Size: 4.*CRLF.*Go/);
  await card.locator('.cm-line').first().click();
  await page.keyboard.press('End');
  await page.keyboard.type('y');
  await card.locator('.tab-close .codicon-circle-filled').waitFor();
  await page.keyboard.press('Control+s');
  await page.waitForFunction(() => document.getElementById('status').textContent === 'Saved crlf.go');
  assert.strictEqual(fs.readFileSync(path.join(root, 'crlf.go'), 'utf8'), 'package xy\r\n\r\nfunc f() {\r\n\treturn\r\n}\r\n', 'line endings kept');
  await page.keyboard.press('Control+f');
  await card.locator('.cm-search').waitFor();
  await page.waitForTimeout(500);
  const over = () => card.locator('.cm-scroller').evaluate((n) => n.scrollHeight - n.clientHeight);
  assert.strictEqual(await over(), 0, 'no false scrollbar with the find box open');
  await page.screenshot({ path: path.join(__dirname, '..', 'dist', 'editor.png') });
  await card.locator('.maximize').click();
  assert.strictEqual(await card.evaluate((n) => n.style.cssText.replace(/z-index: \d+;/, '')), before, 'restored');

  await row('lib/made.js').click();
  // A real shell in the opened folder; its links open as preview cards.
  await page.keyboard.press('Control+Backquote');
  await page.waitForSelector('.term-tab');
  const screen = () => page.locator('.term:not([hidden]) .xterm-rows').textContent();
  const until = (text) => page.waitForFunction(
    (t) => document.querySelector('.term:not([hidden]) .xterm-rows')?.textContent.includes(t), text, { timeout: 15000 });
  await page.keyboard.type('echo $((6*7)) > made-by-shell.txt; pwd; echo "p=[$npm_config_prefix$npm_lifecycle_event]"\n');
  await until('p=[]');
  await row('made-by-shell.txt').waitFor({ timeout: 10000 });
  assert.strictEqual(fs.readFileSync(path.join(root, 'made-by-shell.txt'), 'utf8'), '42\n');
  assert.ok((await screen()).includes(path.basename(root)));
  await page.click('#term-new');
  await page.waitForFunction(() => document.querySelectorAll('.term-tab').length === 2);
  await page.keyboard.type('exit\n');
  await page.waitForFunction(() => document.querySelectorAll('.term-tab').length === 1);
  await page.keyboard.type(`clear; echo http://127.0.0.1:${server.address().port}/from-shell\n`);
  await until('/from-shell');
  await page.waitForTimeout(500);
  await page.screenshot({ path: path.join(__dirname, '..', 'dist', 'terminal.png') });
  const cards = await page.locator('.card').count();
  const link = page.locator('.term:not([hidden]) .xterm-rows > div', { hasText: /^http.*from-shell/ }).first();
  const spot = await link.boundingBox();
  await page.mouse.move(spot.x + 40, spot.y + spot.height / 2);
  await page.waitForTimeout(300);
  await page.mouse.click(spot.x + 40, spot.y + spot.height / 2);
  await page.waitForFunction((n) => document.querySelectorAll('.card').length === n + 1, cards);
  await page.keyboard.press('Control+Backquote');
  await page.waitForSelector('#panel', { state: 'hidden' });

  // Open editors lists every card, jumps to one, and closes it.
  const listed = page.locator('#open-list li');
  const total = await page.locator('.card').count();
  assert.strictEqual(await listed.count(), total);
  await page.click('#fit');
  await page.locator('#open-list li[data-card="main.js"]').click();
  assert.strictEqual(await page.textContent('#zoom'), '100%');
  const centred = await page.evaluate(() => {
    const view = document.getElementById('viewport').getBoundingClientRect();
    const card = [...document.querySelectorAll('.card')].find((c) => c.querySelector('.title[title="main.js"]')).getBoundingClientRect();
    return Math.abs(card.x + card.width / 2 - (view.x + view.width / 2));
  });
  assert.ok(centred < 2, 'jumped card is centred');
  await page.screenshot({ path: path.join(__dirname, '..', 'dist', 'openlist.png') });
  await page.locator('#open-list li[data-card="main.js"]').hover();
  await page.click('#open-list li[data-card="main.js"] button');
  assert.strictEqual(await listed.count(), total - 1);
  await page.click('#toggle-open');
  assert.ok(await page.locator('#open-list').isHidden());
  await page.click('#toggle-open');

  // A terminal card: move a running shell between panel and canvas, and select text while zoomed.
  await page.keyboard.press('Control+Backquote');
  await page.waitForSelector('#panel .term-tab');
  await page.keyboard.type('export KEEP=alive; clear\n');
  await page.click('#panel .term-tab .float');
  const shell = page.locator('.card.shell');
  const shows = (where, text) => page.waitForFunction(
    ([w, t]) => document.querySelector(`${w} .xterm-rows`)?.textContent.includes(t), [where, text], { timeout: 15000 });
  await shell.locator('.xterm').waitFor();
  await page.keyboard.type('clear; echo still-$KEEP\n');
  await shows('.card.shell', 'still-alive');
  await page.mouse.move(900, 100);
  await page.keyboard.down('Control');
  await page.mouse.wheel(0, 300);
  await page.keyboard.up('Control');
  await page.waitForTimeout(500);
  console.log('terminal zoom', await page.textContent('#zoom'));
  const saved = await app.evaluate(({ clipboard }) => clipboard.readText());
  const output = shell.locator('.xterm-rows > div', { hasText: /^still-alive/ }).first();
  const at = await output.boundingBox();
  const zoom = parseInt(await page.textContent('#zoom'), 10) / 100;
  await page.mouse.dblclick(at.x + 20 * zoom, at.y + at.height / 2);
  await page.keyboard.press('Control+Shift+C');
  await page.waitForTimeout(300);
  const copied = await app.evaluate(({ clipboard }) => clipboard.readText());
  await app.evaluate(({ clipboard }, text) => clipboard.writeText(text), saved);
  assert.strictEqual(copied, 'still-alive', 'selection lands on the word under the pointer');
  await shell.locator('.maximize').click();
  await page.waitForTimeout(500);
  await page.screenshot({ path: path.join(__dirname, '..', 'dist', 'float.png') });
  await shell.locator('.dock').click();
  await page.waitForSelector('#panel .term-tab');
  assert.strictEqual(await shell.count(), 0);
  await page.locator('#panel .term:not([hidden]) .xterm').click();
  await page.keyboard.type('clear; echo back-$KEEP\n');
  await shows('#panel .term:not([hidden])', 'back-alive');
  await page.click('#panel .term-tab button[title="Kill terminal"]');
  await page.waitForSelector('#panel', { state: 'hidden' });
  await page.click('#add-terminal');
  await shell.locator('.xterm').waitFor();
  await page.keyboard.type('exit\n');
  await page.waitForFunction(() => !document.querySelector('.card.shell'));
  await page.click('#add-terminal');
  await shell.locator('.xterm').waitFor();
  await page.waitForTimeout(800);

  await row('lib').click({ button: 'right' });
  await page.screenshot({ path: path.join(__dirname, '..', 'dist', 'explorer.png') });
  await page.keyboard.press('Escape');

  page.once('dialog', (d) => d.accept());
  await row('lib').click({ button: 'right' });
  await page.click('#menu li:has-text("Move to trash")');
  await page.waitForFunction(() => !document.querySelector('.title[title^="lib/"]'));
  assert.ok(!exists('lib') && fs.existsSync(`${tmp}/xdg/Trash`), 'folder moved to trash');
  await app.close();
  ({ app, page } = await launch());
  await page.waitForSelector('.card.shell .xterm-rows');
  await app.close();
  server.close();
  fs.rmSync(tmp, { recursive: true, force: true });
  console.log('e2e passed');
})().catch((e) => { console.error(e); process.exit(1); });
