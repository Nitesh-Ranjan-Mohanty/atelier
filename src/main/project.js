'use strict';
// File access for one opened folder. Every path from the renderer goes through resolve().
const fs = require('node:fs/promises');
const path = require('node:path');
const { execFile } = require('node:child_process');
const { writeAtomic } = require('./store');

const SKIP = new Set(['.git', 'node_modules', 'dist', 'build', 'vendor', 'coverage', '.next', 'target']);
const MAX_FILES = 50000;
const MAX_BYTES = 1024 * 1024;

async function resolve(root, rel) {
  const base = await fs.realpath(root);
  const real = await fs.realpath(path.resolve(base, rel));
  if (real !== base && !real.startsWith(base + path.sep)) throw new Error('Path is outside the opened folder');
  return real;
}

// fsmonitor is forced off: a repository's own config could otherwise make git run a program.
function git(root, args) {
  return new Promise((ok, fail) => {
    execFile('git', ['-c', 'core.fsmonitor=false', '--no-optional-locks', ...args],
      { cwd: root, maxBuffer: 32 * 1024 * 1024, timeout: 15000 },
      (err, out) => (err ? fail(err) : ok(out)));
  });
}

// Where a path would be created, renamed or removed. The last part is not followed, so a
// symlink is acted on itself rather than its target.
async function target(root, rel) {
  const base = await fs.realpath(root);
  const full = path.resolve(base, rel);
  if (full === base) throw new Error('The opened folder itself cannot be changed');
  return path.join(await resolve(base, path.dirname(full)), path.basename(full));
}

const exists = (file) => fs.lstat(file).then(() => true, () => false);

async function entries(root, rel) {
  const found = await fs.readdir(await resolve(root, rel || '.'), { withFileTypes: true });
  return found
    .filter((e) => e.name !== '.git')
    .map((e) => ({ name: e.name, path: rel ? `${rel}/${e.name}` : e.name, dir: e.isDirectory() }))
    .sort((a, b) => Number(b.dir) - Number(a.dir) || a.name.localeCompare(b.name, undefined, { numeric: true }));
}

async function create(root, rel, isDir) {
  const file = await target(root, rel);
  if (isDir) await fs.mkdir(file);
  else await fs.writeFile(file, '', { flag: 'wx' });
}

async function rename(root, from, to) {
  const source = await target(root, from);
  const dest = await target(root, to);
  if (await exists(dest)) throw new Error(`${to} already exists`);
  await fs.rename(source, dest);
}

const letter = (xy) => {
  if (xy === '??') return 'U';
  if (xy === '!!') return 'I';
  if (/U|AA|DD/.test(xy)) return 'C';
  return xy.trim()[0];
};

// Path -> one of M A D R U I C, relative to the opened folder. Empty outside a repository.
async function status(root) {
  try {
    const prefix = (await git(root, ['rev-parse', '--show-prefix'])).trim();
    const out = await git(root, ['status', '--porcelain=v1', '-z', '--untracked-files=all', '--ignored=matching', '--', '.']);
    const result = {};
    const parts = out.split('\0');
    for (let i = 0; i < parts.length; i++) {
      if (!parts[i]) continue;
      const xy = parts[i].slice(0, 2);
      const file = parts[i].slice(3);
      if (/[RC]/.test(xy)) i++; // the next field is the original name
      if (file.startsWith(prefix)) result[file.slice(prefix.length).replace(/\/$/, '')] = letter(xy);
    }
    return result;
  } catch {
    return {};
  }
}

// Current branch name, or '' outside a repository or on a detached commit.
async function branch(root) {
  return git(root, ['symbolic-ref', '--short', '-q', 'HEAD']).then((out) => out.trim(), () => '');
}

// All files, for searching. Honours .gitignore in a repository; useGit is off for untrusted folders.
async function list(root, useGit = true) {
  try {
    if (!useGit) return walk(root);
    const out = await git(root, ['ls-files', '-z', '--cached', '--others', '--exclude-standard']);
    return [...new Set(out.split('\0').filter(Boolean))].slice(0, MAX_FILES).sort();
  } catch {
    return walk(root);
  }
}

async function walk(root) {
  const files = [];
  const queue = [''];
  while (queue.length && files.length < MAX_FILES) {
    const dir = queue.shift();
    let entries;
    try {
      entries = await fs.readdir(path.join(root, dir), { withFileTypes: true });
    } catch {
      continue;
    }
    for (const e of entries) {
      const rel = dir ? `${dir}/${e.name}` : e.name;
      if (e.isDirectory()) {
        if (!SKIP.has(e.name)) queue.push(rel);
      } else if (e.isFile() && files.length < MAX_FILES) {
        files.push(rel);
      }
    }
  }
  return files.sort();
}

async function read(root, rel) {
  const file = await resolve(root, rel);
  const stat = await fs.stat(file);
  if (stat.size > MAX_BYTES) throw new Error('File is larger than 1 MB');
  const buf = await fs.readFile(file);
  if (buf.includes(0)) throw new Error('Binary file');
  return { text: buf.toString('utf8'), mtime: stat.mtimeMs };
}

// Refuses to overwrite a file that changed on disk since it was read, unless mtime is null.
async function write(root, rel, text, mtime) {
  const file = await resolve(root, rel);
  const stat = await fs.stat(file);
  if (mtime !== null && stat.mtimeMs !== mtime) return { conflict: true };
  await writeAtomic(file, text, stat.mode);
  return { mtime: (await fs.stat(file)).mtimeMs };
}

async function mtime(root, rel) {
  try {
    return (await fs.stat(await resolve(root, rel))).mtimeMs;
  } catch {
    return null;
  }
}

module.exports = { resolve, target, entries, create, rename, status, branch, list, read, write, mtime };
