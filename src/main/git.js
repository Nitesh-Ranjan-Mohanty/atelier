'use strict';
// Source control. Only used on trusted folders: commits and checkouts run the repository's hooks.
const path = require('node:path');
const os = require('node:os');
const crypto = require('node:crypto');
const fs = require('node:fs/promises');
const project = require('./project');
const { run, quiet, inside, hash, refName, stashRef } = require('./gitcore');

async function changes(root) {
  const prefix = (await run(root, ['rev-parse', '--show-prefix'])).trim();
  const parts = (await run(root, ['status', '--porcelain=v1', '-z', '--untracked-files=all', '--', '.'])).split('\0');
  const out = [];
  for (let i = 0; i < parts.length; i++) {
    if (!parts[i]) continue;
    const [index, work] = parts[i];
    const file = parts[i].slice(3);
    const from = /[RC]/.test(index + work) ? parts[++i] : undefined;
    if (file.startsWith(prefix)) {
      out.push({ path: file.slice(prefix.length), from: from?.slice(prefix.length), index, work, conflict: /U|AA|DD/.test(index + work) });
    }
  }
  return out;
}

// What the panel polls. The signature changes whenever history, branches, tags or stashes do.
async function snapshot(root) {
  const list = await changes(root).catch(() => null);
  if (list === null) return null;
  const branch = await quiet(root, ['symbolic-ref', '--short', '-q', 'HEAD']);
  const head = await quiet(root, ['rev-parse', '-q', '--verify', 'HEAD']);
  const upstream = await quiet(root, ['rev-parse', '--abbrev-ref', '--symbolic-full-name', '@{upstream}']);
  const [behind, ahead] = upstream ? (await quiet(root, ['rev-list', '--left-right', '--count', `${upstream}...HEAD`])).split(/\s+/).map(Number) : [0, 0];
  const dir = await quiet(root, ['rev-parse', '--absolute-git-dir']);
  let operation = '';
  for (const [file, name] of [['MERGE_HEAD', 'merge'], ['CHERRY_PICK_HEAD', 'cherry-pick'], ['REVERT_HEAD', 'revert'], ['rebase-merge', 'rebase'], ['rebase-apply', 'rebase'], ['BISECT_LOG', 'bisect']]) {
    if (await fs.lstat(path.join(dir, file)).then(() => true, () => false)) { operation = name; break; }
  }
  const refs = await quiet(root, ['for-each-ref', '--format=%(objectname) %(refname)', 'refs/heads', 'refs/remotes', 'refs/tags']);
  const stashes = await quiet(root, ['stash', 'list', '--format=%H']);
  const trees = await quiet(root, ['worktree', 'list', '--porcelain']);
  return { changes: list, branch, head, upstream, ahead, behind, operation, signature: `${branch}|${head}|${refs}|${stashes}|${trees}` };
}

const FIELDS = '%H%x1f%P%x1f%an%x1f%ae%x1f%at%x1f%D%x1f%s%x1e';
const parseLog = (out) => out.split('\x1e').map((r) => r.replace(/^\n/, '')).filter(Boolean).map((record) => {
  const [id, parents, author, email, time, refs, subject] = record.split('\x1f');
  return { hash: id, parents: parents ? parents.split(' ') : [], author, email, time: Number(time) * 1000, refs: refs ? refs.split(', ') : [], subject };
});

/** @param {string} root @param {{ limit?: number, file?: string }} [options] */
async function log(root, { limit = 100, file } = {}) {
  const args = ['log', `--format=${FIELDS}`, `--max-count=${Math.min(Number(limit) || 100, 2000)}`];
  if (file) args.push('--follow', '--', inside(root, file));
  // A new repository has no HEAD to name yet.
  else args.push('--topo-order', '--branches', '--remotes', '--tags', ...((await born(root)) ? ['HEAD'] : []), '--');
  return parseLog(await run(root, args).catch((err) => { if (/unknown revision|does not have any commits/.test(err.message)) return ''; throw err; }));
}

async function details(root, id) {
  const message = await run(root, ['show', '-s', '--format=%B', hash(id)]);
  // A merge is compared with its first parent.
  const out = await run(root, ['diff-tree', '-r', '-z', '--root', '--no-commit-id', '--name-status', '-M', '--relative', ...await range(root, id)]);
  const parts = out.split('\0');
  const files = [];
  for (let i = 0; i < parts.length && parts[i]; i++) {
    const status = parts[i][0];
    const from = /[RC]/.test(status) ? parts[++i] : undefined;
    files.push({ status, from, path: parts[++i] });
  }
  return { message: message.trim(), files };
}
async function range(root, id) {
  const parent = await quiet(root, ['rev-parse', '-q', '--verify', `${hash(id)}^1`]);
  return parent ? [parent, id] : [id];
}

const show = (root, spec) => run(root, ['show', spec]).catch(() => '');

