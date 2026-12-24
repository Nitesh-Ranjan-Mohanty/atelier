'use strict';
// Tasks in the real app: found from the project, run in a terminal, errors in the output open the
// file, and policy can turn them off.
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const launchApp = require('./launch');

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ce-tasks-'));
const root = path.join(tmp, 'project');
const step = (text) => console.log('-', text);

async function launch(env = {}) {
  const app = await launchApp({ args: [root, `--user-data-dir=${tmp}/data`], env: { XDG_DATA_HOME: `${tmp}/xdg`, ...env } });
  const page = await app.firstWindow();
  page.setDefaultTimeout(30000);
  page.on('pageerror', (e) => { console.error('page error:', e); process.exitCode = 1; });
  await page.waitForSelector('#files li');
  return { app, page };
}

async function close(app) {
  const child = app.process();
  await Promise.race([app.close(), new Promise((ok) => setTimeout(ok, 10000))]);
  child.kill('SIGKILL');
}

const palette = async (page, command) => {
  await page.keyboard.press('Control+Shift+P');
  await page.locator('#palette input').fill(command);
  await page.keyboard.press('Enter');
};
const screen = (page) => page.locator('.term:not([hidden]) .xterm-rows').textContent();

(async () => {
  fs.mkdirSync(path.join(root, 'src'), { recursive: true });
  fs.mkdirSync(path.join(root, '.atelier'));
  fs.writeFileSync(path.join(root, 'src', 'util.ts'), 'export const a = 1;\nexport const b = a +;\nexport const c = 3;\n');
  fs.writeFileSync(path.join(root, 'package.json'), JSON.stringify({ scripts: { hello: 'echo hello', test: 'echo testing' } }));
  fs.writeFileSync(path.join(root, '.atelier', 'tasks.json'), JSON.stringify({ tasks: [
    { label: 'Compile it', command: 'echo task-output; echo "src/util.ts:2:3: boom example.com:8080"', group: 'build' },
  ] }));

  let { app, page } = await launch();
  await page.click('#trust-folder');
  await page.waitForSelector('#trust', { state: 'hidden' });

  step('tasks from the team file and the scripts are listed');
  await palette(page, 'Tasks: Run a');
  await page.locator('dialog.ask li', { hasText: 'Compile it' }).waitFor();
  assert.ok(await page.locator('dialog.ask li', { hasText: 'npm: npm run hello' }).count(), 'a package script is listed');
  assert.ok(await page.locator('dialog.ask li', { hasText: 'npm run test' }).count());

  step('a task runs in a terminal of its own');
  await page.locator('dialog.ask input').fill('Compile');
  await page.keyboard.press('Enter');
  await page.waitForFunction(() => document.querySelector('.term:not([hidden]) .xterm-rows')?.textContent.includes('task-output'), null, { timeout: 20000 });
  assert.strictEqual(await page.locator('.term-tab', { hasText: 'Compile it' }).count(), 1, 'the tab is named for the task');

  step('a file and line in the output open that place; an address is left alone');
  const line = page.locator('.term:not([hidden]) .xterm-rows > div', { hasText: /^src\/util\.ts:2:3: boom/ }).first();
  await line.waitFor();
  const spot = await line.boundingBox();
  const cell = spot.width / (await line.textContent()).length;
  for (let i = 0; i < 20 && !(await page.locator('.xterm-cursor-pointer').count()); i++) {
    await page.mouse.move(spot.x + cell * 3 + (i % 2), spot.y + spot.height / 2);
    await page.waitForTimeout(200);
  }
  // example.com:8080 is not a source file, so hovering it is not a link.
  await page.mouse.move(spot.x + cell * 34, spot.y + spot.height / 2);
  await page.waitForTimeout(500);
  assert.strictEqual(await page.locator('.xterm-cursor-pointer').count(), 0, 'an address with a port is not a file link');
  for (let i = 0; i < 20 && !(await page.locator('.xterm-cursor-pointer').count()); i++) {
    await page.mouse.move(spot.x + cell * 3 + (i % 2), spot.y + spot.height / 2);
    await page.waitForTimeout(200);
  }
  await page.mouse.click(spot.x + cell * 3, spot.y + spot.height / 2);
  const card = page.locator('.card', { has: page.locator('.title[title="src/util.ts"]') });
  await card.waitFor();
  await card.locator('.position', { hasText: 'Ln 2, Col 3' }).waitFor();

  step('the last task runs again');
  await palette(page, 'Tasks: Run the last');
  await page.waitForFunction(() => document.querySelectorAll('.term-tab').length === 2);
  await page.screenshot({ path: path.join(__dirname, '..', 'dist', 'tasks.png') });
  await close(app);

  step('policy can turn tasks off');
  const policy = path.join(tmp, 'policy.json');
  fs.writeFileSync(policy, JSON.stringify({ 'tasks.enabled': false }));
  ({ app, page } = await launch({ ATELIER_POLICY: policy }));
  await palette(page, 'Tasks: Run a');
  await page.waitForFunction(() => /turned off/.test(document.getElementById('status').textContent));
  assert.strictEqual(await page.locator('dialog.ask').count(), 0);
  await close(app);

  fs.rmSync(tmp, { recursive: true, force: true });
  console.log('tasks: ok');
})().catch((err) => {
  console.error(err);
  process.exit(1);
});
