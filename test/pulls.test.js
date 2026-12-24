'use strict';
// Pull requests and their comments on self-hosted GitHub and GitLab, and Bitbucket Cloud, against a
// small server that answers like each of them.
const test = require('node:test');
const assert = require('node:assert');
const http = require('node:http');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const { createPulls, parseRemote, hostMap } = require('../src/main/pulls');

test('remotes: self-hosted servers come only from the list, and groups only exist on GitLab', () => {
  const extra = hostMap(['GHE.corp.test=github', 'gitlab.corp.test = gitlab', 'github.com=gitlab', 'x.test=svn', 'bad host=github', '=github']);
  assert.deepStrictEqual(extra, { 'ghe.corp.test': 'github', 'gitlab.corp.test': 'gitlab' });
  const of = (url) => { const r = parseRemote(url, extra); return r && [r.kind, r.name, r.owner, r.repo, r.api]; };
  assert.deepStrictEqual(of('git@ghe.corp.test:acme/widgets.git'), ['github', 'GitHub Enterprise', 'acme', 'widgets', 'https://ghe.corp.test/api/v3']);
  assert.deepStrictEqual(of('https://gitlab.corp.test/group/sub/proj.git'), ['gitlab', 'GitLab', 'group/sub', 'proj', 'https://gitlab.corp.test/api/v4']);
  assert.deepStrictEqual(of('ssh://git@gitlab.corp.test:2222/group/proj'), ['gitlab', 'GitLab', 'group', 'proj', 'https://gitlab.corp.test/api/v4']);
  assert.deepStrictEqual(of('https://gitlab.com/g/p'), ['gitlab', 'GitLab', 'g', 'p', 'https://gitlab.com/api/v4']);
  assert.strictEqual(of('git@ghe.corp.test:a/b/c.git'), null, 'GitHub has no groups inside groups');
  assert.strictEqual(of('https://unknown.corp.test/acme/widgets'), null, 'a host nobody listed');
  assert.strictEqual(parseRemote('https://ghe.corp.test/acme/widgets'), null, 'and not without the list');
  assert.strictEqual(parseRemote('https://constructor/acme/widgets', {}), null);
});

async function setup(remotes) {
  const root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'ce-pulls-')));
  execFileSync('git', ['init', '-q'], { cwd: root });
  for (const [name, url] of Object.entries(remotes)) execFileSync('git', ['remote', 'add', name, url], { cwd: root });
  return root;
}

