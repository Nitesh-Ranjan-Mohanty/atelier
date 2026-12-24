'use strict';
// Init, clone, submodules, bisect and pull modes, against real repositories.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const extra = require('../src/main/gitextra');

const ENV = {
  ...process.env, GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@t', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@t',
  GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_SYSTEM: '/dev/null', GIT_CONFIG_COUNT: '2',
  GIT_CONFIG_KEY_0: 'commit.gpgsign', GIT_CONFIG_VALUE_0: 'false', GIT_CONFIG_KEY_1: 'protocol.file.allow', GIT_CONFIG_VALUE_1: 'always',
};
const tmp = () => fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'ce-gx-')));
const git = (cwd, ...args) => execFileSync('git', args, { cwd, env: ENV, encoding: 'utf8' }).trim();
const commit = (cwd, file, text, message) => { fs.mkdirSync(path.dirname(path.join(cwd, file)), { recursive: true }); fs.writeFileSync(path.join(cwd, file), text); git(cwd, 'add', '-A'); git(cwd, 'commit', '-qm', message); return git(cwd, 'rev-parse', 'HEAD'); };
const repo = () => { const dir = tmp(); git(dir, 'init', '-q', '-b', 'main'); return dir; };

// The operations read the environment of this process, so the identity goes there for these tests.
const saved = {};
test.before(() => { for (const [k, v] of Object.entries(ENV)) if (process.env[k] !== v) { saved[k] = process.env[k]; process.env[k] = v; } });
test.after(() => { for (const [k, v] of Object.entries(saved)) { if (v === undefined) delete process.env[k]; else process.env[k] = v; } });

test('a folder becomes a repository once', async () => {
  const dir = tmp();
  try {
    await extra.operations.init(dir);
    assert.ok(fs.existsSync(path.join(dir, '.git')));
    await assert.rejects(extra.operations.init(dir), /already inside a git repository/);
    const inner = path.join(dir, 'sub');
    fs.mkdirSync(inner);
    await assert.rejects(extra.operations.init(inner), /already inside/, 'a folder of a repository is not a new one');
  } finally { fs.rmSync(dir, { recursive: true }); }
});

test('addresses are checked before git sees them', () => {
  for (const ok of ['https://github.com/a/b.git', 'ssh://git@host/a/b', 'git://host/a/b', 'git@github.com:a/b.git', '/srv/repos/x', ' https://h.com/a/b ']) assert.doesNotThrow(() => extra.checkAddress(ok), ok);
  for (const bad of ['', '-u./evil', '--upload-pack=touch /tmp/x', 'ext::sh -c touch% /tmp/x', 'file:///etc', 'ftp://h/x', 'http://h/a/b', 'relative/path', 'https://h/a b', 'x'.repeat(600), 'https://h/a\nb', 'fd::17']) {
    assert.throws(() => extra.checkAddress(bad), /address|Use an https/, JSON.stringify(bad));
  }
  assert.strictEqual(extra.folderName('https://github.com/a/b.git'), 'b');
  assert.strictEqual(extra.folderName('git@host:team/proj'), 'proj');
  assert.strictEqual(extra.folderName('/srv/x/'), 'x');
});

test('cloning makes a new folder with the history, and refuses what could overwrite or escape', async () => {
  const source = repo();
  const parent = tmp();
  try {
    commit(source, 'a.txt', 'one', 'first');
    commit(source, 'b.txt', 'two', 'second');
    const dest = await extra.clone(source, parent);
    assert.strictEqual(dest, path.join(parent, path.basename(source)));
    assert.strictEqual(git(dest, 'log', '--format=%s').split('\n').length, 2);
    assert.strictEqual(fs.readFileSync(path.join(dest, 'b.txt'), 'utf8'), 'two');
    await assert.rejects(extra.clone(source, parent), /already exists/);
    const named = await extra.clone(source, parent, 'mine');
    assert.strictEqual(named, path.join(parent, 'mine'));
    await assert.rejects(extra.clone(source, parent, '../escape'), /plain folder name/);
    await assert.rejects(extra.clone(source, parent, '-x'), /plain folder name/);
    await assert.rejects(extra.clone(source, 'relative'), /Choose a folder/);
    await assert.rejects(extra.clone(source, path.join(parent, 'missing')), /does not exist/);
    await assert.rejects(extra.clone('/does/not/exist', parent, 'z'), /does not exist|not exist|repository/i);
    assert.ok(!fs.existsSync(path.join(parent, 'z', '.git')), 'a failed clone leaves nothing usable behind');
  } finally { fs.rmSync(source, { recursive: true }); fs.rmSync(parent, { recursive: true }); }
});

