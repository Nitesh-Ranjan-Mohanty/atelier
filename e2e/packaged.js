'use strict';
// Checks the built app (run `npm run dist` first): its terminal and language server load from
// inside the package.
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const launchApp = require('./launch');

(async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ce-packaged-'));
  const root = path.join(tmp, 'project');
  fs.mkdirSync(root);
  fs.writeFileSync(path.join(root, 'bad.ts'), "const n: number = 'a';\n");
  const app = await launchApp({
    dev: false,
    executablePath: path.join(__dirname, '../release/linux-unpacked/atelier'),
    args: [root, `--user-data-dir=${tmp}/data`],
  });
  const page = await app.firstWindow();
  page.setDefaultTimeout(40000);
  page.on('pageerror', (e) => { console.error('page error:', e); process.exitCode = 1; });
  await page.click('#trust-folder');
  await page.click('#files li[data-path="bad.ts"]');
  await page.waitForSelector('.cm-lintRange-error');
  assert.ok(await page.evaluate(() => [...document.images].every((i) => i.complete && i.naturalWidth)), 'icons load');
  await page.click('#add-terminal');
  await page.waitForSelector('.card.shell .xterm-rows');
  await page.waitForTimeout(800);
  await page.keyboard.type('echo $((40+2))\n');
  await page.waitForFunction(() => document.querySelector('.card.shell .xterm-rows').textContent.includes('42'));
  await app.close();
  fs.rmSync(tmp, { recursive: true, force: true });
  console.log('packaged app passed');
})().catch((e) => { console.error(e); process.exit(1); });
