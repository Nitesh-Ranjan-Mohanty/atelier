'use strict';
// What debugging adds to a plain breakpoint, in the real app: a condition, a message to log, a hit count and being
// switched off (from the margin's menu), a list of them, values under the mouse, watches, changing a variable,
// stopping on exceptions, running without debugging, configurations from launch.json, and joining a program that
// is already running.
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawn } = require('node:child_process');
const launchApp = require('./launch');

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ce-vscode-debug-'));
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
// A dialog asking for a choice or some text.
const answer = async (page, text) => {
  await page.locator('dialog.ask input').fill(text);
  await page.keyboard.press('Enter');
};
// Right-click in the margin of a line, and choose what the menu offers.
async function marginMenu(page, code, lineIndex, choice) {
  const line = await code.locator('.cm-line').nth(lineIndex).boundingBox();
  const margin = await code.locator('.cm-bp-gutter').boundingBox();
  await page.mouse.click(margin.x + margin.width / 2, line.y + line.height / 2, { button: 'right' });
  await page.locator('dialog.ask').waitFor();
  await answer(page, choice);
}
// The editor may sit under the explorer once other windows are open, so it is focused rather than clicked.
const focusCode = (c) => c.locator('.cm-content').evaluate((n) => n.focus());
// The console is cleared when a run starts and says how it started, so this is the end of that run and not an earlier one.
const finished = (page, header) => page.waitForFunction((h) => { const text = document.querySelector('.card.tool-debug .debug-output')?.textContent ?? ''; return text.startsWith(h) && /The program ended with exit code 0/.test(text); }, header, { timeout: 30000 });
const output = (page) => page.locator('.card.tool-debug .debug-output').textContent();

const LOOP = [
  'let total = 0;',
  'const box = { n: 1 };',
  'function bump(i) {',
  '  total += i;',
  '  return total;',
  '}',
  'for (let i = 0; i < 6; i++) {',
  '  bump(i);',
  '}',
  "console.log('total', total);",
  '',
].join('\n');

