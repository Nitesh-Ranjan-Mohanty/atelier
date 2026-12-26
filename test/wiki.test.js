'use strict';
// The wiki's rules: front matter, names, links, the index with its backlinks, templates and the decision log.
const test = require('node:test');
const assert = require('node:assert');
const lib = require('../src/shared/wikilib');

const page = (title, extra = '', body = '') => `---\ntitle: ${JSON.stringify(title)}\n${extra}---\n\n# ${title}\n\n${body}`;

test('front matter is read into the same shape every time, and a broken one is reported rather than thrown', () => {
  const full = lib.parsePage('---\ntitle: Use Postgres\ntype: Decision\nstatus: Accepted\nlabels: [auth, db]\ndate: 2026-12-24\nsupersedes: Decisions/0001-redis.md\nowner: sam\n---\nBody here\n');
  assert.deepStrictEqual(full.meta, {
    title: 'Use Postgres', type: 'decision', status: 'accepted', labels: ['auth', 'db'], date: '2026-12-24', supersedes: 'Decisions/0001-redis.md',
    supersededBy: '', session: '', extra: { owner: 'sam' },
  });
  assert.strictEqual(full.body, 'Body here\n');
  assert.strictEqual(full.problem, null);
  const bare = lib.parsePage('# Only a heading\n');
  assert.deepStrictEqual([bare.has, bare.meta.title, bare.meta.labels, bare.meta.extra], [false, '', [], {}]);
  assert.deepStrictEqual(lib.parsePage('---\nlabels: a, b , c\ntags: ignored\n---\n').meta.labels, ['a', 'b', 'c']);
  assert.deepStrictEqual(lib.parsePage('---\ntags:\n  - x\n  - y\n---\n').meta.labels, ['x', 'y']);
  const broken = lib.parsePage('---\ntitle: "unclosed\nstatus: [\n---\ntext');
  assert.ok(broken.problem && /not valid/.test(broken.problem));
  assert.strictEqual(broken.body, 'text');
  assert.ok(lib.parsePage('---\n- a\n- b\n---\nx').problem);
  assert.strictEqual(lib.parsePage('---\ndate: 2026-12-24\n---\n').meta.date, '2026-12-24');
});

