'use strict';
// Source control inside the editor, in the real app: changed lines in the margin (quick diff), the peek
// that shows the lines they were and puts them back, and moving between changes.
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const launchApp = require('./launch');

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ce-vscode-scm-'));
const root = path.join(tmp, 'project');
const file = (name) => path.join(root, name);
const step = (text) => console.log('-', text);
const card = (page, name) => page.locator('.card', { has: page.locator(`.title[title="${name}"]`) });
const stop = (app) => { try { app.process().kill('SIGKILL'); } catch { /* already closed */ } };
const open = async (page, name) => {
  await page.keyboard.press('Control+Shift+E');
  await page.click(`#files li[data-path="${name}"]`);
  await card(page, name).waitFor();
  return card(page, name);
};

(async () => {
  fs.mkdirSync(root);
  fs.mkdirSync(path.join(tmp, 'data'));
  fs.writeFileSync(path.join(tmp, 'data', 'settings.json'), JSON.stringify({ 'quality.enabled': false }));
  const git = (...args) => execFileSync('git', args, { cwd: root });
  fs.writeFileSync(file('q.txt'), 'one\ntwo\nthree\nfour\nfive\n');
  fs.writeFileSync(file('fresh.txt'), 'brand new\nfile\n');
  fs.writeFileSync(file('r.txt'), 'a1\na2\na3\na4\na5\na6\na7\na8\n');
  git('init', '-q');
  git('config', 'user.name', 't');
  git('config', 'user.email', 't@t');
  git('add', 'q.txt', 'r.txt');
  git('commit', '-qm', 'start');

  const app = await launchApp({ args: [root, `--user-data-dir=${tmp}/data`], env: { XDG_DATA_HOME: `${tmp}/xdg` } });
  const page = await app.firstWindow();
  page.setDefaultTimeout(30000);
  page.on('pageerror', (e) => { console.error('page error:', e); process.exitCode = 1; });
  try {
    await page.waitForSelector('#files li');
    await page.click('#trust-folder');
    await page.waitForSelector('#branch:not([hidden])');

    step('a file git has and you have not changed has no marks');
    const q = await open(page, 'q.txt');
    await q.locator('.cm-quickdiff').waitFor();
    assert.strictEqual(await q.locator('[class^="cm-quickdiff-"]:not(.cm-quickdiff-peek):not(.cm-quickdiff-head):not(.cm-quickdiff-old)').count(), 0);

    step('a changed line is blue, a new line green, a removed line a red mark');
    await q.locator('.cm-content').click();
    await page.keyboard.press('Control+Home');
    await page.keyboard.press('ArrowDown');
    await page.keyboard.press('End');
    await page.keyboard.type(' changed');
    await q.locator('.cm-quickdiff-modified').waitFor();
    await page.keyboard.press('Control+End');
    await page.keyboard.type('six\n');
    await q.locator('.cm-quickdiff-added').waitFor();
    await page.keyboard.press('Control+Home');
    await page.keyboard.press('ArrowDown');
    await page.keyboard.press('ArrowDown');
    await page.keyboard.press('ArrowDown');
    await page.keyboard.press('Control+Shift+K'); // delete the line "four"
    await q.locator('.cm-quickdiff-deleted').waitFor();

    step('clicking a mark shows the lines as they were, and Revert puts them back');
    await q.locator('.cm-quickdiff-modified').first().click();
    await q.locator('.cm-quickdiff-peek').waitFor();
    assert.match(await q.locator('.cm-quickdiff-old').textContent(), /^two$/);
    await q.locator('.cm-quickdiff-peek button', { hasText: 'Revert' }).dispatchEvent('mousedown');
    await page.waitForFunction(() => ![...document.querySelectorAll('.card.code')].find((c) => c.querySelector('.title[title="q.txt"]'))?.querySelector('.cm-content').innerText.includes('changed'));
    await q.locator('.cm-quickdiff-modified').waitFor({ state: 'detached' });
    assert.ok((await q.locator('.cm-content').innerText()).includes('two'));

    step('Alt+F3 goes to the next change and Alt+Shift+F3 to the one before');
    await q.locator('.cm-content').click();
    await page.keyboard.press('Control+Home');
    await page.keyboard.press('Alt+F3');
    await page.waitForFunction(() => [...document.querySelectorAll('[data-status=position]')].some((n) => /Ln [34],/.test(n.textContent)));
    await page.keyboard.press('Alt+F3');
    await page.waitForFunction(() => [...document.querySelectorAll('[data-status=position]')].some((n) => /Ln 5,/.test(n.textContent)));
    await page.keyboard.press('Alt+Shift+F3');
    await page.waitForFunction(() => [...document.querySelectorAll('[data-status=position]')].some((n) => /Ln [34],/.test(n.textContent)));

    step('staging what you saved clears the marks');
    await page.keyboard.press('Control+s');
    await page.waitForFunction(() => document.getElementById('status').textContent.includes('Saved q.txt'));
    await q.locator('.cm-quickdiff-added').waitFor();
    git('add', 'q.txt');
    await q.locator('.cm-quickdiff-added').waitFor({ state: 'detached', timeout: 20000 });
    await q.locator('.cm-quickdiff-deleted').waitFor({ state: 'detached' });

    step('a file git does not know yet is all new');
    const fresh = await open(page, 'fresh.txt');
    await fresh.locator('.cm-quickdiff-added').first().waitFor();
    assert.strictEqual(await fresh.locator('.cm-quickdiff-added').count(), 2, 'one bar for each line');

    step('the change under the cursor can be staged on its own, and another put back');
    const palette = async (command) => {
      await page.keyboard.press('Control+Shift+P');
      await page.locator('#palette input').fill(command);
      await page.keyboard.press('Enter');
    };
    const r = await open(page, 'r.txt');
    await r.locator('.cm-line', { hasText: 'a2' }).click();
    await page.keyboard.press('End');
    await page.keyboard.type('X');
    await r.locator('.cm-line', { hasText: 'a7' }).click();
    await page.keyboard.press('End');
    await page.keyboard.type('Y');
    await page.keyboard.press('Control+s');
    await page.waitForFunction(() => document.getElementById('status').textContent.includes('Saved r.txt'));
    await r.locator('.cm-line', { hasText: 'a2X' }).click();
    await palette('Git: Stage the changes in the selection');
    await page.waitForFunction(() => /Staged one line|Staged 2 lines/.test(document.getElementById('status').textContent));
    const staged = execFileSync('git', ['diff', '--cached', '-U0', 'r.txt'], { cwd: root, encoding: 'utf8' });
    assert.ok(staged.includes('+a2X') && !staged.includes('a7Y'), staged);
    await r.locator('.cm-line', { hasText: 'a7Y' }).click();
    await palette('Git: Revert the changes in the selection');
    await page.waitForFunction(() => /Put back one change/.test(document.getElementById('status').textContent));
    assert.ok(!(await r.locator('.cm-content').innerText()).includes('a7Y'), 'the line is as it was');
    assert.ok((await r.locator('.cm-content').innerText()).includes('a2X'), 'the staged change is still there');
    await page.keyboard.press('Control+s');
    await page.waitForFunction(() => document.getElementById('status').textContent.includes('Saved r.txt'));
    assert.ok(!fs.readFileSync(file('r.txt'), 'utf8').includes('a7Y'));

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
