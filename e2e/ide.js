'use strict';
// The editing basics in the real app: colouring for more languages, colour swatches, Emmet, merge
// conflicts, Problems, Outline, light theme, auto save and a second view of a file.
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const launchApp = require('./launch');

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ce-ide-'));
const root = path.join(tmp, 'project');
const file = (name) => path.join(root, name);
const step = (text) => console.log('-', text);

const card = (page, name) => page.locator('.card', { has: page.locator(`.title[title="${name}"]`) });
const palette = async (page, command) => {
  await page.keyboard.press('Control+Shift+P');
  await page.locator('#palette input').fill(command);
  await page.keyboard.press('Enter');
};
const open = async (page, name) => {
  await page.keyboard.press('Control+Shift+E'); // the explorer, whatever the sidebar showed
  await page.click(`#files li[data-path="${name}"]`);
  await card(page, name).waitFor();
  return card(page, name);
};
const text = (page, name) => card(page, name).locator('.cm-content').innerText();

(async () => {
  fs.mkdirSync(root);
  fs.writeFileSync(file('app.ts'), "export function greet(name: string): string {\n  return `hi ${name}`;\n}\nconst n: number = 'not a number';\n");
  fs.writeFileSync(file('style.css'), 'a { color: #ff0000; background: rgb(0, 128, 0); }\n#fade { margin: 0; }\n');
  fs.writeFileSync(file('page.html'), '');
  fs.writeFileSync(file('lib.rs'), '#[derive(Debug)]\nstruct Point { x: i32 }\nfn main() {\n    println!("hi {}", 1);\n}\n');
  fs.writeFileSync(file('conflict.txt'), 'before\n<<<<<<< HEAD\nours\n=======\ntheirs\n>>>>>>> topic\nafter\n');
  fs.writeFileSync(file('notes.txt'), 'first\n');
  fs.writeFileSync(file('guide.md'), '# Title\n\n## Part one\ntext\n\n## Part two\n');
  const git = (...args) => execFileSync('git', args, { cwd: root });
  git('init', '-q');
  git('config', 'user.name', 't');
  git('config', 'user.email', 't@t');
  git('add', '-A');
  git('commit', '-qm', 'start');
  const first = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: root }).toString().trim();
  for (const [name, message] of [['a.dat', 'second'], ['bug.txt', 'introduces the bug'], ['b.dat', 'fourth']]) {
    fs.writeFileSync(file(name), name);
    git('add', '-A');
    git('commit', '-qm', message);
  }

  const app = await launchApp({ args: [root, `--user-data-dir=${tmp}/data`], env: { XDG_DATA_HOME: `${tmp}/xdg` } });
  const page = await app.firstWindow();
  page.setDefaultTimeout(30000);
  page.on('pageerror', (e) => { console.error('page error:', e); process.exitCode = 1; });
  await page.waitForSelector('#files li');
  await page.click('#trust-folder');
  await page.waitForSelector('#branch:not([hidden])');

  step('a Rust file is coloured though no CodeMirror package knows Rust');
  const rust = await open(page, 'lib.rs');
  await page.waitForFunction(() => document.querySelectorAll('.card.code .cm-line span[class]').length > 5);
  assert.ok((await rust.locator('.cm-line span[class]').count()) > 5);

  step('colours in CSS get a swatch, and an id selector does not');
  const css = await open(page, 'style.css');
  await css.locator('.cm-swatch').first().waitFor();
  assert.strictEqual(await css.locator('.cm-swatch').count(), 2, 'the hex colour and the rgb() one, not #fade');

  step('Emmet: an abbreviation expands with Tab');
  const html = await open(page, 'page.html');
  await html.locator('.cm-content').click();
  await page.keyboard.type('ul>li.item*3');
  await page.keyboard.press('Tab');
  await page.waitForFunction(() => [...document.querySelectorAll('.cm-line')].filter((l) => l.textContent.includes('<li class="item">')).length === 3);
  await page.keyboard.type('first');
  assert.match(await text(page, 'page.html'), /<li class="item">first<\/li>/, 'the cursor lands in the first place to type');

  step('snippets are offered, and a merge conflict is resolved from its buttons');
  const conflict = await open(page, 'conflict.txt');
  await conflict.locator('.cm-conflict-actions button', { hasText: 'Accept Incoming' }).click();
  await page.waitForFunction(() => document.querySelector('.card.dirty'));
  assert.strictEqual((await text(page, 'conflict.txt')).replace(/\n+/g, '\n').trim(), 'before\ntheirs\nafter');
  await page.keyboard.press('Control+s');
  await page.waitForFunction(() => document.getElementById('status').textContent.includes('Saved'));
  assert.strictEqual(fs.readFileSync(file('conflict.txt'), 'utf8'), 'before\ntheirs\nafter\n');
  assert.match(await page.locator('#status').textContent(), /conflict in it is resolved/);

  step('Problems lists what the language server found, and a click goes to the line');
  const ts = await open(page, 'app.ts');
  await ts.locator('.cm-lintRange-error').first().waitFor({ timeout: 60000 });
  await page.keyboard.press('Control+Shift+M');
  await page.locator('#problems-list li', { hasText: 'not assignable' }).waitFor();
  assert.strictEqual(await page.locator('#problems-badge').isVisible(), true);
  assert.match(await page.locator('#problems-summary').textContent(), /1 error/);
  await page.locator('#problems-status').waitFor();
  await page.locator('#problems-list li', { hasText: 'not assignable' }).click();
  await page.waitForFunction(() => [...document.querySelectorAll('.card.code')].find((c) => c.querySelector('.title[title="app.ts"]'))?.querySelector('.cm-activeLine')?.textContent.includes('not a number'));
  await page.click('#filter-error');
  await page.locator('#problems-list li', { hasText: 'not assignable' }).waitFor({ state: 'detached' });
  await page.click('#filter-error');

  step('Outline shows the symbols of the file in front, from the server or from its shape');
  await palette(page, 'Show outline');
  await page.locator('#outline-list li', { hasText: 'greet' }).waitFor();
  await open(page, 'guide.md');
  await palette(page, 'Show outline');
  await page.locator('#outline-list li', { hasText: 'Part two' }).waitFor();
  assert.strictEqual(await page.locator('#outline-list li').count(), 3);

  step('another view of a file stays in step with it');
  const notes = await open(page, 'notes.txt');
  await notes.locator('button.split').click();
  const mirror = page.locator('.card.mirror');
  await mirror.waitFor();
  await mirror.locator('.cm-content').click();
  await page.keyboard.press('Control+End');
  await page.keyboard.type('typed in the second view');
  await page.waitForFunction(() => document.querySelector('.card.code .title[title="notes.txt"]') && [...document.querySelectorAll('.card.code')].some((c) => c.textContent.includes('typed in the second view')));
  assert.match(await text(page, 'notes.txt'), /typed in the second view/);
  await page.keyboard.press('Control+s'); // saving from the second view saves the file
  await page.waitForFunction(() => ![...document.querySelectorAll('.card.dirty')].some((c) => c.querySelector('.title[title="notes.txt"]')));
  assert.match(fs.readFileSync(file('notes.txt'), 'utf8'), /typed in the second view/);
  await mirror.locator('button[title="Close"]').click();
  assert.strictEqual(await page.locator('.card.mirror').count(), 0);
  assert.strictEqual(await page.locator('.card', { has: page.locator('.title[title="notes.txt"]') }).count(), 1, 'closing the view keeps the file');

  step('auto save writes the file after a pause');
  await palette(page, 'Save files automatically');
  await page.locator('.ask li', { hasText: 'After a pause in typing' }).click();
  await page.waitForFunction(() => !document.getElementById('status').textContent.includes('xyz'));
  await (await open(page, 'notes.txt')).locator('.cm-content').click(); // brings the card back into view
  await page.keyboard.press('Control+End');
  await page.keyboard.type(' autosaved');
  await page.waitForFunction((p) => document.getElementById('status').textContent.includes('Saved automatically'), null, { timeout: 15000 });
  assert.match(fs.readFileSync(file('notes.txt'), 'utf8'), /autosaved/);
  await palette(page, 'Save files automatically');
  await page.locator('.ask li', { hasText: /^Off/ }).click();

  step('the light theme changes the interface, the editor and the terminal');
  const dark = await page.evaluate(() => getComputedStyle(document.body).backgroundColor);
  await palette(page, 'Colour theme');
  await page.locator('.ask li', { hasText: /^Light/ }).click();
  await page.waitForSelector('body.light');
  const light = await page.evaluate(() => getComputedStyle(document.body).backgroundColor);
  assert.notStrictEqual(light, dark);
  assert.ok(Number(/\d+/.exec(light)[0]) > 200, `a light page, got ${light}`);
  const editorBackground = await page.evaluate(() => getComputedStyle(document.querySelector('.cm-editor')).backgroundColor);
  assert.match(editorBackground, /rgb\(255, 255, 255\)/);
  await page.screenshot({ path: path.join(__dirname, '..', 'dist', 'light.png') });
  // Colours turned over by a rule of thumb must still be readable, on the views people use most.
  await page.evaluate(fs.readFileSync(require.resolve('axe-core/axe.min.js'), 'utf8'));
  for (const view of ['Control+Shift+E', 'Control+Shift+G', 'Control+Shift+M']) {
    await page.keyboard.press(view);
    const problems = await page.evaluate(async () => (await window.axe.run(
      { exclude: ['.cm-editor', '.xterm', 'webview'] })).violations
      .filter((v) => ['serious', 'critical'].includes(v.impact))
      .map((v) => `${v.id}: ${v.nodes.slice(0, 4).map((n) => n.target.join(' ')).join(', ')}`));
    assert.deepStrictEqual(problems, [], `light theme, ${view}`);
  }
  await palette(page, 'Colour theme');
  await page.locator('.ask li', { hasText: /^Dark/ }).click();
  await page.waitForFunction(() => !document.body.classList.contains('light'));

  step('recent folders are remembered');
  const recent = await page.evaluate(() => window.api.recentFolders());
  assert.deepStrictEqual(recent.map((f) => path.basename(f)), ['project']);

  step('bisect finds the commit that introduced a file, from the source control panel');
  git('add', '-A');
  git('commit', '-qm', 'everything the test touched');
  await page.keyboard.press('Control+Shift+G');
  await page.click('#git-more');
  await page.locator('#menu li', { hasText: 'Start bisect' }).click();
  await page.locator('.ask input').fill(first);
  await page.keyboard.press('Enter');
  await page.locator('.ask input').waitFor();
  await page.keyboard.press('Enter'); // the bad commit is HEAD, already filled in
  await page.locator('#bisect:not([hidden])').waitFor();
  assert.match(await page.locator('#bisect span').textContent(), /Bisecting: about \d more step/);
  for (let i = 0; i < 5; i++) {
    if ((await page.locator('#bisect span').textContent()).includes('first bad commit')) break;
    const buggy = fs.existsSync(file('bug.txt'));
    await page.locator(`#bisect button[data-verdict=${buggy ? 'bad' : 'good'}]`).click();
    await page.waitForTimeout(1500);
  }
  await page.waitForFunction(() => document.querySelector('#bisect span').textContent.includes('first bad commit'));
  assert.match(await page.locator('#bisect span').textContent(), /introduces the bug/);
  await page.locator('#bisect-stop').click();
  await page.locator('#bisect').waitFor({ state: 'hidden' });
  assert.strictEqual(execFileSync('git', ['rev-parse', '--abbrev-ref', 'HEAD'], { cwd: root }).toString().trim(), 'master');

  step('a repository can be cloned from the command palette, and the clone opens');
  const upstream = path.join(tmp, 'upstream');
  fs.mkdirSync(upstream);
  execFileSync('git', ['init', '-q'], { cwd: upstream });
  fs.writeFileSync(path.join(upstream, 'hello.txt'), 'hi');
  execFileSync('git', ['add', '-A'], { cwd: upstream });
  execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-qm', 'one'], { cwd: upstream });
  const into = path.join(tmp, 'clones');
  fs.mkdirSync(into);
  await palette(page, 'Git: Clone a repository');
  await page.locator('.ask input').fill(upstream);
  await page.keyboard.press('Enter');
  await page.locator('dialog.folder input').fill(`${into}/`);
  await page.keyboard.press('Control+Enter');
  await page.waitForFunction((name) => document.getElementById('folder').textContent === name, 'upstream');
  assert.ok(fs.existsSync(path.join(into, 'upstream', 'hello.txt')));
  assert.deepStrictEqual((await page.evaluate(() => window.api.recentFolders())).map((f) => path.basename(f)), ['upstream', 'project']);

  const child = app.process();
  await Promise.race([app.close(), new Promise((ok) => setTimeout(ok, 10000))]);
  child.kill('SIGKILL');
  fs.rmSync(tmp, { recursive: true, force: true });
  console.log('e2e ide passed');
})().catch((err) => {
  console.error(err);
  process.exit(1);
});