test('changing the metadata keeps the rest of the front matter, its comments and the body', () => {
  const text = '---\n# who owns it\nowner: sam\ntitle: "Old: title"\nstatus: proposed\n---\n\n# Heading\n\nBody\n';
  const next = lib.withMeta(text, { status: 'accepted', labels: ['a', 'b'], superseded_by: 'x.md' });
  assert.match(next, /# who owns it/);
  assert.match(next, /owner: sam/);
  assert.match(next, /status: accepted/);
  assert.match(next, /labels: \[ a, b \]|labels: \[a, b\]/);
  assert.ok(next.endsWith('\n---\n\n# Heading\n\nBody\n'));
  assert.deepStrictEqual(lib.parsePage(next).meta.labels, ['a', 'b']);
  assert.strictEqual(lib.parsePage(next).meta.title, 'Old: title');
  // A key set to nothing is removed, and the body is not touched.
  const less = lib.withMeta(next, { superseded_by: null, labels: [] });
  assert.ok(!/superseded_by|labels/.test(less));
  assert.ok(less.endsWith('Body\n'));
  // A page with no front matter gets one.
  assert.strictEqual(lib.withMeta('# Hi\n', { status: 'draft' }), '---\nstatus: draft\n---\n# Hi\n');
  assert.strictEqual(lib.withMeta('---\nstatus: draft\n---\n# Hi\n', { status: null }), '# Hi\n');
  // One that cannot be read is refused, not rewritten.
  assert.throws(() => lib.withMeta('---\ntitle: "unclosed\n---\nx', { status: 'x' }), /not valid YAML/);
  // Words that need quoting survive.
  assert.strictEqual(lib.parsePage(lib.withMeta('x', { title: 'Why: a "question"? #1' })).meta.title, 'Why: a "question"? #1');
});

test('names: slugs, titles from the file or the first heading, headings with the preview\'s anchors', () => {
  assert.strictEqual(lib.slugify('Use Postgres, not Redis!'), 'use-postgres-not-redis');
  assert.strictEqual(lib.slugify('Ünïcode café'), 'unicode-cafe');
  assert.strictEqual(lib.slugify('???'), 'page');
  assert.ok(lib.slugify('x'.repeat(200)).length <= 60);
  assert.strictEqual(lib.titleOf({ title: 'Given' }, '# Other', 'a.md'), 'Given');
  assert.strictEqual(lib.titleOf({ title: '' }, 'text\n# From heading\n', 'a.md'), 'From heading');
  assert.strictEqual(lib.titleOf({ title: '' }, 'no heading', 'Decisions/0007-use-postgres.md'), 'Use postgres');
  assert.strictEqual(lib.titleOf({ title: '' }, '', 'Meetings/2026-12-24-planning-call.md'), 'Planning call');
  const found = lib.headingsOf('# A\n\n```md\n# not a heading\n```\n\n## B **bold** [link](x)\n\n## B **bold** [link](x)\n### Hello, World!\n');
  assert.deepStrictEqual(found.map((h) => [h.level, h.text, h.id]), [[1, 'A', 'a'], [2, 'B bold link', 'b-bold-link'], [2, 'B bold link', 'b-bold-link-1'], [3, 'Hello, World!', 'hello-world']]);
});

test('links: [[wiki]] with an anchor and a label, relative .md links, and none from code', () => {
  const body = 'See [[Use Postgres]] and [[Runbooks/Restore#Steps|how to restore]], [text](../Guides/a.md#top), [web](https://x.y/z.md).\n\n`[[inline code]]`\n\n```\n[[in a fence]]\n[b](c.md)\n```\n';
  assert.deepStrictEqual(lib.linksOf(body), [
    { kind: 'wiki', target: 'Use Postgres', anchor: '', label: '' },
    { kind: 'wiki', target: 'Runbooks/Restore', anchor: 'Steps', label: 'how to restore' },
    { kind: 'file', target: '../Guides/a.md', anchor: 'top', label: '' },
  ]);
  assert.strictEqual(lib.relativeHref('docs/wiki/Decisions/0001-a.md', 'docs/wiki/Guides/b.md'), '../Guides/b.md');
  assert.strictEqual(lib.relativeHref('docs/wiki/a.md', 'docs/wiki/Guides/b.md'), 'Guides/b.md');
  assert.strictEqual(lib.relativeHref('docs/wiki/Guides/a.md', 'docs/wiki/Guides/b.md'), 'b.md');
  assert.strictEqual(lib.joinPath('docs/wiki/Decisions/a.md', '../Guides/b.md'), 'docs/wiki/Guides/b.md');
  assert.strictEqual(lib.joinPath('a.md', '../../x.md'), null);
});

function sample() {
  return lib.buildIndex([
    { path: 'docs/wiki/Decisions/0001-redis-sessions.md', mtime: 1, text: page('Redis for sessions', 'type: decision\nstatus: superseded\ndate: 2026-01-10\nsuperseded_by: Decisions/0002-postgres-sessions.md\n', 'Old. See [[Runbooks/Restore]].\n') },
    { path: 'docs/wiki/Decisions/0002-postgres-sessions.md', mtime: 2, text: page('Postgres for sessions', 'type: decision\nstatus: accepted\ndate: 2026-02-01\nlabels: [auth]\nsupersedes: Decisions/0001-redis-sessions.md\n', 'Replaces [[Redis for sessions]]. Also [the guide](../Guides/restore.md#top).\n') },
    { path: 'docs/wiki/Decisions/0003-draft.md', mtime: 3, text: '# No front matter\n\nBody [[Missing page]]\n' },
    { path: 'docs/wiki/Runbooks/restore.md', mtime: 4, text: page('Restore', 'labels: [runbook, ops]\n', 'Steps. Back to [[Postgres for sessions]].\n') },
    { path: 'docs/wiki/Guides/restore.md', mtime: 5, text: page('Restore guide', '', 'x\n') },
    { path: 'docs/wiki/index.md', mtime: 6, text: page('Home', '', '[[restore]] is ambiguous but near: [[Guides/restore]]\n') },
  ], 'docs/wiki');
}

test('the index has titles and statuses, resolves links by path, title or name, and gives backlinks', () => {
  const { folder, pages } = sample();
  assert.strictEqual(folder, 'docs/wiki');
  const by = (rel) => pages.find((p) => p.rel === rel);
  assert.deepStrictEqual(pages.map((p) => p.rel), ['Decisions/0001-redis-sessions.md', 'Decisions/0002-postgres-sessions.md', 'Decisions/0003-draft.md', 'Guides/restore.md', 'index.md', 'Runbooks/restore.md']);
  assert.strictEqual(by('Decisions/0003-draft.md').title, 'No front matter');
  assert.strictEqual(by('Decisions/0002-postgres-sessions.md').status, 'accepted');
  // [[Runbooks/Restore]] is a path in any capitals; [[Redis for sessions]] a title; the .md link a relative path.
  assert.strictEqual(by('Decisions/0001-redis-sessions.md').links[0].to, 'docs/wiki/Runbooks/restore.md');
  assert.deepStrictEqual(by('Decisions/0002-postgres-sessions.md').links.map((l) => l.to), ['docs/wiki/Decisions/0001-redis-sessions.md', 'docs/wiki/Guides/restore.md']);
  assert.strictEqual(by('Decisions/0003-draft.md').links[0].to, null, 'a link to nothing is kept, so it can offer to make the page');
  // Two pages are called restore: from index.md the path says which, and a bare name takes the nearest.
  assert.strictEqual(by('index.md').links[1].to, 'docs/wiki/Guides/restore.md');
  assert.ok(['docs/wiki/Guides/restore.md', 'docs/wiki/Runbooks/restore.md'].includes(by('index.md').links[0].to));
  assert.deepStrictEqual(by('Decisions/0001-redis-sessions.md').backlinks, [{ path: 'docs/wiki/Decisions/0002-postgres-sessions.md', title: 'Postgres for sessions' }]);
  assert.deepStrictEqual(by('Runbooks/restore.md').backlinks.map((b) => b.title).sort(), ['Redis for sessions'].concat(by('index.md').links[0].to === 'docs/wiki/Runbooks/restore.md' ? ['Home'] : []).sort());
  assert.ok(by('Decisions/0002-postgres-sessions.md').text.includes('replaces'), 'the text is kept, lower case, for searching');
  assert.ok(!by('Decisions/0002-postgres-sessions.md').text.includes('---'));
  const lone = lib.buildIndex([{ path: 'docs/wiki/a.md', text: 'See [[a]] itself\n' }], 'docs/wiki/');
  assert.deepStrictEqual(lone.pages[0].backlinks, [], 'a page does not link to itself');
});

test('the decision log lists decisions newest first, numbers the next one, and supersedes', () => {
  const { pages } = sample();
  const rows = lib.decisionRows(pages);
  assert.deepStrictEqual(rows.map((r) => [r.number, r.title, r.status]), [[3, 'No front matter', 'proposed'], [2, 'Postgres for sessions', 'accepted'], [1, 'Redis for sessions', 'superseded']]);
  assert.strictEqual(rows[1].supersedes, 'Decisions/0001-redis-sessions.md');
  assert.strictEqual(lib.decisionMarkdown(rows), [
    '| # | Decision | Status | Date |', '| --- | --- | --- | --- |',
    '| 0003 | [No front matter](Decisions/0003-draft.md) | proposed |  |',
    '| 0002 | [Postgres for sessions](Decisions/0002-postgres-sessions.md) | accepted | 2026-02-01 |',
    '| 0001 | [Redis for sessions](Decisions/0001-redis-sessions.md) | superseded | 2026-01-10 |', '',
  ].join('\n'));
  assert.strictEqual(lib.nextDecisionNumber(pages), '0004');
  assert.strictEqual(lib.nextDecisionNumber([]), '0001');
  const edits = lib.supersedeEdits(pages[2], pages[1], 'docs/wiki');
  assert.deepStrictEqual(edits, [
    { path: pages[2].path, changes: { status: 'superseded', superseded_by: 'Decisions/0002-postgres-sessions.md' } },
    { path: pages[1].path, changes: { supersedes: 'Decisions/0003-draft.md' } },
  ]);
  assert.deepStrictEqual(lib.statusesFor('decision'), ['proposed', 'accepted', 'rejected', 'superseded']);
  assert.ok(lib.statusesFor('page').includes('draft') && lib.statusesFor('whatever').includes('draft'));
});

test('every template is a page that reads back as what it says, with a title', () => {
  assert.ok(lib.TEMPLATES.length >= 6);
  assert.strictEqual(new Set(lib.TEMPLATES.map((t) => t.id)).size, lib.TEMPLATES.length);
  for (const t of lib.TEMPLATES) {
    const text = t.text('A "quoted": title', '2026-12-24');
    const { meta, body, problem } = lib.parsePage(text);
    assert.strictEqual(problem, null, `${t.id} has valid front matter`);
    assert.strictEqual(meta.title, 'A "quoted": title');
    assert.strictEqual(meta.type, t.type);
    assert.strictEqual(meta.date, '2026-12-24');
    assert.ok(lib.statusesFor(meta.type).includes(meta.status), `${t.id}: ${meta.status} is a status of ${meta.type}`);
    assert.ok(/^# A "quoted": title/m.test(body), `${t.id} starts with its heading`);
    if (t.id !== 'page') assert.ok(body.split('\n').filter((l) => l.trim()).length >= 4, `${t.id} is more than a title`);
    assert.ok(t.name && t.hint && t.icon);
  }
  assert.ok(lib.templateById('decision') && !lib.templateById('nope'));
  // The design document's diagram is a real one.
  assert.match(lib.templateById('design').text('x', '2026-01-01'), /```mermaid\nflowchart/);
});

test('where a new page goes: numbered, dated, or by name, never over another', () => {
  const { pages } = sample();
  const decision = lib.templateById('decision');
  assert.strictEqual(lib.newPagePath(decision, 'Use Kafka for events!', { pages }), 'Decisions/0004-use-kafka-for-events.md');
  assert.strictEqual(lib.newPagePath(lib.templateById('meeting'), 'Planning', { pages, date: '2026-12-24' }), 'Meetings/2026-12-24-planning.md');
  assert.strictEqual(lib.newPagePath(lib.templateById('runbook'), 'Restore', { pages }), 'Runbooks/restore-2.md', 'Runbooks/restore.md is taken');
  assert.strictEqual(lib.newPagePath(lib.templateById('page'), 'Home', { pages }), 'home.md');
  assert.strictEqual(lib.newPagePath(lib.templateById('howto'), 'Deploy', { pages, folder: 'Team/Guides/' }), 'Team/Guides/deploy.md');
  assert.strictEqual(lib.newPagePath(lib.templateById('page'), 'Index', { pages }), 'index-2.md', 'a name taken in other capitals counts');
  assert.strictEqual(lib.today(new Date(2026, 0, 5)), '2026-01-05');
});

// ---- on disk ----

test('the wiki folder setting stays inside the project', () => {
  const { cleanFolder } = require('../src/main/wiki');
  assert.strictEqual(cleanFolder('docs/wiki'), 'docs/wiki');
  assert.strictEqual(cleanFolder('/team/kb/'), 'team/kb');
  assert.strictEqual(cleanFolder('./notes'), 'notes');
  assert.strictEqual(cleanFolder('a\\b'), 'a/b');
  for (const bad of ['', '  ', '../out', 'a/../../b', '.git', 'x/.git/y', '.', 'a//b', undefined, null]) assert.strictEqual(cleanFolder(bad), 'docs/wiki', `refused: ${JSON.stringify(bad)}`);
  assert.strictEqual(cleanFolder('../x', 'fallback'), 'fallback');
});

test('pages are read from the folder, changes show up, and search finds words by weight', async () => {
  const fs = require('node:fs/promises');
  const os = require('node:os');
  const path = require('node:path');
  const { createWiki } = require('../src/main/wiki');
  const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'ce-wiki-'));
  const root = path.join(tmp, 'p');
  const put = async (rel, text) => { await fs.mkdir(path.dirname(path.join(root, rel)), { recursive: true }); await fs.writeFile(path.join(root, rel), text); };
  try {
    await put('docs/wiki/Decisions/0001-cache.md', page('Use a cache', 'type: decision\nstatus: accepted\nlabels: [perf]\n', 'We use a cache in front of the database. See [[Restore]].\n'));
    await put('docs/wiki/Runbooks/restore.md', page('Restore', 'labels: [ops]\n', 'Restore the database from a backup. The cache is rebuilt.\n'));
    await put('docs/wiki/notes.txt', 'not a page');
    await put('docs/elsewhere.md', '# Not in the wiki');
    await put('docs/wiki/huge.md', 'x'.repeat(600 * 1024));
    await fs.mkdir(path.join(tmp, 'outside'));
    await fs.writeFile(path.join(tmp, 'outside', 'secret.md'), '# Secret');
    // A junction exercises the same path boundary without requiring Windows symlink privileges.
    const junction = process.platform === 'win32';
    if (junction) await fs.symlink(path.join(tmp,'outside'),path.join(root,'docs/wiki/link'),'junction');
    else await fs.symlink(path.join(tmp, 'outside', 'secret.md'), path.join(root, 'docs/wiki/link.md'));
    const files = async () => (await fs.readdir(root, { recursive: true })).concat(junction ? ['docs/wiki/link/secret.md'] : []).filter((p) => !p.includes('node_modules')).map((p) => p.split(path.sep).join('/'));
    let enabled = true;
    const wiki = createWiki({ root: () => root, files, folder: () => 'docs/wiki', enabled: () => enabled });
    const found = await wiki.run('index');
    assert.strictEqual(found.folder, 'docs/wiki');
    assert.deepStrictEqual(found.pages.map((p) => p.rel), ['Decisions/0001-cache.md', 'Runbooks/restore.md'], 'only Markdown in the folder, not too large, not outside through a link');
    assert.ok(found.pages.every((p) => !('text' in p)), 'the text stays here');
    assert.deepStrictEqual(found.pages[1].backlinks, [{ path: 'docs/wiki/Decisions/0001-cache.md', title: 'Use a cache' }]);

    // A word in the title beats one in the text; every word must be present.
    assert.deepStrictEqual((await wiki.run('search', 'cache')).map((r) => r.title), ['Use a cache', 'Restore']);
    assert.deepStrictEqual((await wiki.run('search', 'database cache')).map((r) => r.title).sort(), ['Restore', 'Use a cache']);
    assert.deepStrictEqual((await wiki.run('search', 'ops')).map((r) => r.title), ['Restore'], 'a label counts');
    assert.deepStrictEqual(await wiki.run('search', 'zzz cache'), []);
    assert.deepStrictEqual(await wiki.run('search', '  '), []);
    const hit = (await wiki.run('search', 'backup'))[0];
    assert.ok(hit.snippet.includes('backup') && hit.path === 'docs/wiki/Runbooks/restore.md');

    // Changing and adding files shows at the next read; removing one drops it.
    await new Promise((ok) => setTimeout(ok, 20));
    await put('docs/wiki/Runbooks/restore.md', page('Restore everything', 'labels: [ops]\n', 'New text about queues.\n'));
    await put('docs/wiki/new.md', '# Brand new\n');
    await fs.rm(path.join(root, 'docs/wiki/Decisions/0001-cache.md'));
    const again = await wiki.run('index');
    assert.deepStrictEqual(again.pages.map((p) => p.title), ['Brand new', 'Restore everything']);
    assert.deepStrictEqual((await wiki.run('search', 'queues')).map((r) => r.title), ['Restore everything']);

    assert.deepStrictEqual((await createWiki({ root: () => null, files, folder: () => 'x', enabled: () => true }).run('index')).pages, []);
    await assert.rejects(wiki.run('nope'), /Unknown wiki action/);
    enabled = false;
    await assert.rejects(wiki.run('index'), /turned off/);
  } finally {
    await fs.rm(tmp, { recursive: true, force: true });
  }
});
