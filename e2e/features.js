'use strict';
// Trust, crash recovery, language servers, source control, settings, policy and accessibility.
const assert = require('node:assert');
const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const launchApp = require('./launch');

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ce-features-'));
const root = path.join(tmp, 'project');
const file = (name) => path.join(root, name);
const git = (...args) => execFileSync('git', args, { cwd: root }).toString();
const step = (text) => console.log('-', text);

async function launch(env = {}) {
  const app = await launchApp({ 
    args: [root, `--user-data-dir=${tmp}/data`],
    env: { XDG_DATA_HOME: `${tmp}/xdg`, ...env },
  });
  const page = await app.firstWindow();
  page.setDefaultTimeout(30000);
  page.on('pageerror', (e) => { console.error('page error:', e); process.exitCode = 1; });
  page.on('console', (m) => m.type() === 'error' && console.error('console:', m.text()));
  await page.waitForSelector('#files li');
  return { app, page };
}

const card = (page, name) => page.locator('.card', { has: page.locator(`.title[title="${name}"]`) });
const endOfLine = async (page, name, n) => {
  await card(page, name).locator('.cm-line').nth(n).click();
  await page.keyboard.press('End');
};

(async () => {
  fs.mkdirSync(root);
  fs.writeFileSync(file('util.ts'), 'export function greet(name: string): string {\n  return `hi ${name}`;\n}\n');
  fs.writeFileSync(file('app.ts'), "import { greet } from './util';\nconst n: number = greet('a');\ngre\n");
  fs.writeFileSync(file('go.mod'), 'module demo\n\ngo 1.21\n');
  fs.writeFileSync(file('main.go'), 'package main\n\nfunc main() {\n\tvar unused int\n}\n');
  fs.writeFileSync(file('notes.txt'), 'first\n');
  git('init', '-q');
  git('config', 'user.name', 't');
  git('config', 'user.email', 't@t');
  git('config', 'commit.gpgsign', 'false');
  git('add', '-A');
  git('commit', '-qm', 'start');
  const server = http.createServer((_q, r) => r.end('<title>ok</title>ok'));
  await new Promise((ok) => server.listen(0, '127.0.0.1', ok));
  const port = server.address().port;

  let { app, page } = await launch();

  step('an untrusted folder is restricted');
  await page.waitForSelector('#trust:not([hidden])');
  assert.strictEqual(await page.locator('#branch').isHidden(), true);
  await page.click('#add-terminal');
  await page.waitForFunction(() => document.getElementById('status').textContent.includes('Trust this folder'));
  assert.strictEqual(await page.locator('.card').count(), 0);
  await page.click('#trust-folder');
  await page.waitForSelector('#branch:not([hidden])');

  step('unsaved edits survive the app being killed');
  await page.click('#files li[data-path="notes.txt"]');
  await endOfLine(page, 'notes.txt', 0);
  await page.keyboard.type(' unsaved');
  await page.waitForTimeout(1200);
  app.process().kill('SIGKILL');
  await new Promise((ok) => setTimeout(ok, 1500));
  assert.strictEqual(fs.readFileSync(file('notes.txt'), 'utf8'), 'first\n');
  ({ app, page } = await launch());
  await card(page, 'notes.txt').locator('.cm-line', { hasText: 'first unsaved' }).waitFor();
  assert.strictEqual(await page.locator('.card.dirty').count(), 1);
  assert.strictEqual(await page.locator('#trust').isHidden(), true, 'trust is remembered');
  fs.chmodSync(file('notes.txt'), 0o755);
  await endOfLine(page, 'notes.txt', 0);
  await page.keyboard.press('Control+s');
  await page.waitForFunction(() => !document.querySelector('.card.dirty'));
  assert.strictEqual(fs.readFileSync(file('notes.txt'), 'utf8'), 'first unsaved\n');
  assert.strictEqual(fs.statSync(file('notes.txt')).mode & 0o777, 0o755, 'file mode kept');
  assert.deepStrictEqual(fs.readdirSync(root).filter((n) => n.endsWith('.tmp')), []);

  step('TypeScript: errors, completion, hover, definition');
  await page.click('#files li[data-path="app.ts"]');
  const ts = card(page, 'app.ts');
  await ts.locator('.cm-lintRange-error').first().waitFor();
  await endOfLine(page, 'app.ts', 2);
  await page.keyboard.press('Control+Space');
  await page.locator('.cm-completionLabel', { hasText: /^greet$/ }).first().waitFor();
  await page.keyboard.press('Escape');
  // The server may still be loading on the first hover, so move away and try again.
  for (let attempt = 1; ; attempt++) {
    await page.mouse.move(5, 5);
    await page.waitForTimeout(500);
    await ts.locator('.cm-line').nth(1).getByText('greet').hover();
    const shown = await page.locator('.cm-hover', { hasText: 'greet(name: string): string' }).waitFor({ timeout: 8000 }).then(() => true, () => false);
    if (shown) break;
    assert.ok(attempt < 4, 'hover shows the signature');
  }
  await ts.locator('.cm-line').nth(1).getByText('greet').click();
  await page.keyboard.press('F12');
  await card(page, 'util.ts').waitFor();

  step('Go: errors from gopls');
  await page.click('#files li[data-path="main.go"]');
  await card(page, 'main.go').locator('.cm-lintRange-error').first().waitFor({ timeout: 60000 });

  step('source control: diff, stage, commit');
  await page.keyboard.press('Control+Shift+G');
  await page.locator('#changes li[data-path="notes.txt"]').click();
  await page.locator('.card.diff .cm-changedLine').first().waitFor();
  await page.screenshot({ path: path.join(__dirname, '..', 'dist', 'scm.png') });
  await page.locator('#changes li[data-path="notes.txt"]').hover();
  await page.locator('#changes li[data-path="notes.txt"] button[title="Stage"]').click();
  await page.locator('.scm-section[data-name="staged"] li[data-path="notes.txt"]').waitFor();
  await page.fill('#commit-message', 'from the app');
  await page.click('#commit');
  await page.waitForFunction(() => document.getElementById('status').textContent === 'Committed');
  assert.strictEqual(git('log', '-1', '--format=%s').trim(), 'from the app');

  step('history, commit diff, branches, stash, blame and discard');
  const commits = page.locator('.scm-section[data-name="commits"] .commit');
  await commits.filter({ hasText: 'from the app' }).click();
  await page.locator('.commit-files li', { hasText: 'notes.txt' }).click();
  await page.locator('.card.diff .title', { hasText: /commit [0-9a-f]{7}/ }).waitFor();
  await page.click('#switch-branch');
  await page.locator('.ask li', { hasText: 'Create new branch' }).click();
  await page.locator('.ask input').fill('feature');
  await page.keyboard.press('Enter');
  await page.waitForFunction(() => document.getElementById('branch-name').textContent === 'feature');
  fs.writeFileSync(file('notes.txt'), 'changed outside\n');
  await page.click('#git-more');
  await page.locator('#menu li', { hasText: 'Stash all' }).click();
  await page.locator('.ask input').press('Enter');
  await page.waitForFunction(() => document.getElementById('status').textContent === 'Stash: done');
  assert.strictEqual(fs.readFileSync(file('notes.txt'), 'utf8'), 'first unsaved\n');
  await page.click('.scm-section[data-name="stashes"] .section-title');
  await page.locator('.scm-section[data-name="stashes"] .row').hover();
  await page.click('.scm-section[data-name="stashes"] button[title="Pop"]');
  await page.locator('#changes li[data-path="notes.txt"]').hover();
  await page.click('#changes li[data-path="notes.txt"] button[title="Discard changes"]');
  await page.click('dialog.confirm .yes');
  await page.waitForFunction(() => !document.querySelector('#changes li'));
  assert.strictEqual(fs.readFileSync(file('notes.txt'), 'utf8'), 'first unsaved\n');
  await page.keyboard.press('Control+Shift+E');
  await page.locator('#open-list li[data-card="notes.txt"]').click();
  await page.keyboard.press('Control+Shift+G');
  await card(page, 'notes.txt').locator('.cm-line').first().click();
  await card(page, 'notes.txt').locator('.cm-blame', { hasText: 'from the app' }).waitFor();
  await page.click('.scm-section[data-name="file"] .section-title');
  await page.locator('.scm-section[data-name="file"] .row', { hasText: 'from the app' }).waitFor();
  await page.click('.scm-section[data-name="branches"] .section-title');
  await page.locator('.scm-section[data-name="commits"] .commit').filter({ hasText: 'from the app' }).click();
  await page.screenshot({ path: path.join(__dirname, '..', 'dist', 'scm.png') });

  step('source control floats on the canvas and docks back');
  await page.click('#scm-float');
  const floating = page.locator('.card.scm');
  await floating.locator('#switch-branch').waitFor();
  await page.keyboard.press('Control+Shift+E');
  assert.ok(await floating.locator('#commit-message').isVisible(), 'stays while the sidebar shows files');
  fs.writeFileSync(file('notes.txt'), 'edited while floating\n');
  await floating.locator('#changes li[data-path="notes.txt"]').waitFor();
  await page.screenshot({ path: path.join(__dirname, '..', 'dist', 'scm-card.png') });
  await floating.locator('.dock').click();
  assert.strictEqual(await floating.count(), 0);
  assert.ok(await page.locator('aside #scm-view #commit-message').isVisible());
  fs.writeFileSync(file('notes.txt'), 'first unsaved\n');

  step('follow mode: agent edits open, highlight, and can be kept or undone');
  const lines = (n, edit = {}) => Array.from({ length: n }, (_, i) => edit[i] ?? `row ${i}`).join('\n') + '\n';
  fs.writeFileSync(file('agent.txt'), lines(40));
  fs.writeFileSync(file('gone.txt'), 'keep me\n');
  fs.writeFileSync(file('mine.txt'), 'uncommitted work of mine\n');
  const staged = git('diff', '--cached', '--name-only');
  await page.click('#follow');
  await page.locator('#follow-summary', { hasText: 'no changes yet' }).waitFor();
  // What an agent would do: edit, create and delete, outside the app.
  fs.writeFileSync(file('agent.txt'), lines(40, { 3: 'row three by agent', 30: 'row thirty by agent' }));
  fs.writeFileSync(file('created.txt'), 'made by agent\n');
  fs.rmSync(file('gone.txt'));
  await page.locator('#follow-summary', { hasText: '3 files to review' }).waitFor();
  const agent = card(page, 'agent.txt');
  await agent.locator('.cm-changedLine').first().waitFor();
  await card(page, 'created.txt').locator('.cm-changedLine').waitFor();
  assert.strictEqual(git('diff', '--cached', '--name-only'), staged, 'the real index is untouched');
  await page.locator('#follow-files li[data-path="agent.txt"]').click();
  await page.screenshot({ path: path.join(__dirname, '..', 'dist', 'follow.png') });
  // Undo one change, keep the other.
  await agent.locator('button[name=reject]').first().click();
  await page.waitForFunction(() => document.getElementById('status').textContent === 'Saved agent.txt');
  assert.strictEqual(fs.readFileSync(file('agent.txt'), 'utf8'), lines(40, { 30: 'row thirty by agent' }));
  await agent.locator('button[name=accept]').first().click();
  await page.locator('#follow-summary', { hasText: '2 files to review' }).waitFor();
  assert.strictEqual(await agent.locator('.review-bar').count(), 0);
  // Undo the rest: the new file is trashed, the deleted one returns.
  await page.click('#follow-undo');
  await page.click('dialog.confirm .yes');
  await page.locator('#follow-summary', { hasText: 'no changes yet' }).waitFor();
  assert.ok(!fs.existsSync(file('created.txt')), 'new file removed');
  assert.strictEqual(fs.readFileSync(file('gone.txt'), 'utf8'), 'keep me\n');
  assert.strictEqual(fs.readFileSync(file('mine.txt'), 'utf8'), 'uncommitted work of mine\n');
  // A later change is measured from what was kept.
  fs.writeFileSync(file('agent.txt'), lines(40, { 10: 'again', 30: 'row thirty by agent' }));
  await page.locator('#follow-summary', { hasText: '1 file to review' }).waitFor();
  await agent.locator('.review-bar button', { hasText: 'Undo file' }).click();
  await page.locator('#follow-summary', { hasText: 'no changes yet' }).waitFor();
  assert.strictEqual(fs.readFileSync(file('agent.txt'), 'utf8'), lines(40, { 30: 'row thirty by agent' }));
  await page.click('#follow-stop');
  assert.ok(await page.locator('#follow-bar').isHidden());

  step('command palette and settings');
  await page.keyboard.press('Control+Shift+P');
  await page.keyboard.type('settings');
  await page.keyboard.press('Enter');
  await page.waitForSelector('#settings[open]');
  await page.fill('#settings input[name="editor.fontSize"]', '18');
  await page.screenshot({ path: path.join(__dirname, '..', 'dist', 'settings.png') });
  await page.click('#settings .primary');
  await page.waitForFunction(() => getComputedStyle(document.querySelector('.cm-editor')).fontSize === '18px');
  // Shortcuts are changed in their own window.
  await page.keyboard.press('Control+Shift+P');
  await page.keyboard.type('Open keyboard shortcuts');
  await page.keyboard.press('Enter');
  await page.waitForSelector('#shortcuts[open]');
  await page.fill('#shortcuts input[type=search]', 'toggle terminal panel');
  await page.locator('#shortcuts tbody tr', { hasText: 'Toggle terminal panel' }).locator('button[title="Change the shortcut"]').click();
  await page.keyboard.press('Control+j');
  await page.keyboard.press('Enter');
  await page.waitForFunction(() => /Ctrl\+J/.test(document.querySelector('#shortcuts tbody')?.textContent ?? ''));
  await page.click('#shortcuts .actions .primary');
  await page.evaluate(() => document.activeElement.blur());
  await page.keyboard.press('Control+j');
  await page.waitForSelector('#panel:not([hidden]) .term-tab');

  step('terminal copy and paste');
  const clip = {
    read: () => app.evaluate(({ clipboard }) => clipboard.readText()),
    write: (text) => app.evaluate(({ clipboard }, value) => clipboard.writeText(value), text),
  };
  const before = await clip.read();
  const rows = page.locator('#panel .term:not([hidden]) .xterm-rows');
  const shows = (text) => page.waitForFunction(
    (t) => document.querySelector('#panel .term:not([hidden]) .xterm-rows')?.textContent.includes(t), text);
  await page.waitForTimeout(800);
  await clip.write('echo pasted-$((1+1))');
  for (const [key, count] of [['Control+v', 1], ['Control+Shift+V', 2], ['Shift+Insert', 3]]) {
    await page.keyboard.press(key);
    await page.keyboard.press('Enter');
    await page.waitForFunction((n) => (document.querySelector('#panel .term:not([hidden]) .xterm-rows').textContent.match(/pasted-2/g) ?? []).length === n, count)
      .catch(() => { throw new Error(`${key} did not paste exactly once`); });
  }
  const word = async () => rows.locator('> div', { hasText: /^pasted-2/ }).first().boundingBox();
  for (const key of ['Control+c', 'Control+Shift+C', 'Control+Insert']) {
    await clip.write('');
    const at = await word();
    await page.mouse.dblclick(at.x + 20, at.y + at.height / 2);
    await page.keyboard.press(key);
    await page.waitForTimeout(200);
    assert.strictEqual(await clip.read(), 'pasted-2', `${key} copies`);
  }
  await clip.write('');
  const at = await word();
  await page.mouse.dblclick(at.x + 20, at.y + at.height / 2);
  await page.mouse.click(at.x + 20, at.y + at.height / 2, { button: 'right' });
  await page.click('#menu li:has-text("Copy")');
  await page.waitForTimeout(200);
  assert.strictEqual(await clip.read(), 'pasted-2', 'menu copies');
  await clip.write('echo from-menu');
  await page.mouse.click(at.x + 20, at.y + at.height / 2, { button: 'right' });
  await page.click('#menu li:has-text("Paste")');
  await page.keyboard.press('Enter');
  await shows('from-menu');
  // With nothing selected, Ctrl+C still interrupts.
  await page.keyboard.type('sleep 30\n');
  await page.waitForTimeout(500);
  await page.keyboard.press('Control+c');
  await page.keyboard.type('echo stopped-$((2+2))\n');
  await shows('stopped-4');
  await clip.write(before);

  step('a running program is asked about before it is stopped');
  await page.waitForTimeout(800);
  await page.keyboard.type('sleep 60\n');
  await page.waitForTimeout(800);
  await page.click('#panel .term-tab button[title="Kill terminal"]');
  await page.locator('dialog.confirm p', { hasText: 'still running' }).waitFor();
  await page.click('dialog.confirm .no');
  assert.strictEqual(await page.locator('#panel .term-tab').count(), 1);
  // Closing the window asks too, in the app.
  await page.click('#win-close');
  await page.locator('dialog.confirm p', { hasText: 'still running a program' }).waitFor();
  await page.screenshot({ path: path.join(__dirname, '..', 'dist', 'confirm.png') });
  await page.click('dialog.confirm .no');
  await page.click('#panel .term-tab button[title="Kill terminal"]');
  await page.click('dialog.confirm .yes');
  await page.waitForSelector('#panel', { state: 'hidden' });

  step('the folder picker opens another folder');
  await page.keyboard.press('Control+Shift+E');
  fs.mkdirSync(path.join(tmp, 'second project'));
  fs.writeFileSync(path.join(tmp, 'second project', 'other.txt'), 'x');
  await page.click('#open');
  const picker = page.locator('dialog.folder input');
  await page.waitForFunction((r) => document.querySelector('dialog.folder input')?.value === `${r}/`, root);
  await picker.fill(`${tmp}/sec`);
  await page.locator('dialog.folder li', { hasText: 'second project' }).waitFor();
  await page.screenshot({ path: path.join(__dirname, '..', 'dist', 'picker.png') });
  await picker.press('Enter');
  await picker.press('Control+Enter');
  await page.waitForSelector('#files li[data-path="other.txt"]');
  await page.click('#open');
  await picker.fill(root);
  await page.click('dialog.folder .yes');
  await page.waitForSelector('#files li[data-path="notes.txt"]');

  step('no serious accessibility problems');
  await page.keyboard.press('Control+Shift+E');
  await page.evaluate(fs.readFileSync(require.resolve('axe-core/axe.min.js'), 'utf8'));
  const problems = await page.evaluate(async () => (await window.axe.run(
    { exclude: ['.cm-editor', '.xterm', 'webview'] })).violations
    .filter((v) => ['serious', 'critical'].includes(v.impact))
    .map((v) => `${v.id}: ${v.nodes.slice(0, 3).map((n) => n.target.join(' ')).join(', ')}`));
  assert.deepStrictEqual(problems, []);
  // Choosing Close in that dialog really closes, even with a program running.
  await page.click('#add-terminal').catch(() => {});
  await page.waitForSelector('.card.shell .xterm-rows');
  await page.waitForTimeout(800);
  await page.keyboard.type('sleep 60\n');
  await page.waitForTimeout(800);
  const closed = app.waitForEvent('close');
  await page.click('#win-close');
  await page.click('dialog.confirm .yes').catch(() => {});
  await closed;

  step('company policy locks settings and limits sites');
  const policy = path.join(tmp, 'policy.json');
  fs.writeFileSync(policy, JSON.stringify({ 'terminal.enabled': false, 'browser.allowedHosts': ['localhost'] }));
  ({ app, page } = await launch({ ATELIER_POLICY: policy }));
  assert.strictEqual(await page.locator('#add-terminal').isHidden(), true);
  await page.click('#add-browser');
  const address = page.locator('.card header input[placeholder="localhost:5173"]');
  await address.fill(`127.0.0.1:${port}`);
  await address.press('Enter');
  await page.waitForFunction(() => /Could not load .*(BLOCKED|FAILED)/.test(document.getElementById('status').textContent));
  assert.strictEqual(await page.evaluate(() => document.querySelector('webview').executeJavaScript('document.body.innerText')), '');
  await page.keyboard.press('Control+,');
  assert.strictEqual(await page.locator('#settings input[name="terminal.enabled"]').isDisabled(), true);
  await app.close();

  const log = fs.readFileSync(path.join(tmp, 'data', 'logs', 'main.log'), 'utf8');
  assert.ok(log.includes('blocked a page') && !log.includes('unsaved'), 'logged, without file contents');
  server.close();
  fs.rmSync(tmp, { recursive: true, force: true });
  console.log('features passed');
  process.exit(process.exitCode ?? 0);
})().catch((e) => { console.error(e); process.exit(1); });
