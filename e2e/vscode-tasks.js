'use strict';
// Tasks as VS Code has them, in the real app: .vscode/tasks.json with a default build task (Ctrl+Shift+B), a task that
// first runs another, problem matchers that put compiler errors in the Problems view, variables, terminating a task,
// and opening the file.
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const launchApp = require('./launch');

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ce-vscode-tasks-'));
const root = path.join(tmp, 'project');
const data = path.join(tmp, 'data');
const step = (text) => console.log('-', text);
const card = (page, name) => page.locator('.card', { has: page.locator(`.title[title="${name}"]`) });
const stop = (app) => { try { app.process().kill('SIGKILL'); } catch { /* already closed */ } };
const palette = async (page, command) => {
  await page.keyboard.press('Control+Shift+P');
  await page.locator('#palette input').fill(command);
  await page.keyboard.press('Enter');
};
const screen = (page) => page.locator('.term:not([hidden]) .xterm-rows').textContent();
const onScreen = (page, text) => page.waitForFunction((t) => document.querySelector('.term:not([hidden]) .xterm-rows')?.textContent.includes(t), text, { timeout: 30000 });

(async () => {
  fs.mkdirSync(path.join(root, 'src'), { recursive: true });
  fs.mkdirSync(path.join(root, '.vscode'));
  fs.mkdirSync(data);
  // Valid, so the language server has nothing to say about it and only the tasks do.
  fs.writeFileSync(path.join(root, 'src', 'util.ts'), 'export const a = 1;\nexport const b = a + 1;\nexport const c = 3;\n// padding\n// more\n');
  fs.writeFileSync(path.join(root, '.vscode', 'tasks.json'), `{
  // as VS Code writes it
  "version": "2.0.0",
  "tasks": [
    { "label": "Compile", "type": "shell",
      "command": "echo build-ran; echo 'src/util.ts(2,22): error TS1109: Expression expected.'; echo 'src/util.ts:3:14 - warning TS6133: c is never used.'",
      "group": { "kind": "build", "isDefault": true }, "problemMatcher": ["$tsc"] },
    { "label": "Check", "type": "shell", "command": "echo checked-after-compile", "group": { "kind": "test", "isDefault": true }, "dependsOn": ["Compile"] },
    { "label": "Mine", "type": "shell", "command": "echo 'oops@src/util.ts:4 something custom'",
      "problemMatcher": { "owner": "mine", "severity": "info", "pattern": { "regexp": "^oops@(\\\\S+):(\\\\d+) (.*)$", "file": 1, "line": 2, "message": 3 } } },
    { "label": "Show file", "type": "shell", "command": "echo file=\${relativeFile} dir=\${fileDirname}" },
    { "label": "Long", "type": "shell", "command": "sleep 120" },
    { "label": "Broken", "type": "gulp", "task": "x" },
  ],
}`);

  const app = await launchApp({ args: [root, `--user-data-dir=${data}`], env: { XDG_DATA_HOME: `${tmp}/xdg` } });
  app.process().stderr.on('data', (d) => { for (const line of String(d).split('\n')) if (line.trim() && !/EGL|gpu|GPU|viz_main|GLContext|dbus|ozone|vaapi|Fontconfig|git:run|needTrust|main\.js:|^\s+at /i.test(line)) console.log('main:', line.slice(0, 300)); });
  const page = await app.firstWindow();
  page.setDefaultTimeout(60000);
  page.on('pageerror', (e) => { console.error('page error:', e); process.exitCode = 1; });
  try {
    await page.waitForSelector('#files li');
    await page.click('#trust-folder');
    await page.waitForSelector('#trust', { state: 'hidden' });

    step('tasks from .vscode/tasks.json are listed, with their group, and one that cannot run is named');
    await palette(page, 'Tasks: Run a');
    const item = (label) => page.locator('dialog.ask li').filter({ has: page.locator('span', { hasText: new RegExp(`^${label}$`) }) });
    await item('Compile').waitFor();
    assert.match(await item('Compile').textContent(), /default build task/);
    assert.match(await item('Check').textContent(), /after Compile/);
    await page.keyboard.press('Escape');
    await page.waitForFunction(() => /type "gulp", which is not supported/.test(document.getElementById('status').textContent));

    step('Ctrl+Shift+B runs the default build task, and what it printed lands in the Problems view');
    await page.keyboard.press('Control+Shift+B');
    await onScreen(page, 'build-ran');
    await page.locator('#problems-status').waitFor();
    await page.waitForFunction(() => /1 error\s*1 warning/.test(document.getElementById('problems-status').textContent));

    step('a problem opens its file at its line');
    await page.click('#problems-status');
    const row = page.locator('#problems-list li', { hasText: 'Expression expected' });
    await row.waitFor();
    assert.match(await row.textContent(), /\[2, 22\]/);
    await row.click();
    await card(page, 'src/util.ts').waitFor();

    step('a task that depends on another runs it first, and the problems are replaced, not doubled');
    await palette(page, 'Tasks: Run the test task');
    await onScreen(page, 'checked-after-compile');
    assert.ok((await screen(page)).indexOf('build-ran') < (await screen(page)).indexOf('checked-after-compile'), 'the build came first');
    await page.waitForFunction(() => /1 error\s*1 warning/.test(document.getElementById('problems-status').textContent));
    assert.strictEqual(await page.locator('#problems-list li', { hasText: 'Expression expected' }).count(), 1);

    step('a matcher written in the file, with its own severity, adds to the list');
    await palette(page, 'Tasks: Run a');
    await page.locator('dialog.ask input').fill('Mine');
    await page.keyboard.press('Enter');
    await onScreen(page, 'something custom');
    await page.locator('#problems-list li', { hasText: 'something custom' }).waitFor();
    assert.strictEqual(await page.locator('#problems-list li', { hasText: 'Expression expected' }).count(), 1, 'the compiler\'s are still there');

    step('variables are filled in from the file in front');
    await card(page, 'src/util.ts').locator('.cm-content').click();
    await palette(page, 'Tasks: Run a');
    await page.locator('dialog.ask input').fill('Show file');
    await page.keyboard.press('Enter');
    await onScreen(page, `file=src/util.ts dir=${path.join(root, 'src')}`);

    step('a running task can be terminated');
    await palette(page, 'Tasks: Run a');
    await page.locator('dialog.ask input').fill('Long');
    await page.keyboard.press('Enter');
    await page.locator('.term-tab', { hasText: 'Long' }).waitFor();
    await page.waitForTimeout(1500); // the shell has started the command
    await palette(page, 'Tasks: Terminate a running task');
    await onScreen(page, '^C');
    await page.waitForFunction(() => window.api.termBusy().then((n) => n === 0), null, { timeout: 15000 });
    assert.strictEqual(await page.locator('.term-tab', { hasText: 'Long' }).count(), 1, 'the terminal stays, with what the task printed');

    step('the tasks file opens, and is made when there is none');
    await palette(page, 'Tasks: Configure tasks');
    await card(page, '.vscode/tasks.json').waitFor();
    fs.rmSync(path.join(root, '.vscode', 'tasks.json'));
    await palette(page, 'Tasks: Configure tasks');
    await page.waitForTimeout(500);
    assert.ok(fs.existsSync(path.join(root, '.vscode', 'tasks.json')));
    assert.match(fs.readFileSync(path.join(root, '.vscode', 'tasks.json'), 'utf8'), /"label": "Build"/);

    await page.screenshot({ path: path.join(__dirname, '..', 'dist', 'vscode-tasks.png') });
    console.log('vscode-tasks: ok');
  } finally {
    stop(app);
    fs.rmSync(tmp, { recursive: true, force: true });
  }
})().catch((err) => {
  console.error(err);
  process.exit(1);
});