test('bisect finds the commit that introduced a bug, and goes back to where it started', async () => {
  const dir = repo();
  try {
    const ids = [];
    for (let i = 1; i <= 9; i++) ids.push(commit(dir, i >= 6 ? 'bug.txt' : `ok${i}.txt`, `v${i}`, `commit ${i}`));
    assert.strictEqual(path.basename(git(dir, 'ls-files', 'bug.txt')), 'bug.txt');
    assert.deepStrictEqual(await extra.operations.bisectState(dir), { active: false });

    fs.writeFileSync(path.join(dir, 'ok1.txt'), 'dirty');
    await assert.rejects(extra.operations.bisectStart(dir, 'HEAD', ids[0]), /Commit or stash/);
    git(dir, 'checkout', '--', 'ok1.txt');
    await assert.rejects(extra.operations.bisectStart(dir, 'HEAD', 'HEAD'), /same/);
    await assert.rejects(extra.operations.bisectStart(dir, 'HEAD', 'nonexistent'), /not a branch, tag or commit/);

    await extra.operations.bisectStart(dir, 'HEAD', ids[0]);
    let state = await extra.operations.bisectState(dir);
    assert.strictEqual(state.active, true);
    assert.strictEqual(state.bad, ids[8]);
    assert.deepStrictEqual(state.good, [ids[0]]);
    assert.strictEqual(state.candidates, 8);
    assert.strictEqual(state.steps, 3);
    assert.strictEqual(state.done, false);
    const first = state.steps;

    let culprit = '';
    for (let step = 0; step < 6 && !culprit; step++) {
      const buggy = fs.existsSync(path.join(dir, 'bug.txt'));
      ({ culprit } = await extra.operations.bisectMark(dir, buggy ? 'bad' : 'good'));
      if (step === 0) assert.ok((await extra.operations.bisectState(dir)).steps < first, 'each answer narrows it down');
    }
    assert.strictEqual(culprit, ids[5], 'the first commit with bug.txt');
    state = await extra.operations.bisectState(dir);
    assert.strictEqual(state.done, true);
    assert.strictEqual(state.culprit, ids[5]);
    assert.strictEqual(state.culpritSubject, 'commit 6');
    await assert.rejects(extra.operations.bisectMark(dir, 'maybe'), /good, bad or skip/);

    await extra.operations.bisectReset(dir);
    assert.deepStrictEqual(await extra.operations.bisectState(dir), { active: false });
    assert.strictEqual(git(dir, 'rev-parse', '--abbrev-ref', 'HEAD'), 'main');
  } finally { fs.rmSync(dir, { recursive: true }); }
});

