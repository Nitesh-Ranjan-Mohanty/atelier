'use strict';
// Files in the real app: search options, the explorer (several chosen, copy, cut, paste, duplicate, drag and drop,
// hidden files, find in folder), comparing files, the Timeline with local history, pictures and files that are not text.
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const launchApp = require('./launch');

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ce-vscode-files-'));
const root = path.join(tmp, 'project');
const data = path.join(tmp, 'data');
const file = (name) => path.join(root, name);
const step = (text) => console.log('-', text);
const card = (page, name) => page.locator('.card', { has: page.locator(`.title[title="${name}"]`) });
const stop = (app) => { try { app.process().kill('SIGKILL'); } catch { /* already closed */ } };
const palette = async (page, command) => {
  await page.keyboard.press('Control+Shift+P');
  await page.locator('#palette input').fill(command);
  await page.keyboard.press('Enter');
};
const row = (page, p) => page.locator(`#files li[data-path="${p}"]`);
const explorer = (page) => page.keyboard.press('Control+Shift+E');
const open = async (page, name) => {
  await explorer(page);
  await row(page, name).click();
  await card(page, name).waitFor();
  return card(page, name);
};
const menuItem = (page, text) => page.locator('#menu li', { hasText: text }).first();
const exists = (name) => fs.existsSync(file(name));
const eventually = async (what, check, ms = 15000) => {
  const end = Date.now() + ms;
  for (;;) {
    if (await check()) return;
    if (Date.now() > end) throw new Error(`timed out: ${what}`);
    await new Promise((ok) => setTimeout(ok, 200));
  }
};