test('pull requests and comments on GitHub Enterprise, GitLab and Bitbucket', async () => {
  const seen = []; // { method, url, auth, body }
  const json = (res, value, status = 200) => { res.writeHead(status, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(value)); };
  const server = http.createServer((req, res) => {
    let raw = '';
    req.on('data', (d) => { raw += d; });
    req.on('end', () => {
      const body = raw ? JSON.parse(raw) : null;
      seen.push({ method: req.method, url: req.url, auth: req.headers.authorization, body });
      const [host, ...rest] = req.url.split('?')[0].split('/').filter(Boolean);
      const route = `${req.method} /${rest.join('/')}`;
      if (host === 'ghe') {
        const answers = {
          'GET /api/v3/user': { login: 'me' },
          'GET /api/v3/repos/acme/widgets/pulls': [{ number: 7, title: 'Add widgets', user: { login: 'me' }, html_url: 'https://ghe.corp.test/acme/widgets/pull/7', head: { ref: 'feat', sha: 'abc123', repo: { full_name: 'acme/widgets' } }, base: { ref: 'main', repo: { full_name: 'acme/widgets' } }, updated_at: '2026-01-05T00:00:00Z', requested_reviewers: [] },
            { number: 8, title: 'Fix it', user: { login: 'ana' }, html_url: 'u', head: { ref: 'fix', repo: { full_name: 'fork/widgets' } }, base: { ref: 'main', repo: { full_name: 'acme/widgets' } }, updated_at: '2026-01-04T00:00:00Z', requested_reviewers: [{ login: 'me' }], draft: true }],
          'GET /api/v3/repos/acme/widgets/issues/7/comments': [{ id: 1, user: { login: 'ana' }, body: 'Looks good overall', created_at: '2026-01-02T00:00:00Z', html_url: 'https://ghe.corp.test/c1' }],
          'GET /api/v3/repos/acme/widgets/pulls/7/comments': [
            { id: 2, user: { login: 'bo' }, body: 'nit: rename', created_at: '2026-01-03T00:00:00Z', path: 'src/a.js', line: 12, html_url: 'u2' },
            { id: 3, user: { login: 'me' }, body: 'done', created_at: '2026-01-04T00:00:00Z', path: 'src/a.js', line: null, original_line: 4, in_reply_to_id: 2, html_url: 'u3' }],
          'GET /api/v3/repos/acme/widgets/pulls/7/reviews': [{ id: 9, user: { login: 'bo' }, body: 'Please fix the naming', submitted_at: '2026-01-02T12:00:00Z', html_url: 'u9' }, { id: 10, user: { login: 'cy' }, body: '', submitted_at: '2026-01-02T13:00:00Z' }],
          'GET /api/v3/repos/acme/widgets/pulls/7': { head: { sha: 'abc123' } },
          'POST /api/v3/repos/acme/widgets/issues/7/comments': { id: 20 },
          'POST /api/v3/repos/acme/widgets/pulls/7/comments': { id: 21 },
          'POST /api/v3/repos/acme/widgets/pulls/7/reviews': { id: 22 },
        };
        return json(res, answers[route] ?? { message: 'no route' }, answers[route] ? 200 : 404);
      }
      if (host === 'gl') {
        const project = '/api/v4/projects/group%2Fsub%2Fproj';
        const answers = {
          'GET /api/v4/user': { id: 5, username: 'me' },
          [`GET ${project}/merge_requests`]: [
            { iid: 3, title: 'Mine', author: { id: 5, username: 'me' }, web_url: 'https://gitlab.corp.test/g/-/merge_requests/3', source_branch: 'a', target_branch: 'main', source_project_id: 1, target_project_id: 1, draft: true, updated_at: '2026-01-02T00:00:00Z', user_notes_count: 2, reviewers: [] },
            { iid: 4, title: 'Review me', author: { id: 6, username: 'ana' }, web_url: 'u', source_branch: 'b', target_branch: 'main', source_project_id: 2, target_project_id: 1, updated_at: '2026-01-03T00:00:00Z', user_notes_count: 0, reviewers: [{ id: 5 }] }],
          [`GET ${project}/merge_requests/3/discussions`]: [
            { notes: [{ id: 1, author: { username: 'ana' }, body: 'First', created_at: '2026-01-02T00:00:00Z' }, { id: 2, system: true, body: 'added 1 commit', created_at: '2026-01-02T01:00:00Z' }, { id: 3, author: { username: 'me' }, body: 'Reply', created_at: '2026-01-02T02:00:00Z' }] },
            { notes: [{ id: 4, author: { username: 'bo' }, body: 'On a line', created_at: '2026-01-02T03:00:00Z', position: { new_path: 'cmd/main.go', new_line: 9 } }] }],
          [`GET ${project}/merge_requests/3`]: { diff_refs: { base_sha: 'b1', start_sha: 's1', head_sha: 'h1' } },
          [`GET ${project}/merge_requests/3/pipelines`]: [{ id: 11, status: 'success', web_url: 'p11' }, { id: 12, status: 'running', web_url: 'p12' }, { id: 13, status: 'failed', web_url: 'p13' }],
          [`POST ${project}/merge_requests/3/notes`]: { id: 30 },
          [`POST ${project}/merge_requests/3/discussions`]: { id: 'd' },
          [`POST ${project}/merge_requests/3/approve`]: {},
          [`POST ${project}/merge_requests`]: { web_url: 'https://gitlab.corp.test/g/-/merge_requests/9' },
        };
        return json(res, answers[route] ?? { message: 'no route' }, answers[route] ? 200 : 404);
      }
      if (host === 'bb') {
        const answers = {
          'GET /2.0/repositories/team/app/pullrequests/5/comments': { values: [
            { id: 1, user: { display_name: 'Ana' }, content: { raw: 'General' }, created_on: '2026-01-02T00:00:00Z' },
            { id: 2, user: { display_name: 'Bo' }, content: { raw: 'Inline' }, created_on: '2026-01-03T00:00:00Z', inline: { path: 'a.py', to: 3 }, parent: { id: 1 } },
            { id: 3, deleted: true, content: { raw: 'gone' }, created_on: '2026-01-04T00:00:00Z' }] },
          'POST /2.0/repositories/team/app/pullrequests/5/comments': { id: 4 },
        };
        return json(res, answers[route] ?? { message: 'no route' }, answers[route] ? 200 : 404);
      }
      json(res, { message: 'unknown host' }, 404);
    });
  });
  await new Promise((ok) => server.listen(0, '127.0.0.1', ok));
  const port = server.address().port;
  const prefixes = { 'ghe.corp.test': 'ghe', 'gitlab.corp.test': 'gl', 'api.bitbucket.org': 'bb' };
  const fetch = (url, options) => {
    const u = new URL(url);
    return globalThis.fetch(`http://127.0.0.1:${port}/${prefixes[u.hostname]}${u.pathname}${u.search}`, options);
  };
  const hosts = ['ghe.corp.test=github', 'gitlab.corp.test=gitlab'];
  const tokens = { 'ghe.corp.test': { user: '', token: 'ghe-token' }, 'gitlab.corp.test': { user: '', token: 'gl-token' }, 'bitbucket.org': { user: 'u', token: 'bb-token' } };
  const pulls = createPulls({ fetch, credentials: async (host) => tokens[host] ?? null, hosts: () => hosts });
  const roots = [];
  try {
    // ---- GitHub Enterprise ----
    const ghe = await setup({ origin: 'git@ghe.corp.test:acme/widgets.git' });
    roots.push(ghe);
    assert.deepStrictEqual(await pulls.remote(ghe).then((r) => [r.name, r.host, r.api]), ['GitHub Enterprise', 'ghe.corp.test', 'https://ghe.corp.test/api/v3']);
    const list = await pulls.list(ghe);
    assert.deepStrictEqual(list.map((p) => [p.id, p.mine, p.waiting, p.fork, p.draft]), [[7, true, false, false, false], [8, false, true, true, true]]);
    const thread = await pulls.comments(ghe, 7);
    assert.deepStrictEqual(thread.map((c) => [c.id, c.author, c.body, c.path, c.line, c.replyTo, c.outdated]), [
      ['c1', 'ana', 'Looks good overall', null, null, null, false],
      ['v9', 'bo', 'Please fix the naming', null, null, null, false],
      ['r2', 'bo', 'nit: rename', 'src/a.js', 12, null, false],
      ['r3', 'me', 'done', 'src/a.js', 4, 'r2', true],
    ]);
    await pulls.comment(ghe, 7, { body: '  Thanks  ' });
    await pulls.comment(ghe, 7, { body: 'Here', path: './src/a.js', line: 12 });
    const posts = seen.filter((r) => r.method === 'POST');
    assert.deepStrictEqual(posts[0].body, { body: 'Thanks' });
    assert.deepStrictEqual(posts[1].body, { body: 'Here', commit_id: 'abc123', path: 'src/a.js', line: 12, side: 'RIGHT' });
    await pulls.approve(ghe, 7);
    assert.ok(seen.every((r) => r.auth === 'Bearer ghe-token'), 'the token for this server, as a bearer token');

    // ---- GitLab, self-managed, with groups inside groups ----
    seen.length = 0;
    const gitlab = await setup({ origin: 'https://gitlab.corp.test/group/sub/proj.git' });
    roots.push(gitlab);
    const mrs = await pulls.list(gitlab);
    assert.deepStrictEqual(mrs.map((p) => [p.id, p.mine, p.waiting, p.fork, p.draft, p.comments]), [[3, true, false, false, true, 2], [4, false, true, true, false, 0]]);
    const notes = await pulls.comments(gitlab, 3);
    assert.deepStrictEqual(notes.map((c) => [c.id, c.author, c.body, c.path, c.line, c.replyTo]), [
      ['n1', 'ana', 'First', null, null, null],
      ['n3', 'me', 'Reply', null, null, 'n1'],
      ['n4', 'bo', 'On a line', 'cmd/main.go', 9, null],
    ]);
    assert.deepStrictEqual((await pulls.builds(gitlab, 3)).map((b) => [b.name, b.state]), [['pipeline #11', 'passed'], ['pipeline #12', 'running'], ['pipeline #13', 'failed']]);
    await pulls.comment(gitlab, 3, { body: 'Plain' });
    await pulls.comment(gitlab, 3, { body: 'There', path: 'cmd/main.go', line: 9 });
    await pulls.approve(gitlab, 3);
    await pulls.create(gitlab, { title: 'New', description: 'd', from: 'a', to: 'main', draft: true }).catch((err) => assert.match(err.message, /not a valid|unknown revision|ref/i));
    const gl = seen.filter((r) => r.method === 'POST');
    assert.deepStrictEqual(gl[0].body, { body: 'Plain' });
    assert.deepStrictEqual(gl[1].body, { body: 'There', position: { position_type: 'text', base_sha: 'b1', start_sha: 's1', head_sha: 'h1', new_path: 'cmd/main.go', old_path: 'cmd/main.go', new_line: 9 } });
    assert.ok(seen.every((r) => r.auth === 'Bearer gl-token'));

    // ---- Bitbucket Cloud ----
    seen.length = 0;
    const bitbucket = await setup({ origin: 'git@bitbucket.org:team/app.git' });
    roots.push(bitbucket);
    const talk = await pulls.comments(bitbucket, 5);
    assert.deepStrictEqual(talk.map((c) => [c.id, c.author, c.path, c.line, c.replyTo]), [['b1', 'Ana', null, null, null], ['b2', 'Bo', 'a.py', 3, 'b1']]);
    await pulls.comment(bitbucket, 5, { body: 'On a line', path: 'a.py', line: 3 });
    assert.deepStrictEqual(seen.find((r) => r.method === 'POST').body, { content: { raw: 'On a line' }, inline: { path: 'a.py', to: 3 } });
    assert.strictEqual(seen[0].auth, `Basic ${Buffer.from('u:bb-token').toString('base64')}`);

    // ---- what is refused ----
    await assert.rejects(pulls.comment(bitbucket, 5, { body: '   ' }), /needs some text/);
    await assert.rejects(pulls.comment(bitbucket, 5, { body: 'x', path: 'a.py' }), /line number/);
    await assert.rejects(pulls.comment(bitbucket, 5, { body: 'x', path: 'a.py', line: 0 }), /line number/);
    await assert.rejects(pulls.comment(bitbucket, 5, { body: 'x'.repeat(70000) }), /too long/);
    await assert.rejects(pulls.comments(bitbucket, '5/../../x'), /Not a pull request/);
    // A remote on a server nobody listed gets no request, and so no token.
    seen.length = 0;
    const stranger = await setup({ origin: 'git@evil.example:acme/widgets.git' });
    roots.push(stranger);
    await assert.rejects(pulls.list(stranger), /No GitHub, GitLab or Bitbucket remote/);
    // The same server is not recognised without the list.
    await assert.rejects(createPulls({ fetch, credentials: async () => tokens['ghe.corp.test'] }).list(ghe), /No GitHub, GitLab or Bitbucket remote/);
    assert.strictEqual(seen.length, 0);
    await assert.rejects(createPulls({ fetch, credentials: async () => null, hosts: () => hosts }).comments(ghe, 7), /Connect to GitHub Enterprise/);
  } finally {
    server.close();
    for (const root of roots) await fs.rm(root, { recursive: true, force: true });
  }
});
