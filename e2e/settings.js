'use strict';
// The settings dialog: categories, search, switches, the in-app drop-down, what is unsaved, policy locks and accessibility.
// Run as: timeout -k 5 150 node e2e/settings.js > log 2>&1
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const launchApp = require('./launch');

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ce-settings-'));
const root = path.join(tmp, 'project');
const step = (text) => console.log('-', text);
const shot = (page, name) => page.screenshot({ path: path.join(__dirname, '..', 'dist', `${name}.png`) });

(async () => {
  fs.mkdirSync(root);
  fs.writeFileSync(path.join(root, 'a.txt'), 'hello\n');
  const policy = path.join(tmp, 'policy.json');
  fs.writeFileSync(policy, JSON.stringify({ 'terminal.enabled': false, 'mcp.allowedHosts': ['mcp.example.com'] }));
  const app = await launchApp({ args: [root, `--user-data-dir=${tmp}/data`], env: { XDG_DATA_HOME: `${tmp}/xdg`, ATELIER_POLICY: policy } });
  const page = await app.firstWindow();
  page.setDefaultTimeout(30000);
  page.on('pageerror', (e) => { console.error('page error:', e); process.exitCode = 1; });
  page.on('console', (m) => m.type() === 'error' && console.error('console:', m.text()) && (process.exitCode = 1));
  await page.waitForSelector('#files li');
  const dialog = page.locator('#settings');
  const rows = page.locator('#settings label.setting:not([hidden])');
  const status = page.locator('#settings .settings-status');
  const open = async () => { await page.click('#open-settings'); await page.waitForSelector('#settings[open]'); };
  const closed = () => page.waitForFunction(() => !document.querySelector('#settings[open]'));
  const row = (key) => page.locator(`#settings label.setting:has([name="${key}"])`);

  step('categories on the left, with how many settings each holds; the first is current');
  await open();
  const nav = page.locator('#settings .settings-nav button');
  assert.ok(await nav.count() >= 15, 'a category for each heading');
  assert.strictEqual(await nav.first().getAttribute('aria-current'), 'true');
  assert.match(await nav.first().textContent(), /Editor\s*\d+/);
  const counts = await page.locator('#settings .settings-nav .count').allTextContents();
  assert.ok(counts.every((c) => Number(c) > 0));
  assert.match(await page.locator('#settings .settings-count').textContent(), /^\d+ settings$/);
  assert.strictEqual(await page.locator('#settings h3').count(), await nav.count(), 'each heading once');
  assert.strictEqual(await page.locator('#settings select').count(), 0, 'no native drop-down');
  assert.strictEqual(await status.textContent(), 'No unsaved changes');
  assert.match(await page.locator('#settings .settings-note').textContent(), /2 settings are managed by your organisation/);
  await shot(page, 'settings');

  step('a category jumps to its settings, and the one in view is marked');
  await nav.filter({ hasText: 'Terminal' }).click();
  const placed = await page.evaluate(() => {
    const body = document.querySelector('#settings .settings-body');
    const h = [...document.querySelectorAll('#settings h3')].find((e) => e.textContent === 'Terminal');
    return { scrolled: body.scrollTop, gap: h.getBoundingClientRect().top - body.getBoundingClientRect().top };
  });
  assert.ok(placed.scrolled > 200 && placed.gap < 8, `scrolled to it (${JSON.stringify(placed)})`);
  assert.strictEqual(await nav.filter({ hasText: 'Terminal' }).getAttribute('aria-current'), 'true');
  assert.strictEqual(await page.locator('#settings .settings-nav [aria-current=true]').count(), 1);
  await page.locator('#settings .settings-body').evaluate((b) => { b.scrollTop = 0; });
  await page.waitForFunction(() => document.querySelector('#settings .settings-nav [aria-current=true]')?.textContent.startsWith('Editor'));

  step('searching narrows the list, the categories and the count');
  const search = page.locator('#settings input[type=search]');
  await search.fill('tab size');
  assert.strictEqual(await rows.count(), 1);
  assert.strictEqual(await nav.filter({ visible: true }).count(), 1);
  assert.match(await page.locator('#settings .settings-count').textContent(), /^1 of \d+ settings$/);
  await search.fill('zzzz nothing');
  await page.locator('#settings .settings-empty').waitFor();
  await page.locator('#settings .settings-empty button', { hasText: 'Clear the search' }).click();
  assert.strictEqual(await search.inputValue(), '');
  assert.ok(await rows.count() > 100);
  await search.fill('tab size');
  await search.press('Enter');
  assert.ok(await dialog.evaluate((d) => d.open), 'Enter in the search box does not save and close');

  step('a switch, what is unsaved, and the way back to the default');
  await search.fill('minimap');
  const minimap = page.locator('#settings input[name="editor.minimap"]');
  assert.strictEqual(await minimap.getAttribute('role'), 'switch');
  assert.ok(await minimap.isChecked());
  await minimap.uncheck();
  assert.strictEqual(await status.textContent(), '1 unsaved change');
  assert.ok(await row('editor.minimap').evaluate((n) => n.classList.contains('modified')));
  await row('editor.minimap').locator('button.reset').click();
  assert.ok(await minimap.isChecked());
  assert.strictEqual(await status.textContent(), 'No unsaved changes');
  await search.fill('');

  step('the Modified chip keeps what differs from the default: here what policy set');
  const chip = page.locator('#settings .chip');
  await chip.click();
  assert.strictEqual(await chip.getAttribute('aria-pressed'), 'true');
  assert.match(await search.inputValue(), /@modified/);
  assert.strictEqual(await rows.count(), 2);
  const locked = row('terminal.enabled');
  assert.ok(await locked.locator('.badge', { hasText: 'Managed by your organisation' }).isVisible());
  assert.ok(await locked.locator('input').isDisabled());
  assert.strictEqual(await locked.locator('button.reset').isHidden(), true, 'what policy sets cannot be reset');
  await chip.click();
  assert.strictEqual(await search.inputValue(), '');
  assert.strictEqual(await chip.getAttribute('aria-pressed'), 'false');

  step('the drop-down is the app\'s own and works from the keyboard; Escape closes it, not the dialog');
  await search.fill('line numbers');
  const trigger = row('editor.lineNumbers').locator('.choice-trigger');
  assert.strictEqual(await trigger.textContent(), 'On');
  assert.strictEqual(await trigger.getAttribute('aria-haspopup'), 'listbox');
  await trigger.focus();
  await page.keyboard.press('ArrowDown');
  const list = row('editor.lineNumbers').locator('.choice-list');
  await list.waitFor();
  assert.strictEqual(await trigger.getAttribute('aria-expanded'), 'true');
  assert.strictEqual(await list.locator('li').count(), 3);
  assert.strictEqual(await list.locator('li[aria-selected=true]').textContent(), 'On');
  await page.keyboard.press('ArrowDown');
  await page.keyboard.press('Escape');
  assert.ok(await list.isHidden() && await dialog.evaluate((d) => d.open), 'only the list closed');
  assert.strictEqual(await trigger.evaluate((n) => document.activeElement === n), true, 'focus is back on the button');
  await page.keyboard.press('ArrowDown');
  await page.keyboard.press('ArrowDown');
  await page.keyboard.press('Enter');
  assert.strictEqual(await page.locator('#settings input[name="editor.lineNumbers"]').inputValue(), 'relative');
  assert.strictEqual(await trigger.textContent(), 'Relative to the cursor');
  assert.ok(await list.isHidden());
  assert.strictEqual(await status.textContent(), '1 unsaved change');
  await trigger.click(); // with the mouse, too
  await list.locator('li', { hasText: 'Off' }).click();
  assert.strictEqual(await trigger.textContent(), 'Off');
  assert.ok(await list.isHidden(), 'one click on a choice chooses it once');
  await trigger.click();
  await page.locator('#settings .settings-head h2').click(); // a click elsewhere closes it
  assert.ok(await list.isHidden());

  step('closing throws the changes away; saving keeps them');
  await page.keyboard.press('Escape');
  await closed();
  await open();
  assert.strictEqual(await page.locator('#settings input[name="editor.lineNumbers"]').inputValue(), 'on');
  await search.fill('line numbers');
  await row('editor.lineNumbers').locator('.choice-trigger').click();
  await row('editor.lineNumbers').locator('.choice-list li', { hasText: 'Off' }).click();
  await search.fill('tab size');
  await page.locator('#settings input[name="editor.tabSize"]').fill('6');
  assert.strictEqual(await status.textContent(), '2 unsaved changes');
  await page.locator('#settings .actions .primary').click();
  await closed();
  // The dialog closes as the form is sent; the file is written a moment later.
  let saved;
  for (let i = 0; i < 50; i++) {
    saved = await page.evaluate(async () => (await window.api.settings()).values);
    if (saved['editor.tabSize'] === 6) break;
    await new Promise((ok) => setTimeout(ok, 100));
  }
  assert.deepStrictEqual([saved['editor.lineNumbers'], saved['editor.tabSize']], ['off', 6]);
  await open();
  await search.fill('line numbers');
  assert.strictEqual(await row('editor.lineNumbers').locator('.choice-trigger').textContent(), 'Off');
  assert.ok(await row('editor.lineNumbers').locator('button.reset').isVisible());
  await search.fill('');

  step('no serious accessibility problems, in the dark theme and the light one');
  await page.evaluate(fs.readFileSync(require.resolve('axe-core/axe.min.js'), 'utf8'));
  const problems = () => page.evaluate(async () => (await window.axe.run({ include: ['#settings'] })).violations
    .filter((v) => ['serious', 'critical'].includes(v.impact)).map((v) => `${v.id}: ${v.nodes.slice(0, 3).map((n) => n.target.join(' ')).join(', ')}`));
  assert.deepStrictEqual(await problems(), []);
  await page.keyboard.press('Escape');
  await closed();
  await page.keyboard.press('Control+Shift+P');
  await page.keyboard.type('Colour theme: dark');
  await page.keyboard.press('Enter');
  await page.locator('dialog.ask li', { hasText: 'Light' }).click();
  await page.waitForFunction(() => document.body.classList.contains('light'));
  await open();
  assert.notStrictEqual(await dialog.evaluate((d) => getComputedStyle(d).backgroundColor), 'rgb(31, 31, 31)', 'the dialog is light');
  await shot(page, 'settings-light');
  assert.deepStrictEqual(await problems(), []);
  await page.keyboard.press('Escape');
  await closed();

  await app.close();
  fs.rmSync(tmp, { recursive: true, force: true });
  console.log('settings passed');
  process.exit(process.exitCode ?? 0);
})().catch((e) => { console.error(e); process.exit(1); });
