'use strict';
// Everything here runs in throwaway repositories.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const { createGitService } = require('../src/main/gitservice');
const { parseHunks, applyLines } = require('../src/main/patch');
const { parseSearch } = require('../src/main/gitpro');

async function repo(rules = ['main', 'release/*']) {
  const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'ce-pro-'));
  const root = path.join(tmp, "it's work");
  await fs.mkdir(root);
  const sh = (...a) => execFileSync('git', a, { cwd: root, stdio: ['ignore', 'pipe', 'pipe'] }).toString().trim();
  execFileSync('git', ['init', '-q', '--bare', path.join(tmp, 'remote.git')]);
  sh('init', '-q', '-b', 'main');
  for (const [k, v] of [['user.name', 't'], ['user.email', 't@t'], ['commit.gpgsign', 'false'], ['tag.gpgsign', 'false']]) sh('config', k, v);
  sh('remote', 'add', 'origin', path.join(tmp, 'remote.git'));
  const audit = [];
  const perform = createGitService({ audit: (e) => audit.push(e), rules: () => rules });
  const put = async (name, text) => { await fs.mkdir(path.dirname(path.join(root, name)), { recursive: true }); await fs.writeFile(path.join(root, name), text); };
  const commit = async (name, text, message) => { await put(name, text); await perform(root, 'commit', message, { all: true }); return sh('rev-parse', 'HEAD'); };
  return { tmp, root, sh, audit, put, commit, go: (op, ...a) => perform(root, op, ...a), read: (n) => fs.readFile(path.join(root, n), 'utf8'), done: () => fs.rm(tmp, { recursive: true, force: true }) };
}

test('interactive rebase: reorder, reword, squash, fixup, drop, then undo', async () => {
  const r = await repo();
  const base = await r.commit('base', '0\n', 'base');
  const ids = {};
  for (const n of ['a', 'b', 'c', 'd', 'e']) ids[n] = await r.commit(n, `${n}\n`, `add ${n}`);
  const head = r.sh('rev-parse', 'HEAD');
  const plan = await r.go('rebasePlan', base);
  assert.deepStrictEqual(plan.commits.map((c) => c.subject), ['add a', 'add b', 'add c', 'add d', 'add e']);
  await r.go('rebaseRun', base, [
    { hash: ids.b, action: 'reword', message: "b first\n\nit's #1" }, { hash: ids.a, action: 'pick' }, { hash: ids.c, action: 'squash', message: 'and c' },
    { hash: ids.d, action: 'fixup' }, { hash: ids.e, action: 'drop' },
  ]);
  assert.strictEqual(r.sh('log', '--format=%B%x00', `${base}..HEAD`).replaceAll('\0', '|').replace(/\n+/g, '\n'), "add a\nand c\n|\nb first\nit's #1\n|");
  assert.ok(await r.read('d'));
  await assert.rejects(r.read('e'));
  assert.deepStrictEqual(await r.go('undoable'), { label: 'rebase' });
  await r.go('undo');
  assert.strictEqual(r.sh('rev-parse', 'HEAD'), head);

  await assert.rejects(r.go('rebaseRun', base, [{ hash: ids.a, action: 'pick' }]), /changed since/);
  const all = (first) => ['a', 'b', 'c', 'd', 'e'].map((n, i) => ({ hash: ids[n], action: i ? 'pick' : first }));
  await assert.rejects(r.go('rebaseRun', base, all('squash')), /cannot be squashed/);
  await assert.rejects(r.go('rebaseRun', base, all('exec rm')), /Unknown rebase action/);
  await r.put('a', 'dirty\n');
  await assert.rejects(r.go('rebaseRun', base, all('drop')), /stash your changes/);
  assert.strictEqual(r.sh('rev-parse', 'HEAD'), head);
  await r.done();
});

test('a rebase that stops on a conflict can be aborted or continued', async () => {
  const r = await repo();
  const base = await r.commit('f', '1\n', 'one');
  const two = await r.commit('f', '2\n', 'two');
  const three = await r.commit('f', '3\n', 'three');
  const steps = [{ hash: three, action: 'pick' }, { hash: two, action: 'pick' }];
  await assert.rejects(r.go('rebaseRun', base, steps));
  assert.strictEqual((await r.go('snapshot')).operation, 'rebase');
  await r.go('abort', 'rebase');
  assert.strictEqual(r.sh('rev-parse', 'HEAD'), three);
  await assert.rejects(r.go('rebaseRun', base, steps));
  await r.put('f', '3\n');
  await r.go('stage', 'f');
  await assert.rejects(r.go('resume', 'rebase')); // the second one conflicts as well
  await r.put('f', '2\n');
  await r.go('stage', 'f');
  await r.go('resume', 'rebase');
  assert.strictEqual(r.sh('log', '-1', '--format=%s'), 'two');
  await r.done();
});

