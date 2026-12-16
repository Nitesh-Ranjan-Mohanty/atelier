'use strict';
// Live tests in the real app: trust, start, marks in the margin, an unsaved edit that fails a test.
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const launchApp = require('./launch');

(async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ce-lt-'));
  const root = path.join(tmp, 'project');
  fs.mkdirSync(root);
  const source = "export const hi = () => 'hi'; //?\nexport const unused = () => {\n  return 1;\n};\n";
  fs.writeFileSync(path.join(root, 'package.json'), '{ "type": "module" }\n');
  fs.writeFileSync(path.join(root, 'hello.js'), source);
  fs.writeFileSync(path.join(root, 'hello.test.js'), "import test from 'node:test';\nimport assert from 'node:assert';\nimport { hi } from './hello.js';\ntest('says hi', () => {\n  assert.strictEqual(hi(), 'hi');\n});\n");
  fs.mkdirSync(path.join(root, 'lib'));
  fs.writeFileSync(path.join(root, 'lib', 'lonely.js'), 'export const lonely = 1;\n');
  require('node:child_process').execFileSync('git', ['init', '-q'], { cwd: root });

  const app = await launchApp({ args: [root, `--user-data-dir=${tmp}/data`] });
  const errors = [];
  try {
    const page = await app.firstWindow();
    page.on('pageerror', (e) => errors.push(e.message));
    page.on('console', (m) => m.type() === 'error' && errors.push(m.text()));
    await page.waitForSelector('#files li');

    // Nothing runs in a folder that is not trusted.
    await page.click('#show-tests');
    await page.click('#tests-start');
    await page.waitForFunction(() => document.getElementById('status').textContent.includes('Trust this folder'));
    await page.click('#trust-folder');
    await page.waitForSelector('#trust', { state: 'hidden' });

    await page.click('#show-explorer');
    await page.click('#files li[data-path="hello.js"]');
    await page.click('#show-tests');
    await page.click('#tests-start');
    await page.waitForFunction(() => document.getElementById('tests-summary').textContent.startsWith('1 passed, 0 failed'));
    await page.waitForSelector('.lt-mark.lt-pass');
    await page.waitForSelector('.lt-mark.lt-uncovered');
    await page.waitForSelector('.lt-note-value');
    assert.match(await page.textContent('#tests-status'), /1 passed/);

    // Coverage beside files and folders in the explorer.
    await page.click('#show-explorer');
    const percent = (file) => page.textContent(`#files li[data-path="${file}"] .pct`);
    assert.strictEqual(await percent('hello.js'), '66%');
    assert.strictEqual(await percent('lib'), '0%');
    assert.strictEqual(await page.locator('#files li[data-path="hello.test.js"] .pct').count(), 0);
    if (process.env.SHOT) await page.screenshot({ path: process.env.SHOT });
    await page.click('#show-tests');

    // Edit without saving: the test fails, and the real file is as it was.
    await page.locator('.cm-line').first().click();
    await page.keyboard.press('Home');
    await page.keyboard.press('Shift+End');
    await page.keyboard.type("export const hi = () => 'yo';");
    await page.waitForSelector('#tests-list .lt-test.fail');
    await page.waitForSelector('.lt-mark.lt-fail');
    assert.strictEqual(fs.readFileSync(path.join(root, 'hello.js'), 'utf8'), source);
    assert.strictEqual(await page.textContent('#tests-badge'), '1');

    // The failure leads to the test, which shows the message on the line.
    await page.click('#tests-list .lt-message');
    await page.waitForSelector('.lt-note-error');

    // Closing the card without saving goes back to the file on disk.
    const card = page.locator('.card', { has: page.locator('.title[title="hello.js"]') });
    await card.locator('header button[title="Close"]').click();
    await page.click('dialog[open] button:has-text("Discard")');
    await page.waitForFunction(() => document.getElementById('tests-summary').textContent.startsWith('1 passed, 0 failed'));

    await page.click('#tests-start');
    await page.waitForSelector('#tests-status', { state: 'hidden' });
    const data = path.join(tmp, 'data', 'live-tests');
    assert.deepStrictEqual(fs.existsSync(data) ? fs.readdirSync(data) : [], [], 'the copy is removed on stop');
    assert.deepStrictEqual(errors, []);
    console.log('live tests: ok');
  } finally {
    await app.close().catch(() => {});
    fs.rmSync(tmp, { recursive: true, force: true });
  }
})().catch((err) => { console.error(err); process.exit(1); });
