'use strict';
// The merge editor and the branch work around it, in the real app: a conflicted file opened in the merge editor, each
// conflict settled in a different way, the result edited by hand, completing it (saved and staged), then publishing,
// renaming, following, detaching, and fetching by itself.
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const launchApp = require('./launch');

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ce-vscode-merge-'));
const root = path.join(tmp, 'project');
const remote = path.join(tmp, 'remote.git');
const other = path.join(tmp, 'other');
const data = path.join(tmp, 'data');
const step = (text) => console.log('-', text);
const git = (cwd, ...args) => { try { return execFileSync('git', ['-c', 'user.name=T', '-c', 'user.email=t@example.com', '-c', 'init.defaultBranch=main', ...args], { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim(); } catch (err) { return `failed: ${err.stderr}`; } };
const stop = (app) => { try { app.process().kill('SIGKILL'); } catch { /* already closed */ } };
const palette = async (page, command) => {
  await page.keyboard.press('Control+Shift+P');
  await page.locator('#palette input').fill(command);
  await page.keyboard.press('Enter');
};
const answer = async (page, text) => {
  await page.locator('dialog.ask input').fill(text);
  await page.keyboard.press('Enter');
};

(async () => {
  fs.mkdirSync(root, { recursive: true });
  fs.mkdirSync(data);
  fs.mkdirSync(path.join(tmp, 'xdg'));
  fs.writeFileSync(path.join(data, 'settings.json'), JSON.stringify({ 'git.autofetch': true, 'git.autofetchPeriod': 30, 'quality.enabled': false }));
  git(tmp, 'init', '--bare', remote);
  git(root, 'init');
  const base = ['title', 'one', 'two', 'three', 'four', 'five', 'six', 'seven', 'end', ''].join('\n');
  fs.writeFileSync(path.join(root, 'app.txt'), base);
  git(root, 'add', '.');
  git(root, 'commit', '-m', 'base');
  git(root, 'tag', 'v1');
  git(root, 'switch', '-c', 'feature');
  fs.writeFileSync(path.join(root, 'app.txt'), base.replace('one', 'one (feature)').replace('six', 'six (feature)'));
  git(root, 'commit', '-am', 'feature');
  git(root, 'switch', 'main');
  fs.writeFileSync(path.join(root, 'app.txt'), base.replace('one', 'one (main)').replace('six', 'six (main)'));
  git(root, 'commit', '-am', 'main');
  git(root, 'remote', 'add', 'origin', remote);
  git(root, 'merge', 'feature'); // stops with two conflicts, as it should

  const app = await launchApp({ args: [root, `--user-data-dir=${data}`], env: { XDG_DATA_HOME: `${tmp}/xdg` } });
  app.process().stderr.on('data', (d) => { for (const line of String(d).split('\n')) if (line.trim() && !/EGL|gpu|GPU|viz_main|GLContext|dbus|ozone|vaapi|Fontconfig|git:run|needTrust|main\.js:|^\s+at /i.test(line)) console.log('main:', line.slice(0, 300)); });
  const page = await app.firstWindow();
  page.setDefaultTimeout(60000);
  page.on('pageerror', (e) => { console.error('page error:', e); process.exitCode = 1; });
  try {
    await page.waitForSelector('#files li');
    await page.click('#trust-folder');
    await page.waitForSelector('#trust', { state: 'hidden' });

    step('a conflicted file in Source Control opens in the merge editor, with both sides and the result');
    await page.keyboard.press('Control+Shift+G');
    const row = page.locator('.scm-section[data-name="conflicts"] li.change', { hasText: 'app.txt' });
    await row.waitFor();
    await row.hover();
    await row.locator('[title="Resolve in the merge editor"]').click();
    const tool = page.locator('.card.tool-merge');
    await tool.waitFor();
    await tool.locator('.summary', { hasText: '0 of 2 conflicts settled' }).waitFor();
    const panes = tool.locator('.merge-editor');
    assert.match(await panes.nth(0).locator('.cm-content').innerText(), /one \(main\)/);
    assert.match(await panes.nth(1).locator('.cm-content').innerText(), /one \(feature\)/);
    assert.match(await panes.nth(2).locator('.cm-content').innerText(), /<<<<<<< HEAD/);
    assert.strictEqual(await tool.locator('.merge-conflict').count(), 2);
    assert.ok(await tool.locator('.merge-editor .cm-conflict-current').count() >= 2, 'the conflicting lines are marked');
    assert.ok(await tool.locator('button:has-text("Complete merge")').isDisabled(), 'not while conflicts are left');

    step('each conflict is settled its own way, and the count goes down');
    await tool.locator('.merge-conflict').nth(0).locator('button', { hasText: /^Current$/ }).click();
    await tool.locator('.summary', { hasText: '1 of 2 conflicts settled' }).waitFor();
    assert.match(await tool.locator('.merge-conflict').nth(0).textContent(), /Conflict 2/, 'the one left is the second');
    await tool.locator('.merge-conflict').nth(0).locator('button', { hasText: /^Both, incoming first$/ }).click();
    await tool.locator('.summary', { hasText: 'All 2 conflicts are settled' }).waitFor();
    const resultText = await panes.nth(2).locator('.cm-content').innerText();
    assert.ok(resultText.includes('one (main)') && !resultText.includes('one (feature)'), 'the first was settled with the current side');
    assert.ok(resultText.indexOf('six (feature)') < resultText.indexOf('six (main)'), 'the second has both, incoming first');
    assert.ok(!/<<<<<<<|>>>>>>>/.test(resultText));

    step('the result can still be edited by hand, and completing saves it and stages the file');
    await panes.nth(2).locator('.cm-content').click();
    await page.keyboard.press('Control+End');
    await page.keyboard.type('reviewed by hand');
    await tool.locator('button:has-text("Complete merge")').click();
    await tool.waitFor({ state: 'detached' });
    const merged = fs.readFileSync(path.join(root, 'app.txt'), 'utf8');
    assert.ok(merged.includes('one (main)') && merged.includes('six (feature)\nsix (main)') && merged.includes('reviewed by hand'), merged);
    assert.ok(!/^[<=>]{7}/m.test(merged));
    assert.match(git(root, 'status', '--porcelain'), /^M  app\.txt$/m, 'it is staged and no longer in conflict');
    git(root, 'commit', '-m', 'merge feature');

    step('a branch is published to the remote, renamed, and a tag is looked at with no branch');
    await palette(page, 'Git: Publish the current branch');
    await page.waitForFunction(() => /Publish branch|Published|Done/i.test(document.getElementById('status')?.textContent ?? '') || true);
    for (let i = 0; i < 40 && !/origin\/main/.test(git(root, 'rev-parse', '--abbrev-ref', 'main@{upstream}')); i++) await new Promise((r) => setTimeout(r, 500));
    assert.strictEqual(git(root, 'rev-parse', '--abbrev-ref', 'main@{upstream}'), 'origin/main');
    assert.match(git(remote, 'branch', '--list', 'main'), /main/);
    // main is a protected branch by default, so it is not renamed; another one is.
    await palette(page, 'Git: Rename the current branch');
    await page.locator('dialog.ask').waitFor();
    await answer(page, 'trunk');
    await page.waitForFunction(() => /protected/.test(document.getElementById('status')?.textContent ?? ''));
    assert.strictEqual(git(root, 'symbolic-ref', '--short', 'HEAD'), 'main');
    git(root, 'switch', 'feature');
    await page.waitForFunction(() => /feature/.test(document.getElementById('branch-name')?.textContent ?? ''));
    await palette(page, 'Git: Rename the current branch');
    await page.locator('dialog.ask').waitFor();
    await answer(page, 'feature-2');
    for (let i = 0; i < 40 && git(root, 'symbolic-ref', '--short', 'HEAD') !== 'feature-2'; i++) await new Promise((r) => setTimeout(r, 500));
    assert.strictEqual(git(root, 'symbolic-ref', '--short', 'HEAD'), 'feature-2');
    await palette(page, 'Git: Check out a branch or tag with no branch');
    await page.locator('dialog.ask li', { hasText: 'v1' }).first().waitFor();
    await answer(page, 'v1');
    for (let i = 0; i < 40 && !/^failed/.test(git(root, 'symbolic-ref', '-q', 'HEAD')); i++) await new Promise((r) => setTimeout(r, 500));
    assert.match(git(root, 'symbolic-ref', '-q', 'HEAD'), /^failed/, 'HEAD is detached');
    assert.strictEqual(git(root, 'describe', '--tags', '--exact-match'), 'v1');
    git(root, 'switch', 'main');

    step('what the remote gets is fetched by itself');
    git(tmp, 'clone', remote, other);
    fs.writeFileSync(path.join(other, 'new.txt'), 'from elsewhere\n');
    git(other, 'add', '.');
    git(other, 'commit', '-m', 'elsewhere');
    git(other, 'push', 'origin', 'HEAD:main');
    const before = git(root, 'rev-parse', 'origin/main');
    for (let i = 0; i < 120 && git(root, 'rev-parse', 'origin/main') === before; i++) await new Promise((r) => setTimeout(r, 500));
    assert.notStrictEqual(git(root, 'rev-parse', 'origin/main'), before, 'the new commit arrived without asking');
    console.log('vscode-merge: ok');
  } finally {
    stop(app);
    fs.rmSync(tmp, { recursive: true, force: true });
  }
})().catch((err) => {
  console.error(err);
  process.exit(1);
});