test('lines are staged and unstaged exactly, even among repeated text', async () => {
  const r = await repo();
  const same = Array.from({ length: 60 }, (_, i) => `again ${i % 5}\n`);
  await r.commit('f.txt', same.join(''), 'base');
  const edited = [...same];
  edited[10] = 'ten é\n';
  edited[40] = 'forty\n';
  edited.push('no newline');
  await r.put('f.txt', edited.join(''));
  const seen = await r.go('hunks', 'f.txt');
  assert.strictEqual(seen.hunks.length, 3);
  const line = (h, type) => seen.hunks[h].lines.flatMap((l, i) => (l.type === type ? [[h, i]] : []));
  await r.go('stageLines', 'f.txt', [...line(1, '+'), ...line(1, '-')], seen.mark);
  const want = [...same];
  want[40] = 'forty\n';
  assert.strictEqual(r.sh('show', ':f.txt'), want.join('').trim());
  const staged = await r.go('hunks', 'f.txt', true);
  await r.go('stageLines', 'f.txt', staged.hunks[0].lines.flatMap((l, i) => (l.type === ' ' ? [] : [[0, i]])), staged.mark, true);
  assert.strictEqual(r.sh('diff', '--cached'), '');
  await r.put('f.txt', 'other\n');
  await assert.rejects(r.go('stageLines', 'f.txt', line(1, '+'), seen.mark), /changed since/);
  assert.strictEqual(await r.read('f.txt'), 'other\n', 'the file itself is never written');
  await r.done();

  const text = 'a\nb';
  const hunks = parseHunks('@@ -2 +2,2 @@\n-b\n\\ No newline at end of file\n+b\n+c\n\\ No newline at end of file\n');
  assert.strictEqual(applyLines(text, hunks, () => true), 'a\nb\nc');
  assert.strictEqual(applyLines(text, hunks, () => false), text);
});

test('the composer splits work into commits and leaves the rest', async () => {
  const r = await repo();
  const lines = Array.from({ length: 50 }, (_, i) => `l${i}\n`);
  await r.commit('f.txt', lines.join(''), 'base');
  await r.put('gone.txt', 'x\n');
  await r.go('commit', 'more', { all: true });
  const next = [...lines];
  next[5] = 'five\n';
  next[25] = 'twenty-five\n';
  next[45] = 'forty-five\n';
  await r.put('f.txt', next.join(''));
  await r.put('new.txt', 'new\n');
  await fs.rm(path.join(r.root, 'gone.txt'));
  const work = await r.go('composeRead');
  const marks = Object.fromEntries(work.files.map((f) => [f.path, f.mark]));
  const commits = [{ message: 'late hunk', parts: [{ path: 'f.txt', hunk: 2 }, { path: 'new.txt', hunk: 0 }] }, { message: 'early hunk', parts: [{ path: 'f.txt', hunk: 0 }, { path: 'gone.txt', hunk: 0 }] }];
  await assert.rejects(r.go('composeCommit', work.head, marks, [...commits, { message: 'again', parts: [{ path: 'f.txt', hunk: 0 }] }]), /used twice/);
  await r.go('composeCommit', work.head, marks, commits);
  assert.strictEqual(r.sh('show', '--format=', '--name-status', 'HEAD~1').replace(/\s+/g, ' '), 'M f.txt A new.txt');
  assert.ok(r.sh('show', 'HEAD~1:f.txt').includes('forty-five') && !r.sh('show', 'HEAD~1:f.txt').includes('five\nl6'));
  assert.deepStrictEqual((await r.go('snapshot')).changes.map((c) => [c.path, c.index, c.work]), [['f.txt', ' ', 'M']]);
  assert.match(r.sh('diff'), /\+twenty-five/);
  assert.strictEqual(await r.read('f.txt'), next.join(''));
  await r.go('undo');
  assert.strictEqual(r.sh('log', '-1', '--format=%s'), 'more');
  assert.strictEqual(await r.read('f.txt'), next.join(''));
  await r.done();
});

