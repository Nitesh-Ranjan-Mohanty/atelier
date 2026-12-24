'use strict';
// Branch work beyond creating, switching and deleting: renaming, publishing to a remote, choosing what a branch follows,
// deleting one from the remote, looking at a commit without a branch, and fetching in the background.
const { run, quiet, refName } = require('./gitcore');

const remotesOf = async (root) => (await quiet(root, ['remote'])).split('\n').filter(Boolean);

async function remoteName(root, name) {
  if (typeof name !== 'string' || !(await remotesOf(root)).includes(name)) throw new Error(`There is no remote called "${String(name).slice(0, 60)}"`);
  return name;
}

const renameBranch = async (root, from, to) => run(root, ['branch', '-m', await refName(root, from), await refName(root, to)]);

/** A branch (the one in front, unless one is named) goes to the remote, which it then follows. A repository with several remotes names one. */
async function publishBranch(root, remote, name) {
  const branch = name ?? await quiet(root, ['symbolic-ref', '--short', '-q', 'HEAD']);
  if (!branch) throw new Error('Switch to a branch first; a commit with no branch cannot be published');
  const list = await remotesOf(root);
  if (!list.length) throw new Error('This repository has no remote');
  const to = remote ? await remoteName(root, remote) : list.includes('origin') ? 'origin' : list[0];
  return run(root, ['push', '-u', to, await refName(root, branch)]);
}

async function setUpstream(root, branch, upstream) {
  await refName(root, branch);
  if (typeof upstream !== 'string' || !/^[^\s-][^\s]*\/[^\s]+$/.test(upstream)) throw new Error('Name a remote branch, such as origin/main');
  await run(root, ['rev-parse', '--verify', '--quiet', `refs/remotes/${upstream}`]).catch(() => { throw new Error(`There is no remote branch ${upstream}. Fetch first`); });
  return run(root, ['branch', `--set-upstream-to=${upstream}`, branch]);
}

const unsetUpstream = async (root, branch) => run(root, ['branch', '--unset-upstream', await refName(root, branch)]);

const deleteRemoteBranch = async (root, remote, branch) => run(root, ['push', await remoteName(root, remote), '--delete', await refName(root, branch)]);

// A branch, a tag or a commit, looked at without moving any branch.
const checkoutDetached = async (root, ref) => run(root, ['switch', '--detach', await refName(root, ref)]);

const remotes = (root) => remotesOf(root);

/** What the editor does every few minutes when asked to: bring in what the remotes have, change nothing else. */
const autoFetch = async (root) => {
  if (!(await remotesOf(root)).length) return false;
  await run(root, ['fetch', '--all', '--prune'], undefined, undefined, { timeout: 60000 });
  return true;
};

const operations = { renameBranch, publishBranch, setUpstream, unsetUpstream, deleteRemoteBranch, checkoutDetached, remotes, autoFetch };
module.exports = { operations };
