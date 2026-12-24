'use strict';
// Debugging in the real app: breakpoints in the margin, stopping, values, stepping, evaluating and
// running to the end; and policy turning it off.
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const launchApp = require('./launch');

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ce-debug-'));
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

const card = (page, name) => page.locator('.card', { has: page.locator(`.title[title="${name}"]`) });

(async () => {
  fs.mkdirSync(root);
  fs.writeFileSync(path.join(root, 'prog.js'), [
    'function add(a, b) {',
    '  const sum = a + b;',
    '  return sum;',
    '}',
    "const user = { name: 'Ada', tags: ['x', 'y'] };",
    "console.log('result', add(2, 3), user.name);",
    '',
  ].join('\n'));

  let { app, page } = await launch();
  await page.click('#trust-folder');
  await page.waitForSelector('#trust', { state: 'hidden' });
  await page.click('#files li[data-path="prog.js"]');
  const code = card(page, 'prog.js');
  await code.waitFor();

  step('breakpoints are set with F9 and with a click in the margin');
  await code.locator('.cm-line').nth(1).click();
  await page.keyboard.press('F9');
  await code.locator('.cm-bp').waitFor();
  assert.strictEqual(await code.locator('.cm-bp').count(), 1);
  // A click in the margin of the line `return sum`, and again to take it away.
  const line = await code.locator('.cm-line').nth(2).boundingBox();
  const margin = await code.locator('.cm-bp-gutter').boundingBox();
  await page.mouse.click(margin.x + margin.width / 2, line.y + line.height / 2);
  await page.waitForFunction(() => document.querySelectorAll('.cm-bp').length === 2);
  await page.mouse.click(margin.x + margin.width / 2, line.y + line.height / 2);
  await page.waitForFunction(() => document.querySelectorAll('.cm-bp').length === 1);

  step('F5 runs to the breakpoint and shows the line, the stack and the values');
  await page.keyboard.press('F5');
  await code.locator('.cm-debug-line', { hasText: 'const sum' }).waitFor({ timeout: 40000 });
  const tool = page.locator('.card.tool-debug');
  await tool.waitFor();
  await tool.locator('.summary', { hasText: 'Stopped at a breakpoint' }).waitFor();
  await tool.locator('.debug-stack .row', { hasText: 'add' }).first().waitFor();
  assert.match(await tool.locator('.debug-stack .row').first().textContent(), /prog\.js:2/);
  await tool.locator('.debug-vars .var', { has: page.locator('.name', { hasText: /^a$/ }) }).locator('.val', { hasText: /^2$/ }).waitFor();
  await tool.locator('.debug-vars .var', { has: page.locator('.name', { hasText: /^b$/ }) }).locator('.val', { hasText: /^3$/ }).waitFor();

  step('an expression is evaluated where the program stopped');
  await tool.locator('.debug-pane input').fill('a * 10 + b');
  await page.keyboard.press('Enter');
  await tool.locator('.debug-output', { hasText: '> a * 10 + b' }).waitFor();
  await page.waitForFunction(() => /> a \* 10 \+ b\n23\n/.test(document.querySelector('.card.tool-debug .debug-output').textContent));

  step('stepping over moves to the next line, and the new value is there');
  await page.keyboard.press('F10');
  await code.locator('.cm-debug-line', { hasText: 'return sum' }).waitFor();
  await tool.locator('.debug-vars .var', { has: page.locator('.name', { hasText: /^sum$/ }) }).locator('.val', { hasText: /^5$/ }).waitFor();
  assert.strictEqual(await code.locator('.cm-debug-line').count(), 1, 'one line is marked');

  step('continuing runs to the end, with the output shown');
  await page.keyboard.press('F5');
  await tool.locator('.debug-output', { hasText: 'result 5 Ada' }).waitFor({ timeout: 20000 });
  await tool.locator('.debug-output', { hasText: 'The program ended with exit code 0' }).waitFor();
  await tool.locator('.summary', { hasText: 'Ended' }).waitFor();
  assert.strictEqual(await code.locator('.cm-debug-line').count(), 0, 'no line is marked once it has ended');
  await page.screenshot({ path: path.join(__dirname, '..', 'dist', 'debug.png') });
  await close(app);

  step('breakpoints are remembered, and policy can turn debugging off');
  const policy = path.join(tmp, 'policy.json');
  fs.writeFileSync(policy, JSON.stringify({ 'debugger.enabled': false }));
  ({ app, page } = await launch({ ATELIER_POLICY: policy }));
  await page.click('#files li[data-path="prog.js"]');
  await card(page, 'prog.js').locator('.cm-bp').waitFor();
  await page.keyboard.press('F5');
  await page.waitForFunction(() => /turned off/.test(document.getElementById('status').textContent));
  await close(app);

  fs.rmSync(tmp, { recursive: true, force: true });
  console.log('debug: ok');
})().catch((err) => {
  console.error(err);
  process.exit(1);
});