// The file as it is on disk. Git keeps a symlink as the path it points to, and a nested
// repository is not a file at all, so neither is read through to what is behind it.
async function working(root, rel) {
  let file;
  try {
    file = await project.target(root, rel);
  } catch (err) {
    // A deleted file can leave no folder behind it either.
    if (err.code === 'ENOENT' || err.code === 'ENOTDIR') return '';
    throw err;
  }
  const stat = await fs.lstat(file).catch(() => null);
  if (!stat) return '';
  if (stat.isSymbolicLink()) return fs.readlink(file);
  if (stat.isDirectory()) return '';
  return (await project.read(root, rel)).text;
}

// Both sides of a diff. kind: 'staged', 'unstaged', or a commit id.
async function versions(root, rel, kind = 'unstaged', from = rel) {
  const spec = inside(root, rel);
  const old = inside(root, from);
  if (kind === 'staged') return { before: await show(root, `HEAD:${old}`), after: await show(root, `:0:${spec}`) };
  if (kind === 'unstaged') {
    const tracked = await quiet(root, ['ls-files', '--', spec]);
    return { before: tracked ? await show(root, `:0:${spec}`) : '', after: await working(root, rel) };
  }
  const id = hash(kind);
  return { before: await show(root, `${id}^1:${old}`), after: await show(root, `${id}:${spec}`) };
}

// What git has staged for a file (what is committed, when nothing is staged), for the margin marks in the
// editor. tracked is false for a file git does not know yet.
async function baseText(root, rel) {
  const spec = inside(root, rel);
  const tracked = await quiet(root, ['ls-files', '--', spec]);
  return { tracked: !!tracked, text: tracked ? await show(root, `:0:${spec}`) : '' };
}

// Who last changed each line. contents is the editor's text, so unsaved lines show as such.
async function blame(root, rel, contents) {
  const out = await run(root, ['blame', '--porcelain', '--contents', '-', '--', inside(root, rel)], contents).catch(() => '');
  const commits = {};
  const lines = [];
  let current;
  for (const line of out.split('\n')) {
    const start = /^([0-9a-f]{40,64}) \d+ (\d+)/.exec(line);
    if (start) {
      current = start[1];
      commits[current] ??= {};
      lines[Number(start[2]) - 1] = current;
    } else if (current && line.startsWith('author ')) commits[current].author = line.slice(7);
    else if (current && line.startsWith('author-time ')) commits[current].time = Number(line.slice(12)) * 1000;
    else if (current && line.startsWith('summary ')) commits[current].subject = line.slice(8);
  }
  return { commits, lines };
}

async function branches(root) {
  const out = await run(root, ['for-each-ref', '--format=%(HEAD)%1f%(refname)%1f%(refname:short)%1f%(upstream:short)%1f%(upstream:track,nobracket)%1f%(committerdate:unix)', 'refs/heads', 'refs/remotes']);
  return out.split('\n').filter(Boolean).map((line) => {
    const [head, full, name, upstream, track, time] = line.split('\x1f');
    return { name, current: head === '*', remote: full.startsWith('refs/remotes/'), upstream, track, time: Number(time) * 1000 };
  }).filter((b) => !(b.remote && /\/HEAD$|^[^/]+$/.test(b.name)));
}

async function stashes(root) {
  const out = await run(root, ['stash', 'list', '--format=%H%x1f%at%x1f%gs']);
  return out.split('\n').filter(Boolean).map((line, index) => {
    const [id, time, subject] = line.split('\x1f');
    return { index, hash: id, time: Number(time) * 1000, subject };
  });
}

const tags = async (root) => (await run(root, ['tag', '--sort=-creatordate'])).split('\n').filter(Boolean);

const stage = async (root, rel) => run(root, ['add', '-A', '--', inside(root, rel)]);
const stageAll = async (root) => run(root, ['add', '-A', '--', '.']);

const born = async (root) => !!(await quiet(root, ['rev-parse', '-q', '--verify', 'HEAD']));
async function unstage(root, rel) {
  const spec = inside(root, rel);
  return run(root, (await born(root)) ? ['restore', '--staged', '--', spec] : ['rm', '--cached', '-r', '-q', '--', spec]);
}
const unstageAll = (root) => unstage(root, '.').catch(() => run(root, ['reset', '-q']));

// Throws away unstaged edits to a tracked file. Untracked files are trashed by the caller.
const restore = async (root, rel) => run(root, ['restore', '--worktree', '--', inside(root, rel)]);

async function commit(root, message, { amend = false, all = false } = {}) {
  if (!message.trim() && !amend) throw new Error('Write a commit message first');
  if (all) await stageAll(root);
  const args = ['commit', '-q'];
  if (amend) args.push('--amend');
  args.push(...(message.trim() ? ['-m', message] : ['--no-edit']));
  await run(root, args);
}

