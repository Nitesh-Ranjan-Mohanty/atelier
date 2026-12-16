'use strict';
// The larger git tools: graph search, comparing, worktrees, interactive rebase, composing commits,
// patches, history statistics and recovery.
const path = require('node:path');
const fs = require('node:fs/promises');
const crypto = require('node:crypto');
const git = require('./git');
const { parseHunks, applyLines } = require('./patch');
const { run, quiet, inside, hash, refName, resolve } = require('./gitcore');

const FIELDS = '%H%x1f%P%x1f%an%x1f%ae%x1f%at%x1f%D%x1f%s%x1e';
const parseLog = (out) => out.split('\x1e').map((r) => r.replace(/^\n/, '')).filter(Boolean).map((record) => {
  const [id, parents, author, email, time, refs, subject] = record.split('\x1f');
  return { hash: id, parents: parents ? parents.split(' ') : [], author, email, time: Number(time) * 1000, refs: refs ? refs.split(', ') : [], subject };
});
const gitDir = async (root) => (await run(root, ['rev-parse', '--absolute-git-dir'])).trim();
const topLevel = async (root) => (await run(root, ['rev-parse', '--show-toplevel'])).trim();
const born = async (root) => !!(await quiet(root, ['rev-parse', '-q', '--verify', 'HEAD']));

// ---- graph ----
// scope: '' for everything, 'HEAD', or a branch name.
async function graph(root, { limit = 1000, skip = 0, scope = '' } = {}) {
  if (!(await born(root))) return [];
  const which = scope ? [await resolve(root, scope)] : ['--branches', '--remotes', '--tags', 'HEAD'];
  return parseLog(await run(root, ['log', '--topo-order', `--format=${FIELDS}`, `--max-count=${Math.min(limit, 5000)}`, `--skip=${Math.max(0, skip)}`, ...which, '--']));
}

