'use strict';
// MCP used directly, in the real window: add a server, connect, call tools with a generated form, read a resource, and the project's own
// .mcp.json, which asks first. No model is involved anywhere, and the audit log keeps names but not what was sent or answered.
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const launchApp = require('./launch');

const FIXTURE = path.join(__dirname, '..', 'test', 'mcp-server.fixture.js');

(async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ce-mcp-'));
  const root = path.join(tmp, 'project');
  fs.mkdirSync(root);
  fs.writeFileSync(path.join(root, 'a.js'), 'export const a = 1;\n');
  fs.writeFileSync(path.join(root, '.mcp.json'), JSON.stringify({ mcpServers: { fromproject: { command: process.execPath, args: [FIXTURE, 'stdio'] } } }));
  const app = await launchApp({ args: [root, `--user-data-dir=${tmp}/data`], env: { HOME: tmp } });
  const errors = [];
  try {
    const page = await app.firstWindow();
    page.on('pageerror', (e) => errors.push(e.message));
    page.on('console', (m) => m.type() === 'error' && errors.push(m.text()));
    await page.waitForSelector('#files li');
    await page.click('#trust-folder');
    await page.waitForSelector('#trust', { state: 'hidden' });

    await page.click('#show-mcp');
    const card = page.locator('.card.tool-mcp');
    await card.waitFor();
    assert.match(await card.locator('.mcp-intro').innerText(), /no AI is involved/);

    // Add a server: a program on this computer.
    await card.locator('.mcp-nav-head button').click();
    await card.locator('.mcp-edit input[placeholder="A name for it"]').fill('mine');
    await card.locator('.mcp-edit input[placeholder^="npx"]').fill(process.execPath);
    await card.locator('.mcp-edit textarea[placeholder="One argument on each line"]').fill(`${FIXTURE}\nstdio`);
    await card.locator('.mcp-edit button', { hasText: 'Save' }).click();
    await card.locator('.mcp-server', { has: page.locator('strong', { hasText: /^mine$/ }) }).waitFor();
    await card.locator('.mcp-head button', { hasText: 'Connect' }).click();
    await card.locator('.mcp-head .mcp-state', { hasText: /^\s*Connected\s*$/ }).waitFor();
    assert.match(await card.locator('.mcp-meta').innerText(), /fixture 1\.2\.3 · protocol 2025-11-25/);
    assert.strictEqual(await card.locator('.mcp-item').count(), 6);

    // A tool with numbers.
    await card.locator('.mcp-item', { hasText: 'add' }).first().click();
    await card.locator('.mcp-panel input[type=number]').nth(0).fill('2');
    await card.locator('.mcp-panel input[type=number]').nth(1).fill('3');
    await card.locator('.mcp-panel button', { hasText: 'Call' }).click();
    await card.locator('.mcp-answer .mcp-pre', { hasText: /^5$/ }).waitFor();
    assert.match(await card.locator('.mcp-panel .mcp-chip').first().innerText(), /Read only/);

    // A tool with a choice and a required text; a missing required value is said, not sent.
    await card.locator('.mcp-item', { hasText: 'echo' }).click();
    await card.locator('.mcp-panel button', { hasText: 'Call' }).click();
    await card.locator('.mcp-panel .mcp-mistake', { hasText: 'This is required' }).waitFor();
    await card.locator('.mcp-panel textarea').first().fill('hi'); // text is free text, so it gets a box with room
    await card.locator('.mcp-panel .mcp-radio', { hasText: 'upper' }).locator('input').check();
    await card.locator('.mcp-panel button', { hasText: 'Call' }).click();
    await card.locator('.mcp-answer .mcp-pre', { hasText: /^HI$/ }).waitFor();
    // The same call with the arguments typed as JSON.
    await card.locator('.mcp-panel .mcp-seg button', { hasText: 'JSON' }).click();
    await card.locator('.mcp-json').fill('{"text":"json","times":2}');
    await card.locator('.mcp-panel button', { hasText: 'Call' }).click();
    await card.locator('.mcp-answer .mcp-pre', { hasText: /^json json$/ }).waitFor();

    // A tool that fails, and one that returns a picture.
    await card.locator('.mcp-item', { hasText: 'fail' }).click();
    await card.locator('.mcp-panel button', { hasText: 'Call' }).click();
    await card.locator('.mcp-answer .mcp-result-head.bad', { hasText: 'The tool reported an error' }).waitFor();
    await card.locator('.mcp-item', { hasText: 'picture' }).click();
    await card.locator('.mcp-panel button', { hasText: 'Call' }).click();
    const picture = card.locator('.mcp-answer img.mcp-image');
    await picture.waitFor();
    assert.match(await picture.getAttribute('src'), /^data:image\/png;base64,/);

    // Resources and prompts.
    await card.locator('.mcp-tabs button', { hasText: 'Resources' }).click();
    await card.locator('.mcp-item', { hasText: 'readme' }).click();
    await card.locator('.mcp-panel button', { hasText: 'Read' }).click();
    await card.locator('.mcp-answer .mcp-pre', { hasText: 'hello from the readme' }).waitFor();
    await card.locator('.mcp-tabs button', { hasText: 'Prompts' }).click();
    await card.locator('.mcp-item', { hasText: 'greet' }).click();
    await card.locator('.mcp-panel input[type=text]').fill('Ann');
    await card.locator('.mcp-panel button', { hasText: 'Get the prompt' }).click();
    await card.locator('.mcp-answer .mcp-pre', { hasText: 'Hello Ann' }).waitFor();

    // No serious accessibility problems in this window.
    await page.evaluate(fs.readFileSync(require.resolve('axe-core/axe.min.js'), 'utf8'));
    const problems = await page.evaluate(async () => (await window.axe.run({ include: ['.card.tool-mcp'] })).violations
      .filter((v) => ['serious', 'critical'].includes(v.impact)).map((v) => `${v.id}: ${v.nodes.slice(0, 3).map((n) => n.target.join(' ')).join(', ')}`));
    assert.deepStrictEqual(problems, []);

    await card.locator('.mcp-head button', { hasText: 'Disconnect' }).click();
    await card.locator('.mcp-head .mcp-state', { hasText: 'Not connected' }).waitFor();

    // The project's own server is listed, and asks first.
    const theirs = card.locator('.mcp-server', { hasText: 'fromproject' });
    await theirs.locator('.mcp-chip', { hasText: 'Project' }).waitFor();
    await theirs.click();
    await card.locator('.mcp-head button', { hasText: 'Connect' }).click();
    await page.locator('dialog.confirm').waitFor();
    assert.match(await page.locator('dialog.confirm p').innerText(), /listed in \.mcp\.json.*Only do this if you trust this project/);
    await page.click('dialog.confirm .no');
    assert.strictEqual(await card.locator('.mcp-head .mcp-state', { hasText: /^\s*Connected\s*$/ }).count(), 0, 'saying no starts nothing');
    await card.locator('.mcp-head button', { hasText: 'Connect' }).click();
    await page.click('dialog.confirm .yes');
    await card.locator('.mcp-head .mcp-state', { hasText: /^\s*Connected\s*$/ }).waitFor();
    await card.locator('.mcp-head button', { hasText: 'Disconnect' }).click();

    // The audit log has what was done, never what was sent or answered.
    const audit = fs.readFileSync(path.join(tmp, 'data', 'logs', 'git-audit.jsonl'), 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l)).filter((e) => e.repository.startsWith('mcp:'));
    assert.ok(audit.some((e) => e.operation === 'mcp:tools/call' && e.details[0] === 'add' && e.details[1] === 'arguments: a, b'));
    assert.ok(audit.some((e) => e.operation === 'mcp:connect' && e.repository === 'mcp:fromproject'));
    assert.ok(!/hello from the readme|Hello Ann|HI HI/.test(JSON.stringify(audit)));
    assert.deepStrictEqual(errors, []);
    console.log('mcp: ok');
  } finally {
    try { app.process().kill('SIGKILL'); } catch {}
    await new Promise((r) => setTimeout(r, 1000));
    fs.rmSync(tmp, { recursive: true, force: true });
  }
})().then(() => process.exit(0), (err) => { console.error(err); process.exit(1); });
