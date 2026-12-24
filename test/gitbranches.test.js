'use strict';
// Renaming, publishing, following, deleting from the remote, detaching: with real repositories and a real (local) remote.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const { createGitService } = require('../src/main/gitservice');

const git = (cwd, ...args) => execFileSync('git', ['-c', 'user.name=T', '-c', 'user.email=t@example.com', '-c', 'init.defaultBranch=main', ...args], { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();

async function repo() {
  const tmp = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'ce-gitbranches-')));
  const remote = path.join(tmp, 'remote.git');
  const root = path.join(tmp, 'work');
  await fs.mkdir(root);
  git(tmp, 'init', '--bare', remote);
  git(root, 'init');
  await fs.writeFile(path.join(root, 'a.txt'), 'a\n');
  git(root, 'add', '.');
  git(root, 'commit', '-m', 'first');
  git(root, 'remote', 'add', 'origin', remote);
  git(root, 'tag', 'v1');
  const entries = [];
  const service = createGitService({ audit: (e) => entries.push(e), rules: () => ['main', 'release/*'] });
  return { tmp, root, remote, entries, run: (op, ...args) => service(root, op, ...args) };
}

test('a branch is published to the remote and followed, renamed, pointed at another branch, and deleted from the remote', async () => {
  const { root, remote, entries, run } = await repo();
  git(root, 'switch', '-c', 'feature');
  assert.strictEqual(git(root, 'branch', '--format=%(upstream)', '--list', 'feature'), '', 'no upstream yet');
  await run('publishBranch');
  assert.strictEqual(git(root, 'rev-parse', '--abbrev-ref', 'feature@{upstream}'), 'origin/feature');
  assert.match(git(remote, 'branch', '--list', 'feature'), /feature/);
  assert.deepStrictEqual(await run('remotes'), ['origin']);

  await run('renameBranch', 'feature', 'feature-2');
  assert.strictEqual(git(root, 'symbolic-ref', '--short', 'HEAD'), 'feature-2');
  await assert.rejects(run('renameBranch', 'feature-2', '-bad'), /Not a valid name/);
  await assert.rejects(run('renameBranch', 'feature-2', 'has space'), /is not a valid name/);

  await run('unsetUpstream', 'feature-2');
  assert.throws(() => git(root, 'config', '--get', 'branch.feature-2.merge'), 'nothing is followed any more');
  await assert.rejects(run('setUpstream', 'feature-2', 'origin/nope'), /There is no remote branch origin\/nope/);
  await assert.rejects(run('setUpstream', 'feature-2', '--evil/x'), /Name a remote branch/);
  await assert.rejects(run('setUpstream', 'feature-2', 'nothing'), /Name a remote branch/);
  await run('setUpstream', 'feature-2', 'origin/feature');
  assert.strictEqual(git(root, 'rev-parse', '--abbrev-ref', 'feature-2@{upstream}'), 'origin/feature');

  await assert.rejects(run('deleteRemoteBranch', 'elsewhere', 'feature'), /There is no remote called "elsewhere"/);
  await assert.rejects(run('deleteRemoteBranch', 'origin', '--all'), /Not a valid name/);
  await run('deleteRemoteBranch', 'origin', 'feature');
  assert.strictEqual(git(remote, 'branch', '--list', 'feature'), '');

  // Each change is in the audit log, and a read is not.
  assert.deepStrictEqual(entries.map((e) => [e.operation, e.result]).filter(([op]) => /Branch|Upstream/.test(op)).slice(0, 3), [['publishBranch', 'ok'], ['renameBranch', 'ok'], ['renameBranch', 'failed']]);
  assert.ok(!entries.some((e) => e.operation === 'remotes'));
});

test('protected branches are not renamed or deleted from the remote; a commit can be looked at with no branch', async () => {
  const { root, run } = await repo();
  await assert.rejects(run('renameBranch', 'main', 'primary'), /"main" is protected/);
  await run('publishBranch'); // main is published; publishing is not a rewrite
  await assert.rejects(run('deleteRemoteBranch', 'origin', 'main'), /"main" is protected/);
  git(root, 'branch', 'release/1.0');
  await assert.rejects(run('renameBranch', 'release/1.0', 'release/1.1'), /protected/);
  await run('checkoutDetached', 'v1');
  assert.throws(() => git(root, 'symbolic-ref', '-q', 'HEAD'), 'HEAD is detached');
  assert.strictEqual(git(root, 'describe', '--tags', '--exact-match'), 'v1');
  await assert.rejects(run('publishBranch'), /Switch to a branch first/);
  await assert.rejects(run('checkoutDetached', '--force'), /Not a valid name/);
});

test('publishing with no remote says so, and with several remotes the one asked for is used', async () => {
  const { tmp, root, run } = await repo();
  git(root, 'remote', 'remove', 'origin');
  await assert.rejects(run('publishBranch'), /no remote/);
  assert.strictEqual(await run('autoFetch'), false, 'nothing to fetch from');
  const second = path.join(tmp, 'second.git');
  git(tmp, 'init', '--bare', second);
  git(root, 'remote', 'add', 'backup', second);
  git(root, 'switch', '-c', 'topic');
  await run('publishBranch', 'backup');
  assert.strictEqual(git(root, 'rev-parse', '--abbrev-ref', 'topic@{upstream}'), 'backup/topic');
  assert.strictEqual(await run('autoFetch'), true);
});
