'use strict';
// The window stays on screen: WSLg sometimes minimizes it a moment after it appears, which leaves the app running with
// nothing to see. That is undone; the title bar's own Minimize button is not.
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const launchApp = require('./launch');

(async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ce-window-'));
  const root = path.join(tmp, 'project');
  fs.mkdirSync(root);
  fs.writeFileSync(path.join(root, 'a.js'), 'export const a = 1;\n');
  const app = await launchApp({ args: [root, `--user-data-dir=${tmp}/data`], env: { HOME: tmp } });
  try {
    const page = await app.firstWindow();
    await page.waitForSelector('#files li');
    const state = () => app.evaluate(({ BrowserWindow }) => { const w = BrowserWindow.getAllWindows()[0]; return { minimized: w.isMinimized(), visible: w.isVisible() }; });
    // A change can take a moment under load, so a state is waited for rather than read once.
    const becomes = async (want, message) => {
      let got;
      for (let i = 0; i < 30; i++) { got = await state(); if (got.minimized === want.minimized && got.visible === want.visible) return; await page.waitForTimeout(200); }
      assert.deepStrictEqual(got, want, message);
    };
    assert.deepStrictEqual(await state(), { minimized: false, visible: true });
    // The system minimizes it right after it appeared: it comes back.
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].minimize());
    await becomes({ minimized: false, visible: true }, 'an unrequested minimize is undone');
    const log = () => fs.readFileSync(path.join(tmp, 'data', 'logs', 'main.log'), 'utf8');
    assert.match(log(), /minimized by the system right after it appeared/);
    // Pressed in the first seconds, the Minimize button is ignored: nobody means to hide a window that just appeared.
    await page.click('#win-minimize');
    await page.waitForTimeout(1000);
    assert.strictEqual((await state()).minimized, false, 'an early Minimize is ignored');
    assert.match(log(), /asked to minimize the window \d+ s after it appeared \(\{"trusted":true[^)]*\): ignored/);
    // Later, the person's own button works, and the log says how the request came.
    await page.waitForTimeout(10500);
    await page.click('#win-minimize');
    await page.waitForTimeout(2000);
    assert.strictEqual((await state()).minimized, true, 'the Minimize button is respected');
    assert.match(log(), /window minimize/);
    // Restored from the taskbar, the compositor gives the window focus but never says it was restored: the app follows.
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].emit('focus'));
    await becomes({ minimized: false, visible: true }, 'focus while marked minimized brings it back');
    assert.match(log(), /was given focus while the app still thought the window was minimized/);
    console.log('window: ok');
  } finally {
    try { app.process().kill('SIGKILL'); } catch {}
    await new Promise((r) => setTimeout(r, 1000));
    fs.rmSync(tmp, { recursive: true, force: true });
  }
})().then(() => process.exit(0), (err) => { console.error(err); process.exit(1); });
