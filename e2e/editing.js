'use strict';
// Replace in files, and the language features of the editor: references, rename, format, quick
// fixes and symbols, in the real app.
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const launchApp = require('./launch');

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ce-editing-'));
const root = path.join(tmp, 'project');
const file = (name) => path.join(root, name);
const read = (name) => fs.readFileSync(file(name), 'utf8');
const step = (text) => console.log('-', text);
const card = (page, name) => page.locator('.card', { has: page.locator(`.title[title="${name}"]`) });
const status = (page) => page.locator('#status');

async function open(page, name) {
  await page.keyboard.press('Control+Shift+E');
  await page.click(`#files li[data-path="${name}"]`);
  await card(page, name).waitFor();
}

// Flies to a card that is already open.
async function show(page, name) {
  await page.keyboard.press('Control+Shift+E');
  await page.click(`#open-list li[data-card="${name}"]`);
}

// The server may still be loading, so a feature gets a few tries.
async function eventually(what, attempt, tries = 6) {
  for (let i = 1; ; i++) {
    try {
      return await attempt();
    } catch (err) {
      if (i >= tries) throw new Error(`${what}: ${err.message}`);
      await new Promise((ok) => setTimeout(ok, 1500));
    }
  }
}

(async () => {
  fs.mkdirSync(root);
  fs.mkdirSync(path.join(tmp, 'data'));
  fs.writeFileSync(path.join(tmp, 'data', 'settings.json'), JSON.stringify({ 'editor.formatOnSave': true }));
  fs.writeFileSync(file('tsconfig.json'), JSON.stringify({ compilerOptions: { strict: true, noUnusedLocals: true, noEmit: true }, include: ['*.ts'] }));
  fs.writeFileSync(file('util.ts'), 'export function greet(name: string): string {\n  return `hi ${name}`;\n}\n');
  fs.writeFileSync(file('app.ts'), "import { greet } from './util';\nexport const a: string = greet('a');\n");
  fs.writeFileSync(file('third.ts'), "import { greet } from './util';\nexport const b: string = greet('b');\n");
  fs.writeFileSync(file('unused.ts'), "import { greet } from './util';\nexport const c = 1;\n");
  fs.writeFileSync(file('fmt.ts'), "const   x:number  =  'a';\nfunction f(a:number){return a}\nexport { x, f };\n");
  fs.writeFileSync(file('fmt2.ts'), 'export const   y  =  1;\n');
  fs.writeFileSync(file('notes.txt'), 'cat dog cat\n');
  fs.writeFileSync(file('more.txt'), 'cat\n');

  const app = await launchApp({ args: [root, `--user-data-dir=${tmp}/data`], env: { XDG_DATA_HOME: `${tmp}/xdg` } });
  const page = await app.firstWindow();
  page.setDefaultTimeout(30000);
  page.on('pageerror', (e) => { console.error('page error:', e); process.exitCode = 1; });
  await page.waitForSelector('#files li');
  await page.click('#trust-folder');
  await page.waitForSelector('#trust', { state: 'hidden' });

  step('replace in files: previews, all, unsaved files left alone, undo');
  await open(page, 'more.txt');
  await card(page, 'more.txt').locator('.cm-line').first().click();
  await page.keyboard.press('End');
  await page.keyboard.type(' typed');
  await page.waitForSelector('.card.dirty');
  await page.keyboard.press('Control+Shift+F');
  await page.fill('#query', 'cat');
  await page.locator('#results .match').first().waitFor();
  await page.fill('#replacement', 'bird');
  await page.locator('#results ins', { hasText: 'bird' }).first().waitFor();
  assert.strictEqual(await page.locator('#results mark.old').first().textContent(), 'cat');
  await page.click('#replace-all');
  await page.locator('.confirm .yes').click();
  await page.waitForFunction(() => /^Replaced 2 matches in 1 file/.test(document.getElementById('summary').textContent));
  assert.match(await page.locator('#summary').textContent(), /1 file left alone \(has unsaved changes\)/);
  assert.strictEqual(read('notes.txt'), 'bird dog bird\n');
  assert.strictEqual(read('more.txt'), 'cat\n', 'a file with unsaved edits is not touched');
  await page.click('#undo-replace');
  await page.waitForFunction(() => /^Put back 1 file/.test(document.getElementById('summary').textContent));
  await page.waitForSelector('#results[aria-busy="false"]');
  assert.strictEqual(read('notes.txt'), 'cat dog cat\n');

  step('replace one match, and a regular expression with groups');
  await page.locator('#results .match', { hasText: 'notes' }).or(page.locator('#results li', { has: page.locator('.file[title="notes.txt"]') }).locator('.match').first()).first().hover();
  await page.locator('#results li', { has: page.locator('.file[title="notes.txt"]') }).locator('.match').last().locator('.row-action').click();
  await page.waitForFunction(() => /^Replaced 1 match in 1 file/.test(document.getElementById('summary').textContent));
  await page.waitForSelector('#results[aria-busy="false"]');
  assert.strictEqual(read('notes.txt'), 'cat dog bird\n');
  await page.click('#use-regex');
  await page.fill('#query', '(cat) (dog)');
  await page.fill('#replacement', '$2 $1');
  await page.locator('#results ins', { hasText: 'dog cat' }).waitFor();
  await page.click('#replace-all');
  await page.locator('.confirm .yes').click();
  await page.waitForFunction(() => /^Replaced/.test(document.getElementById('summary').textContent));
  assert.strictEqual(read('notes.txt'), 'dog cat bird\n', 'groups are swapped');
  await page.fill('#query', '(dog) (cat) (bird)');
  await page.fill('#replacement', '$3 $2 $1');
  await page.locator('#results ins', { hasText: 'bird cat dog' }).waitFor();
  await page.click('#replace-all');
  await page.locator('.confirm .yes').click();
  await page.waitForFunction(() => /^Replaced 1 match/.test(document.getElementById('summary').textContent));
  assert.strictEqual(read('notes.txt'), 'bird cat dog\n');
  await page.click('#use-regex');
  await page.fill('#replacement', '');
  await page.fill('#query', '');

  step('references are listed in the search view');
  await open(page, 'util.ts');
  const util = card(page, 'util.ts');
  await eventually('references', async () => {
    await util.locator('.cm-line').first().getByText('greet').click();
    await page.keyboard.press('Shift+F12');
    await page.locator('#results.static .file[title="app.ts"]').waitFor({ timeout: 5000 });
  });
  await page.locator('#results.static .file[title="third.ts"]').waitFor();
  assert.match(await page.locator('#summary').textContent(), /^References to greet: \d+ matches in 4 files/);
  await page.locator('#results.static .file[title="app.ts"] + ul .match').first().click();
  await card(page, 'app.ts').waitFor();

  step('rename changes open editors and files that are not open');
  await show(page, 'util.ts');
  await util.locator('.cm-line').first().getByText('greet').click();
  await eventually('rename', async () => {
    await page.keyboard.press('F2');
    await page.locator('dialog.ask input').waitFor({ timeout: 5000 });
    assert.strictEqual(await page.locator('dialog.ask input').inputValue(), 'greet');
    await page.locator('dialog.ask input').fill('welcome');
    await page.keyboard.press('Enter');
    await page.waitForFunction(() => /Renamed greet to welcome/.test(document.getElementById('status').textContent), null, { timeout: 8000 });
  });
  assert.match(await util.locator('.cm-content').textContent(), /function welcome\(/);
  assert.match(await card(page, 'app.ts').locator('.cm-content').textContent(), /import \{ welcome \}/);
  // Not open in an editor, so written to disk.
  assert.match(read('third.ts'), /import \{ welcome \} from '\.\/util';\nexport const b: string = welcome\('b'\);/);
  assert.match(read('util.ts'), /function greet\(/, 'open files change only in their editors until saved');
  await page.keyboard.press('Control+Alt+s');
  await page.waitForFunction(() => !document.querySelector('.card.dirty') || document.querySelectorAll('.card.dirty').length === 1);
  assert.match(read('util.ts'), /function welcome\(/);

  step('format on save, and format on request');
  await open(page, 'fmt.ts');
  await card(page, 'fmt.ts').locator('.cm-lintRange-error').first().waitFor({ timeout: 60000 });
  await card(page, 'fmt.ts').locator('.cm-line').first().click();
  await page.keyboard.type(' ');
  await page.keyboard.press('Control+s');
  await page.waitForFunction(() => !document.querySelector('.card.dirty .title[title="fmt.ts"]'));
  assert.match(read('fmt.ts'), /^const x: number = 'a';\nfunction f\(a: number\) \{ return a \}/);
  await open(page, 'fmt2.ts');
  await eventually('format', async () => {
    await card(page, 'fmt2.ts').locator('.cm-line').first().click();
    await page.keyboard.press('Shift+Alt+f');
    await page.waitForFunction(() => document.querySelector('.card .cm-content')?.textContent !== undefined, null, { timeout: 2000 });
    assert.match(await card(page, 'fmt2.ts').locator('.cm-content').textContent(), /^export const y = 1;/);
  });

  step('quick fix removes the unused import');
  await open(page, 'unused.ts');
  const unused = card(page, 'unused.ts');
  await unused.locator('.cm-lintRange').first().waitFor({ timeout: 60000 });
  await unused.locator('.cm-line').first().getByText('welcome').click();
  // One press, and a long wait: pressing again while the first answer is on its way opens two lists.
  await page.keyboard.press('Control+.');
  await page.locator('dialog.ask li').first().waitFor({ timeout: 40000 });
  await page.locator('dialog.ask li', { hasText: /remove/i }).first().click();
  await page.waitForFunction(() => !/import/.test([...document.querySelectorAll('.card')].find((c) => c.querySelector('.title[title="unused.ts"]'))?.querySelector('.cm-content')?.textContent ?? 'import'));

  step('go to symbol in the file and in the workspace');
  await show(page, 'util.ts');
  await util.locator('.cm-line').first().click();
  await page.keyboard.press('Control+Shift+o');
  await page.locator('dialog.ask li', { hasText: 'welcome' }).first().waitFor({ timeout: 40000 });
  await page.keyboard.press('Enter');
  await page.waitForFunction(() => !document.querySelector('dialog.ask'));
  await page.keyboard.press('Control+t');
  await page.locator('dialog.ask input').fill('welcome');
  await page.keyboard.press('Enter');
  await page.locator('dialog.ask li', { hasText: 'welcome' }).first().waitFor();
  await page.keyboard.press('Escape');

  await page.screenshot({ path: path.join(__dirname, '..', 'dist', 'editing.png') });
  // The app asks before closing with unsaved edits, so save them; and never wait for it for long.
  step('closing');
  await page.keyboard.press('Escape');
  await page.keyboard.press('Control+Alt+s');
  await page.waitForFunction(() => !document.querySelector('.card.dirty'));
  const child = app.process();
  await Promise.race([app.close(), new Promise((ok) => setTimeout(ok, 10000))]);
  child.kill('SIGKILL');
  fs.rmSync(tmp, { recursive: true, force: true });
  console.log('editing: ok');
})().catch((err) => {
  console.error(err);
  process.exit(1);
});
