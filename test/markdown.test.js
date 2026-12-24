'use strict';
const test = require('node:test');
const assert = require('node:assert');

test('markdown rendering and paths', async () => {
  const { markdown, slugger, splitFrontMatter, resolvePath, isMarkdown } = await import('../src/renderer/mdlib.mjs');
  const html = markdown.render('# Hello, World!\n\n## Hello, World!\n\n- [x] done\n- [ ] todo\n\n| a | b |\n|---|---|\n| 1 | 2 |\n\n```go\nfmt.Println("<hi>")\n```\n\nSee https://example.com now.');
  assert.match(html, /<h1 id="hello-world">/);
  assert.match(html, /<h2 id="hello-world-1">/);
  assert.match(html, /<span class="task done" role="img" aria-label="Done"/);
  assert.match(html, /aria-label="Not done"/);
  assert.match(html, /<table>/);
  assert.match(html, /&lt;hi&gt;/);
  assert.match(html, /<a href="https:\/\/example.com">/);
  const next = slugger();
  assert.deepStrictEqual([next('A b'), next('A b'), next('Ünï')], ['a-b', 'a-b-1', 'ünï']);

  assert.deepStrictEqual(splitFrontMatter('---\ntitle: x\n---\nbody'), { meta: 'title: x', body: 'body', skipped: 3 });
  assert.strictEqual(splitFrontMatter('--- not front\nx').meta, '');
  assert.strictEqual(splitFrontMatter('text\n---\na: b\n---\n').meta, '');

  assert.strictEqual(resolvePath('docs/guide.md', 'img/a.png'), 'docs/img/a.png');
  assert.strictEqual(resolvePath('docs/guide.md', '../README.md#top'), 'README.md');
  assert.strictEqual(resolvePath('docs/guide.md', '/x/y.md'), 'x/y.md');
  assert.strictEqual(resolvePath('guide.md', '../../etc/passwd'), null);
  assert.strictEqual(resolvePath('a/b.md', 'c%20d.md'), 'a/c d.md');
  assert.ok(isMarkdown('x/README.md') && isMarkdown('a.MARKDOWN') && !isMarkdown('a.mdx.js'));
});

test('only pictures inside the folder are read', async () => {
  const fs = require('node:fs/promises');
  const os = require('node:os');
  const path = require('node:path');
  const { image } = require('../src/main/project');
  const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'ce-img-'));
  const root = path.join(tmp, 'p');
  await fs.mkdir(path.join(root, 'docs'), { recursive: true });
  await fs.writeFile(path.join(root, 'docs', 'a.png'), Buffer.from([137, 80, 78, 71]));
  await fs.writeFile(path.join(root, 'notes.txt'), 'secret');
  await fs.writeFile(path.join(tmp, 'outside.png'), 'x');
  await fs.symlink(path.join(tmp, 'outside.png'), path.join(root, 'link.png'));
  assert.strictEqual(await image(root, 'docs/a.png'), 'data:image/png;base64,iVBORw==');
  for (const bad of ['notes.txt', '../outside.png', 'link.png', 'docs', 'missing.png']) await assert.rejects(image(root, bad), bad);
  await fs.rm(tmp, { recursive: true });
});
