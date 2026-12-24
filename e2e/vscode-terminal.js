'use strict';
// The terminal in the real app: a shell profile and extra environment, split, rename, find, a terminal in a
// folder, running a selection or a file, and settings for how it looks.
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const launchApp = require('./launch');

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ce-vscode-term-'));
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
const open = async (page, name) => {
  await page.keyboard.press('Control+Shift+E');
  await page.click(`#files li[data-path="${name}"]`);
  await card(page, name).waitFor();
  return card(page, name);
};
const shows = (page, text, ms = 20000) => page.waitForFunction((t) => [...document.querySelectorAll('#panel .term:not([hidden]) .xterm-rows')].some((r) => r.textContent.includes(t)), text, { timeout: ms });
const type = async (page, line) => { await page.keyboard.type(line); await page.keyboard.press('Enter'); };

(async () => {
  fs.mkdirSync(path.join(root, 'sub/deeper'), { recursive: true });
  fs.mkdirSync(data);
  fs.writeFileSync(path.join(data, 'settings.json'), JSON.stringify({
    'quality.enabled': false,
    'terminal.profiles': ['plain=/bin/sh', 'bash-bare=/bin/bash --norc --noprofile'],
    'terminal.env': ['ATELIER_E2E=hello-from-env'],
    'terminal.fontSize': 16,
  }));
  fs.writeFileSync(file('hello.js'), "console.log('ran ' + 'the file');\n");
  fs.writeFileSync(file('script.txt'), 'echo from-the-editor\n');

  const app = await launchApp({ args: [root, `--user-data-dir=${data}`], env: { XDG_DATA_HOME: `${tmp}/xdg` } });
  app.process().stderr.on('data', (d) => { for (const line of String(d).split('\n')) if (line.trim() && !/EGL|gpu|GPU|viz_main|GLContext|dbus|ozone|vaapi|Fontconfig|git:run|needTrust|main\.js:|^\s+at /i.test(line)) console.log('main:', line.slice(0, 300)); });
  const page = await app.firstWindow();
  page.setDefaultTimeout(30000);
  page.on('pageerror', (e) => { console.error('page error:', e); process.exitCode = 1; });
  try {
    await page.waitForSelector('#files li');
    await page.click('#trust-folder');

    step('a terminal started from a profile runs that shell, with the environment from settings');
    await palette(page, 'Create new terminal with profile');
    await page.locator('dialog.ask:not(#quickopen) li', { hasText: 'plain' }).first().click();
    await page.locator('#panel:not([hidden]) .term-tab .name', { hasText: 'plain' }).waitFor();
    await page.waitForTimeout(600);
    await type(page, 'echo "env:$ATELIER_E2E shell:$0"');
    await shows(page, 'env:hello-from-env');
    assert.match(await page.locator('#panel .term:not([hidden]) .xterm-rows').first().textContent(), /shell:(\/bin\/)?sh/);

    step('the font size from settings reaches the terminal');
    assert.strictEqual(await page.evaluate(() => getComputedStyle(document.querySelector('#panel .xterm-rows')).fontSize), '16px');

    step('a terminal can be split, and the two sit side by side in one tab');
    const tabs = await page.locator('#panel .term-tab').count();
    await page.keyboard.press('Control+Shift+5');
    await page.waitForFunction(() => document.querySelectorAll('#panel .term:not([hidden])').length === 2);
    assert.strictEqual(await page.locator('#panel .term-tab').count(), tabs, 'still one tab');
    assert.ok(await page.locator('#term-body.split').count());
    assert.match(await page.locator('#panel .term-tab.active .name').textContent(), / \| /);

    step('a terminal can be renamed');
    await palette(page, 'Rename the terminal');
    await page.locator('dialog.ask:not(#quickopen) input').fill('build');
    await page.keyboard.press('Enter');
    await page.locator('#panel .term-tab .name', { hasText: 'build' }).waitFor();

    step('find looks through what the terminal shows, and says when there is nothing');
    await page.waitForTimeout(500);
    await type(page, 'echo needle-in-the-output');
    await shows(page, 'needle-in-the-output');
    await page.keyboard.press('Control+f');
    const find = page.locator('#panel .term-find input');
    await find.waitFor();
    await find.fill('needle-in');
    await page.locator('#panel .xterm-selection div').first().waitFor();
    await find.fill('no such text anywhere');
    await page.locator('#panel .term-find .note', { hasText: 'No results' }).waitFor();
    await page.keyboard.press('Escape');
    await find.waitFor({ state: 'detached' });

    step('a terminal opened from the explorer starts in that folder');
    await page.keyboard.press('Control+Shift+E');
    await page.locator('#files li[data-path="sub"]').click({ button: 'right' });
    await page.locator('#menu li', { hasText: 'Open in terminal' }).click();
    await page.waitForTimeout(800);
    await type(page, 'pwd');
    await shows(page, path.join(root, 'sub'));

    step('the selected text, and a whole file, run in the terminal');
    const script = await open(page, 'script.txt');
    await script.locator('.cm-content').click();
    await page.keyboard.press('Control+a');
    await palette(page, 'Run the selected text');
    await shows(page, 'from-the-editor');
    await open(page, 'hello.js');
    await palette(page, 'Run the active file in the terminal');
    await shows(page, 'ran the file');

    step('all terminals can be killed at once');
    await palette(page, 'Kill all terminals');
    await page.waitForFunction(() => document.querySelectorAll('#panel .term-tab').length === 0);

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
