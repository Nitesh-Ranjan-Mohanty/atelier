'use strict';
// Quality in the real app: the window with its gate, tiles and issue browser, marks in the editor,
// resolving with a reason and a comment, decisions, trends, rules and gate, and reports.
const assert = require('node:assert');
const { execFileSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const launchApp = require('./launch');

(async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ce-q-'));
  const root = path.join(tmp, 'project');
  const home = path.join(tmp, 'home');
  fs.mkdirSync(path.join(root, 'src'), { recursive: true });
  fs.mkdirSync(home);
  const git = (...args) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', ...args], { cwd: root });
  fs.writeFileSync(path.join(root, 'src', 'main.js'), 'export const main = () => 1;\n');
  git('init', '-q', '-b', 'main');
  git('add', '-A');
  git('commit', '-qm', 'base');
  git('checkout', '-qb', 'feature');
  fs.writeFileSync(path.join(root, 'src', 'server.js'), [
    'var legacy = 1;',
    'const apiKey = "Zx9fQ2mLp7Rt4WvB8nKd";',
    'export function run(code, a) {',
    '  if (a === a) { return eval(code); }',
    '  return legacy;',
    '}',
    'export { apiKey };',
    '',
  ].join('\n'));

  const app = await launchApp({ args: [root, `--user-data-dir=${tmp}/data`], env: { HOME: home } });
  const errors = [];
  try {
    const page = await app.firstWindow();
    page.on('pageerror', (e) => errors.push(e.message));
    page.on('console', (m) => m.type() === 'error' && errors.push(m.text()));
    await page.waitForSelector('#files li');

    // Nothing is read until the folder is trusted; then it starts by itself.
    assert.strictEqual(await page.locator('#quality-status:visible').count(), 0);
    await page.click('#trust-folder');
    await page.waitForSelector('#quality-status', { state: 'visible' });

    // The shield opens a window on the canvas.
    await page.click('#show-quality');
    const win = page.locator('.card.tool-quality');
    await win.locator('.qw-gate.fail').waitFor();
    const gate = await win.locator('.qw-gate').textContent();
    assert.match(gate, /Quality gate failed/);
    assert.match(gate, /uncommitted changes/);
    assert.match(await win.locator('.qw-conds').textContent(), /No new vulnerabilities\s*1\s*Not met/);
    const card = (name) => win.locator('.qw-rating', { has: page.locator('h3', { hasText: name }) });
    assert.match(await card('Security').textContent(), /1\s*open vulnerability/);
    assert.strictEqual(await card('Security').locator('.qw-rate').textContent(), 'E', 'one blocker makes security an E');
    assert.strictEqual(await card('Reliability').locator('.qw-rate').textContent(), 'C');
    assert.match(await win.locator('.qw-stat', { has: page.locator('h3', { hasText: 'Security hotspots' }) }).textContent(), /1\s*to review/);
    assert.ok((await win.locator('.qw-bars').count()) >= 3, 'bars by type, rule and file');
    assert.match(await win.locator('.qw-meta').allTextContents().then((t) => t.join(' ')), /feature/);

    // Tabs work from the keyboard.
    await win.locator('.qw-tabs [aria-selected=true]').focus();
    await page.keyboard.press('ArrowRight');
    assert.strictEqual(await win.locator('.qw-tabs [aria-selected=true]').textContent().then((t) => t.replace(/\d+$/, '')), 'Issues');

    if (process.env.SHOT) {
      await win.locator('.qw-tabs button', { hasText: 'Overview' }).click();
      await win.locator('.maximize').click();
      await page.waitForTimeout(400);
      await page.screenshot({ path: process.env.SHOT.replace('.png', '-overview.png') });
      await win.locator('.qw-tabs button', { hasText: 'Issues' }).click();
      await win.locator('.qw-issue', { hasText: 'same expression' }).click();
      await win.locator('.qw-code .hit').waitFor();
      await page.screenshot({ path: process.env.SHOT.replace('.png', '-issues.png') });
      await win.locator('.maximize').click();
    }

    // The explorer counts them, and the folder adds them up.
    await page.click('#files li[data-path="src"]');
    await page.waitForSelector('#files li[data-path="src/server.js"] .qcount');
    assert.strictEqual(await page.textContent('#files li[data-path="src/server.js"] .qcount'), '4');
    assert.strictEqual(await page.textContent('#files li[data-path="src"] .qcount'), '4');
    assert.strictEqual(await page.locator('#files li[data-path="src/main.js"] .qcount').count(), 0, 'a clean file shows nothing');

    // Filters and search narrow the list; an issue shows its code, why it matters and how to fix it.
    await win.locator('.qw-tabs button', { hasText: 'Issues' }).click();
    assert.ok((await win.locator('.qw-issue').count()) >= 4, 'secret, self-compare, eval, var');
    await win.locator('.qw-facet button', { hasText: 'Bugs' }).click();
    assert.strictEqual(await win.locator('.qw-issue').count(), 1);
    await win.locator('.qw-facet button', { hasText: 'Bugs' }).click();
    await win.locator('.qw-search').fill('credential');
    assert.strictEqual(await win.locator('.qw-issue').count(), 1);
    await win.locator('.qw-search').fill('');
    await win.locator('.qw-issue', { hasText: 'same expression' }).click();
    await win.locator('.qw-code .hit').waitFor();
    assert.match(await win.locator('.qw-code .hit').textContent(), /a === a/);
    assert.match(await win.locator('.qw-detail').textContent(), /Why is this an issue\?[\s\S]*How can I fix it\?/);
    assert.match(await win.locator('.qw-detail').textContent(), /Bug[\s\S]*Major/);
    await win.locator('.qw-tabs button', { hasText: 'Measures' }).click();
    assert.match(await win.locator('.qw-table').textContent(), /server\.js/);

    // Opening the issue puts marks in the margin and under the code.
    await win.locator('.qw-tabs button', { hasText: 'Issues' }).click();
    await win.locator('.qw-issue', { hasText: 'same expression' }).click();
    await win.locator('.qw-detail button', { hasText: 'Open in editor' }).click();
    await page.waitForSelector('.qa-gutter .qa-bug');
    await page.waitForSelector('.qa-gutter .qa-vulnerability');
    await page.waitForSelector('.cm-line .qa-under');

    // Resolving needs a reason, takes a comment, and is remembered with who decided it.
    await page.click('#show-quality');
    await win.locator('.qw-issue', { hasText: 'same expression' }).click();
    await win.locator('.qw-detail button', { hasText: 'Resolve' }).click();
    const dialog = page.locator('dialog.q-resolve');
    await dialog.waitFor();
    assert.match(await dialog.textContent(), /kept on this computer/);
    await dialog.locator('.q-reason', { hasText: 'False positive' }).click();
    await dialog.locator('textarea').fill('a === a is deliberate here');
    await dialog.locator('button.primary').click();
    await win.locator('.qw-issue', { hasText: 'same expression' }).waitFor({ state: 'detached' });
    const audit = fs.readFileSync(path.join(tmp, 'data', 'logs', 'git-audit.jsonl'), 'utf8');
    assert.match(audit, /quality:resolve[\s\S]*false-positive[\s\S]*a === a is deliberate here/);
    await win.locator('.qw-tabs button', { hasText: 'Decisions' }).click();
    const decided = await win.locator('.qw-table tbody tr').first().textContent();
    assert.match(decided, /False positive/);
    assert.match(decided, /a === a is deliberate here/);
    await win.locator('.qw-tabs button', { hasText: 'Overview' }).click();
    assert.match(await win.locator('.qw-stat', { has: page.locator('h3', { hasText: 'Accepted issues' }) }).textContent(), /1/);
    assert.strictEqual(await card('Reliability').locator('.qw-rate').textContent(), 'A', 'with the bug resolved, reliability is A');

    // A decision can be undone.
    await win.locator('.qw-tabs button', { hasText: 'Decisions' }).click();
    await win.locator('.qw-table button', { hasText: 'Reopen' }).click();
    await win.locator('.qw-empty', { hasText: 'No decisions yet' }).waitFor();

    // The live tests are part of the window too.
    await win.locator('.qw-tabs button', { hasText: 'Tests' }).click();
    await win.locator('.qw-tests button', { hasText: 'Start live tests' }).waitFor();
    assert.match(await win.locator('.qw-tests .lt-summary').textContent(), /Runs this project/);

    // Trends build up from the analyses.
    await win.locator('.qw-tabs button', { hasText: 'Trends' }).click();
    await win.locator('.qw-chart').first().waitFor();
    assert.ok((await win.locator('.qw-line').count()) >= 4);
    await win.locator('.qw-switch').click();
    assert.match(await win.locator('.qw-table').textContent(), /Bugs[\s\S]*Vulnerabilities/);

    // The rules and the gate can be changed, and shared with the team in a file.
    await win.locator('.qw-tabs button', { hasText: 'Rules & gate' }).click();
    await win.locator('.qw-rules .qw-card', { hasText: 'Quality gate' }).first().waitFor();
    const row = win.locator('.qw-table tr', { hasText: 'var is used' });
    await row.locator('input[type=checkbox]').uncheck();
    await win.locator('.qw-field', { hasText: 'New bugs allowed' }).locator('input').fill('3');
    await win.locator('button', { hasText: 'Save for the team' }).click();
    await win.locator('.qw-actions [role=status]', { hasText: 'Saved to .atelier/quality.json' }).waitFor();
    const shared = JSON.parse(fs.readFileSync(path.join(root, '.atelier', 'quality.json'), 'utf8'));
    assert.deepStrictEqual([shared.gate.maxNewBugs, shared.rules.disabled.includes('var-declaration')], [3, true]);
    await win.locator('.qw-tabs button', { hasText: 'Issues' }).click();
    await win.locator('.qw-list').waitFor();
    await page.waitForFunction(() => !/Use let or const/.test(document.querySelector('.card.tool-quality .qw-list').textContent), null, { timeout: 15000 });
    await win.locator('.qw-tabs button', { hasText: 'Overview' }).click();
    assert.match(await win.locator('.qw-conds').textContent(), /At most 3 new bugs/, 'the gate follows the file');

    // Unsaved edits count: remove the secret without saving and it goes away.
    await win.locator('.qw-tabs button', { hasText: 'Issues' }).click();
    await win.locator('.qw-issue', { hasText: 'credential' }).click();
    await win.locator('.qw-detail button', { hasText: 'Open in editor' }).click();
    await page.locator('.cm-line', { hasText: 'apiKey = ' }).click();
    await page.keyboard.press('Home');
    await page.keyboard.press('Shift+End');
    await page.keyboard.type('const apiKey = process.env.API_KEY;');
    await page.click('#show-quality');
    await page.waitForFunction(() => !/credential/.test(document.querySelector('.card.tool-quality .qw-list').textContent), null, { timeout: 15000 });
    assert.ok(fs.readFileSync(path.join(root, 'src', 'server.js'), 'utf8').includes('Zx9fQ2mLp7Rt4WvB8nKd'), 'the file on disk is unchanged');

    // Every tab passes an automated accessibility check: names, roles, contrast.
    await page.click('#show-quality');
    await page.evaluate(fs.readFileSync(require.resolve('axe-core/axe.min.js'), 'utf8'));
    for (const tabName of ['Overview', 'Issues', 'Hotspots', 'Measures', 'Duplications', 'Trends', 'Rules & gate', 'Decisions']) {
      await win.locator('.qw-tabs button', { hasText: tabName }).click();
      await page.waitForTimeout(250);
      const problems = await page.evaluate(async () => (await window.axe.run(document.querySelector('.card.tool-quality'), { resultTypes: ['violations'] }))
        .violations.filter((v) => ['serious', 'critical'].includes(v.impact)).map((v) => `${v.id}: ${v.nodes.slice(0, 3).map((n) => n.target.join(' ')).join(' | ')}`));
      assert.deepStrictEqual(problems, [], `${tabName} has accessibility problems`);
    }
    await win.locator('.qw-tabs button', { hasText: 'Overview' }).click();

    // The settings dialog keeps a gate value of 0 as 0, instead of turning it into 1.
    await page.click('#open-settings');
    await page.locator('#settings button.primary').click();
    // Saving with nothing changed keeps 0 as 0 (it is the default, so the file need not say it).
    await page.waitForFunction(() => !document.querySelector('#settings[open]'));
    const saved = await page.evaluate(async () => (await window.api.settings()).values);
    assert.deepStrictEqual([saved['quality.maxNewBugs'], saved['quality.maxNewVulnerabilities']], [0, 0]);

    // Reports leave the app in formats other tools read.
    await win.locator('.qw-head button', { hasText: 'Report' }).click();
    await win.locator('.qw-menu button', { hasText: 'Summary page' }).click();
    await page.waitForFunction(() => /Report saved to .*\.html/.test(document.getElementById('status').textContent));
    await win.locator('.qw-head button', { hasText: 'Report' }).click();
    await win.locator('.qw-menu button', { hasText: 'SARIF' }).click();
    await page.waitForFunction(() => /\.sarif/.test(document.getElementById('status').textContent));
    const files = fs.readdirSync(home);
    const html = fs.readFileSync(path.join(home, files.find((f) => f.endsWith('.html'))), 'utf8');
    assert.match(html, /Code quality: project/);
    assert.ok(!html.includes('Zx9fQ2mLp7Rt4WvB8nKd'), 'a secret is not repeated in a report');
    assert.strictEqual(JSON.parse(fs.readFileSync(path.join(home, files.find((f) => f.endsWith('.sarif'))), 'utf8')).version, '2.1.0');

    await page.click('#show-quality'); // same window, not a second one
    assert.strictEqual(await page.locator('.card.tool-quality').count(), 1);
    await page.evaluate(() => window.api.qualityStop());
    await page.waitForSelector('#quality-status', { state: 'hidden' });
    await win.locator('.qw-hero').waitFor();
    assert.deepStrictEqual(errors, []);
    console.log('quality: ok');
  } finally {
    // The edit above is unsaved, so a normal close would ask first.
    await app.evaluate(({ app: electron }) => electron.exit(0)).catch(() => {});
    fs.rmSync(tmp, { recursive: true, force: true });
  }
})().catch((err) => { console.error(err); process.exit(1); });
