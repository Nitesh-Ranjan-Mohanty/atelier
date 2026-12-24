'use strict';
// A self-hosted GitHub in the real app: named in settings, token, the list, the comments on a pull
// request, a comment of your own, one on a line of a file, and the audit log.
const assert = require('node:assert');
const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const launchApp = require('./launch');

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ce-pulls-'));
const root = path.join(tmp, 'project');
const step = (text) => console.log('-', text);

(async () => {
  fs.mkdirSync(path.join(root, 'src'), { recursive: true });
  fs.mkdirSync(path.join(tmp, 'data'));
  fs.writeFileSync(path.join(root, 'src', 'a.js'), Array.from({ length: 20 }, (_, i) => `const line${i + 1} = ${i + 1};`).join('\n') + '\n');
  execFileSync('git', ['init', '-q'], { cwd: root });
  execFileSync('git', ['remote', 'add', 'origin', 'git@ghe.corp.test:acme/widgets.git'], { cwd: root });
  // The server is named in settings, as a company would; the repository cannot name it.
  fs.writeFileSync(path.join(tmp, 'data', 'settings.json'), JSON.stringify({ 'integrations.hosts': ['ghe.corp.test=github'] }));

  const posts = [];
  const talk = [{ id: 1, user: { login: 'ana' }, body: 'Looks good overall', created_at: '2026-01-02T00:00:00Z', html_url: 'https://ghe.corp.test/c1' }];
  const json = (res, value, status = 200) => { res.writeHead(status, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(value)); };
  const server = http.createServer((req, res) => {
    let raw = '';
    req.on('data', (d) => { raw += d; });
    req.on('end', () => {
      if (req.headers.authorization !== 'Bearer good') return json(res, { message: 'Bad credentials' }, 401);
      const route = `${req.method} ${req.url.split('?')[0]}`;
      const base = 'GET /repos/acme/widgets';
      if (route === 'GET /user') return json(res, { login: 'me' });
      if (route === `${base}/pulls`) {
        return json(res, [{ number: 7, title: 'Add widgets', user: { login: 'ana' }, html_url: 'https://ghe.corp.test/acme/widgets/pull/7', head: { ref: 'feat', repo: { full_name: 'acme/widgets' } }, base: { ref: 'main', repo: { full_name: 'acme/widgets' } }, updated_at: '2026-01-05T00:00:00Z', requested_reviewers: [{ login: 'me' }] }]);
      }
      if (route === `${base}/issues/7/comments`) return json(res, talk);
      if (route === `${base}/pulls/7/comments`) {
        return json(res, [
          { id: 2, user: { login: 'bo' }, body: 'nit: rename this', created_at: '2026-01-03T00:00:00Z', path: 'src/a.js', line: 12, html_url: 'u2' },
          { id: 3, user: { login: 'me' }, body: 'done', created_at: '2026-01-04T00:00:00Z', path: 'src/a.js', line: null, original_line: 4, in_reply_to_id: 2, html_url: 'u3' },
        ]);
      }
      if (route === `${base}/pulls/7/reviews`) return json(res, []);
      if (route === `${base}/pulls/7`) return json(res, { head: { sha: 'abc123' } });
      if (route === 'POST /repos/acme/widgets/issues/7/comments') {
        const body = JSON.parse(raw);
        posts.push(['issue', body]);
        talk.push({ id: 50, user: { login: 'me' }, body: body.body, created_at: '2026-01-06T00:00:00Z', html_url: 'u50' });
        return json(res, { id: 50 });
      }
      if (route === 'POST /repos/acme/widgets/pulls/7/comments') {
        posts.push(['line', JSON.parse(raw)]);
        return json(res, { id: 51 });
      }
      json(res, { message: `no route ${route}` }, 404);
    });
  });
  await new Promise((ok) => server.listen(0, '127.0.0.1', ok));

  const app = await launchApp({ args: [root, `--user-data-dir=${tmp}/data`], env: { XDG_DATA_HOME: `${tmp}/xdg`, ATELIER_API: `http://127.0.0.1:${server.address().port}` } });
  const page = await app.firstWindow();
  page.setDefaultTimeout(30000);
  page.on('pageerror', (e) => { console.error('page error:', e); process.exitCode = 1; });
  await page.waitForSelector('#files li');
  await page.click('#trust-folder');
  await page.waitForSelector('#trust', { state: 'hidden' });

  step('a server named in settings is recognised, and asks for a token');
  await page.keyboard.press('Control+Shift+P');
  await page.locator('#palette input').fill('Git: Pull requests');
  await page.keyboard.press('Enter');
  const pulls = page.locator('.card.tool-pulls');
  await pulls.locator('h2', { hasText: 'Connect to GitHub Enterprise (ghe.corp.test)' }).waitFor();
  await pulls.locator('input[type=password]').fill('wrong');
  await pulls.locator('.connect button').click();
  await pulls.locator('.bad', { hasText: 'did not accept' }).waitFor();
  await pulls.locator('input[type=password]').fill('good');
  await pulls.locator('.connect button').click();
  await pulls.locator('h2', { hasText: 'Waiting for your review (1)' }).waitFor();

  step('the comments on a pull request are shown, with the lines they are on');
  await pulls.locator('[data-pull="7"] button', { hasText: 'Comments' }).click();
  const thread = pulls.locator('[data-pull="7"] .thread');
  await thread.locator('.comment', { hasText: 'Looks good overall' }).waitFor();
  await thread.locator('.comment', { hasText: 'nit: rename this' }).locator('button', { hasText: 'src/a.js:12' }).waitFor();
  const reply = thread.locator('.comment.reply', { hasText: 'done' });
  await reply.locator('.ref', { hasText: 'outdated' }).waitFor();
  assert.strictEqual(await thread.locator('.comment').count(), 3);

  step('a comment on a line opens that place in the file');
  await thread.locator('.comment', { hasText: 'nit: rename this' }).locator('button', { hasText: 'src/a.js:12' }).click();
  const code = page.locator('.card', { has: page.locator('.title[title="src/a.js"]') });
  await code.locator('.position', { hasText: 'Ln 12, Col 1' }).waitFor();

  step('a comment of your own is posted and appears');
  await page.keyboard.press('Control+Shift+P');
  await page.keyboard.press('Escape');
  await thread.locator('textarea').fill('  Ship it  ');
  await thread.locator('.comment-form button', { hasText: 'Comment' }).click();
  await thread.locator('.comment', { hasText: 'Ship it' }).waitFor();
  assert.deepStrictEqual(posts[0], ['issue', { body: 'Ship it' }]);

  step('a comment on a line of a file needs its line, and is sent with the commit');
  await thread.locator('textarea').fill('Rename this too');
  await thread.locator('.comment-where input').first().fill('./src/a.js');
  await thread.locator('.comment-form button', { hasText: 'Comment' }).click();
  await page.waitForFunction(() => /line number/.test(document.getElementById('status').textContent));
  assert.strictEqual(posts.length, 1, 'nothing was sent without a line');
  await thread.locator('.comment-where input[type=number]').fill('12');
  await thread.locator('.comment-form button', { hasText: 'Comment' }).click();
  await page.waitForFunction(() => document.querySelector('.thread textarea')?.value === '');
  assert.deepStrictEqual(posts[1], ['line', { body: 'Rename this too', commit_id: 'abc123', path: 'src/a.js', line: 12, side: 'RIGHT' }]);

  step('comments are written to the audit log');
  const audit = fs.readFileSync(path.join(tmp, 'data', 'logs', 'git-audit.jsonl'), 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l));
  assert.deepStrictEqual(audit.filter((e) => e.operation === 'pull-request:comment').map((e) => e.details), [['7', 'general'], ['7', './src/a.js']]);
  assert.ok(!JSON.stringify(audit).includes('Ship it'), 'what was written is not in the log');
  await page.screenshot({ path: path.join(__dirname, '..', 'dist', 'pulls.png') });

  const child = app.process();
  await Promise.race([app.close(), new Promise((ok) => setTimeout(ok, 10000))]);
  child.kill('SIGKILL');
  server.close();
  fs.rmSync(tmp, { recursive: true, force: true });
  console.log('pulls: ok');
})().catch((err) => {
  console.error(err);
  process.exit(1);
});