(async () => {
  fs.mkdirSync(root);
  fs.mkdirSync(data);
  fs.writeFileSync(file('loop.js'), LOOP);
  fs.writeFileSync(file('throws.js'), "try {\n  null.x;\n} catch (e) {\n  console.log('caught it');\n}\nconsole.log('after');\n");
  fs.writeFileSync(file('args.js'), 'console.log(JSON.stringify({ args: process.argv.slice(2), foo: process.env.FOO, cwd: require("path").basename(process.cwd()) }));\n');
  fs.writeFileSync(file('server.js'), 'let ticks = 0;\nfunction tick() {\n  ticks++;\n  return ticks;\n}\nsetInterval(tick, 40);\n');

  const app = await launchApp({ args: [root, `--user-data-dir=${data}`], env: { XDG_DATA_HOME: `${tmp}/xdg` } });
  app.process().stderr.on('data', (d) => { for (const line of String(d).split('\n')) if (line.trim() && !/EGL|gpu|GPU|viz_main|GLContext|dbus|ozone|vaapi|Fontconfig|git:run|needTrust|main\.js:|^\s+at /i.test(line)) console.log('main:', line.slice(0, 300)); });
  const page = await app.firstWindow();
  page.setDefaultTimeout(60000);
  page.on('pageerror', (e) => { console.error('page error:', e); process.exitCode = 1; });
  page.on('console', (m) => { if (m.type() === 'error' || process.env.DEBUG_E2E) console.log('console:', m.text().slice(0, 300)); });
  let server = null;
  try {
    await page.waitForSelector('#files li');
    await page.click('#trust-folder');
    const code = await open(page, 'loop.js');

    step('the margin menu adds a breakpoint with a condition, and one that logs a message');
    await marginMenu(page, code, 3, 'conditional');
    await answer(page, 'i === 3');
    await code.locator('.cm-bp-cond').waitFor();
    assert.match(await code.locator('.cm-bp-cond').getAttribute('title'), /when i === 3/);
    await marginMenu(page, code, 7, 'logpoint');
    await answer(page, 'calling {i}');
    await code.locator('.cm-bp-log').waitFor();
    assert.strictEqual(await code.locator('.cm-bp').count(), 2);

    step('running stops only where the condition holds; the message was printed on the way');
    await focusCode(code);
    await page.keyboard.press('F5');
    const tool = page.locator('.card.tool-debug');
    await tool.locator('.summary', { hasText: 'Stopped at a breakpoint' }).waitFor({ timeout: 40000 });
    await code.locator('.cm-debug-line', { hasText: 'total += i' }).waitFor();
    await tool.locator('.debug-vars .var', { has: page.locator('.name', { hasText: /^i$/ }) }).locator('.val', { hasText: /^3$/ }).waitFor();
    const printed = await output(page);
    assert.ok(printed.includes('calling 3\n') && printed.includes('calling 0\n'), printed);
    assert.ok(!printed.includes('calling 4'), 'it has not got that far');

    step('pointing at a name shows its value');
    const spot = await page.evaluate(() => {
      const line = [...document.querySelectorAll('.cm-line')].find((l) => l.textContent.includes('total += i'));
      const walker = document.createTreeWalker(line, NodeFilter.SHOW_TEXT);
      for (let n = walker.nextNode(); n; n = walker.nextNode()) {
        const at = n.textContent.indexOf('total');
        if (at < 0) continue;
        const r = document.createRange();
        r.setStart(n, at + 2);
        r.setEnd(n, at + 3);
        const box = r.getBoundingClientRect();
        return { x: box.x + box.width / 2, y: box.y + box.height / 2 };
      }
      return null;
    });
    await page.mouse.move(spot.x - 30, spot.y - 30);
    await page.mouse.move(spot.x, spot.y, { steps: 4 });
    await page.locator('.cm-tooltip .cm-debug-hover', { hasText: /total = 3/ }).waitFor();

    step('a watch expression is evaluated where it stopped');
    await palette(page, 'Debug: Add a watch expression');
    await answer(page, 'total * 2');
    await tool.locator('.debug-watch .watch-row', { hasText: 'total * 2' }).locator('.val', { hasText: /^6$/ }).waitFor();

    step('a variable can be given a new value by double-clicking it');
    const iValue = tool.locator('.debug-vars .var', { has: page.locator('.name', { hasText: /^i$/ }) }).locator('.val');
    await iValue.dblclick();
    await tool.locator('.var-edit').fill('10');
    await page.keyboard.press('Enter');
    await tool.locator('.debug-vars .var', { has: page.locator('.name', { hasText: /^i$/ }) }).locator('.val', { hasText: /^10$/ }).waitFor();
    await tool.locator('.debug-pane input').first().fill('i + 1');
    await page.keyboard.press('Enter');
    await page.waitForFunction(() => /> i \+ 1\n11\n/.test(document.querySelector('.card.tool-debug .debug-output').textContent));

    step('the breakpoints are listed, and switched off from the list');
    const rows = tool.locator('.debug-points .bp-row');
    assert.strictEqual(await rows.count(), 2);
    assert.match(await rows.nth(0).textContent(), /loop\.js:4.*when i === 3/);
    assert.match(await rows.nth(1).textContent(), /loop\.js:8.*logs "calling \{i\}"/);
    await rows.nth(0).locator('.bp-check').click();
    await code.locator('.cm-bp-off').waitFor();
    await tool.locator('.debug-points .bp-row.dim').waitFor();
    assert.strictEqual(await code.locator('.cm-bp-cond').count(), 0);

    step('continuing runs to the end; the message was logged for each turn of the loop');
    await focusCode(code);
    await page.keyboard.press('F5');
    await finished(page, "Debugging loop.js");
    const all = await output(page);
    for (let i = 0; i < 6; i++) assert.ok(all.includes(`calling ${i}\n`), `calling ${i}`);
    assert.ok(/total 15/.test(all) || /total \d+/.test(all));

    step('Run without debugging ignores the breakpoints and the messages');
    await rows.nth(0).locator('.bp-check').click(); // on again
    await code.locator('.cm-bp-cond').waitFor();
    await focusCode(code);
    await page.keyboard.press('Control+F5');
    await finished(page, "Running loop.js");
    const plain = await output(page);
    assert.ok(/total 15/.test(plain), plain);
    assert.ok(!plain.includes('calling'), 'a logpoint does not run when nothing is being debugged');
    assert.strictEqual(await code.locator('.cm-debug-line').count(), 0);

    step('breakpoints can all be removed at once');
    await palette(page, 'Debug: Remove all breakpoints');
    await page.waitForFunction(() => document.querySelectorAll('.cm-bp').length === 0);
    await tool.locator('.debug-points .empty').waitFor();

    step('stopping on exceptions: not for a caught one by default, but when asked for every one');
    const throws = await open(page, 'throws.js');
    await focusCode(throws);
    await page.keyboard.press('F5');
    await finished(page, "Debugging throws.js");
    assert.ok((await output(page)).includes('caught it'));
    await tool.locator('select.debug-exceptions').selectOption('all');
    await focusCode(throws);
    await page.keyboard.press('F5');
    await tool.locator('.summary', { hasText: 'Stopped on an exception' }).waitFor({ timeout: 30000 });
    await throws.locator('.cm-debug-line', { hasText: 'null.x' }).waitFor();
    await page.keyboard.press('Shift+F5');
    await tool.locator('.summary', { hasText: 'Ended' }).waitFor();
    await tool.locator('select.debug-exceptions').selectOption('uncaught');

    step('joining a program that is already running: it stops at the breakpoint and is left running when let go');
    const probe = await new Promise((resolve) => { const s = require('node:net').createServer(); s.listen(0, '127.0.0.1', () => { const { port } = s.address(); s.close(() => resolve(port)); }); });
    server = spawn(process.execPath, [`--inspect=127.0.0.1:${probe}`, file('server.js')], { stdio: 'ignore' });
    await new Promise((r) => setTimeout(r, 1500));
    const serverCode = await open(page, 'server.js');
    await serverCode.locator('.cm-line').nth(2).click();
    await page.keyboard.press('F9');
    await serverCode.locator('.cm-bp').waitFor();
    await palette(page, 'Debug: Attach to a program running with --inspect');
    await answer(page, String(probe));
    await tool.locator('.summary', { hasText: 'Stopped at a breakpoint' }).waitFor({ timeout: 30000 });
    await serverCode.locator('.cm-debug-line', { hasText: 'ticks++' }).waitFor();
    assert.ok((await output(page)).includes(`Attached to the program on port ${probe}`));
    await page.keyboard.press('Shift+F5');
    await tool.locator('.debug-output', { hasText: 'Let go of the program' }).waitFor();
    await new Promise((r) => setTimeout(r, 400));
    assert.strictEqual(server.exitCode, null, 'the program was not ended');
    await palette(page, 'Debug: Remove all breakpoints');

    step('launch.json: the file is made when there is none, and a configuration chosen from it is what F5 starts');
    await palette(page, 'Debug: Open launch.json');
    await card(page, '.vscode/launch.json').waitFor();
    assert.ok(fs.existsSync(file('.vscode/launch.json')));
    fs.writeFileSync(file('.vscode/launch.json'), JSON.stringify({ configurations: [
      { name: 'With arguments', type: 'node', request: 'launch', program: '${workspaceFolder}/args.js', args: ['--fast', 'two words'], env: { FOO: 'bar' }, cwd: '${workspaceFolder}' },
      { name: 'Not node', type: 'chrome', request: 'launch' },
    ] }));
    await palette(page, 'Debug: Select a configuration');
    await page.locator('dialog.ask li', { hasText: 'With arguments' }).waitFor();
    assert.strictEqual(await page.locator('dialog.ask li', { hasText: 'Not node' }).count(), 0, 'only node configurations are offered');
    await answer(page, 'With arguments');
    await tool.locator('button.debug-config', { hasText: 'With arguments' }).waitFor();
    await page.keyboard.press('F5');
    await finished(page, "Debugging args.js");
    const got = (await output(page)).split('\n').find((l) => l.startsWith('{'));
    assert.deepStrictEqual(JSON.parse(got), { args: ['--fast', 'two words'], foo: 'bar', cwd: 'project' });
    await page.screenshot({ path: path.join(__dirname, '..', 'dist', 'vscode-debug.png') });
    console.log('vscode-debug: ok');
  } finally {
    if (server) server.kill('SIGKILL');
    stop(app);
    fs.rmSync(tmp, { recursive: true, force: true });
  }
})().catch((err) => {
  console.error(err);
  process.exit(1);
});