// "author:ana file:src/*.go after:2026-01-01 change:TODO fix login" -> git log arguments.
function parseSearch(text) {
  const args = [];
  const files = [];
  const words = [];
  for (const [, key, quoted, bare, plainQuoted, plain] of text.matchAll(/(?:(\w+):(?:"([^"]*)"|(\S+)))|"([^"]*)"|(\S+)/g)) {
    const value = quoted ?? bare;
    if (key === 'author') args.push(`--author=${value}`);
    else if (key === 'message') args.push(`--grep=${value}`);
    else if (key === 'change') args.push(`-G${value}`);
    else if (key === 'after' || key === 'since') args.push(`--since=${value}`);
    else if (key === 'before' || key === 'until') args.push(`--until=${value}`);
    else if (key === 'file') files.push(value.includes('*') ? `:(glob)${value.includes('/') ? value : `**/${value}`}` : `:(icase)*${value}*`);
    else if (key === 'commit') words.push(value);
    else words.push(key ? `${key}:${value}` : plainQuoted ?? plain);
  }
  return { args, files, words };
}

async function searchCommits(root, text) {
  const { args, files, words } = parseSearch(text);
  if (!args.length && !files.length && !words.length) return [];
  if (words.length === 1 && /^[0-9a-f]{7,40}$/.test(words[0])) {
    const id = await resolve(root, words[0]).catch(() => null);
    if (id) return parseLog(await run(root, ['log', '-1', `--format=${FIELDS}`, id, '--']));
  }
  if (words.length) args.push('--fixed-strings', `--grep=${words.join(' ')}`);
  return parseLog(await run(root, ['log', '--regexp-ignore-case', '--all-match', '--max-count=500', `--format=${FIELDS}`,
    ...args, '--branches', '--remotes', '--tags', 'HEAD', '--', ...files]));
}

// Lines added and removed, for the commits on screen.
async function stats(root, ids) {
  const list = ids.slice(0, 200).map(hash);
  if (!list.length) return {};
  const out = await run(root, ['log', '--no-walk=unsorted', '--diff-merges=first-parent', '--numstat', '--format=%x1e%H', ...list, '--']);
  const result = {};
  for (const block of out.split('\x1e').filter(Boolean)) {
    const [id, ...lines] = block.split('\n').filter(Boolean);
    const sum = { files: 0, added: 0, removed: 0 };
    for (const line of lines) {
      const [added, removed] = line.split('\t');
      sum.files++;
      sum.added += Number(added) || 0;
      sum.removed += Number(removed) || 0;
    }
    result[id] = sum;
  }
  return result;
}

const SIGNATURES = { G: 'Good signature', U: 'Good signature, unknown trust', X: 'Signature expired', Y: 'Signed with an expired key', R: 'Signed with a revoked key', B: 'BAD signature', E: 'Signature cannot be checked here' };
async function signature(root, id) {
  const [code, signer] = (await quiet(root, ['show', '-s', '--format=%G?%x1f%GS', hash(id)])).split('\x1f');
  return SIGNATURES[code] ? { code, text: SIGNATURES[code], signer } : null;
}

// ---- compare ----
// from/to are names; to may be '' for the working files. With mergeBase, only what "to" added.
async function compare(root, from, to, { mergeBase = true } = {}) {
  const a = await resolve(root, from);
  const b = to ? await resolve(root, to) : await resolve(root, 'HEAD');
  const base = mergeBase ? (await quiet(root, ['merge-base', a, b])) || a : a;
  const side = async (range) => parseLog(await run(root, ['log', `--format=${FIELDS}`, '--max-count=500', range, '--']));
  const [ahead, behind] = [await side(`${a}..${b}`), await side(`${b}..${a}`)];
  const range = to ? [base, b] : [base];
  const raw = (await run(root, ['diff', '--numstat', '-z', '--no-renames', '--relative', ...range, '--'])).split('\0').filter(Boolean);
  const names = (await run(root, ['diff', '--name-status', '-z', '--no-renames', '--relative', ...range, '--'])).split('\0');
  const status = new Map();
  for (let i = 0; i + 1 < names.length; i += 2) status.set(names[i + 1], names[i][0]);
  const files = raw.map((line) => {
    const [added, removed, file] = line.split('\t');
    return { path: file, added: Number(added) || 0, removed: Number(removed) || 0, binary: added === '-', status: status.get(file) ?? 'M' };
  });
  return { from: base, to: to ? b : '', ahead, behind, files };
}
// Both sides of one file between two commits; to '' is the file on disk.
async function between(root, from, to, rel) {
  const spec = inside(root, rel);
  const show = (id) => run(root, ['show', `${hash(id)}:${spec}`]).catch(() => '');
  return { before: await show(from), after: to ? await show(to) : (await git.versions(root, rel, 'unstaged')).after };
}

// ---- worktrees ----
async function worktrees(root) {
  const here = await topLevel(root);
  const out = await run(root, ['worktree', 'list', '--porcelain', '-z']);
  const list = out.split('\0\0').filter((b) => b.trim()).map((block, index) => {
    const item = { path: '', head: '', branch: '', main: index === 0, locked: false, missing: false, current: false };
    for (const line of block.split('\0')) {
      const [key, ...rest] = line.split(' ');
      const value = rest.join(' ');
      if (key === 'worktree') item.path = value;
      else if (key === 'HEAD') item.head = value;
      else if (key === 'branch') item.branch = value.replace('refs/heads/', '');
      else if (key === 'locked') item.locked = true;
      else if (key === 'prunable') item.missing = true;
    }
    item.current = path.resolve(item.path) === path.resolve(here);
    return item;
  });
  // How many uncommitted changes each holds, so nobody removes one by mistake.
  await Promise.all(list.map(async (w) => {
    w.changes = w.missing ? 0 : (await quiet(w.path, ['status', '--porcelain', '--untracked-files=normal'])).split('\n').filter(Boolean).length;
  }));
  return list;
}
async function known(root, dir) {
  const found = (await worktrees(root)).find((w) => w.path === dir);
  if (!found) throw new Error('Not a worktree of this repository');
  return found;
}
// Beside the repository: <repo>-worktrees/<branch>.
async function worktreeAdd(root, branch, { create = false, from = '' } = {}) {
  await refName(root, branch);
  const main = (await worktrees(root))[0].path;
  const dir = path.join(path.dirname(main), `${path.basename(main)}-worktrees`, branch.replace(/[^\w.-]+/g, '-'));
  if (create) await run(root, ['worktree', 'add', '-b', branch, dir, ...(from ? [await resolve(root, from)] : [])]);
  else {
    const isLocal = await quiet(root, ['rev-parse', '-q', '--verify', `refs/heads/${branch}`]);
    if (isLocal) await run(root, ['worktree', 'add', dir, branch]);
    else await run(root, ['worktree', 'add', '--track', '-b', branch.slice(branch.indexOf('/') + 1), dir, branch]);
  }
  return dir;
}
async function worktreeRemove(root, dir, force = false) {
  const item = await known(root, dir);
  if (item.main || item.current) throw new Error('This worktree cannot be removed');
  if (item.missing) return run(root, ['worktree', 'prune']);
  return run(root, ['worktree', 'remove', ...(force ? ['--force'] : []), item.path]);
}
async function worktreeLock(root, dir, lock) {
  return run(root, ['worktree', lock ? 'lock' : 'unlock', (await known(root, dir)).path]);
}

// ---- interactive rebase ----
// The commits after base on this branch, oldest first. Merges cannot be reordered here.
async function rebasePlan(root, base) {
  const from = await resolve(root, base);
  await run(root, ['merge-base', '--is-ancestor', from, 'HEAD']).catch(() => { throw new Error('That commit is not part of the current branch'); });
  const commits = parseLog(await run(root, ['log', '--reverse', '--topo-order', `--format=${FIELDS}`, '--max-count=501', `${from}..HEAD`, '--']));
  if (commits.length > 500) throw new Error('More than 500 commits; choose a closer starting point');
  if (commits.some((c) => c.parents.length > 1)) throw new Error('There is a merge commit in that range. Choose a point after it');
  const upstream = await quiet(root, ['rev-parse', '-q', '--verify', '@{upstream}']);
  const pushed = new Set(upstream ? (await quiet(root, ['rev-list', `${from}..${upstream}`])).split('\n') : []);
  const messages = (await run(root, ['log', '--reverse', '--topo-order', '--format=%B%x1e', `${from}..HEAD`, '--'])).split('\x1e').map((m) => m.trim());
  return { base: from, commits: commits.map((c, i) => ({ ...c, message: messages[i], pushed: pushed.has(c.hash) })) };
}

// steps: oldest first, [{ hash, action: pick | reword | squash | fixup | drop, message? }].
async function rebaseRun(root, base, steps) {
  const plan = await rebasePlan(root, base);
  const wanted = steps.map((s) => s.hash);
  if (new Set(wanted).size !== wanted.length || wanted.length !== plan.commits.length || !plan.commits.every((c) => wanted.includes(c.hash))) {
    throw new Error('The branch changed since this plan was made. Open it again');
  }
  if (await quiet(root, ['status', '--porcelain', '--untracked-files=no'])) throw new Error('Commit or stash your changes first');
  const original = new Map(plan.commits.map((c) => [c.hash, c.message]));
  // Kept until the next rebase: a conflict can stop this one halfway.
  const dir = path.join(await gitDir(root), 'atelier-rebase');
  await fs.rm(dir, { recursive: true, force: true });
  await fs.mkdir(dir, { recursive: true });
  const quote = (file) => `'${file.split(path.sep).join('/').replaceAll("'", `'\\''`)}'`;

  const todo = [];
  let message = null; // what the commit being built should say, when that differs from the pick
  let count = 0;
  const finish = async () => {
    if (message === null) return;
    if (!message.trim()) throw new Error('A commit message is empty');
    const file = path.join(dir, `${++count}.txt`);
    await fs.writeFile(file, `${message.trim()}\n`);
    todo.push(`exec git commit --amend -q --cleanup=verbatim -F ${quote(file)}`);
    message = null;
  };
  let text = null; // the message so far, for squashes to add to
  for (const { hash: id, action, message: edited } of steps) {
    hash(id);
    if (action === 'drop') { todo.push(`drop ${id}`); continue; }
    if (action === 'pick' || action === 'reword') {
      await finish();
      todo.push(`pick ${id}`);
      text = action === 'reword' ? String(edited ?? '') : original.get(id);
      if (action === 'reword') message = text;
    } else if (action === 'squash' || action === 'fixup') {
      if (text === null) throw new Error('The first commit cannot be squashed into anything');
      todo.push(`fixup ${id}`);
      if (action === 'squash') message = text = `${text}\n\n${edited ?? original.get(id)}`;
      else if (message !== null) message = text;
    } else throw new Error('Unknown rebase action');
  }
  await finish();
  if (!todo.some((l) => l.startsWith('pick'))) throw new Error('At least one commit must stay');
  const file = path.join(dir, 'todo');
  await fs.writeFile(file, `${todo.join('\n')}\n`);
  return run(root, ['-c', 'rebase.missingCommitsCheck=error', 'rebase', '-i', '--no-autosquash', plan.base], undefined,
    { GIT_SEQUENCE_EDITOR: `cp ${quote(file)}` }, { timeout: 600000 });
}
// After resolving conflicts, for whichever operation stopped.
async function resume(root, operation, skip = false) {
  if (!['merge', 'cherry-pick', 'revert', 'rebase'].includes(operation) || (skip && operation === 'merge')) throw new Error('Nothing to continue');
  return run(root, [operation, skip ? '--skip' : '--continue'], undefined, undefined, { timeout: 600000 });
}
const rebaseOnto = async (root, name) => run(root, ['rebase', await resolve(root, name)], undefined, undefined, { timeout: 600000 });

// ---- parts of files ----
const latin = /** @type {{ encoding: BufferEncoding }} */ ({ encoding: 'latin1' });
const raw = (root, args, input) => run(root, args, input, undefined, latin);
const asText = (s) => Buffer.from(s, 'latin1').toString('utf8');
// Git works in bytes; the interface gets readable text.
const readable = (hunks) => hunks.map((h) => ({ ...h, context: asText(h.context), lines: h.lines.map((l) => ({ ...l, text: asText(l.text) })) }));
const mark = (hunks) => crypto.createHash('sha1').update(JSON.stringify(hunks)).digest('hex');
const DIFF = ['diff', '--no-color', '--no-ext-diff', '--no-textconv', '--no-renames', '-U3'];

async function fileHunks(root, rel, staged) {
  return parseHunks(await raw(root, [...DIFF, ...(staged ? ['--cached'] : []), '--', inside(root, rel)]));
}
// Changes of one file, in hunks, with a mark that detects a later edit.
async function hunks(root, rel, staged = false) {
  const spec = inside(root, rel);
  if (!staged && !(await quiet(root, ['ls-files', '--', spec]))) await run(root, ['add', '--intent-to-add', '--', spec]);
  const list = await fileHunks(root, rel, staged);
  return { hunks: readable(list), mark: mark(list) };
}
async function putIndex(root, rel, content, env) {
  const spec = inside(root, rel);
  const id = (await run(root, ['hash-object', '-w', '--stdin'], content, env, latin)).trim();
  const listed = (await run(root, ['ls-files', '-s', '--full-name', '--', spec], undefined, env)).trim();
  const mode = listed.split(' ')[0] || ((await fs.stat(path.resolve(root, rel))).mode & 0o111 ? '100755' : '100644');
  const full = listed ? listed.slice(listed.indexOf('\t') + 1) : (await run(root, ['rev-parse', '--show-prefix'])).trim() + spec.slice(2);
  await run(root, ['update-index', '--add', '--index-info'], `${mode} ${id}\t${full}\n`, env);
}
// lines: [[hunk, line], …]. Stages them, or with staged takes them back out.
async function stageLines(root, rel, lines, seen, staged = false) {
  const spec = inside(root, rel);
  const list = await fileHunks(root, rel, staged);
  if (mark(list) !== seen) throw new Error('The file changed since these changes were read. Refresh and try again');
  const picked = new Set(lines.map(([h, l]) => `${h}:${l}`));
  const from = await raw(root, ['cat-file', 'blob', `${staged ? 'HEAD' : ''}:${spec}`]).catch(() => '');
  // Unstaging keeps every staged line except the picked ones.
  const content = applyLines(from, list, (h, l) => picked.has(`${h}:${l}`) !== staged);
  await putIndex(root, rel, content);
}

// ---- commit composer ----
// Everything uncommitted, as hunks against the last commit.
async function composeRead(root) {
  if (!(await born(root))) throw new Error('Make a first commit before using the composer');
  const all = await git.changes(root);
  if (all.some((c) => c.conflict)) throw new Error('Resolve the conflicts first');
  const files = [];
  const paths = new Set(all.flatMap((c) => [c.path, ...(c.from && c.index === 'R' ? [c.from] : [])]));
  for (const rel of paths) {
    const tracked = !!(await quiet(root, ['ls-tree', 'HEAD', '--', inside(root, rel)]));
    const exists = await fs.lstat(path.join(root, rel)).catch(() => null);
    if (!tracked && !exists) continue;
    let list = [];
    let whole = !tracked || !exists || !exists.isFile();
    if (!whole) {
      const diff = await raw(root, [...DIFF, 'HEAD', '--', inside(root, rel)]);
      list = parseHunks(diff);
      // Binary files, and changes to the file mode, are committed whole.
      if (!list.length || /^(old|new) mode /m.test(diff)) whole = true;
    }
    if (whole) {
      const text = !tracked && exists?.isFile() && exists.size < 200000 ? await fs.readFile(path.join(root, rel), 'latin1') : '';
      const shown = text && !text.includes('\0') ? text.split('\n').slice(0, 200).map((t) => ({ type: '+', text: t, eol: true })) : [];
      list = [{ oldStart: 0, oldLines: 0, newStart: 1, newLines: shown.length, context: '', lines: shown }];
    }
    files.push({ path: rel, whole, status: !tracked ? 'A' : !exists ? 'D' : 'M', hunks: readable(list), mark: whole ? `${exists?.mtimeMs}:${exists?.size}` : mark(list) });
  }
  return { head: await quiet(root, ['rev-parse', 'HEAD']), files };
}

// commits: [{ message, parts: [{ path, hunk }] }], made in order. Anything unassigned stays
// uncommitted. Hooks run as for any commit.
async function composeCommit(root, head, marks, commits) {
  const now = await composeRead(root);
  if (now.head !== head || now.files.some((f) => marks[f.path] !== f.mark) || Object.keys(marks).length !== now.files.length) {
    throw new Error('Files changed since the composer was opened. Refresh it and try again');
  }
  const files = new Map(now.files.map((f) => [f.path, f]));
  const taken = new Set();
  for (const c of commits) {
    if (!c.message?.trim()) throw new Error('Every commit needs a message');
    if (!c.parts.length) throw new Error('Every commit needs at least one change');
    for (const p of c.parts) {
      const key = `${p.path}\0${p.hunk}`;
      if (!files.get(p.path)?.hunks[p.hunk] || taken.has(key)) throw new Error('A change is missing or used twice');
      taken.add(key);
    }
  }
  const base = new Map();
  const list = new Map();
  for (const f of now.files) {
    if (f.whole) continue;
    base.set(f.path, await raw(root, ['cat-file', 'blob', `${head}:${inside(root, f.path)}`]));
    list.set(f.path, parseHunks(await raw(root, [...DIFF, 'HEAD', '--', inside(root, f.path)])));
  }
  await run(root, ['reset', '-q']); // the composer decides what is staged
  const done = new Map();
  for (const c of commits) {
    for (const rel of new Set(c.parts.map((p) => p.path))) {
      if (files.get(rel).whole) { await run(root, ['add', '-A', '--', inside(root, rel)]); continue; }
      const chosen = done.get(rel) ?? new Set();
      for (const p of c.parts) if (p.path === rel) chosen.add(p.hunk);
      done.set(rel, chosen);
      await putIndex(root, rel, applyLines(base.get(rel), list.get(rel), (h) => chosen.has(h)));
    }
    await run(root, ['commit', '-q', '-m', c.message]);
  }
}

// ---- patches ----
// Commits as a mail patch, or with '' everything uncommitted as a plain one.
async function patchOf(root, id) {
  if (id) return run(root, ['format-patch', '--stdout', '--binary', '-1', hash(id)]);
  const tree = await git.snapshotTree(root);
  return run(root, ['diff', '--binary', 'HEAD', tree]);
}
async function patchApply(root, patch) {
  if (!/^diff --git /m.test(patch)) throw new Error('That is not a git patch');
  const top = await topLevel(root);
  const text = patch.endsWith('\n') ? patch : `${patch}\n`;
  await run(top, ['apply', '--check', '-'], text).catch((err) => { throw new Error(`The patch does not fit: ${err.message}`); });
  await run(top, ['apply', '-'], text);
}

// ---- history statistics ----
// Each commit to a file or folder, with its size. Empty path: the whole repository.
async function timeline(root, rel, { days = 0 } = {}) {
  const stat = rel ? await fs.stat(path.join(root, rel)).catch(() => null) : null;
  const args = ['log', '--max-count=3000', '--no-merges', '--numstat', '--relative', '--format=%x1e%H%x1f%an%x1f%at%x1f%s'];
  if (days) args.push(`--since=${Math.round(days)}.days`);
  if (rel && !stat?.isDirectory()) args.push('--follow');
  const out = await run(root, [...args, 'HEAD', '--', rel ? inside(root, rel) : '.']);
  return out.split('\x1e').filter(Boolean).map((block) => {
    const [head, ...lines] = block.split('\n').filter(Boolean);
    const [id, author, time, subject] = head.split('\x1f');
    const files = lines.map((l) => l.split('\t'));
    return {
      hash: id, author, time: Number(time) * 1000, subject,
      added: files.reduce((n, f) => n + (Number(f[0]) || 0), 0), removed: files.reduce((n, f) => n + (Number(f[1]) || 0), 0),
      files: files.slice(0, 200).map((f) => f[2]),
    };
  });
}
// Releases are tags; lead time is from a commit to the first tag that contains it.
async function releases(root, { days = 90 } = {}) {
  const out = await quiet(root, ['for-each-ref', '--sort=-creatordate', '--merged=HEAD', '--count=200', '--format=%(refname:short)%1f%(creatordate:unix)%1f%(objectname)%1f%(*objectname)', 'refs/tags']);
  const tags = out.split('\n').filter(Boolean).map((l) => {
    const [name, time, id, peeled] = l.split('\x1f');
    return { name, time: Number(time) * 1000, hash: peeled || id };
  });
  const since = Date.now() - days * 86400000;
  const recent = tags.filter((t) => t.time >= since).slice(0, 40);
  const leads = [];
  for (const tag of recent) {
    const before = tags[tags.indexOf(tag) + 1];
    const times = await quiet(root, ['log', '--no-merges', '--max-count=1000', '--format=%at', ...(before ? [`${before.hash}..${tag.hash}`] : [tag.hash]), '--']);
    for (const t of times.split('\n').filter(Boolean)) leads.push(tag.time - Number(t) * 1000);
  }
  leads.sort((a, b) => a - b);
  return { count: tags.filter((t) => t.time >= since).length, leadTime: leads.length ? Math.max(0, leads[Math.floor(leads.length / 2)]) : null, tags: recent.map(({ name, time }) => ({ name, time })) };
}

// ---- recovery ----
// Uncommitted work saved as a commit nobody sees, before something throws it away.
async function backup(root, reason) {
  if (!(await born(root))) return null;
  const tree = await git.snapshotTree(root);
  const head = await quiet(root, ['rev-parse', 'HEAD']);
  if (tree === await quiet(root, ['rev-parse', 'HEAD^{tree}'])) return null;
  const env = { GIT_AUTHOR_NAME: 'Atelier', GIT_AUTHOR_EMAIL: 'atelier@localhost', GIT_COMMITTER_NAME: 'Atelier', GIT_COMMITTER_EMAIL: 'atelier@localhost' };
  const id = (await run(root, ['-c', 'commit.gpgsign=false', 'commit-tree', tree, '-p', head, '-m', reason], undefined, env)).trim();
  await run(root, ['update-ref', `refs/atelier/backups/${Date.now()}-${crypto.randomBytes(2).toString('hex')}`, id]);
  const old = (await quiet(root, ['for-each-ref', '--sort=-refname', '--format=%(refname)', 'refs/atelier/backups'])).split('\n').slice(50);
  for (const ref of old.filter(Boolean)) await run(root, ['update-ref', '-d', ref]);
  return id;
}
async function recovery(root) {
  const saved = (await quiet(root, ['for-each-ref', '--sort=-refname', '--format=%(objectname)%1f%(committerdate:unix)%1f%(subject)', 'refs/atelier/backups']))
    .split('\n').filter(Boolean).map((l) => { const [id, time, subject] = l.split('\x1f'); return { hash: id, time: Number(time) * 1000, subject, kind: 'backup' }; });
  const moves = (await quiet(root, ['log', '-g', '--max-count=60', '--format=%H%x1f%gd%x1f%gs', '--date=unix', 'HEAD', '--']))
    .split('\n').filter(Boolean).map((l) => {
      const [id, at, subject] = l.split('\x1f');
      return { hash: id, time: Number(/\{(\d+)\}/.exec(at)?.[1]) * 1000, subject, kind: 'move' };
    });
  return [...saved, ...moves].sort((a, b) => b.time - a.time);
}
// Brings files back from a backup as uncommitted changes.
async function recoverFiles(root, id) {
  const refs = await quiet(root, ['for-each-ref', '--format=%(objectname)', 'refs/atelier/backups']);
  if (!refs.split('\n').includes(id)) throw new Error('Not a backup');
  await backup(root, 'Before restoring a backup');
  // Only what that backup had changed; other files keep their current content.
  const names = (await run(root, ['diff-tree', '-r', '-z', '--name-only', '--no-renames', '--diff-filter=d', '--relative', `${id}^`, id])).split('\0').filter(Boolean);
  if (names.length) await run(root, ['restore', `--source=${id}`, '--worktree', '--pathspec-from-file=-', '--pathspec-file-nul'], names.map((n) => `:(literal)${n}`).join('\0'));
}

// ---- rules ----
const matches = (name, rules) => rules.some((r) => new RegExp(`^${r.split('*').map((p) => p.replace(/[.+?^${}()|[\]\\]/g, '\\$&')).join('.*')}$`).test(name));
async function pushedAfter(root, target) {
  const upstream = await quiet(root, ['rev-parse', '-q', '--verify', '@{upstream}']);
  if (!upstream) return false;
  // Commits that would leave the branch and that others may already have.
  const leaving = await quiet(root, ['rev-list', '--max-count=5000', `${await resolve(root, target)}..HEAD`]);
  if (!leaving) return false;
  const shared = new Set((await quiet(root, ['rev-list', '--max-count=20000', upstream])).split('\n'));
  return leaving.split('\n').some((id) => shared.has(id));
}
// Throws when a protected branch would lose commits that were already pushed.
async function guardRewrite(root, target, rules) {
  const branch = await quiet(root, ['symbolic-ref', '--short', '-q', 'HEAD']);
  if (branch && matches(branch, rules) && await pushedAfter(root, target)) {
    throw new Error(`"${branch}" is protected: commits that were already pushed cannot be rewritten`);
  }
}
// After a rebase. Refuses if somebody else pushed in the meantime.
async function forcePush(root, rules) {
  const branch = await quiet(root, ['symbolic-ref', '--short', '-q', 'HEAD']);
  if (!branch) throw new Error('Not on a branch');
  if (matches(branch, rules)) throw new Error(`"${branch}" is protected: it cannot be force-pushed`);
  return run(root, ['push', '--force-with-lease', '--force-if-includes']);
}

const operations = {
  graph, searchCommits, stats, signature, compare, between, worktrees, worktreeAdd, worktreeRemove, worktreeLock, rebasePlan, rebaseRun, rebaseOnto,
  resume, hunks, stageLines, composeRead, composeCommit, patchOf, patchApply, timeline, releases, recovery, recoverFiles,
};
module.exports = { operations, backup, guardRewrite, forcePush, matches, parseSearch };