const fetch = (root) => run(root, ['fetch', '--all', '--prune']);
// Fast-forward only: a pull never creates a merge or rewrites anything on its own.
const pull = (root) => run(root, ['pull', '--ff-only']);
async function push(root) {
  if (await quiet(root, ['rev-parse', '--abbrev-ref', '--symbolic-full-name', '@{upstream}'])) return run(root, ['push']);
  const remote = (await quiet(root, ['remote'])).split('\n')[0];
  if (!remote) throw new Error('This repository has no remote');
  return run(root, ['push', '-u', remote, 'HEAD']);
}

async function switchBranch(root, name, { remote = false } = {}) {
  await refName(root, name);
  if (!remote) return run(root, ['switch', name]);
  return run(root, ['switch', '--track', name]).catch((err) => {
    if (!/already exists/.test(err.message)) throw err;
    return run(root, ['switch', name.slice(name.indexOf('/') + 1)]);
  });
}
const createBranch = async (root, name, at) => run(root, ['switch', '-c', await refName(root, name), ...(at ? [hash(at)] : [])]);
// Without force, git refuses to delete a branch whose commits are not merged.
const deleteBranch = async (root, name, force) => run(root, ['branch', force ? '-D' : '-d', await refName(root, name)]);
const merge = async (root, name) => run(root, ['merge', '--no-edit', await refName(root, name)]);
const createTag = async (root, name, at) => run(root, ['tag', await refName(root, name), ...(at ? [hash(at)] : [])]);
const deleteTag = async (root, name) => run(root, ['tag', '-d', await refName(root, name)]);

const checkout = async (root, id) => run(root, ['switch', '--detach', hash(id)]);
const cherryPick = async (root, id) => run(root, ['cherry-pick', hash(id)]);
const revert = async (root, id) => run(root, ['revert', '--no-edit', hash(id)]);
const reset = async (root, id, mode) => {
  if (!['soft', 'mixed', 'hard'].includes(mode)) throw new Error('Unknown reset mode');
  return run(root, ['reset', `--${mode}`, hash(id)]);
};
// The working files as a git tree, untracked ones included, ignored ones not. It is built in a
// throwaway index, so the real index, branches and files are left alone.
async function snapshotTree(root) {
  const dir = (await run(root, ['rev-parse', '--absolute-git-dir'])).trim();
  const temp = path.join(os.tmpdir(), `ce-index-${crypto.randomBytes(8).toString('hex')}`);
  try {
    const real = path.join(dir, 'index');
    const stat = await fs.stat(real).catch(() => null);
    if (stat) {
      await fs.copyFile(real, temp);
      // Keep its time, or git could miss a change made in the same instant.
      await fs.utimes(temp, stat.atime, stat.mtime);
    }
    const env = { GIT_INDEX_FILE: temp };
    await run(root, ['add', '-A', '--', '.'], undefined, env);
    return (await run(root, ['write-tree'], undefined, env)).trim();
  } finally {
    await fs.rm(temp, { force: true });
  }
}

// Files that differ now from the snapshot.
async function followChanges(root, base) {
  const now = await snapshotTree(root);
  const parts = (await run(root, ['diff-tree', '-r', '-z', '--name-status', '--no-renames', '--relative', hash(base), now])).split('\0');
  const out = [];
  for (let i = 0; i + 1 < parts.length; i += 2) out.push({ status: parts[i], path: parts[i + 1] });
  return out;
}

// The file as it was in the snapshot, or null if it did not exist.
const followBefore = async (root, base, rel) =>
  run(root, ['cat-file', '--filters', `${hash(base)}:${inside(root, rel)}`]).catch(() => null);

// Puts a file back as it was in the snapshot, without touching the index.
const followRestore = async (root, base, rel) => run(root, ['restore', `--source=${hash(base)}`, '--worktree', '--', inside(root, rel)]);

async function abort(root, operation) {
  if (!['merge', 'cherry-pick', 'revert', 'rebase'].includes(operation)) throw new Error('Nothing to abort');
  return run(root, [operation, '--abort']);
}

const stashSave = async (root, message) => run(root, ['stash', 'push', '--include-untracked', ...(message ? ['-m', message] : [])]);
const stashApply = async (root, n) => run(root, ['stash', 'apply', stashRef(n)]);
const stashPop = async (root, n) => run(root, ['stash', 'pop', stashRef(n)]);
const stashDrop = async (root, n) => run(root, ['stash', 'drop', stashRef(n)]);

module.exports = {
  changes, snapshot, log, details, versions, baseText, blame, branches, stashes, tags, stage, stageAll, unstage, unstageAll, restore, commit,
  fetch, pull, push, switchBranch, createBranch, deleteBranch, merge, createTag, deleteTag, checkout, cherryPick, revert, reset,
  abort, snapshotTree, followChanges, followBefore, followRestore, stashSave, stashApply, stashPop, stashDrop,
};
