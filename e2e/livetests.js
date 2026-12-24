'use strict';
// Live tests in the real app: trust, start, marks in the margin, an unsaved edit that fails a test.
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const launchApp = require('./launch');

// The live tests are the Tests tab of the quality window (or its start screen, with analysis off).
async function openTests(page) {
  await page.click('#show-quality');
  await page.waitForSelector('.card.tool-quality .qw-tests, .card.tool-quality .qw-tabs button');
  if (!(await page.locator('.card.tool-quality .qw-tests').count())) await page.locator('.qw-tabs button', { hasText: 'Tests' }).click();
}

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
  // Test results a pipeline left behind: shown without running anything.
  fs.mkdirSync(path.join(root, 'reports'));
  fs.writeFileSync(path.join(root, 'reports', 'junit.xml'), '<testsuites><testsuite name="ci-suite" time="0.2"><testcase classname="ci-suite" name="builds" time="0.1"/><testcase classname="ci-suite" name="deploys" time="0.1"><failure message="timed out">stack</failure></testcase></testsuite></testsuites>');

  // The home folder is the test's own, so what is exported does not land in a real one.
  const app = await launchApp({ args: [root, `--user-data-dir=${tmp}/data`], env: { HOME: tmp } });
  const errors = [];
  try {
    const page = await app.firstWindow();
    page.on('pageerror', (e) => errors.push(e.message));
    page.on('console', (m) => m.type() === 'error' && errors.push(m.text()));
    await page.waitForSelector('#files li');

    // Nothing runs in a folder that is not trusted.
    await page.click('#show-quality');
    await page.waitForFunction(() => document.getElementById('status').textContent.includes('Trust this folder'));
    await page.click('#trust-folder');
    await page.waitForSelector('#trust', { state: 'hidden' });

    await page.click('#files li[data-path="hello.js"]');
    await openTests(page);
    // With nothing running, the reports the project's own runs wrote are what the tab shows.
    await page.waitForSelector('.qw-tests .qw-seg button[aria-pressed="true"]:has-text("Reports")');
    await page.waitForSelector('.qw-tests .qw-trow[data-state="failed"]');
    assert.strictEqual(await page.locator('.qw-tests .qw-trow').count(), 2);
    await page.click('.qw-tests .qw-trow-main:has-text("deploys")');
    assert.match(await page.textContent('.qw-tests .qw-detail .qw-pre'), /timed out/);
    await page.click('.qw-tests button:has-text("Start live tests")');
    await page.waitForSelector('.qw-tests .qw-seg button[aria-pressed="true"]:has-text("Live")');
    await page.waitForFunction(() => document.querySelector('.card.tool-quality .qw-tests .lt-summary')?.textContent.startsWith('1 passed, 0 failed'));
    await page.waitForSelector('.lt-mark.lt-pass');
    await page.waitForSelector('.lt-mark.lt-uncovered');
    await page.waitForSelector('.lt-note-value');
    assert.match(await page.textContent('#tests-status'), /1 passed/);

    // Coverage beside files and folders in the explorer.
    const percent = (file) => page.textContent(`#files li[data-path="${file}"] .pct`);
    assert.strictEqual(await percent('hello.js'), '66%');
    assert.strictEqual(await percent('lib'), '0%');
    assert.strictEqual(await page.locator('#files li[data-path="hello.test.js"] .pct').count(), 0);
    if (process.env.SHOT) await page.screenshot({ path: process.env.SHOT });
    await page.locator('.card.tool-quality header button[title="Close"]').click();

    await page.click('#files li[data-path="hello.js"]'); // brings its card back into view
    // Edit without saving: the test fails, and the real file is as it was.
    await page.locator('.cm-line').first().click();
    await page.keyboard.press('Home');
    await page.keyboard.press('Shift+End');
    await page.keyboard.type("export const hi = () => 'yo';");
    await page.waitForSelector('.lt-mark.lt-fail');
    assert.strictEqual(fs.readFileSync(path.join(root, 'hello.js'), 'utf8'), source);
    await page.waitForFunction(() => /1 failed/.test(document.getElementById('tests-status').textContent));
    await openTests(page);
    await page.waitForSelector('.qw-tests .qw-trow[data-state="failed"]');

    // The list and the detail say what failed and why.
    await page.click('.qw-tests .qw-trow[data-state="failed"] .qw-trow-main');
    await page.waitForSelector('.qw-tests .qw-detail .qw-pre');
    assert.match(await page.textContent('.qw-tests .qw-detail .qw-pre'), /strictly equal/);
    // The list is filtered and searched where the results are, and each filter says how many it leaves.
    await page.click('.qw-tests .qw-facets button:has-text("Failed")');
    assert.strictEqual(await page.locator('.qw-tests .qw-trow').count(), 1);
    await page.click('.qw-tests .qw-facets button:has-text("Failed")');
    await page.fill('.qw-tests .qw-search', 'nothing like it');
    await page.waitForSelector('.qw-tests .qw-empty:has-text("Nothing matches")');
    await page.fill('.qw-tests .qw-search', '');
    await page.waitForSelector('.qw-tests .qw-trow[data-state="failed"]');

    // A report for pipelines.
    await page.click('.qw-tests button:has-text("Export JUnit")');
    await page.waitForFunction(() => /Report saved to .*\.xml/.test(document.getElementById('status').textContent));
    const xml = fs.readdirSync(tmp).find((f) => f.includes('-tests-') && f.endsWith('.xml'));
    assert.match(fs.readFileSync(path.join(tmp, xml), 'utf8'), /<testsuites[^>]*failures="1"[\s\S]*<failure message="[^"]*strictly equal/);

    // Set aside, with a reason: the run no longer counts it as failing, and the end date brings it back.
    await page.click('.qw-tests .qw-trow[data-state="failed"] .qw-trow-main');
    await page.click('.qw-tests .qw-detail button:has-text("Set aside")');
    await page.click('dialog[open] button.primary');
    await page.waitForFunction(() => /set aside/.test(document.querySelector('.qw-tests .lt-summary').textContent));
    await page.waitForFunction(() => !/failed/.test(document.getElementById('tests-status').textContent));
    await page.waitForSelector('.qw-tests .qw-trow[data-state="quarantined"]');
    assert.match(await page.textContent('.qw-tests .qw-detail'), /Known defect, until/);
    await page.click('.qw-tests .qw-detail button:has-text("Count again")');
    await page.waitForFunction(() => /1 failed/.test(document.getElementById('tests-status').textContent));

    // The failure leads to the test, which shows the message on the line.
    await page.click('.qw-tests .qw-trow[data-state="failed"] .qw-trow-main');
    await page.click('.qw-tests .qw-detail button:has-text("Go to failure")');
    await page.waitForSelector('.lt-note-error');

    // Closing the card without saving goes back to the file on disk.
    await page.click('#files li[data-path="hello.js"]');
    const card = page.locator('.card', { has: page.locator('.title[title="hello.js"]') });
    await card.locator('header button[title="Close"]').click();
    await page.click('dialog[open] button:has-text("Discard")');
    await page.waitForFunction(() => document.querySelector('.card.tool-quality .qw-tests .lt-summary')?.textContent.startsWith('1 passed, 0 failed'));

    await page.click('.qw-tests button:has-text("Stop")');
    await page.waitForSelector('#tests-status', { state: 'hidden' });
    const data = path.join(tmp, 'data', 'live-tests');
    assert.deepStrictEqual(fs.existsSync(data) ? fs.readdirSync(data) : [], [], 'the copy is removed on stop');
    assert.deepStrictEqual(errors, []);
    // With the setting on, a trusted folder starts them without a click.
    await app.close();
    fs.writeFileSync(path.join(tmp, 'data', 'settings.json'), JSON.stringify({ 'tests.autoStart': true }));
    const again = await launchApp({ args: [root, `--user-data-dir=${tmp}/data`], env: { HOME: tmp } });
    try {
      const second = await again.firstWindow();
      await second.waitForFunction(() => /1 passed/.test(document.getElementById('tests-status').textContent));
      assert.match(await second.textContent('#tests-status'), /1 passed/);
    } finally {
      await again.close().catch(() => {});
    }
    console.log('live tests: ok');
  } finally {
    await app.close().catch(() => {});
    fs.rmSync(tmp, { recursive: true, force: true });
  }
})().catch((err) => { console.error(err); process.exit(1); });