test('submodules are listed with their state and brought up to date', async () => {
  const lib = repo();
  const app = repo();
  const copy = tmp();
  try {
    commit(lib, 'lib.txt', 'lib', 'lib first');
    commit(app, 'app.txt', 'app', 'app first');
    assert.deepStrictEqual(await extra.operations.submodules(app), []);
    git(app, 'submodule', 'add', '-q', lib, 'vendor/lib');
    git(app, 'commit', '-qm', 'add submodule');
    let found = await extra.operations.submodules(app);
    assert.deepStrictEqual(found.map((s) => [s.path, s.state, s.url]), [['vendor/lib', 'ok', lib]]);

    commit(path.join(app, 'vendor/lib'), 'more.txt', 'x', 'lib second');
    found = await extra.operations.submodules(app);
    assert.strictEqual(found[0].state, 'modified', 'the submodule moved past what the project records');

    // A fresh clone has the entry but not the files.
    fs.rmSync(copy, { recursive: true });
    git(os.tmpdir(), 'clone', '-q', app, copy);
    found = await extra.operations.submodules(copy);
    assert.deepStrictEqual(found.map((s) => s.state), ['uninitialized']);
    assert.ok(!fs.existsSync(path.join(copy, 'vendor/lib/lib.txt')));
    await extra.operations.submoduleUpdate(copy, 'vendor/lib');
    assert.strictEqual(fs.readFileSync(path.join(copy, 'vendor/lib/lib.txt'), 'utf8'), 'lib');
    assert.strictEqual((await extra.operations.submodules(copy))[0].state, 'ok');
    await assert.rejects(extra.operations.submoduleUpdate(copy, '../outside'), /outside the opened folder/);
  } finally { for (const d of [lib, app, copy]) fs.rmSync(d, { recursive: true, force: true }); }
});

test('pull can fast-forward, merge or rebase, and says what is not possible', async () => {
  const origin = tmp();
  const a = tmp();
  const b = tmp();
  try {
    git(origin, 'init', '-q', '--bare', '-b', 'main');
    fs.rmSync(a, { recursive: true }); fs.rmSync(b, { recursive: true });
    git(os.tmpdir(), 'clone', '-q', origin, a);
    commit(a, 'base.txt', 'base', 'base');
    git(a, 'push', '-q', '-u', 'origin', 'main');
    git(os.tmpdir(), 'clone', '-q', origin, b);

    commit(a, 'remote.txt', 'r', 'remote work');
    git(a, 'push', '-q');
    commit(b, 'local.txt', 'l', 'local work');

    await assert.rejects(extra.operations.pullWith(b, 'ff-only'), /fast-forward|diverging|Not possible/i);
    await assert.rejects(extra.operations.pullWith(b, 'sideways'), /ff-only, merge or rebase/);

    // Rebase: the local commit goes on top, no merge commit.
    await extra.operations.pullWith(b, 'rebase');
    assert.deepStrictEqual(git(b, 'log', '--format=%s').split('\n'), ['local work', 'remote work', 'base']);
    assert.strictEqual(git(b, 'rev-list', '--merges', '--count', 'HEAD'), '0');

    // Merge: the histories are joined by a merge commit.
    commit(a, 'remote2.txt', 'r2', 'more remote');
    git(a, 'push', '-q');
    commit(b, 'local2.txt', 'l2', 'more local');
    await extra.operations.pullWith(b, 'merge');
    assert.strictEqual(git(b, 'rev-list', '--merges', '--count', 'HEAD'), '1');
    assert.ok(fs.existsSync(path.join(b, 'remote2.txt')) && fs.existsSync(path.join(b, 'local2.txt')));
  } finally { for (const d of [origin, a, b]) fs.rmSync(d, { recursive: true, force: true }); }
});

test('the git service knows the new operations and records the ones that change things', async () => {
  const { createGitService, CHANGES } = require('../src/main/gitservice');
  for (const op of ['init', 'submoduleUpdate', 'bisectStart', 'bisectMark', 'bisectReset', 'pullWith']) assert.ok(CHANGES.has(op), `${op} is audited`);
  const audited = [];
  const dir = tmp();
  try {
    const perform = createGitService({ audit: (e) => audited.push(e), rules: () => [] });
    await perform(dir, 'init');
    assert.deepStrictEqual(audited.map((e) => [e.operation, e.result]), [['init', 'ok']]);
    assert.deepStrictEqual(await perform(dir, 'submodules'), []);
    assert.deepStrictEqual(await perform(dir, 'bisectState'), { active: false });
    assert.strictEqual(audited.length, 1, 'reading is not recorded');
    await assert.rejects(perform(dir, 'bisectMark', 'good'), /./);
    assert.strictEqual(audited.at(-1).result, 'failed');
    const snapshot = await perform(dir, 'snapshot');
    assert.strictEqual(snapshot.operation, '');
  } finally { fs.rmSync(dir, { recursive: true }); }
});
