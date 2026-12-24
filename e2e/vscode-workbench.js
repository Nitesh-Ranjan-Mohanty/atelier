'use strict';
// The workbench features VS Code has around the editor, in the real app: the settings window and the
// settings file, keyboard shortcuts, the menu bar, zen mode, the welcome page, closing and switching
// editors, earlier messages, the about box, settings export and import, and opening a file from the command line.
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const launchApp = require('./launch');

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ce-vscode-wb-'));
const root = path.join(tmp, 'project');
const home = path.join(tmp, 'home');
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
const text = (page, name) => card(page, name).locator('.cm-content').innerText();
const jsonc = require('../src/main/jsonc');
const settingsOnDisk = () => jsonc.parse(fs.readFileSync(path.join(data, 'settings.json'), 'utf8'));
// Flies to a card that is already open, from the list of open editors.
const show = async (page, name) => {
  await page.keyboard.press('Control+Shift+E');
  await page.click(`#open-list li[data-card="${name}"]`);
};
const replaceAll = async (page, name, content) => {
  await show(page, name);
  await card(page, name).locator('.cm-content').click();
  await page.keyboard.press('Control+a');
  await page.keyboard.press('Delete');
  await page.keyboard.insertText(content);
};
const saved = (page, name) => page.waitForFunction((n) => document.getElementById('status').textContent.includes(n), name);