(async () => {
  fs.mkdirSync(file('dir'), { recursive: true });
  fs.mkdirSync(file('docs'));
  fs.mkdirSync(file('out'));
  fs.mkdirSync(data);
  fs.writeFileSync(path.join(data, 'settings.json'), JSON.stringify({ 'quality.enabled': false, 'files.exclude': ['**/*.pyc'] }));
  fs.writeFileSync(file('a.txt'), 'Hello world\nsecond line\n');
  fs.writeFileSync(file('b.txt'), 'hello again\nsecond line changed\n');
  fs.writeFileSync(file('x.txt'), 'to drag\n');
  fs.writeFileSync(file('dir/inner.txt'), 'hello inside\n');
  fs.writeFileSync(file('docs/readme.md'), '# hello\n');
  fs.writeFileSync(file('out/build.js'), 'hello();\n');
  fs.writeFileSync(file('old.pyc'), 'compiled');
  fs.mkdirSync(file('broken'));
  fs.writeFileSync(file('broken/err.ts'), "export const n: number = 'not a number';\n");
  fs.writeFileSync(file('pic.png'), Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64'));
  fs.writeFileSync(file('bin.dat'), Buffer.from([1, 2, 0, 3, 255, 0]));
  const git = (...args) => execFileSync('git', args, { cwd: root });
  git('init', '-q');
  git('config', 'user.name', 't');
  git('config', 'user.email', 't@t');
  git('add', '-A');
  git('commit', '-qm', 'start');

  let app = await launchApp({ args: [root, `--user-data-dir=${data}`], env: { XDG_DATA_HOME: `${tmp}/xdg` } });
  app.process().stderr.on('data', (d) => { for (const line of String(d).split('\n')) if (line.trim() && !/EGL|gpu|GPU|viz_main|GLContext|dbus|ozone|vaapi|Fontconfig|git:run|needTrust|main\.js:|^\s+at /i.test(line)) console.log('main:', line.slice(0, 300)); });
  let page = await app.firstWindow();
  page.setDefaultTimeout(30000);
  page.on('pageerror', (e) => { console.error('page error:', e); process.exitCode = 1; });
  try {
    await page.waitForSelector('#files li');
    await page.click('#trust-folder');
    await page.waitForSelector('#branch:not([hidden])');

    step('files.exclude hides files from the explorer');
    await row(page, 'a.txt').waitFor();
    assert.strictEqual(await row(page, 'old.pyc').count(), 0);

    step('search: leave files out, look only in open editors, keep case, and remember what was searched');
    await page.keyboard.press('Control+Shift+F');
    await page.fill('#query', 'hello');
    await page.locator('#results .file', { hasText: 'readme.md' }).waitFor();
    const found = () => page.locator('#results > li > .file .name').allTextContents();
    assert.ok((await found()).includes('build.js'));
    await page.fill('#exclude', 'out, **/*.md');
    await page.waitForFunction(() => ![...document.querySelectorAll('#results > li > .file .name')].some((n) => n.textContent === 'build.js' || n.textContent === 'readme.md'));
    assert.ok((await found()).includes('a.txt'));
    await page.fill('#exclude', '');
    await open(page, 'a.txt');
    await page.keyboard.press('Control+Shift+F');
    await page.click('#open-only');
    await page.waitForFunction(() => document.querySelectorAll('#results > li').length === 1);
    assert.deepStrictEqual(await found(), ['a.txt']);
    await page.click('#open-only');
    await page.fill('#replacement', 'goodbye');
    await page.click('#preserve-case');
    await page.locator('#results .match ins', { hasText: 'Goodbye' }).first().waitFor();
    assert.ok((await page.locator('#results .match ins').allTextContents()).includes('goodbye'), 'hello gets goodbye, Hello gets Goodbye');
    await page.fill('#replacement', '');
    await page.click('#preserve-case');
    await page.fill('#query', '');
    await page.press('#query', 'ArrowUp');
    assert.strictEqual(await page.inputValue('#query'), 'hello', 'the arrow brings back what was searched');
    await page.locator('#results .file').first().waitFor();
    await page.click('#search-collapse');
    await page.waitForFunction(() => [...document.querySelectorAll('#results > li > ul')].every((u) => u.hidden));
    await page.click('#search-clear');
    await page.waitForFunction(() => document.querySelectorAll('#results > li').length === 0);

    step('search in a folder, from the explorer menu');
    await explorer(page);
    await row(page, 'dir').click({ button: 'right' });
    await menuItem(page, 'Find in folder').click();
    await page.waitForFunction(() => document.getElementById('include').value === 'dir/**');
    await page.fill('#query', 'hello');
    await page.locator('#results .file .name', { hasText: 'inner.txt' }).waitFor();
    assert.deepStrictEqual(await found(), ['inner.txt']);
    await page.fill('#include', '');
    await page.fill('#query', '');

    step('several files can be chosen, and the question is about all of them');
    await explorer(page);
    await row(page, 'a.txt').click();
    await row(page, 'b.txt').click({ modifiers: ['Control'] });
    assert.strictEqual(await page.locator('#files li.selected').count(), 2);
    await page.locator('#files').focus();
    await page.keyboard.press('Delete');
    await page.locator('dialog.confirm', { hasText: 'these 2 items' }).waitFor();
    await page.locator('dialog.confirm .no').click();
    assert.ok(exists('a.txt') && exists('b.txt'), 'cancelling deletes nothing');

    step('copy and paste into a folder, a second paste gets a new name, and duplicate');
    await row(page, 'a.txt').click();
    await page.locator('#files').focus();
    await page.keyboard.press('Control+c');
    await row(page, 'dir').click();
    await page.locator('#files').focus();
    await page.keyboard.press('Control+v');
    await eventually('the copy', () => exists('dir/a.txt'));
    await row(page, 'dir/a.txt').waitFor();
    await page.keyboard.press('Control+v');
    await eventually('the second copy', () => exists('dir/a copy.txt'));
    assert.strictEqual(fs.readFileSync(file('dir/a copy.txt'), 'utf8'), 'Hello world\nsecond line\n');
    await row(page, 'a.txt').click({ button: 'right' });
    await menuItem(page, 'Duplicate').click();
    await eventually('the duplicate', () => exists('a copy.txt'));

    step('cut and paste moves a file, and its open editor follows it');
    await open(page, 'b.txt');
    await row(page, 'b.txt').click();
    await page.locator('#files').focus();
    await page.keyboard.press('Control+x');
    await row(page, 'dir').click();
    await page.locator('#files').focus();
    await page.keyboard.press('Control+v');
    await eventually('the move', () => exists('dir/b.txt') && !exists('b.txt'));
    await card(page, 'dir/b.txt').waitFor();
    assert.strictEqual(await card(page, 'b.txt').count(), 0, 'the card has the new name');

    step('dragging a file onto a folder moves it, and Ctrl copies');
    await explorer(page);
    await row(page, 'x.txt').dragTo(row(page, 'docs'));
    await eventually('the drag', () => exists('docs/x.txt') && !exists('x.txt'));
    // With Ctrl held a drop copies; the event is made by hand because the keys of a simulated drag are not reliable.
    await page.evaluate(() => {
      const data = new DataTransfer();
      data.setData('application/x-atelier-paths', JSON.stringify(['a copy.txt']));
      const target = document.querySelector('#files li[data-path="out"]');
      for (const type of ['dragover', 'drop']) target.dispatchEvent(new DragEvent(type, { dataTransfer: data, ctrlKey: true, bubbles: true, cancelable: true }));
    });
    await eventually('the copy by drag', () => exists('out/a copy.txt') && exists('a copy.txt'));

    step('two files can be compared, side by side or inline, a change at a time');
    await explorer(page);
    await row(page, 'a.txt').click({ button: 'right' });
    await menuItem(page, 'Select for compare').click();
    await row(page, 'a copy.txt').click({ button: 'right' });
    await menuItem(page, 'Compare with selected').click();
    const diff = page.locator('.card.diff').first();
    await diff.locator('.cm-mergeView').waitFor();
    await diff.locator('button[title^="Show the changes inline"]').click();
    await diff.locator('.cm-mergeView').waitFor({ state: 'detached' });
    await diff.locator('.cm-editor').waitFor();
    await diff.locator('button[title^="Show the two sides"]').click();
    await diff.locator('.cm-mergeView').waitFor();
    await diff.locator('button[title^="Next change"]').click();
    await diff.locator('button[title^="Previous change"]').click();

    step('the editor can be compared with what is saved and with the clipboard');
    const a = await open(page, 'a.txt');
    await a.locator('.cm-content').click();
    await page.keyboard.press('Control+End');
    await page.keyboard.type('an unsaved line');
    await palette(page, 'Compare the editor with what is saved');
    await page.locator('.card.diff', { hasText: 'saved ↔ editor' }).waitFor();
    await app.evaluate(({ clipboard }) => clipboard.writeText('what the clipboard holds\n'));
    await open(page, 'a.txt');
    await palette(page, 'Compare the editor with the clipboard');
    await page.locator('.card.diff', { hasText: 'clipboard ↔ editor' }).waitFor();

    step('the timeline lists saves and commits, shows how an earlier save differs, and brings it back');
    await open(page, 'a.txt');
    await card(page, 'a.txt').locator('.cm-content').click();
    await page.keyboard.press('Control+s');
    await page.waitForFunction(() => document.getElementById('status').textContent.includes('Saved a.txt'));
    await page.keyboard.type(' and more');
    await page.keyboard.press('Control+s');
    await page.waitForFunction(() => document.getElementById('status').textContent.includes('Saved a.txt'));
    await page.click('#show-timeline');
    const items = page.locator('#timeline-list li:not(.empty)');
    await items.first().waitFor();
    await page.waitForFunction(() => document.querySelectorAll('#timeline-list li:not(.empty)').length >= 3);
    assert.ok((await page.locator('#timeline-list li .what', { hasText: 'Saved' }).count()) >= 2, 'the saves');
    assert.ok((await page.locator('#timeline-list li .what', { hasText: 'start' }).count()) >= 1, 'and the commit');
    await page.locator('#timeline-list li', { hasText: 'Saved' }).last().click();
    await page.locator('.card.diff', { hasText: ' ↔ now' }).waitFor();
    await page.locator('#timeline-list li', { hasText: 'Saved' }).last().hover();
    await page.locator('#timeline-list li', { hasText: 'Saved' }).last().locator('button').click();
    await page.locator('dialog.confirm button.yes').click();
    await page.waitForFunction(() => [...document.querySelectorAll('.card.code')].some((c) => c.querySelector('.title[title="a.txt"]') && !c.querySelector('.cm-content').innerText.includes('and more')));
    await page.click('#show-timeline');

    step('a picture opens in a card with zoom, and a file that is not text is said to be so');
    await explorer(page);
    await row(page, 'pic.png').click();
    const pic = page.locator('.card.image');
    await pic.locator('.image-stage img').waitFor();
    await page.waitForFunction(() => /1 × 1/.test(document.querySelector('.card.image .image-info')?.textContent ?? ''));
    const before = await pic.locator('.image-info').textContent();
    await pic.locator('button[title="Zoom in"]').click();
    assert.notStrictEqual(await pic.locator('.image-info').textContent(), before);
    await row(page, 'bin.dat').click();
    await page.waitForFunction(() => /bin\.dat is not a text file/.test(document.getElementById('status').textContent));

    step('a file with an error is marked in the explorer, and so is the folder it is in');
    await open(page, 'broken/err.ts').catch(async () => { await explorer(page); await row(page, 'broken').click(); await row(page, 'broken/err.ts').click(); });
    await card(page, 'broken/err.ts').locator('.cm-lintRange-error').first().waitFor({ timeout: 60000 });
    await explorer(page);
    await page.locator('#files li.has-error[data-path="broken/err.ts"] .pcount').waitFor();
    assert.strictEqual(await page.locator('#files li.has-error[data-path="broken"] .pcount').textContent(), '1');

    await page.evaluate(() => window.api.closeConfirmed()).catch(() => {});
    await Promise.race([app.close(), new Promise((ok) => setTimeout(ok, 10000))]);
    stop(app);

    step('started with --diff, two files are compared');
    app = await launchApp({ args: ['--diff', file('a.txt'), file('b.txt') === file('b.txt') ? file('dir/b.txt') : '', `--user-data-dir=${data}`], env: { XDG_DATA_HOME: `${tmp}/xdg` } });
    page = await app.firstWindow();
    page.setDefaultTimeout(30000);
    await page.locator('.card.diff .cm-mergeView').waitFor();
    await page.evaluate(() => window.api.closeConfirmed()).catch(() => {});
    await Promise.race([app.close(), new Promise((ok) => setTimeout(ok, 10000))]);
    stop(app);
    console.log('e2e passed');
  } catch (err) {
    console.error(err);
    stop(app);
    process.exit(1);
  }
})();