test('protected branches, force push, backups and audit', async () => {
  const r = await repo();
  const one = await r.commit('f', '1\n', 'one');
  await r.commit('f', '2\n', 'two');
  await r.go('push');
  await assert.rejects(r.go('reset', one, 'hard'), /protected/);
  await assert.rejects(r.go('commit', 'changed', { amend: true }), /protected/);
  await assert.rejects(r.go('forcePush'), /protected/);
  await r.commit('f', '3\n', 'local only');
  await r.go('reset', r.sh('rev-parse', 'HEAD^'), 'mixed'); // not pushed, so allowed
  assert.strictEqual(await r.read('f'), '3\n');

  // A hard reset keeps a copy of uncommitted work, new files included.
  await r.put('untracked', 'precious\n');
  await r.go('reset', r.sh('rev-parse', 'HEAD'), 'hard');
  assert.strictEqual(await r.read('f'), '2\n');
  await fs.rm(path.join(r.root, 'untracked'));
  const saved = (await r.go('recovery')).find((x) => x.kind === 'backup');
  await r.go('recoverFiles', saved.hash);
  assert.deepStrictEqual([await r.read('f'), await r.read('untracked')], ['3\n', 'precious\n']);
  assert.ok(!(await r.go('graph')).some((c) => c.hash === saved.hash), 'backups are not shown as history');
  await assert.rejects(r.go('recoverFiles', one), /Not a backup/);
  await r.go('restore', 'f');

  await r.go('createBranch', 'topic');
  await r.commit('g', 'g\n', 'on topic');
  await r.go('push');
  await r.go('commit', 'on topic, better', { amend: true });
  await assert.rejects(r.go('push'));
  await r.go('forcePush');
  assert.strictEqual((await r.go('snapshot')).ahead, 0);
  const tip = r.sh('rev-parse', 'topic');
  await r.go('switchBranch', 'main');
  await r.go('deleteBranch', 'topic', true);
  await r.go('undo');
  assert.strictEqual(r.sh('rev-parse', 'topic'), tip);

  assert.ok(r.audit.some((e) => e.operation === 'reset' && e.result === 'failed' && /protected/.test(e.error)));
  assert.ok(r.audit.every((e) => e.user && e.time && e.repository === r.root));
  for (const op of ['run', 'constructor', 'backup', 'resolve']) await assert.rejects(r.go(op), /Unknown git operation/);
  await r.done();
});

test('graph, search, compare, worktrees, patches, statistics', async () => {
  const r = await repo();
  await r.commit('src/a.js', 'one\n', 'first');
  r.sh('tag', 'v1');
  await r.go('createBranch', 'side');
  await r.commit('src/b.go', 'needle\n', 'Fix login PROJ-12');
  await r.go('switchBranch', 'main');
  await r.commit('src/a.js', 'one\ntwo\n', 'second');

  assert.strictEqual((await r.go('graph')).length, 3);
  assert.strictEqual((await r.go('graph', { scope: 'side' })).length, 2);
  assert.strictEqual((await r.go('graph', { skip: 1, limit: 1 })).length, 1);
  const search = async (q) => (await r.go('searchCommits', q)).map((c) => c.subject);
  assert.deepStrictEqual(await search('fix login'), ['Fix login PROJ-12']);
  assert.deepStrictEqual(await search('file:*.go'), ['Fix login PROJ-12']);
  assert.deepStrictEqual(await search('change:two'), ['second']);
  assert.deepStrictEqual(await search('author:nobody'), []);
  assert.deepStrictEqual(await search('--output=/tmp/x'), []);
  assert.deepStrictEqual(parseSearch('author:"a b" x "y z"').args, ['--author=a b']);

  const c = await r.go('compare', 'main', 'side');
  assert.deepStrictEqual([c.ahead.length, c.behind.length, c.files.map((f) => f.path)], [1, 1, ['src/b.go']]);
  assert.deepStrictEqual(await r.go('between', c.from, c.to, 'src/b.go'), { before: '', after: 'needle\n' });
  await assert.rejects(r.go('compare', '--all', 'side'), /not a branch/);
  const id = r.sh('rev-parse', 'HEAD');
  assert.deepStrictEqual((await r.go('stats', [id]))[id], { files: 1, added: 1, removed: 0 });

  const dir = await r.go('worktreeAdd', 'side');
  assert.strictEqual(path.dirname(dir), `${r.root}-worktrees`);
  await fs.writeFile(path.join(dir, 'wip'), 'x');
  const listed = (await r.go('worktrees')).find((w) => w.path === dir);
  assert.deepStrictEqual([listed.branch, listed.changes, listed.current], ['side', 1, false]);
  await assert.rejects(r.go('worktreeRemove', dir), /--force|untracked/);
  await assert.rejects(r.go('worktreeRemove', r.root, true), /cannot be removed/);
  await assert.rejects(r.go('worktreeRemove', os.tmpdir(), true), /Not a worktree/);
  await r.go('worktreeRemove', dir, true);
  assert.strictEqual((await r.go('worktrees')).length, 1);

  await r.put('src/a.js', 'patched\n');
  await r.put('src/new', 'n\n');
  const patch = await r.go('patchOf', '');
  r.sh('checkout', '-q', '--', '.');
  await fs.rm(path.join(r.root, 'src/new'));
  await r.go('patchApply', patch);
  assert.deepStrictEqual([await r.read('src/a.js'), await r.read('src/new')], ['patched\n', 'n\n']);
  await assert.rejects(r.go('patchApply', patch), /does not fit/);

  assert.deepStrictEqual((await r.go('timeline', 'src/a.js')).map((x) => [x.subject, x.added]), [['second', 1], ['first', 1]]);
  assert.strictEqual((await r.go('releases')).count, 1);
  await r.done();
});

