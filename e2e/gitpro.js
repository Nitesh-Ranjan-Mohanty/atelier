'use strict';
// The git windows, in throwaway repositories, with a stand-in pull request server and assistant.
const assert = require('node:assert');
const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const launchApp = require('./launch');

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ce-gitpro-'));
const root = path.join(tmp, 'project');
const file = (name) => path.join(root, name);
const git = (...args) => execFileSync('git', args, { cwd: root, stdio: ['ignore', 'pipe', 'pipe'] }).toString().trim();
const step = (text) => console.log('-', text);
const shot = (page, name) => page.screenshot({ path: path.join(__dirname, '..', 'dist', `${name}.png`) });
const put = (name, text) => { fs.mkdirSync(path.dirname(file(name)), { recursive: true }); fs.writeFileSync(file(name), text); };

(async () => {
  // Twelve weeks of history by three people, with a merged side branch and a tag.
  fs.mkdirSync(root);
  git('init', '-q', '-b', 'main');
  for (const [k, v] of [['user.name', 'Sam'], ['user.email', 's@x'], ['commit.gpgsign', 'false'], ['tag.gpgsign', 'false']]) git('config', k, v);
  const people = ['Sam', 'Ana', 'Lee'];
  let clock = Date.now() - 84 * 86400000;
  const commit = (message, who = 'Sam') => {
    clock += 2.3 * 86400000;
    const date = new Date(clock).toISOString();
    git('add', '-A');
    execFileSync('git', ['-c', `user.name=${who}`, 'commit', '-qm', message], { cwd: root, env: { ...process.env, GIT_AUTHOR_DATE: date, GIT_COMMITTER_DATE: date } });
  };
  const lines = (n, edit = {}) => Array.from({ length: n }, (_, i) => edit[i] ?? `line ${i}`).join('\n') + '\n';
  for (let i = 0; i < 24; i++) {
    put('src/app.js', lines(40 + i * ((i % 4) + 1), { [i]: `changed ${i}` }));
    if (i % 3 === 0) put(`src/part${i}.js`, lines(10 + i));
    commit(i === 20 ? 'Fix login PROJ-42 timeout' : `Change number ${i}`, people[i % 3]);
    if (i === 10) { git('switch', '-qc', 'topic'); put('topic.js', 'topic\n'); commit('Topic work', 'Ana'); git('switch', '-q', 'main'); }
    if (i === 13) { git('merge', '-q', '--no-edit', 'topic'); git('tag', 'v1.0'); }
  }
  git('remote', 'add', 'origin', 'git@bitbucket.org:team/app.git');

  const calls = [];
  const server = http.createServer((q, r) => {
    let body = '';
    q.on('data', (d) => { body += d; });
    q.on('end', () => {
      calls.push({ method: q.method, url: q.url, auth: q.headers.authorization, body });
      r.setHeader('content-type', 'application/json');
      if (q.headers.authorization !== `Basic ${Buffer.from('me@x:good').toString('base64')}`) { r.statusCode = 401; return r.end('{}'); }
      const pr = (id, title, author, participants = []) => ({ id, title, author: { uuid: author, display_name: author }, source: { branch: { name: 'topic' } }, destination: { branch: { name: 'main' } }, updated_on: new Date().toISOString(), comment_count: 2, participants, links: { html: { href: 'about:blank' } } });
      if (q.url === '/user') return r.end('{"uuid":"me"}');
      if (/statuses/.test(q.url)) return r.end('{"values":[{"name":"build","state":"SUCCESSFUL"},{"name":"lint","state":"FAILED"}]}');
      return r.end(JSON.stringify({ values: [pr(1, 'Add search', 'Ana', [{ user: { uuid: 'me' }, role: 'REVIEWER', approved: false }]), pr(2, 'My change', 'me'), pr(3, 'Tidy docs', 'Lee', [{ user: { uuid: 'Ana' }, role: 'REVIEWER', approved: true }])] }));
    });
  });
  await new Promise((ok) => server.listen(0, '127.0.0.1', ok));
  const bin = path.join(tmp, 'bin');
  fs.mkdirSync(bin);
  const seen = path.join(tmp, 'prompt.txt');
  fs.writeFileSync(path.join(bin, 'claude'), `#!/bin/sh\ncat > '${seen}'\nif grep -q 'Reply with only JSON' '${seen}'; then echo '[{"message":"First part","changes":[1]},{"message":"Second part","changes":[0,2]}]'; else echo 'Answer from the assistant'; fi\n`, { mode: 0o755 });

  const app = await launchApp({  args: [root, `--user-data-dir=${tmp}/data`],
    env: { PATH: `${bin}:${process.env.PATH}`, XDG_DATA_HOME: `${tmp}/xdg`, HOME: tmp, GIT_CONFIG_GLOBAL: '/dev/null', ATELIER_API: `http://127.0.0.1:${server.address().port}` },
  });
  const page = await app.firstWindow();
  page.setDefaultTimeout(30000);
  page.on('pageerror', (e) => { console.error('page error:', e); process.exitCode = 1; });
  page.on('console', (m) => m.type() === 'error' && console.error('console:', m.text()));
  const status = (text) => page.waitForFunction((t) => document.getElementById('status').textContent.includes(t), text);
  const tool = (name) => page.locator(`.card.tool-${name}`);
  const yes = () => page.click('dialog.confirm .yes');
  await page.waitForSelector('#files li');
  await page.click('#trust-folder');
  await page.keyboard.press('Control+Shift+G');
  await page.locator('#git-tools [data-tool=graph]').click();

  step('commit graph: rows, search, details, compare');
  const graph = tool('graph');
  await graph.locator('.summary', { hasText: '26 commits' }).waitFor();
  assert.ok(await graph.locator('.ref.head', { hasText: 'main' }).isVisible());
  await graph.locator('.graph-row', { hasText: 'Change number 23' }).click();
  await graph.locator('.detail-files .row', { hasText: 'app.js' }).waitFor();
  await graph.locator('.size i.plus').first().waitFor();
  await page.keyboard.press('ArrowDown');
  await graph.locator('.graph-details .message', { hasText: 'Change number 22' }).waitFor();
  await shot(page, 'graph');
  await graph.locator('input[type=search]').fill('author:ana file:topic');
  await graph.locator('.summary', { hasText: '1 found' }).waitFor();
  await graph.locator('input[type=search]').fill('');
  await graph.locator('.summary', { hasText: '26 commits' }).waitFor();
  await graph.locator('.graph-row', { hasText: 'Change number 20' }).or(graph.locator('.graph-row', { hasText: 'Fix login' })).first().click();
  await graph.locator('.graph-row', { hasText: 'Change number 23' }).click({ modifiers: ['Control'] });
  await tool('compare').locator('.tabs', { hasText: 'Files' }).waitFor();
  await tool('compare').locator('.row', { hasText: 'app.js' }).waitFor();
  await shot(page, 'compare');
  await tool('compare').locator('.row', { hasText: 'app.js' }).click();
  await page.locator('.card.diff .cm-changedLine').first().waitFor();
  await page.locator('.card.diff button[title=Close]').click();
  await tool('compare').locator('button[title=Close]').click();

  step('interactive rebase from the window, then undo');
  const before = git('rev-parse', 'HEAD');
  await page.keyboard.press('Control+Shift+E');
  await page.click('#open-list li[data-card="tool:graph"]');
  await page.keyboard.press('Control+Shift+G');
  await graph.locator('.graph-row', { hasText: 'Fix login' }).click({ button: 'right' });
  await page.click('#menu li:has-text("Edit the commits after this")');
  const rebase = tool('rebase');
  await rebase.locator('.step').nth(2).waitFor();
  // Reorder with the keyboard, and put it back.
  await rebase.locator('.step').nth(0).focus();
  await page.keyboard.press('Alt+ArrowDown');
  assert.strictEqual(await rebase.locator('.step .name').nth(1).textContent(), 'Change number 21');
  await page.keyboard.press('Alt+ArrowUp');
  assert.strictEqual(await rebase.locator('.step .name').nth(0).textContent(), 'Change number 21');
  await rebase.locator('.step').nth(0).locator('select').selectOption('reword');
  await rebase.locator('textarea').fill('Reworded in the app');
  await rebase.locator('.step').nth(2).locator('select').selectOption('drop');
  await shot(page, 'rebase');
  await rebase.locator('button.primary').click();
  await yes();
  await rebase.waitFor({ state: 'detached' });
  assert.deepStrictEqual(git('log', '-3', '--format=%s').split('\n'), ['Change number 22', 'Reworded in the app', 'Fix login PROJ-42 timeout']);
  await page.click('#git-undo');
  await yes();
  await page.waitForSelector('#git-undo', { state: 'hidden' });
  assert.strictEqual(git('rev-parse', 'HEAD'), before);

  step('a conflict can be continued from the panel');
  put('clash.txt', 'one\n'); git('add', '-A'); git('commit', '-qm', 'clash one');
  git('switch', '-qc', 'other', 'HEAD~1'); put('clash.txt', 'two\n'); git('add', '-A'); git('commit', '-qm', 'clash two');
  await page.waitForFunction(() => document.getElementById('branch-name').textContent === 'other');
  await page.click('#git-more');
  await page.click('#menu li:has-text("Rebase onto")');
  await page.locator('.ask li', { hasText: /^main/ }).click();
  await yes();
  await page.waitForSelector('#operation:not([hidden])');
  put('clash.txt', 'both\n');
  git('add', '-A');
  await page.click('#op-continue');
  await page.waitForSelector('#operation', { state: 'hidden' });
  assert.deepStrictEqual(git('log', '-2', '--format=%s').split('\n'), ['clash two', 'clash one']);
  git('switch', '-q', 'main');

  step('composer, single lines and the assistant');
  const text = fs.readFileSync(file('src/app.js'), 'utf8').split('\n');
  text[2] = 'top edit'; text[30] = 'middle edit'; text[70] = 'low edit';
  put('src/app.js', text.join('\n'));
  put('.env', 'API_TOKEN=supersecretvalue\n');
  fs.appendFileSync(file('.git/info/exclude'), '.env\n');
  await page.locator('#git-tools [data-tool=compose]').click();
  const compose = tool('compose');
  await compose.locator('.compose-hunk').nth(2).waitFor();
  await compose.locator('button', { hasText: 'Suggest a split' }).click();
  // Asked only when both tools are installed on this machine.
  await page.locator('.ask li, dialog.confirm').first().waitFor();
  if (await page.locator('.ask li', { hasText: 'Claude Code' }).count()) await page.locator('.ask li', { hasText: 'Claude Code' }).click();
  await page.locator('dialog.confirm p', { hasText: 'sent to that service' }).waitFor();
  await yes();
  await compose.locator('.compose-commit').nth(1).waitFor();
  await compose.locator('.tool-foot small', { hasText: 'Everything is assigned' }).waitFor();
  await shot(page, 'compose');
  assert.ok(fs.readFileSync(seen, 'utf8').includes('middle edit'));
  await compose.locator('button', { hasText: 'Create commits' }).click();
  await yes();
  await status('Compose commits: done');
  assert.deepStrictEqual(git('log', '-2', '--format=%s').split('\n'), ['Second part', 'First part']);
  assert.ok(git('show', 'HEAD~1').includes('+middle edit') && !git('show', 'HEAD~1').includes('+top edit'));
  await compose.locator('button[title=Close]').click();
  put('src/app.js', fs.readFileSync(file('src/app.js'), 'utf8').replace('line 10', 'ten\nand a half'));
  await page.locator('#changes li[data-path="src/app.js"]').hover();
  await page.click('#changes li[data-path="src/app.js"] button[title="Stage single lines"]');
  const single = tool('lines');
  await single.locator('.hunk-line.added', { hasText: 'and a half' }).click();
  await single.locator('button.primary').click();
  await page.locator('.scm-section[data-name="staged"] li[data-path="src/app.js"]').waitFor();
  assert.match(git('diff', '--cached'), /^\+and a half$/m);
  assert.doesNotMatch(git('diff', '--cached'), /^\+ten$/m);
  await page.click('#ai-message');
  await page.waitForFunction(() => document.getElementById('commit-message').value === 'Answer from the assistant');
  git('reset', '-q', '--hard');
  await single.locator('button[title=Close]').click();

  step('visual history, blame gutter, insights');
  await page.keyboard.press('Control+Shift+E');
  await page.click('#files li[data-path="src"]');
  await page.click('#files li[data-path="src/app.js"]');
  const code = page.locator('.card.code', { has: page.locator('.title[title="src/app.js"]') });
  await code.locator('.notes').click();
  await code.locator('.blame-line span', { hasText: 'Sam' }).first().waitFor();
  await shot(page, 'blame');
  await page.keyboard.press('Control+Shift+P');
  await page.keyboard.type('visual history');
  await page.keyboard.press('Enter');
  await tool('history').locator('.dot').nth(10).waitFor();
  await tool('history').locator('.dot').nth(10).hover();
  await tool('history').locator('.tip').waitFor();
  await shot(page, 'history');
  await page.keyboard.press('Control+Shift+G');
  await page.locator('#git-tools [data-tool=insights]').click();
  await tool('insights').locator('.tile', { hasText: 'Contributors' }).waitFor();
  assert.strictEqual(await tool('insights').locator('.tile', { hasText: 'Contributors' }).locator('strong').textContent(), '3');
  await shot(page, 'insights');

  step('worktrees');
  await page.click('.scm-section[data-name="branches"] .section-title');
  await page.locator('#scm-view li[data-branch="topic"]').click({ button: 'right' });
  await page.click('#menu li:has-text("Open in a new worktree")');
  await page.click('dialog.confirm .no');
  await page.click('.scm-section[data-name="worktrees"] .section-title');
  await page.locator('li[data-worktree="topic"]').waitFor();
  assert.ok(fs.existsSync(`${root}-worktrees/topic/topic.js`));
  await page.locator('li[data-worktree="topic"]').hover();
  await page.click('li[data-worktree="topic"] button[title="Remove worktree"]');
  await yes();
  await page.locator('li[data-worktree="topic"]').waitFor({ state: 'detached' });

  step('pull requests');
  await page.locator('#git-tools [data-tool=pulls]').click();
  const pulls = tool('pulls');
  await pulls.locator('input[aria-label="Account email"]').fill('me@x');
  await pulls.locator('input[type=password]').fill('wrong');
  await pulls.locator('.connect button').click();
  await pulls.locator('.bad', { hasText: 'did not accept' }).waitFor();
  await pulls.locator('input[type=password]').fill('good');
  await pulls.locator('.connect button').click();
  await pulls.locator('h2', { hasText: 'Waiting for your review (1)' }).waitFor();
  await pulls.locator('[data-pull="1"] button', { hasText: 'Builds' }).click();
  await pulls.locator('.build.failed', { hasText: 'lint' }).waitFor();
  await shot(page, 'pulls');
  await pulls.locator('[data-pull="1"] button', { hasText: 'Approve' }).click();
  await yes();
  await status('Approve: done');
  assert.ok(calls.some((c) => c.method === 'POST' && c.url.endsWith('/pullrequests/1/approve')));
  const everything = (dir) => fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? everything(path.join(dir, e.name)) : e.isFile() ? [path.join(dir, e.name)] : []));
  const stored = ['settings.json', 'secrets.json'].map((n) => path.join(tmp, 'data', n)).concat(everything(path.join(tmp, 'data', 'logs'))).filter((f) => fs.existsSync(f)).map((f) => fs.readFileSync(f, 'utf8')).join('');
  assert.ok(!stored.includes('"good"') && !stored.includes('me@x'), 'the login is never stored readable');

  step('recovery and audit log');
  await page.click('#git-more');
  await page.click('#menu li:has-text("Recovery")');
  await tool('recovery').locator('.row').first().waitFor();
  await page.click('#git-more');
  await page.click('#menu li:has-text("Audit log")');
  await tool('audit').locator('td', { hasText: 'rebaseRun' }).first().waitFor();
  await tool('audit').locator('td', { hasText: 'pull-request:approve' }).waitFor();

  step('no serious accessibility problems in the new windows');
  await page.evaluate(fs.readFileSync(require.resolve('axe-core/axe.min.js'), 'utf8'));
  const problems = await page.evaluate(async () => (await window.axe.run({ exclude: ['.cm-editor', '.xterm', 'webview'] })).violations
    .filter((v) => ['serious', 'critical'].includes(v.impact)).map((v) => `${v.id}: ${v.nodes.slice(0, 4).map((n) => n.target.join(' ')).join(', ')}`));
  assert.deepStrictEqual(problems, [], problems.join('\n'));

  await app.close();
  server.close();
  fs.rmSync(tmp, { recursive: true, force: true });
  console.log('git tools passed');
  process.exit(process.exitCode ?? 0);
})().catch((e) => { console.error(e); process.exit(1); });