(async () => {
  fs.mkdirSync(root);
  fs.mkdirSync(home);
  fs.mkdirSync(data);
  fs.writeFileSync(path.join(data, 'settings.json'), JSON.stringify({ 'quality.enabled': false }));
  fs.mkdirSync(path.join(data, 'themes'));
  fs.writeFileSync(path.join(data, 'themes/night.json'), JSON.stringify({
    name: 'Night Owl Test', type: 'dark',
    colors: { 'editor.background': '#101a2b', foreground: '#d0e0ff', 'sideBar.background': '#0b1322', 'activityBar.background': '#0b1322', focusBorder: '#ff8800' },
    tokenColors: [{ scope: 'keyword', settings: { foreground: '#ff00aa' } }],
  }));
  fs.writeFileSync(path.join(home, 'extra.json'), JSON.stringify({ name: 'Extra Colours', colors: { 'editor.background': '#222222' } }));
  for (const n of ['a.js', 'b.js', 'c.js']) fs.writeFileSync(file(n), `// ${n}\nconst long = '${'x'.repeat(200)}';\n`);
  const env = { XDG_DATA_HOME: `${tmp}/xdg`, HOME: home };
  const launch = (args) => launchApp({ args: [...args, `--user-data-dir=${data}`], env });

  let app = await launch([root]);
  app.process().stderr.on('data', (d) => { for (const line of String(d).split('\n')) if (line.trim() && !/EGL|gpu|GPU|viz_main|GLContext|dbus|ozone|vaapi|Fontconfig|git:run|needTrust|main\.js:|^\s+at /i.test(line)) console.log('main:', line.slice(0, 300)); });
  let page = await app.firstWindow();
  page.setDefaultTimeout(30000);
  page.on('pageerror', (e) => { console.error('page error:', e); process.exitCode = 1; });
  try {
    await page.waitForSelector('#files li');

    step('the settings window: search, change, save, mark what differs, and go back to the default');
    await page.keyboard.press('Control+,');
    await page.locator('#settings[open]').waitFor();
    const rows = page.locator('#settings label.setting:not([hidden])');
    assert.ok((await rows.count()) > 60, 'every setting is listed');
    await page.locator('#settings input[type=search]').fill('tab size');
    assert.strictEqual(await rows.count(), 1, 'a search narrows it down');
    await page.locator('#settings input[name="editor.tabSize"]').fill('8');
    assert.strictEqual(await page.locator('#settings label.setting.modified:not([hidden])').count(), 1, 'a changed value is marked');
    await page.locator('#settings .actions .primary').click();
    await page.waitForFunction(() => !document.querySelector('#settings[open]'));
    await page.waitForFunction(() => true);
    assert.strictEqual(settingsOnDisk()['editor.tabSize'], 8);
    assert.deepStrictEqual(Object.keys(settingsOnDisk()).sort(), ['editor.tabSize', 'quality.enabled'], 'only what was changed is written');
    await page.keyboard.press('Control+,');
    await page.locator('#settings input[type=search]').fill('@modified');
    assert.strictEqual(await rows.count(), 2, '@modified lists what differs from the default (the tab size, and quality, which the test turned off)');
    await page.locator('#settings input[type=search]').fill('tab size');
    await page.locator('#settings label.setting:has(input[name="editor.tabSize"]) button.reset').click();
    assert.strictEqual(await page.locator('#settings input[name="editor.tabSize"]').inputValue(), '4', 'back to the default');
    await page.locator('#settings .actions .primary').click();
    await page.waitForFunction(() => !document.querySelector('#settings[open]'));
    await page.waitForFunction((p) => true, null);
    for (let i = 0; i < 20 && 'editor.tabSize' in settingsOnDisk(); i++) await page.waitForTimeout(250);
    assert.ok(!('editor.tabSize' in settingsOnDisk()), 'a setting that is back to its default is taken out of the file');

    step('the settings file can be written by hand, and says what it did not understand');
    await palette(page, 'Open user settings (JSON)');
    await card(page, 'user:settings.json').waitFor();
    await replaceAll(page, 'user:settings.json', '{\n  // by hand\n  "editor.fontSize": 18,\n  "nope.nothing": 1,\n  "quality.enabled": false,\n}');
    await page.keyboard.press('Control+s');
    await page.waitForFunction(() => /ignored/.test(document.getElementById('status').textContent));
    assert.match(await page.locator('#status').textContent(), /nope\.nothing/);
    await open(page, 'a.js');
    await page.waitForFunction(() => getComputedStyle(document.querySelector('.card.code .title[title="a.js"]').closest('.card').querySelector('.cm-editor')).fontSize === '18px');
    await replaceAll(page, 'user:settings.json', '{"editor.fontSize": }');
    await page.keyboard.press('Control+s');
    await page.waitForFunction(() => /not valid/.test(document.getElementById('status').textContent));
    assert.strictEqual(settingsOnDisk()['editor.fontSize'], 18, 'a file with a mistake is not saved over the good one');
    await replaceAll(page, 'user:settings.json', '{"quality.enabled": false}');
    await page.keyboard.press('Control+s');
    await saved(page, 'user:settings.json');

    step('keyboard shortcuts: find a command, give it other keys, see clashes, and the keys work');
    await palette(page, 'Open keyboard shortcuts');
    await page.locator('#shortcuts[open]').waitFor();
    await page.locator('#shortcuts input[type=search]').fill('toggle word wrap');
    const wrapRow = page.locator('#shortcuts tbody tr', { hasText: 'Toggle word wrap' });
    assert.match(await wrapRow.locator('kbd').first().textContent(), /Alt\+Z/);
    await wrapRow.locator('button[title="Change the shortcut"]').click();
    await page.keyboard.press('Control+Alt+w');
    assert.match(await page.locator('#shortcuts kbd.recording').textContent(), /Ctrl\+Alt\+W/);
    await page.keyboard.press('Enter');
    await page.waitForFunction(() => /Ctrl\+Alt\+W/.test(document.querySelector('#shortcuts tbody')?.textContent ?? ''));
    const keysOnDisk = () => JSON.parse(fs.readFileSync(path.join(data, 'keybindings.json'), 'utf8'));
    // The file is written a moment after the table changes.
    const keysAre = async (expected, message) => {
      for (let i = 0; i < 50; i++) {
        try { if (JSON.stringify(keysOnDisk()) === JSON.stringify(expected)) break; } catch { /* not written yet */ }
        await new Promise((r) => setTimeout(r, 100));
      }
      assert.deepStrictEqual(keysOnDisk(), expected, message);
    };
    await keysAre([{ key: 'Alt+Z', command: '-view.wordWrap' }, { key: 'Ctrl+Alt+W', command: 'view.wordWrap' }], 'the change is the file: the old key taken away, the new one added');
    await page.locator('#shortcuts input[type=search]').fill('toggle minimap');
    await page.locator('#shortcuts tbody tr', { hasText: 'Toggle minimap' }).locator('button[title="Give it a shortcut"]').click();
    await page.keyboard.press('Control+p');
    await page.keyboard.press('Enter');
    await page.locator('#shortcuts tbody tr', { hasText: 'Toggle minimap' }).locator('.codicon-warning').waitFor();
    assert.match(await page.locator('#shortcuts tbody tr .codicon-warning').first().getAttribute('title'), /Also used by .*Go to file/);
    await page.locator('#shortcuts button', { hasText: 'Reset all' }).click();
    await page.waitForFunction(() => !document.querySelector('#shortcuts tbody tr .codicon-warning'));
    await keysAre([], 'reset all takes every change away');
    await page.locator('#shortcuts input[type=search]').fill('toggle word wrap');
    await wrapRow.locator('button[title="Change the shortcut"]').click();
    await page.keyboard.press('Control+Alt+w');
    await page.keyboard.press('Enter');
    await page.waitForFunction(() => /Ctrl\+Alt\+W/.test(document.querySelector('#shortcuts tbody')?.textContent ?? ''));
    await page.locator('#shortcuts .actions .primary').click();
    const a = await open(page, 'a.js');
    await a.locator('.cm-content').click();
    await page.keyboard.press('Alt+z');
    await page.waitForTimeout(300);
    assert.strictEqual(await a.locator('.cm-lineWrapping').count(), 0, 'the old key does nothing now');
    await page.keyboard.press('Control+Alt+w');
    await a.locator('.cm-lineWrapping').waitFor();
    await page.keyboard.press('Control+Alt+w');
    await a.locator('.cm-lineWrapping').waitFor({ state: 'detached' });

    step('the shortcuts file can be written by hand too');
    await palette(page, 'Open keyboard shortcuts (JSON)');
    await card(page, 'user:keybindings.json').waitFor();
    await replaceAll(page, 'user:keybindings.json', '[{ "key": "ctrl+alt+m", "command": "view.minimap" }]');
    await page.keyboard.press('Control+s');
    await saved(page, 'user:keybindings.json');
    await palette(page, 'Open keyboard shortcuts');
    await page.locator('#shortcuts input[type=search]').fill('toggle minimap');
    await page.locator('#shortcuts tbody tr', { hasText: 'Ctrl+Alt+M' }).waitFor();
    await page.locator('#shortcuts .actions .primary').click();
    await replaceAll(page, 'user:keybindings.json', '[{ "key": "ctrl+alt+m", "command": "nonsense" }]');
    await page.keyboard.press('Control+s');
    await saved(page, 'user:keybindings.json');
    await page.waitForFunction(() => /no command nonsense/.test(document.getElementById('status').textContent));
    await replaceAll(page, 'user:keybindings.json', '[]');
    await page.keyboard.press('Control+s');
    await saved(page, 'user:keybindings.json');

    step('the menu bar holds the commands, with their keys');
    assert.ok((await page.locator('#menubar .menu-button').count()) >= 7);
    await page.locator('#menubar .menu-button', { hasText: 'File' }).click();
    await page.locator('.menu-drop li', { hasText: 'New file' }).waitFor();
    assert.ok((await page.locator('.menu-drop li[data-id]').count()) >= 8);
    await page.locator('#menubar .menu-button', { hasText: 'View' }).hover();
    const wrapItem = page.locator('.menu-drop li', { hasText: 'Toggle word wrap' });
    await wrapItem.waitFor();
    assert.match(await wrapItem.locator('kbd').textContent(), /Alt\+Z/, 'the menu shows the key (the shortcuts file was emptied above, so it is the default again)');
    await page.keyboard.press('Escape');
    assert.strictEqual(await page.locator('.menu-drop:not([hidden])').count(), 0);
    await page.locator('#menubar .menu-button', { hasText: 'Edit' }).click();
    await page.locator('.menu-drop li', { hasText: 'Sort lines ascending' }).click();
    await page.locator('#menubar .menu-button', { hasText: 'Go' }).click();
    await page.locator('.menu-drop li', { hasText: 'Go back' }).waitFor();
    await page.keyboard.press('Escape');

    step('zen mode hides the chrome, and Escape twice brings it back');
    await palette(page, 'Toggle zen mode');
    await page.waitForFunction(() => document.body.classList.contains('zen'));
    assert.strictEqual(await page.locator('#activity').isVisible(), false);
    await page.keyboard.press('Escape');
    await page.keyboard.press('Escape');
    await page.waitForFunction(() => !document.body.classList.contains('zen'));
    assert.strictEqual(await page.locator('#activity').isVisible(), true);

    step('zoom makes the whole window larger, and puts it back');
    const ratio = () => page.evaluate(() => window.devicePixelRatio);
    const before = await ratio();
    await page.keyboard.press('Control+=');
    await page.waitForFunction((r) => window.devicePixelRatio > r, before);
    await page.keyboard.press('Control+0');
    await page.waitForFunction((r) => Math.abs(window.devicePixelRatio - r) < 0.001, before);

    step('colour themes: built-in ones repaint the editor and the interface, VS Code theme files work, and the default comes back');
    const color = (selector, prop) => page.evaluate(([s, p]) => getComputedStyle(document.querySelector(s))[p], [selector, prop]);
    const chooseTheme = async (label) => {
      await palette(page, 'Preferences: Color Theme');
      await page.locator('dialog.ask:not(#quickopen) li', { hasText: label }).first().click();
    };
    const a1 = await open(page, 'a.js');
    await chooseTheme('Monokai');
    await page.waitForFunction(() => document.body.dataset.theme === 'monokai');
    assert.strictEqual(await color('body', 'backgroundColor'), 'rgb(30, 31, 28)', 'the window takes the theme\'s colour');
    await page.waitForFunction(() => getComputedStyle(document.querySelector('.card.code .cm-editor')).backgroundColor === 'rgb(39, 40, 34)');
    await chooseTheme('Solarized Light');
    await page.waitForFunction(() => document.body.dataset.theme === 'solarized-light' && document.body.classList.contains('light'));
    assert.strictEqual(await color('body', 'backgroundColor'), 'rgb(238, 232, 213)');
    await chooseTheme('High Contrast Dark');
    await page.waitForFunction(() => document.body.classList.contains('hc') && !document.body.classList.contains('light'));
    await chooseTheme('Night Owl Test');
    await page.waitForFunction(() => document.body.dataset.theme === 'user:night-owl-test');
    await page.waitForFunction(() => [...document.querySelectorAll('.card.code .cm-line span')].some((s) => s.textContent === 'const' && getComputedStyle(s).color === 'rgb(255, 0, 170)'));
    await palette(page, 'Add a colour theme from a file');
    await page.locator('dialog.ask:not(#quickopen) input').fill('~/extra.json');
    await page.keyboard.press('Enter');
    await page.waitForFunction(() => /Theme added/.test(document.getElementById('status').textContent));
    await palette(page, 'Preferences: Color Theme');
    await page.locator('dialog.ask:not(#quickopen) li', { hasText: 'Extra Colours' }).first().waitFor();
    await page.locator('dialog.ask:not(#quickopen) li', { hasText: 'Default for the mode' }).click();
    await page.waitForFunction(() => !document.body.dataset.theme && !document.body.classList.contains('light'));
    assert.strictEqual(await color('body', 'backgroundColor'), 'rgb(24, 24, 24)', 'the interface is as it was made');
    await card(page, 'a.js').locator('header button[title="Close"]').click().catch(() => {});

    step('the welcome card says where to start, and shows the keys');
    await palette(page, 'Help: Welcome');
    const welcome = page.locator('.card.tool-welcome');
    await welcome.waitFor();
    assert.match(await welcome.textContent(), /Open folder/);
    assert.match(await welcome.locator('dl').textContent(), /Find and run any command\s*Ctrl\+Shift\+P/);
    assert.ok((await welcome.locator('ul.recent li button').count()) >= 1, 'the folder just opened is a recent one');
    await welcome.locator('header button[title="Close"]').click();

    step('editors: switch with Ctrl+Tab, close the others, bring one back, close all');
    await open(page, 'a.js');
    await open(page, 'b.js');
    await open(page, 'c.js');
    await card(page, 'c.js').locator('.cm-content').click();
    await page.keyboard.down('Control');
    await page.keyboard.press('Tab');
    await page.keyboard.up('Control');
    await page.waitForFunction(() => document.activeElement?.closest('.card')?.querySelector('.title')?.title === 'b.js');
    await palette(page, 'Close other editors');
    await page.waitForFunction(() => document.querySelectorAll('.card.code').length === 1);
    await palette(page, 'Reopen closed editor');
    await page.waitForFunction(() => document.querySelectorAll('.card.code').length === 2);
    await palette(page, 'Close all editors');
    await page.waitForFunction(() => document.querySelectorAll('.card.code').length === 0);

    step('earlier messages can be read again');
    await palette(page, 'Show earlier messages');
    await page.locator('dialog.ask:not(#quickopen) li').first().waitFor();
    assert.ok((await page.locator('dialog.ask:not(#quickopen) li').count()) >= 2);
    await page.keyboard.press('Escape');

    step('about and accessibility help are plain windows');
    await palette(page, 'Help: About');
    await page.locator('dialog.info', { hasText: 'Electron' }).waitFor();
    await page.locator('dialog.info button').click();
    await palette(page, 'Accessibility help');
    await page.locator('dialog.info', { hasText: 'command palette' }).waitFor();
    await page.locator('dialog.info button').click();

    step('settings, shortcuts and snippets go to one file and come back');
    await page.keyboard.press('Control+,');
    await page.locator('#settings input[type=search]').fill('minimap');
    await page.locator('#settings input[name="editor.minimap"]').uncheck();
    await page.locator('#settings .actions .primary').click();
    await page.waitForFunction(() => !document.querySelector('#settings[open]'));
    for (let i = 0; i < 20 && settingsOnDisk()['editor.minimap'] !== false; i++) await page.waitForTimeout(250);
    await palette(page, 'Export settings');
    await page.waitForFunction(() => /atelier-profile-/.test(document.getElementById('status').textContent));
    const exported = fs.readdirSync(home).find((n) => n.startsWith('atelier-profile-'));
    assert.ok(exported, 'the file is in the home folder');
    assert.strictEqual(JSON.parse(fs.readFileSync(path.join(home, exported), 'utf8')).settings['editor.minimap'], false);
    fs.writeFileSync(path.join(data, 'settings.json'), JSON.stringify({ 'quality.enabled': false }));
    await palette(page, 'Import settings');
    await page.locator('dialog.ask:not(#quickopen) input').fill(`~/${exported}`);
    await page.keyboard.press('Enter');
    await page.locator('dialog.confirm button.yes').click();
    await page.waitForFunction(() => /^Imported/.test(document.getElementById('status').textContent));
    assert.strictEqual(settingsOnDisk()['editor.minimap'], false, 'the settings are back');

    await page.evaluate(() => window.api.closeConfirmed()).catch(() => {});
    await Promise.race([app.close(), new Promise((ok) => setTimeout(ok, 10000))]);
    stop(app);

    step('started with a file and a place: its folder opens, and the file is shown at that line');
    app = await launch([`${file('b.js')}:2:5`]);
    page = await app.firstWindow();
    page.setDefaultTimeout(30000);
    page.on('pageerror', (e) => { console.error('page error:', e); process.exitCode = 1; });
    await card(page, 'b.js').waitFor();
    await page.waitForFunction(() => [...document.querySelectorAll('[data-status=position]')].some((n) => /Ln 2, Col 5/.test(n.textContent)));
    await page.evaluate(() => window.api.closeConfirmed()).catch(() => {});
    await Promise.race([app.close(), new Promise((ok) => setTimeout(ok, 10000))]);
    stop(app);
    console.log('e2e passed');
  } catch (err) {
    console.error(err);
    stop(app);
    process.exit(1);
  }
})();
