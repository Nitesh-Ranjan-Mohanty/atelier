'use strict';
// The wiki: the page tree and search, the header a page gets, [[links]] and backlinks, new pages from templates, changing a status,
// the decision log, and what policy and the settings do. Run as: timeout -k 5 240 node e2e/wiki.js > log 2>&1
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const launchApp = require('./launch');

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ce-wiki-'));
const root = path.join(tmp, 'project');
const step = (text) => console.log('-', text);
const shot = (page, name) => page.screenshot({ path: path.join(__dirname, '..', 'dist', `${name}.png`) });
const file = (name) => path.join(root, name);
const read = (name) => fs.readFileSync(file(name), 'utf8');
const until = async (test, what, ms = 15000) => {
  const end = Date.now() + ms;
  while (Date.now() < end) { if (await test()) return; await new Promise((ok) => setTimeout(ok, 100)); }
  throw new Error(`Timed out: ${what}`);
};
const put = (rel, text) => { fs.mkdirSync(path.dirname(file(rel)), { recursive: true }); fs.writeFileSync(file(rel), text); };

(async () => {
  put('docs/wiki/index.md', `---
title: Home
type: page
status: published
labels: [start]
---
# Home

Welcome. We chose [[Postgres for sessions]], which replaced [[Redis for sessions]]. To restore, see [[Restore guide#Steps|the restore steps]].
Something we have not written yet: [[Brand new idea]].
`);
  put('docs/wiki/Decisions/0001-redis-sessions.md', `---
title: Redis for sessions
type: decision
status: accepted
labels: [auth]
date: 2026-01-10
---
# Redis for sessions

## Context

Sessions need a fast store.

## Decision

Use Redis.

## Consequences

One more service to run.
`);
  put('docs/wiki/Decisions/0002-postgres-sessions.md', `---
title: Postgres for sessions
type: decision
status: proposed
labels: [auth, db]
date: 2026-02-01
---
# Postgres for sessions

Fewer moving parts. Backups: [[Restore guide]].
`);
  put('docs/wiki/Runbooks/restore.md', `---
title: Restore guide
type: page
status: draft
labels: [ops]
---
# Restore guide

## Steps

1. Stop the app.

## Check

Look at the logs.

## Afterwards

Tell people.
`);
  put('notes/outside.md', '# Not in the wiki\n\nLinks to [[Home]] anyway.\n');
  put('docs/diagram.md', '```mermaid\nflowchart LR\n A --> B\n```\n');

  const launch = async (env = {}) => {
    const app = await launchApp({ args: [root, `--user-data-dir=${tmp}/data`], env: { XDG_DATA_HOME: `${tmp}/xdg`, ...env } });
    const page = await app.firstWindow();
    page.setDefaultTimeout(30000);
    page.on('pageerror', (e) => { console.error('page error:', e); process.exitCode = 1; });
    page.on('console', (m) => m.type() === 'error' && console.error('console:', m.text()) && (process.exitCode = 1));
    await page.waitForSelector('#files li');
    return { app, page };
  };
  let { app, page } = await launch();
  const card = (name) => page.locator('.card.code', { has: page.locator(`.title[title="${name}"]`) });
  const palette = async (text) => { await page.keyboard.press('Control+Shift+P'); await page.keyboard.type(text); await page.keyboard.press('Enter'); };
  const pick = (text) => page.locator('dialog.ask li', { hasText: text }).first().click();
  const typeInto = async (text) => { await page.locator('dialog.ask input').fill(text); await page.keyboard.press('Enter'); };
  const view = page.locator('#wiki-view');

  step('the wiki view lists the pages as a tree, by title, with a status; it works in a folder that is not trusted');
  await page.waitForSelector('#trust:not([hidden])');
  await page.click('#show-wiki');
  await view.locator('.wk-item', { hasText: 'Home' }).waitFor();
  assert.ok(await page.locator('#show-wiki.active').count() === 1 && await page.locator('#explorer-view').isHidden());
  const folders = await view.locator('.wk-folder .name').allTextContents();
  assert.deepStrictEqual(folders, ['Decisions', 'Runbooks']);
  assert.strictEqual(await view.locator('.wk-folder', { hasText: 'Decisions' }).locator('.count').textContent(), '2');
  assert.deepStrictEqual(await view.locator('.wk-item .name').allTextContents(), ['Redis for sessions', 'Postgres for sessions', 'Restore guide', 'Home'], 'folders first, then pages');
  assert.ok(await view.locator('.wk-item', { hasText: 'Redis for sessions' }).locator('.dot.s-accepted').count() === 1);
  assert.ok(await view.locator('.wk-item', { hasText: 'Postgres for sessions' }).locator('.dot.s-proposed').count() === 1);
  assert.strictEqual(await view.locator('.wk-item', { hasText: 'Not in the wiki' }).count(), 0, 'only the wiki folder');
  await view.locator('.wk-folder', { hasText: 'Runbooks' }).click();
  assert.strictEqual(await view.locator('.wk-item', { hasText: 'Restore guide' }).count(), 0, 'a folder closes');
  await view.locator('.wk-folder', { hasText: 'Runbooks' }).click();
  await view.locator('.wk-item', { hasText: 'Restore guide' }).waitFor();

  step('a page opens with its header: where it is, status, labels, contents, and what links to it');
  await view.locator('.wk-item', { hasText: 'Redis for sessions' }).click();
  const redis = card('docs/wiki/Decisions/0001-redis-sessions.md');
  const preview = redis.locator('.md-preview');
  await preview.locator('.wk-header').waitFor();
  assert.match(await preview.locator('.wk-crumbs').textContent(), /Wiki\s*Decisions/);
  assert.strictEqual((await preview.locator('.wk-status').textContent()).trim(), 'accepted');
  assert.ok((await preview.locator('.wk-label').allTextContents()).includes('auth'));
  assert.ok((await preview.locator('.wk-facts').textContent()).includes('2026-01-10'));
  assert.strictEqual(await preview.locator('details.md-meta').count(), 0, 'no raw front matter');
  assert.strictEqual(await preview.locator('h1').count(), 1, 'the title is not shown twice');
  await preview.locator('.wk-toc summary', { hasText: 'On this page (3)' }).click();
  await preview.locator('.wk-toc a', { hasText: 'Consequences' }).click();
  assert.ok(await preview.locator('#consequences').isVisible());
  await preview.locator('.wk-backlinks').waitFor();
  const linkedFrom = await preview.locator('.wk-backlinks li a').allTextContents();
  assert.ok(linkedFrom.includes('Home'), `Home links to it (${linkedFrom})`);
  await shot(page, 'wiki-page');

  step('[[links]]: to a page by title, with an anchor and a label; a missing page offers to be made');
  await view.locator('.wk-item', { hasText: 'Home' }).click();
  const home = card('docs/wiki/index.md');
  const homeView = home.locator('.md-preview');
  await homeView.locator('a.wikilink', { hasText: 'Postgres for sessions' }).waitFor();
  const restoreLink = homeView.locator('a.wikilink', { hasText: 'the restore steps' });
  assert.ok(await restoreLink.count() === 1, 'the label is shown');
  assert.strictEqual(await homeView.locator('a.wikilink.missing').count(), 1);
  assert.match(await homeView.locator('a.wikilink.missing').getAttribute('title'), /no page called "Brand new idea"/);
  await homeView.locator('a.wikilink', { hasText: 'Postgres for sessions' }).click();
  await card('docs/wiki/Decisions/0002-postgres-sessions.md').locator('.md-preview .wk-header').waitFor();
  await view.locator('.wk-item', { hasText: 'Home' }).click();
  await restoreLink.click();
  await card('docs/wiki/Runbooks/restore.md').locator('.md-preview h2', { hasText: 'Steps' }).waitFor();
  await view.locator('.wk-item', { hasText: 'Home' }).click();
  await homeView.locator('a.wikilink.missing').click();
  const idea = card('docs/wiki/brand-new-idea.md');
  await idea.locator('.md-preview .wk-header').waitFor();
  assert.match(read('docs/wiki/brand-new-idea.md'), /^---\ntitle: "?Brand new idea"?\ntype: page\nstatus: draft/);
  await view.locator('.wk-item', { hasText: 'Home' }).click();
  await homeView.locator('a.wikilink', { hasText: 'Brand new idea' }).waitFor();
  assert.strictEqual(await homeView.locator('a.wikilink.missing').count(), 0, 'it is a real link now');
  // Pages outside the wiki can use [[ ]] too.
  await page.click('#show-explorer');
  await page.locator('#files li[data-path="notes"]').click();
  await page.locator('#files li[data-path="notes/outside.md"]').click();
  await card('notes/outside.md').locator('.md-preview a.wikilink', { hasText: 'Home' }).waitFor();
  assert.strictEqual(await card('notes/outside.md').locator('.md-preview .wk-header').count(), 0, 'but they have no wiki header');
  await page.click('#show-wiki');
  await view.waitFor();

  step('search by words, and narrowing by label');
  await view.locator('.wk-find').fill('backups');
  await view.locator('.wk-hit', { hasText: 'Postgres for sessions' }).waitFor();
  assert.ok((await view.locator('.wk-hit .snippet').first().textContent()).includes('backups'));
  assert.strictEqual(await view.locator('.wk-hit').count(), 1);
  await view.locator('.wk-find').fill('zzzz');
  await view.locator('.empty', { hasText: 'No page matches' }).waitFor();
  await view.locator('.wk-find').fill('');
  await view.locator('.wk-item', { hasText: 'Home' }).waitFor();
  await view.locator('.wk-chip', { hasText: /^db/ }).click();
  assert.deepStrictEqual(await view.locator('.wk-item .name').allTextContents(), ['Postgres for sessions']);
  await view.locator('.wk-chip[aria-pressed=true]').click();
  assert.ok(await view.locator('.wk-item').count() >= 5);

  step('changing a status edits the page, and the tree and the log follow');
  await view.locator('.wk-item', { hasText: 'Postgres for sessions' }).click();
  const pg = card('docs/wiki/Decisions/0002-postgres-sessions.md');
  await pg.locator('.md-preview .wk-status').click();
  await page.locator('dialog.ask li', { hasText: 'accepted' }).waitFor();
  assert.deepStrictEqual(await page.locator('dialog.ask li span:first-child').allTextContents(), ['proposed', 'accepted', 'rejected', 'superseded']);
  await pick('accepted');
  await pg.locator('.md-preview .wk-status', { hasText: 'accepted' }).waitFor();
  await pg.locator('.cm-line', { hasText: 'status: accepted' }).waitFor();
  assert.strictEqual(await page.locator('.card.dirty').count() >= 1, true);
  await page.keyboard.press('Control+s');
  await until(() => /status: accepted/.test(read('docs/wiki/Decisions/0002-postgres-sessions.md')), 'the status is saved');
  await view.locator('.wk-item', { hasText: 'Postgres for sessions' }).locator('.dot.s-accepted').waitFor();
  assert.ok(read('docs/wiki/Decisions/0002-postgres-sessions.md').includes('labels: [ auth, db ]') || read('docs/wiki/Decisions/0002-postgres-sessions.md').includes('labels: [auth, db]'), 'the rest of the front matter is kept');

  step('a new page from a template: the next decision number, the next heading, the title in the file');
  await palette('Wiki: New page from a template');
  await pick('Decision record');
  await typeInto('Use Kafka for events');
  const kafka = card('docs/wiki/Decisions/0003-use-kafka-for-events.md');
  await kafka.locator('.md-preview .wk-header').waitFor();
  assert.strictEqual((await kafka.locator('.md-preview .wk-status').textContent()).trim(), 'proposed');
  const made = read('docs/wiki/Decisions/0003-use-kafka-for-events.md');
  assert.match(made, /title: "Use Kafka for events"\ntype: decision\nstatus: proposed/);
  assert.match(made, /# Use Kafka for events\n\n## Context/);
  await kafka.locator('.md-preview h2', { hasText: 'Options considered' }).waitFor();
  await palette('Wiki: New page from a template');
  await pick('Meeting notes');
  await typeInto('Planning');
  await until(() => fs.existsSync(file('docs/wiki/Meetings')) && fs.readdirSync(file('docs/wiki/Meetings')).some((n) => /^\d{4}-\d{2}-\d{2}-planning\.md$/.test(n)), 'a dated meeting page');
  // The + on a folder makes a page there.
  await view.locator('.wk-folder-row', { hasText: 'Runbooks' }).hover();
  await view.locator('.wk-add[aria-label="New page in Runbooks"]').click();
  await pick('Runbook');
  await typeInto('Rotate keys');
  await card('docs/wiki/Runbooks/rotate-keys.md').locator('.md-preview .wk-header').waitFor();

  step('the decision log: every decision, filters, status changes, what replaces what');
  await page.click('#wiki-decisions');
  const log = page.locator('.card.tool-decisions');
  await log.locator('.wkd-table tbody tr').first().waitFor();
  assert.deepStrictEqual(await log.locator('.wkd-table tbody tr td.num').allTextContents(), ['0003', '0002', '0001']);
  assert.deepStrictEqual(await log.locator('.wkd-table tbody tr td:nth-child(2) .wkd-link').allTextContents(), ['Use Kafka for events', 'Postgres for sessions', 'Redis for sessions']);
  assert.match(await log.locator('.wkd-filter').allTextContents().then((a) => a.join('|')), /All 3\|Proposed 1\|Accepted 2\|Rejected 0\|Superseded 0/);
  await log.locator('.wkd-filter', { hasText: 'Accepted' }).click();
  assert.strictEqual(await log.locator('.wkd-table tbody tr').count(), 2);
  await log.locator('.wkd-filter', { hasText: 'All' }).click();
  // Mark the Kafka one rejected, from the log.
  await log.locator('tr', { hasText: 'Use Kafka for events' }).locator('.wk-status').click();
  await page.locator('#menu li', { hasText: 'Mark as rejected' }).click();
  await until(() => /status: rejected/.test(read('docs/wiki/Decisions/0003-use-kafka-for-events.md')), 'the log changes the page');
  await log.locator('tr', { hasText: 'Use Kafka for events' }).locator('.wk-status.s-rejected').waitFor();
  // Postgres replaces Redis.
  const logRow = (n) => log.locator('tbody tr').filter({ has: page.locator('td.num', { hasText: n }) });
  await log.locator('tr', { hasText: 'Postgres for sessions' }).locator('.wk-status').click();
  await page.locator('#menu li', { hasText: 'Replaces an earlier decision' }).click();
  await pick('Redis for sessions');
  await until(() => /status: superseded/.test(read('docs/wiki/Decisions/0001-redis-sessions.md')) && /supersedes: Decisions\/0001-redis-sessions.md/.test(read('docs/wiki/Decisions/0002-postgres-sessions.md')), 'both pages are changed');
  assert.match(read('docs/wiki/Decisions/0001-redis-sessions.md'), /superseded_by: Decisions\/0002-postgres-sessions.md/);
  await logRow('0001').locator('.wk-status.s-superseded').waitFor();
  await until(async () => (await logRow('0002').textContent()).includes('Replaces Redis for sessions') && (await logRow('0001').textContent()).includes('Replaced by Postgres for sessions'), 'the log shows what replaces what');
  await card('docs/wiki/Decisions/0001-redis-sessions.md').locator('.md-preview .wk-note', { hasText: 'replaced by' }).waitFor();
  await log.locator('button', { hasText: 'Copy as Markdown' }).click();
  await until(async () => (await page.evaluate(() => window.api.readClipboard())).includes('| 0002 | [Postgres for sessions](Decisions/0002-postgres-sessions.md) | accepted |'), 'the log is copied');
  await shot(page, 'wiki-decisions');
  await log.locator('button', { hasText: 'New decision' }).click();
  await typeInto('Adopt feature flags');
  await card('docs/wiki/Decisions/0004-adopt-feature-flags.md').locator('.md-preview .wk-header').waitFor();
  await log.locator('tr', { hasText: 'Adopt feature flags' }).waitFor();

  step('find a page by title from the palette; pages with a Mermaid block still draw');
  await palette('Wiki: Find a page');
  await page.locator('dialog.ask li', { hasText: 'Restore guide' }).waitFor();
  await page.locator('dialog.ask input').fill('restore');
  await page.keyboard.press('Enter');
  await card('docs/wiki/Runbooks/restore.md').locator('.md-preview').waitFor();
  await page.click('#show-explorer');
  // Opening pages from the wiki has opened their folders in the explorer already.
  if (!(await page.locator('#files li[data-path="docs/diagram.md"]').count())) await page.locator('#files li[data-path="docs"]').click();
  await page.locator('#files li[data-path="docs/diagram.md"]').click();
  await card('docs/diagram.md').locator('.md-preview .dg-fence svg').waitFor();

  step('axe: no serious accessibility problems in the view, a page and the log');
  await page.click('#show-wiki');
  await view.waitFor();
  await page.evaluate(fs.readFileSync(require.resolve('axe-core/axe.min.js'), 'utf8'));
  const problems = (include) => page.evaluate(async (inc) => (await window.axe.run({ include: inc })).violations
    .filter((v) => ['serious', 'critical'].includes(v.impact)).map((v) => `${v.id}: ${v.nodes.slice(0, 3).map((n) => n.target.join(' ')).join(', ')}`), include);
  assert.deepStrictEqual(await problems([['#wiki-view']]), []);
  assert.deepStrictEqual(await problems([['.card.tool-decisions']]), []);
  await view.locator('.wk-item', { hasText: 'Redis for sessions' }).click();
  assert.deepStrictEqual(await problems([['.md-preview .wk-header'], ['.md-preview .wk-backlinks'], ['.md-preview .wk-toc']]), []);
  await shot(page, 'wiki-side');

  step('commands and menu');
  await page.keyboard.press('Control+Shift+P');
  await page.keyboard.type('Wiki');
  await page.locator('dialog#palette li', { hasText: 'Decision log' }).waitFor();
  const listed = await page.locator('dialog#palette li').allTextContents();
  for (const wanted of ['New page from a template', 'Show the wiki', 'Decision log', 'Find a page']) assert.ok(listed.some((t) => t.includes(wanted)), wanted);
  await page.keyboard.press('Escape');
  await page.locator('#menubar button', { hasText: 'File' }).click();
  assert.ok((await page.locator('.menu-drop li').allTextContents()).some((t) => /New page from a template/.test(t)), 'the File menu has it');
  await page.keyboard.press('Escape');
  await palette('Save all');
  await page.waitForFunction(() => !document.querySelector('.card.dirty'));
  await app.close().catch(() => {});

  step('the folder is a setting (the person\'s, not the project\'s), and policy can turn the wiki off');
  fs.mkdirSync(path.join(tmp, 'data'), { recursive: true });
  put('team/kb/start.md', '---\ntitle: Start here\n---\n# Start here\n');
  put('.vscode/settings.json', JSON.stringify({ 'wiki.folder': 'docs/diagram-trap' }));
  fs.writeFileSync(path.join(tmp, 'data', 'settings.json'), JSON.stringify({ 'wiki.folder': 'team/kb' }));
  ({ app, page } = await launch());
  await page.click('#show-wiki');
  await page.locator('#wiki-view .wk-item', { hasText: 'Start here' }).waitFor();
  assert.deepStrictEqual(await page.locator('#wiki-view .wk-item .name').allTextContents(), ['Start here'], 'the project\'s settings file cannot move it');
  await app.close().catch(() => {});

  fs.writeFileSync(path.join(tmp, 'data', 'settings.json'), JSON.stringify({}));
  const policy = path.join(tmp, 'policy.json');
  fs.writeFileSync(policy, JSON.stringify({ 'wiki.enabled': false }));
  ({ app, page } = await launch({ ATELIER_POLICY: policy }));
  assert.strictEqual(await page.locator('#show-wiki').isHidden(), true);
  // Folders opened last time may be open already, so open only those that are shut.
  for (const dir of ['docs', 'docs/wiki']) {
    const next = dir === 'docs' ? 'docs/wiki' : 'docs/wiki/index.md';
    if (!(await page.locator(`#files li[data-path="${next}"]`).count())) await page.click(`#files li[data-path="${dir}"]`);
  }
  await page.click('#files li[data-path="docs/wiki/index.md"]');
  const plain = card('docs/wiki/index.md').locator('.md-preview');
  await plain.locator('h1', { hasText: 'Home' }).waitFor();
  assert.strictEqual(await plain.locator('.wk-header').count(), 0);
  assert.strictEqual(await plain.locator('a.wikilink').count(), 0, '[[ ]] stays as written');
  assert.ok((await plain.textContent()).includes('[[Postgres for sessions]]'));
  await palette('Wiki: New page from a template');
  await page.locator('#status', { hasText: 'The wiki is turned off' }).waitFor();
  await page.click('#open-settings');
  const locked = page.locator('#settings input[name="wiki.enabled"]');
  await locked.waitFor();
  assert.ok(await locked.isDisabled() && !(await locked.isChecked()));
  await page.keyboard.press('Escape');

  await app.close().catch(() => {});
  fs.rmSync(tmp, { recursive: true, force: true });
  console.log('wiki passed');
  process.exit(process.exitCode ?? 0);
})().catch((e) => { console.error(e); process.exit(1); });
