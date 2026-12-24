'use strict';
// Quality joined with live tests: a plain Node project (nothing special about it) whose integration
// tests wait until asked, and whose other coverage comes from a report file another tool wrote.
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const launchApp = require('./launch');

const test = (imports, body) => `import test from 'node:test';\nimport assert from 'node:assert';\n${imports}\ntest('works', () => {\n  ${body}\n});\n`;

(async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ce-cov-'));
  const root = path.join(tmp, 'project');
  const write = (file, text) => { fs.mkdirSync(path.dirname(path.join(root, file)), { recursive: true }); fs.writeFileSync(path.join(root, file), text); };
  write('package.json', '{ "type": "module" }\n');
  write('src/calc.js', 'export const add = (a, b) => {\n  return a + b;\n};\nexport const unusedByUnit = () => {\n  return 0;\n};\n');
  write('src/store.js', 'export const save = (x) => {\n  return { saved: x };\n};\nexport const never = () => {\n  return null;\n};\n');
  write('src/other.js', 'export const other = () => {\n  return 1;\n};\n');
  write('test/calc.test.js', test("import { add } from '../src/calc.js';", 'assert.strictEqual(add(1, 2), 3);'));
  write('test/integration/store.test.js', test("import { save } from '../../src/store.js';", 'assert.deepStrictEqual(save(1), { saved: 1 });'));
  execFileSync('git', ['init', '-q'], { cwd: root });
  // Written after the sources, so it is trusted.
  await new Promise((ok) => setTimeout(ok, 2000));
  write('coverage/lcov.info', 'TN:\nSF:src/other.js\nDA:1,1\nDA:2,1\nend_of_record\n');

  const app = await launchApp({ args: [root, `--user-data-dir=${tmp}/data`] });
  const errors = [];
  try {
    const page = await app.firstWindow();
    page.on('pageerror', (e) => errors.push(e.message));
    page.on('console', (m) => m.type() === 'error' && errors.push(m.text()));
    await page.waitForSelector('#files li');
    await page.click('#trust-folder');
    await page.waitForSelector('#trust', { state: 'hidden' });

    await page.click('#show-quality');
    await page.locator('.qw-tabs button', { hasText: 'Tests' }).click();
    await page.click('.qw-tests button:has-text("Start live tests")');
    await page.waitForFunction(() => document.querySelector('.card.tool-quality .qw-tests .lt-summary')?.textContent.startsWith('1 passed, 0 failed'));
    // The figures are final once the run is over (scripts no test loads are counted at its end).
    await page.waitForFunction(() => !/Running/.test(document.querySelector('.card.tool-quality .qw-tests .lt-summary')?.textContent ?? 'Running'));
    const summary = await page.textContent('.qw-tests .lt-summary');
    assert.match(summary, /1 integration test group found\. They only run when you ask/);
    assert.strictEqual(await page.locator('.qw-tests > .qw-tools:not(.qw-ttools) button:has-text("Run integration tests"):visible').count(), 1, 'the toolbar has the button');
    assert.strictEqual(await page.locator('.qw-tests .qw-tkind.integration button:has-text("Run integration tests")').count(), 1, 'and so does the integration section');
    // The integration tests are listed, as not run yet, with a button to run them.
    assert.match(await page.locator('.qw-tests .qw-tgroup-head', { hasText: 'integration' }).first().innerText(), /integration/);
    // Unit tests and integration tests have a section each, and a card each saying how they are run.
    assert.match(await page.locator('.qw-tests .qw-tkind.integration').innerText(), /Integration tests[\s\S]*Run only when you ask/);
    assert.match(await page.locator('.qw-tests .qw-tkind.unit').innerText(), /Unit tests[\s\S]*Run as you work/);
    assert.match(await page.locator('.qw-tests .qw-kind.integration').innerText(), /Not run/);
    assert.match(await page.locator('.qw-tests .qw-kind.unit').innerText(), /passed/);

    // Quality shows where its coverage figure comes from.
    await page.click('#show-quality');
    const win = page.locator('.card.tool-quality');
    await win.locator('.qw-tabs button', { hasText: 'Overview' }).click();
    const sources = win.locator('.qw-sources');
    await sources.waitFor();
    await page.waitForFunction(() => /lcov\.info/.test(document.querySelector('.card.tool-quality .qw-sources')?.textContent ?? ''));
    // The figure settles a moment after the run: the window is told when the tests have finished, and the
    // files no test loads are counted last. Under load that takes longer, so wait for it to hold still.
    for (let i = 0, same = 0, seen = ''; same < 4 && i < 60; i++) { const now = await sources.textContent(); same = now === seen ? same + 1 : 0; seen = now; await page.waitForTimeout(700); }
    const text = await sources.textContent();
    assert.match(text, /Unit tests\s*[\d.]+%/);
    assert.match(text, /Integration tests\s*not run/);
    assert.match(text, /coverage\/lcov\.info\s+lcov, unit, 1 file/);
    const before = parseFloat(text.match(/Unit tests\s*([\d.]+)%/)[1]);

    // Declining runs nothing; accepting runs only the integration tests.
    await sources.locator('button', { hasText: 'Run integration tests' }).click();
    await page.click('dialog[open] button:has-text("Cancel")');
    assert.match(await sources.textContent(), /Integration tests\s*not run/);
    await sources.locator('button', { hasText: 'Run integration tests' }).click();
    assert.match(await page.textContent('dialog[open]'), /Kubernetes settings are hidden/);
    await page.click('dialog[open] button:has-text("Run integration tests")');
    await page.waitForFunction(() => /Integration tests\s*[\d.]+%/.test(document.querySelector('.card.tool-quality .qw-sources')?.textContent ?? ''));
    const now = await sources.textContent();
    const heavy = parseFloat(now.match(/Integration tests\s*([\d.]+)%/)[1]);
    assert.ok(heavy > 0 && heavy < 100, `integration tests cover part of the code (${heavy}%)`);
    assert.strictEqual(parseFloat(now.match(/Unit tests\s*([\d.]+)%/)[1]), before, 'unit figures are unchanged by it');
    await win.locator('.qw-tabs button', { hasText: 'Tests' }).click();
    await page.waitForFunction(() => /\(unit \d+%, integration \d+%\)/.test(document.querySelector('.card.tool-quality .qw-tests .lt-summary')?.textContent ?? ''));

    // Editing code the integration tests covered makes them out of date; they do not start again.
    await win.locator('.qw-tabs button', { hasText: 'Overview' }).click();
    fs.appendFileSync(path.join(root, 'src/store.js'), 'export const added = () => 1;\n');
    await page.waitForFunction(() => /out of date/.test(document.querySelector('.card.tool-quality .qw-sources')?.textContent ?? ''));
    assert.deepStrictEqual(errors, []);
    console.log('coverage sources: ok');
  } finally {
    await app.close().catch(() => {});
    fs.rmSync(tmp, { recursive: true, force: true });
  }
})().catch((err) => { console.error(err); process.exit(1); });