test('what is sent to an assistant has secrets removed', () => {
  const { redact } = require('../src/main/ai');
  const text = redact([
    'diff --git a/.env b/.env\n+DB=hunter2hunter2\n', 'diff --git a/src/x.js b/src/x.js\n+const token = "abcdef123456"\n+url = https://me:pa55word@host/x\n',
    '+AKIAABCDEFGHIJKLMNOP eyJhbGciOiJI.eyJzdWIiOiIx.sig\n+normal line\n-----BEGIN RSA PRIVATE KEY-----\nMIIabc\n-----END RSA PRIVATE KEY-----\n'].join(''));
  for (const secret of ['hunter2', 'abcdef123456', 'pa55word', 'AKIAABCD', 'eyJhbGci', 'MIIabc']) assert.ok(!text.includes(secret), secret);
  assert.ok(text.includes('normal line') && text.includes('src/x.js') && text.includes('https://me:[redacted]@host'));
});

test('pull requests: remotes, grouping, and where the token goes', async () => {
  const { createPulls, parseRemote } = require('../src/main/pulls');
  const of = (u) => { const r = parseRemote(u); return r && [r.kind, r.owner, r.repo]; };
  assert.deepStrictEqual(of('git@ssh.bitbucket.org:team/app.git'), ['bitbucket', 'team', 'app']);
  assert.deepStrictEqual(of('https://me@bitbucket.org/team/app.git'), ['bitbucket', 'team', 'app']);
  assert.deepStrictEqual(of('git@github.com:o/r.js.git'), ['github', 'o', 'r.js']);
  assert.strictEqual(of('https://github.com.evil.test/o/r'), null);

  const r = await repo();
  r.sh('remote', 'set-url', 'origin', 'git@bitbucket.org:team/app.git');
  const asked = [];
  const pr = (id, author, people) => ({ id, title: `PR ${id}`, author: { uuid: author, display_name: author }, source: { branch: { name: 'x' } }, destination: { branch: { name: 'main' } }, updated_on: '2026-01-01', participants: people });
  const me = { user: { uuid: 'me' }, role: 'REVIEWER', approved: false };
  const fetch = async (url, options) => {
    asked.push([url, options]);
    return new Response(JSON.stringify(url.endsWith('/user') ? { uuid: 'me' } : { values: [pr(1, 'me', []), pr(2, 'ana', [me]), pr(3, 'ana', [{ ...me, approved: true }])] }));
  };
  const pulls = createPulls({ fetch, credentials: async (host) => (host === 'bitbucket.org' ? { user: 'u', token: 't' } : null) });
  assert.deepStrictEqual((await pulls.list(r.root)).map((p) => [p.id, p.mine, p.waiting, p.approvals]), [[1, true, false, 0], [2, false, true, 0], [3, false, false, 1]]);
  assert.ok(asked.every(([url, o]) => url.startsWith('https://api.bitbucket.org/2.0/') && o.redirect === 'error'));
  await assert.rejects(pulls.approve(r.root, '1/../../x'), /Not a pull request/);
  await assert.rejects(createPulls({ fetch, credentials: async () => null }).list(r.root), /Connect to Bitbucket/);
  await r.done();
});
