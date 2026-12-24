'use strict';
// What the language server adds in the real app (TypeScript's): other uses of a name, coloured names, notes above
// functions, peeking at a definition or at references, expanding the selection by the server's ranges, the symbols
// in the breadcrumbs, next problem, organize imports, actions on save, formatting a paste, and changing imports
// when a file is renamed.
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const launchApp = require('./launch');

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ce-vscode-lang-'));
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
const text = (page, name) => card(page, name).locator('.cm-content').innerText();
const selected = (page) => page.evaluate(() => { const n = [...document.querySelectorAll('[data-status=position]')].map((x) => /\((\d+) selected\)/.exec(x.textContent)?.[1]).find(Boolean); return Number(n ?? 0); });
// Puts the cursor on a line of a file, at a column (from 0).
const goTo = async (page, name, line, col) => {
  await open(page, name);
  await card(page, name).locator('.cm-content').click();
  await page.keyboard.press('Control+Home');
  for (let i = 1; i < line; i++) await page.keyboard.press('ArrowDown');
  await page.keyboard.press('Home');
  for (let i = 0; i < col; i++) await page.keyboard.press('ArrowRight');
};

(async () => {
  fs.mkdirSync(root);
  fs.mkdirSync(data);
  fs.writeFileSync(path.join(data, 'settings.json'), JSON.stringify({
    'quality.enabled': false, 'editor.codeLens': true, 'editor.formatOnPaste': true, 'editor.codeActionsOnSave': ['source.removeUnusedImports'],
  }));
  fs.writeFileSync(file('tsconfig.json'), JSON.stringify({ compilerOptions: { strict: true, noEmit: true, target: 'es2022', module: 'esnext', moduleResolution: 'bundler' }, include: ['*.ts'] }));
  fs.writeFileSync(file('util.ts'), 'export function greet(name: string): string {\n  return `hi ${name}`;\n}\nexport const unused = 1;\n');
  fs.writeFileSync(file('app.ts'), "import { greet, unused } from './util';\nimport { greet as again } from './util';\nconst message = greet('a');\nfunction parent(): string {\n  const inner = greet('b');\n  return inner + message;\n}\nconsole.log(parent(), again('c'));\n");
  fs.writeFileSync(file('save.ts'), "import { unused } from './util';\nexport const x = 1;\n");
  fs.writeFileSync(file('bad.ts'), "export const bad: number = 'x';\n");
  fs.writeFileSync(file('fmt.ts'), 'export const ok = 1;\n');

  const app = await launchApp({ args: [root, `--user-data-dir=${data}`], env: { XDG_DATA_HOME: `${tmp}/xdg` } });
  app.process().stderr.on('data', (d) => { for (const line of String(d).split('\n')) if (line.trim() && !/EGL|gpu|GPU|viz_main|GLContext|dbus|ozone|vaapi|Fontconfig|git:run|needTrust|main\.js:|^\s+at /i.test(line)) console.log('main:', line.slice(0, 300)); });
  const page = await app.firstWindow();
  page.setDefaultTimeout(60000);
  page.on('pageerror', (e) => { console.error('page error:', e); process.exitCode = 1; });
  try {
    await page.waitForSelector('#files li');
    await page.click('#trust-folder');

    step('a note above a function says how many places use it');
    const util = await open(page, 'util.ts');
    await util.locator('.cm-lens a', { hasText: 'reference' }).first().waitFor({ timeout: 90000 });

    step('other uses of the name under the cursor are marked, and names are coloured by what they are');
    await goTo(page, 'app.ts', 3, 8); // inside "message"
    await card(page, 'app.ts').locator('.cm-occurrence').first().waitFor();
    assert.ok((await card(page, 'app.ts').locator('.cm-occurrence').count()) >= 2);
    await card(page, 'app.ts').locator('.cm-sem-function').first().waitFor();

    step('a definition and the references can be looked at under the line, without leaving it');
    await goTo(page, 'app.ts', 3, 18); // inside "greet"
    await palette(page, 'Peek definition');
    const peek = card(page, 'app.ts').locator('.cm-peek');
    await peek.waitFor();
    assert.match(await peek.locator('.cm-peek-title').textContent(), /util\.ts:1/);
    assert.match(await peek.locator('.cm-peek-preview').textContent(), /export function greet/);
    await page.keyboard.press('Escape');
    await peek.waitFor({ state: 'detached' });
    await palette(page, 'Peek references');
    await peek.waitFor();
    assert.ok((await peek.locator('.cm-peek-list li').count()) >= 3, 'the uses are listed');
    await peek.locator('.cm-peek-list li').nth(1).dispatchEvent('mousedown');
    await page.keyboard.press('Escape');
    await peek.waitFor({ state: 'detached' });

    step('expanding the selection grows by the server\'s ranges');
    await goTo(page, 'app.ts', 3, 24); // after the a in greet('a')
    const sizes = [];
    for (let i = 0; i < 3; i++) {
      await page.keyboard.press('Alt+Shift+ArrowRight');
      await page.waitForTimeout(700);
      sizes.push(await selected(page));
    }
    assert.ok(sizes[0] > 0 && sizes[1] > sizes[0] && sizes[2] > sizes[1], `each step is larger: ${sizes}`);

    step('the breadcrumbs name the function the cursor is in');
    await goTo(page, 'app.ts', 5, 4);
    await card(page, 'app.ts').locator('.crumb.symbol', { hasText: 'parent' }).waitFor();

    step('F8 goes to the next problem');
    const bad = await open(page, 'bad.ts');
    await bad.locator('.cm-lintRange-error').first().waitFor({ timeout: 90000 });
    await bad.locator('.cm-content').click();
    await page.keyboard.press('Control+Home');
    await page.keyboard.press('F8');
    await page.waitForFunction(() => [...document.querySelectorAll('[data-status=position]')].some((n) => /Ln 1, Col (1[4-9]|2\d)/.test(n.textContent)));

    step('organize imports joins and sorts them, and remove unused imports takes out what is not used');
    await open(page, 'app.ts');
    await card(page, 'app.ts').locator('.cm-content').click();
    assert.strictEqual((await text(page, 'app.ts')).match(/from '\.\/util'/g).length, 2);
    await palette(page, 'Organize imports');
    await page.waitForFunction(() => ((([...document.querySelectorAll('.card.code')].find((c) => c.querySelector('.title[title="app.ts"]'))?.querySelector('.cm-content').innerText) ?? '').match(/from '\.\/util'/g) ?? []).length === 1);
    await palette(page, 'Remove unused imports');
    await page.waitForFunction(() => ![...document.querySelectorAll('.card.code')].find((c) => c.querySelector('.title[title="app.ts"]'))?.querySelector('.cm-content').innerText.includes('unused'));

    step('actions on save run when a file is saved by hand');
    const save = await open(page, 'save.ts');
    await save.locator('.cm-lintRange, .cm-content').first().waitFor();
    await page.waitForTimeout(3000);
    await save.locator('.cm-content').click();
    await page.keyboard.press('Control+End');
    await page.keyboard.type('export const y = 2;');
    await page.keyboard.press('Control+s');
    await page.waitForFunction(() => document.getElementById('status').textContent.includes('Saved save.ts'));
    assert.doesNotMatch(fs.readFileSync(file('save.ts'), 'utf8'), /unused/);

    step('what is pasted is formatted');
    const fmt = await open(page, 'fmt.ts');
    await fmt.locator('.cm-content').click();
    await page.keyboard.press('Control+End');
    await page.keyboard.type('\n');
    await app.evaluate(({ clipboard }) => clipboard.writeText('export const   spaced  =  2;'));
    await page.keyboard.press('Control+v');
    await page.waitForFunction(() => [...document.querySelectorAll('.card.code')].find((c) => c.querySelector('.title[title="fmt.ts"]'))?.querySelector('.cm-content').innerText.includes('export const spaced = 2;'));

    step('renaming a file changes the imports of it');
    await open(page, 'app.ts');
    await page.keyboard.press('Control+Shift+E');
    await page.locator('#files li[data-path="util.ts"]').click({ button: 'right' });
    await page.locator('#menu li', { hasText: 'Rename' }).click();
    await page.keyboard.press('Control+a');
    await page.keyboard.type('helpers.ts');
    await page.keyboard.press('Enter');
    await page.locator('dialog.confirm', { hasText: 'Change the imports' }).waitFor();
    await page.locator('dialog.confirm button.yes').click();
    await page.waitForFunction(() => /\.\/helpers/.test([...document.querySelectorAll('.card.code')].find((c) => c.querySelector('.title[title="app.ts"]'))?.querySelector('.cm-content').innerText ?? ''));
    assert.ok(fs.existsSync(file('helpers.ts')) && !fs.existsSync(file('util.ts')));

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
