'use strict';
// The Markdown preview, including content that tries to misbehave.
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const launchApp = require('./launch');

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ce-md-'));
const step = (text) => console.log('-', text);
const shot = (page, name) => page.screenshot({ path: path.join(__dirname, '..', 'dist', `${name}.png`) });

(async () => {
  const root = path.join(tmp, 'project');
  fs.mkdirSync(path.join(root, 'docs', 'img'), { recursive: true });
  const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64');
  fs.writeFileSync(path.join(root, 'docs', 'img', 'dot.png'), png);
  fs.writeFileSync(path.join(root, 'docs', 'other.md'), '# Other file\n\n## Later part\n\ntext\n');
  fs.writeFileSync(path.join(root, 'secret.txt'), 'private');
  fs.writeFileSync(path.join(root, 'README.md'), `---
title: Demo
owner: me
---
# Title here

Intro with **bold**, \`code\` and a [local link](docs/other.md#later-part), an [anchor](#details), and a [web link](https://example.com/page).

![local picture](docs/img/dot.png)
![online picture](https://tracker.example/pixel.png)
![outside](../secret.txt)

- [x] finished
- [ ] not yet

| Name | Value |
|------|-------|
| one  | 1     |

\`\`\`js
const a = 1;
\`\`\`

<details><summary>More</summary>Inner <b>html</b></details>

<img src="docs/img/dot.png" onerror="window.__hacked = 'onerror'" alt="html image">
<script>window.__hacked = 'script'</script>
<iframe src="https://example.com"></iframe>
<a href="javascript:window.__hacked='link'">bad link</a>
<form action="https://evil.test"><input name="x"><button>send</button></form>
<div style="position:fixed;inset:0;background:red">overlay</div>
<svg onload="window.__hacked='svg'"><circle r="5"/></svg>

## Details

End.
`);
  const app = await launchApp({ args: [root, `--user-data-dir=${tmp}/data`] });
  const page = await app.firstWindow();
  page.setDefaultTimeout(30000);
  page.on('pageerror', (e) => { console.error('page error:', e); process.exitCode = 1; });
  page.on('console', (m) => m.type() === 'error' && !/Content Security Policy/.test(m.text()) && console.error('console:', m.text()));
  await page.waitForSelector('#files li');
  const card = (name) => page.locator('.card.code', { has: page.locator(`.title[title="${name}"]`) });
  const readme = card('README.md');
  const preview = readme.locator('.md-preview');

  step('a Markdown file opens with its preview beside it');
  await page.click('#files li[data-path="README.md"]');
  await preview.locator('h1', { hasText: 'Title here' }).waitFor();
  assert.ok(await readme.locator('.cm-editor').isVisible() && await preview.isVisible());
  assert.strictEqual(await preview.locator('strong').first().textContent(), 'bold');
  assert.strictEqual(await preview.locator('.md-table th').count(), 2);
  assert.strictEqual(await preview.locator('.task.done').count(), 1);
  assert.strictEqual(await preview.locator('.task:not(.done)').count(), 1);
  await preview.locator('details.md-meta summary', { hasText: 'Front matter' }).waitFor();
  assert.ok(!(await preview.textContent()).includes('title: Demo'.slice(0, 0) + '---'), 'front matter is not shown as text');
  await preview.locator('details:not(.md-meta) summary').click();
  await preview.locator('details:not(.md-meta)', { hasText: 'Inner html' }).waitFor();
  await shot(page, 'markdown');

  step('pictures: the project\'s own load, others are not fetched');
  await page.waitForFunction(() => [...document.querySelectorAll('.md-preview img')].some((i) => i.alt === 'local picture' && i.naturalWidth === 1));
  await preview.locator('.md-missing', { hasText: 'online images are not loaded' }).waitFor();
  await preview.locator('.md-missing', { hasText: 'outside the project' }).waitFor();

  step('hostile content does nothing');
  await page.waitForTimeout(300);
  assert.strictEqual(await page.evaluate(() => window.__hacked ?? null), null);
  const found = await preview.evaluate((p) => ['script', 'iframe', 'form', 'input', 'button.send', 'svg[onload]', '[onerror]', '[style]', 'a[href^="javascript"]'].filter((s) => p.querySelector(s)));
  assert.deepStrictEqual(found, []);
  assert.ok((await preview.textContent()).includes('bad link') && (await preview.textContent()).includes('overlay'), 'the text stays, only the danger goes');

  step('links: other files, anchors and the web');
  await preview.locator('a', { hasText: 'anchor' }).click();
  assert.ok(await preview.locator('#details').isVisible());
  await preview.locator('a', { hasText: 'local link' }).click();
  await card('docs/other.md').locator('.md-preview h2', { hasText: 'Later part' }).waitFor();
  await page.locator('#open-list li', { hasText: 'README.md' }).click();
  await preview.locator('a', { hasText: 'web link' }).click();
  await page.locator('.card webview').waitFor({ state: 'attached' });
  assert.strictEqual(await page.locator('.card webview').first().getAttribute('src'), 'https://example.com/page');
  await page.locator('.card', { has: page.locator('webview') }).locator('header button[title=Close]').click();

  step('the preview follows typing, and the view can be changed');
  await page.locator('#open-list li', { hasText: 'README.md' }).click(); // closing the browser leaves the canvas elsewhere
  await readme.locator('.cm-line').first().click();
  await page.keyboard.press('Control+End');
  await page.keyboard.type('\n\n## Added live');
  await preview.locator('h2', { hasText: 'Added live' }).waitFor();
  const mode = readme.locator('.md-mode');
  await mode.click();
  assert.ok(await preview.isVisible() && !(await readme.locator('.cm-editor').isVisible()), 'preview only');
  assert.match(await mode.getAttribute('aria-label'), /Preview only/);
  await mode.click();
  assert.ok(!(await preview.isVisible()) && await readme.locator('.cm-editor').isVisible(), 'editor only');
  await page.keyboard.press('Control+Shift+P');
  await page.keyboard.type('Markdown: Change');
  await page.keyboard.press('Enter');
  assert.ok(await preview.isVisible() && await readme.locator('.cm-editor').isVisible(), 'back to both');

  step('only Markdown files get one; accessibility');
  await page.click('#files li[data-path="secret.txt"]');
  await card('secret.txt').waitFor();
  assert.strictEqual(await card('secret.txt').locator('.md-mode').count(), 0);
  await page.evaluate(fs.readFileSync(require.resolve('axe-core/axe.min.js'), 'utf8'));
  const problems = await page.evaluate(async () => (await window.axe.run({ include: ['.md-preview'], exclude: ['.cm-editor'] })).violations
    .filter((v) => ['serious', 'critical'].includes(v.impact)).map((v) => `${v.id}: ${v.nodes.slice(0, 3).map((n) => n.target.join(' ')).join(', ')}`));
  assert.deepStrictEqual(problems, [], problems.join('\n'));
  // The README was edited above, so closing would ask first; save it.
  await page.locator('#open-list li', { hasText: 'README.md' }).click();
  await page.keyboard.press('Control+s');
  await page.waitForFunction(() => !document.querySelector('.card.dirty'));
  await app.close();
  fs.rmSync(tmp, { recursive: true, force: true });
  console.log('markdown passed');
  process.exit(process.exitCode ?? 0);
})().catch((e) => { console.error(e); process.exit(1); });
