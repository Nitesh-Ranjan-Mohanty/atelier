'use strict';
// More of git: starting a repository, cloning one, submodules, bisecting to find the commit that broke
// something, and pulling with a merge or a rebase. Everything goes through gitcore, so values from the
// interface are checked before git sees them, and nothing here reads a password prompt.
const fs = require('node:fs/promises');
const path = require('node:path');
const { run, quiet, inside, resolve } = require('./gitcore');

// ---- a new repository ----
async function init(root) {
  if (await quiet(root, ['rev-parse', '--git-dir'])) throw new Error('This folder is already inside a git repository');
  await run(root, ['init']);
}

// ---- cloning ----
const exists = (file) => fs.access(file).then(() => true, () => false);

/** An address git may be asked to clone: https, ssh or git://, an scp-style user@host:path, or a local path. */
function checkAddress(value) {
  const url = String(value ?? '').trim();
  // eslint-disable-next-line no-control-regex
  if (!url || url.length > 500 || url.startsWith('-') || /[\s\u0000-\u001f]/.test(url)) throw new Error('That is not a repository address');
  if (/^(?:https|ssh|git):\/\/[^/\s]+\/.+/.test(url)) return url;
  if (/^[\w.-]+@[\w.-]+:\/?[^\s]+$/.test(url)) return url;
  if (path.isAbsolute(url)) return url;
  throw new Error('Use an https://, ssh:// or git@host:owner/repo address, or the path of a repository on this computer');
}

/** The folder name a repository would get, from its address: https://host/a/b.git -> b. */
function folderName(address) {
  const last = address.replace(/\/+$/, '').split(/[/:]/).pop() ?? '';
  return last.replace(/\.git$/, '');
}

/**
 * Clones into a new folder inside `parent` and returns its path. Does not wait for a password, never
 * follows a transport other than https, ssh, git and local paths, and refuses a name that already exists.
 */
async function clone(address, parent, name) {
  const url = checkAddress(address);
  if (!path.isAbsolute(String(parent))) throw new Error('Choose a folder to clone into');
  if (!(await fs.stat(parent).then((s) => s.isDirectory(), () => false))) throw new Error('The folder to clone into does not exist');
  const folder = String(name || folderName(url));
  if (!/^[\w][\w.-]*$/.test(folder)) throw new Error('Choose a plain folder name, such as the repository\'s own name');
  const dest = path.join(parent, folder);
  if (await exists(dest)) throw new Error(`${dest} already exists`);
  await run(parent, ['clone', '--', url, folder], undefined, { GIT_ALLOW_PROTOCOL: 'https:ssh:git:file' }, { timeout: 15 * 60 * 1000 });
  return dest;
}

// ---- submodules ----
const STATES = { ' ': 'ok', '-': 'uninitialized', '+': 'modified', U: 'conflict' };

async function submodules(root) {
  if (!(await exists(path.join(root, '.gitmodules')))) return [];
  // Not trimmed: the first character of a line is its state, and a space means all is well.
  const status = await run(root, ['submodule', 'status', '--recursive']).catch(() => '');
  const urls = new Map(); // path -> address
  const names = new Map(); // name -> path
  const config = await quiet(root, ['config', '-f', '.gitmodules', '--get-regexp', '^submodule\\..*\\.(path|url)$']);
  for (const line of config.split('\n')) {
    const m = /^submodule\.(.+)\.(path|url) (.*)$/.exec(line);
    if (!m) continue;
    if (m[2] === 'path') names.set(m[1], m[3]);
    else urls.set(m[1], m[3]);
  }
  const byPath = new Map([...names].map(([name, p]) => [p, urls.get(name) ?? '']));
  const out = [];
  for (const line of status.split('\n')) {
    const m = /^([ +\-U])([0-9a-f]{7,64}) (.+?)(?: \((.*)\))?$/.exec(line);
    if (m) out.push({ path: m[3], commit: m[2], state: STATES[m[1]], describe: m[4] ?? '', url: byPath.get(m[3]) ?? '' });
  }
  return out;
}

// Fetches and checks out what the project records, for one submodule or all. Reaches the network.
async function submoduleUpdate(root, rel) {
  const target = rel ? ['--', inside(root, rel)] : [];
  return run(root, ['-c', 'protocol.ext.allow=never', 'submodule', 'update', '--init', '--recursive', ...target], undefined, undefined, { timeout: 10 * 60 * 1000 });
}

// ---- bisect ----
const gitDir = (root) => quiet(root, ['rev-parse', '--absolute-git-dir']);

async function bisectState(root) {
  const dir = await gitDir(root);
  if (!dir || !(await exists(path.join(dir, 'BISECT_LOG')))) return { active: false };
  const head = await quiet(root, ['rev-parse', '-q', '--verify', 'HEAD']);
  const bad = await quiet(root, ['rev-parse', '-q', '--verify', 'refs/bisect/bad']);
  const good = (await quiet(root, ['for-each-ref', '--format=%(objectname)', 'refs/bisect/good-*'])).split('\n').filter(Boolean);
  const candidates = bad && good.length ? Number(await quiet(root, ['rev-list', '--count', bad, '--not', ...good])) || 0 : 0;
  const done = !!bad && good.length > 0 && candidates === 1;
  return {
    active: true,
    head,
    subject: head ? await quiet(root, ['log', '-1', '--format=%s', head]) : '',
    bad,
    good,
    candidates,
    steps: candidates > 1 ? Math.ceil(Math.log2(candidates)) : 0, // how many more to test, roughly
    done,
    culprit: done ? bad : '',
    culpritSubject: done ? await quiet(root, ['log', '-1', '--format=%s', bad]) : '',
    log: (await quiet(root, ['bisect', 'log'])).split('\n').filter((l) => l && !l.startsWith('#')).slice(-40),
  };
}

async function bisectStart(root, bad, good) {
  // Bisecting checks commits out, so it must not meet changes of yours on the way.
  if (await quiet(root, ['status', '--porcelain', '-uno'])) throw new Error('Commit or stash your changes before bisecting');
  const badId = await resolve(root, bad || 'HEAD');
  const goodId = await resolve(root, good);
  if (badId === goodId) throw new Error('The good and the bad commit are the same');
  return run(root, ['bisect', 'start', badId, goodId]);
}

async function bisectMark(root, verdict) {
  if (!['good', 'bad', 'skip'].includes(verdict)) throw new Error('Mark a commit good, bad or skip');
  const output = await run(root, ['bisect', verdict]);
  return { output: output.trim(), culprit: /^([0-9a-f]{40}) is the first bad commit/m.exec(output)?.[1] ?? '' };
}

const bisectReset = (root) => run(root, ['bisect', 'reset']);

// ---- pull ----
const PULLS = { 'ff-only': ['pull', '--ff-only'], merge: ['pull', '--no-rebase', '--no-edit'], rebase: ['pull', '--rebase'] };
async function pullWith(root, mode) {
  if (!Object.hasOwn(PULLS, mode)) throw new Error('Pull with ff-only, merge or rebase');
  return run(root, PULLS[mode]);
}

const operations = { init, submodules, submoduleUpdate, bisectState, bisectStart, bisectMark, bisectReset, pullWith };
module.exports = { operations, clone, checkAddress, folderName };
