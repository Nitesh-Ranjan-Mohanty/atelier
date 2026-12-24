'use strict';
// Debugging a Python program through its debug adapter (debugpy), in the real app: the same Debug window as for Node.
// Needs Python with debugpy; without it this says so and passes.
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const launchApp = require('./launch');

const python = [process.env.ATELIER_TEST_PYTHON, 'python3', 'python'].filter(Boolean).find((candidate) => {
  try { execFileSync(candidate, ['-c', 'import debugpy'], { stdio: 'ignore' }); return true; } catch { return false; }
});
if (!python) {
  console.log('vscode-dap: skipped (Python with debugpy is not installed)');
  process.exit(0);
}

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ce-vscode-dap-'));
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
const focusCode = (c) => c.locator('.cm-content').evaluate((n) => n.focus());
const finished = (page, header) => page.waitForFunction((h) => { const text = document.querySelector('.card.tool-debug .debug-output')?.textContent ?? ''; return text.startsWith(h) && /The program ended with exit code 0/.test(text); }, header, { timeout: 60000 });

(async () => {
  fs.mkdirSync(path.join(root, '.vscode'), { recursive: true });
  fs.mkdirSync(data);
  fs.writeFileSync(path.join(data, 'settings.json'), JSON.stringify({ 'debugger.adapters': [`python=${python} -m debugpy.adapter`], 'quality.enabled': false }));
  fs.writeFileSync(path.join(root, 'prog.py'), ['def add(a, b):', '    total = a + b', '    return total', '', 'user = {"name": "Ada"}', 'print("result", add(2, 3), user["name"])', ''].join('\n'));
  fs.writeFileSync(path.join(root, 'args.py'), 'import os, sys\nprint("ARGS", sys.argv[1:], os.environ.get("FOO"))\n');
  fs.writeFileSync(path.join(root, '.vscode', 'launch.json'), JSON.stringify({ configurations: [
    { name: 'Python with arguments', type: 'python', request: 'launch', program: '${workspaceFolder}/args.py', args: ['--fast', 'two words'], env: { FOO: 'bar' } },
  ] }));

  const app = await launchApp({ args: [root, `--user-data-dir=${data}`], env: { XDG_DATA_HOME: `${tmp}/xdg` } });
  app.process().stderr.on('data', (d) => { for (const line of String(d).split('\n')) if (line.trim() && !/EGL|gpu|GPU|viz_main|GLContext|dbus|ozone|vaapi|Fontconfig|git:run|needTrust|main\.js:|^\s+at /i.test(line)) console.log('main:', line.slice(0, 300)); });
  const page = await app.firstWindow();
  page.setDefaultTimeout(90000);
  page.on('pageerror', (e) => { console.error('page error:', e); process.exitCode = 1; });
  try {
    await page.waitForSelector('#files li');
    await page.click('#trust-folder');
    await page.waitForSelector('#trust', { state: 'hidden' });
    await page.keyboard.press('Control+Shift+E');
    await page.click('#files li[data-path="prog.py"]');
    const code = card(page, 'prog.py');
    await code.waitFor();

    step('a breakpoint in a Python file stops it, as in a Node one, with its values');
    await code.locator('.cm-line').nth(1).click();
    await page.keyboard.press('F9');
    await code.locator('.cm-bp').waitFor();
    await page.keyboard.press('F5');
    const tool = page.locator('.card.tool-debug');
    await tool.locator('.summary', { hasText: 'Stopped at a breakpoint' }).waitFor({ timeout: 90000 });
    await code.locator('.cm-debug-line', { hasText: 'total = a + b' }).waitFor();
    await tool.locator('.debug-stack .row', { hasText: 'add' }).first().waitFor();
    await tool.locator('.debug-vars .var', { has: page.locator('.name', { hasText: /^a$/ }) }).locator('.val', { hasText: /^2$/ }).waitFor();
    await tool.locator('.debug-vars .var', { has: page.locator('.name', { hasText: /^b$/ }) }).locator('.val', { hasText: /^3$/ }).waitFor();

    step('an expression is evaluated, a watch is kept, and a value can be changed');
    await tool.locator('.debug-pane input').first().fill('a * 10 + b');
    await page.keyboard.press('Enter');
    await page.waitForFunction(() => /> a \* 10 \+ b\n23\n/.test(document.querySelector('.card.tool-debug .debug-output').textContent));
    await palette(page, 'Debug: Add a watch expression');
    await page.locator('dialog.ask input').fill('a + b');
    await page.keyboard.press('Enter');
    await tool.locator('.debug-watch .watch-row', { hasText: 'a + b' }).locator('.val', { hasText: /^5$/ }).waitFor();
    await tool.locator('.debug-vars li.var:not(.scope)', { has: page.locator('.name', { hasText: /^a$/ }) }).locator('.val').first().dblclick();
    await tool.locator('.var-edit').fill('40');
    await page.keyboard.press('Enter');
    await tool.locator('.debug-vars .var', { has: page.locator('.name', { hasText: /^a$/ }) }).locator('.val', { hasText: /^40$/ }).waitFor();

    step('stepping goes on to the next line, using the changed value; continuing runs to the end');
    await focusCode(code);
    await page.keyboard.press('F10');
    await code.locator('.cm-debug-line', { hasText: 'return total' }).waitFor();
    await tool.locator('.debug-vars .var', { has: page.locator('.name', { hasText: /^total$/ }) }).locator('.val', { hasText: /^43$/ }).waitFor();
    await page.keyboard.press('F5');
    await finished(page, 'Debugging prog.py');
    assert.match(await tool.locator('.debug-output').textContent(), /result 43 Ada/);
    assert.strictEqual(await code.locator('.cm-debug-line').count(), 0);

    step('a configuration from launch.json passes its arguments and environment');
    await palette(page, 'Debug: Select a configuration');
    await page.locator('dialog.ask li', { hasText: 'Python with arguments' }).waitFor();
    await page.locator('dialog.ask input').fill('Python with arguments');
    await page.keyboard.press('Enter');
    await tool.locator('button.debug-config', { hasText: 'Python with arguments' }).waitFor();
    await focusCode(code);
    await page.keyboard.press('F5');
    await finished(page, 'Debugging args.py');
    assert.match(await tool.locator('.debug-output').textContent(), /ARGS \['--fast', 'two words'\] bar/);
    console.log('vscode-dap: ok');
  } finally {
    stop(app);
    fs.rmSync(tmp, { recursive: true, force: true });
  }
})().catch((err) => {
  console.error(err);
  process.exit(1);
});
