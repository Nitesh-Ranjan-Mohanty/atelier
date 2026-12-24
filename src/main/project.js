'use strict';
// File access for one opened folder. Every path from the renderer goes through resolve().
const fs = require('node:fs/promises');
const path = require('node:path');
const { execFile } = require('node:child_process');
const { writeAtomic } = require('./store');
const encoding = require('./encoding');

const SKIP = new Set(['.git', 'node_modules', 'dist', 'build', 'vendor', 'coverage', '.next', 'target']);
const MAX_FILES = 50000;
const MAX_BYTES = 1024 * 1024;
const EDITOR_BYTES = 8 * 1024 * 1024; // what the editor will open; above MAX_BYTES it opens as a large file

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

// Makes the folders on the way to a new file, one at a time, each checked to be inside the opened folder.
async function ensureFolders(root, rel) {
  const parts = rel.split('/').filter(Boolean);
  if (parts.includes('.git')) throw new Error('Nothing is written inside .git');
  for (let i = 1; i < parts.length; i++) {
    await fs.mkdir(await target(root, parts.slice(0, i).join('/'))).catch((err) => { if (err.code !== 'EEXIST') throw err; });
  }
}

// With `text`, a new file starts with it, and the folders it needs are made.
async function create(root, rel, isDir, text) {
  if (typeof text === 'string' && !isDir) {
    if (Buffer.byteLength(text) > MAX_BYTES) throw new Error('That is too large to start a file with');
    await ensureFolders(root, rel);
    await fs.writeFile(await target(root, rel), text, { flag: 'wx' });
    return;
  }
  const file = await target(root, rel);
  if (isDir) await fs.mkdir(file);
  else await fs.writeFile(file, '', { flag: 'wx' });
}

/** Writes a text file inside the folder, making the folders it needs and replacing what is there (all at once, so a crash leaves no half file). */
async function save(root, rel, text) {
  await ensureFolders(root, rel);
  const file = await target(root, rel);
  const old = await fs.lstat(file).catch(() => null);
  if (old && !old.isFile()) throw new Error(`${rel} is not a file`);
  await writeAtomic(file, text, old ? old.mode & 0o777 : 0o644);
}

const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
/**
 * Saves a drawing a person exported (SVG as text, PNG as base64) inside the folder, over the earlier export of the same name.
 * Only those two kinds are accepted, and only if the bytes are what the name says.
 */
async function exportFile(root, rel, data, base64) {
  const ext = path.extname(String(rel)).slice(1).toLowerCase();
  if (ext !== 'svg' && ext !== 'png') throw new Error('Only .svg and .png files can be saved this way');
  const bytes = Buffer.from(String(data), base64 ? 'base64' : 'utf8');
  if (!bytes.length || bytes.length > 25 * 1024 * 1024) throw new Error('The file is empty or larger than 25 MB');
  if (ext === 'png' && !bytes.subarray(0, 8).equals(PNG)) throw new Error('That is not a PNG picture');
  if (ext === 'svg' && !/^\s*(?:<\?xml[^>]*\?>\s*)?<svg[\s>]/i.test(bytes.subarray(0, 400).toString('utf8'))) throw new Error('That is not an SVG drawing');
  await ensureFolders(root, rel);
  const file = await target(root, rel);
  const old = await fs.lstat(file).catch(() => null);
  if (old && !old.isFile()) throw new Error(`${rel} is not a file`);
  await writeAtomic(file, bytes, old ? old.mode & 0o777 : 0o644);
}

// Where a copy or a move may land: inside the folder, in a folder that exists, on a name that is free.
async function destination(root, to) {
  const dest = await target(root, to);
  if (await exists(dest)) throw new Error(`${to} already exists`);
  return dest;
}

/** Copies a file or a folder to a new path inside the folder. Nothing is overwritten, and a folder cannot be copied into itself. */
async function copy(root, from, to) {
  const source = await target(root, from);
  const dest = await destination(root, to);
  if (dest === source || dest.startsWith(source + path.sep)) throw new Error('A folder cannot be copied into itself');
  await fs.cp(source, dest, { recursive: true, errorOnExist: true, force: false, verbatimSymlinks: true });
}

/** Moves a file or a folder to a new path inside the folder. Nothing is overwritten. */
async function move(root, from, to) {
  const source = await target(root, from);
  const dest = await destination(root, to);
  if (dest === source || dest.startsWith(source + path.sep)) throw new Error('A folder cannot be moved into itself');
  await fs.rename(source, dest);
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

/**
 * @param {string} root
 * @param {string} rel
 * @param {{ detect?: boolean, encoding?: string, fallback?: string, limit?: number }} [options] detect tells the
 *   encoding from the bytes (the editor does); limit is the biggest file taken, 1 MB unless said
 */
async function read(root, rel, options = {}) {
  const file = await resolve(root, rel);
  const stat = await fs.stat(file);
  const limit = options.limit ?? MAX_BYTES;
  if (stat.size > limit) throw new Error(`File is larger than ${Math.round(limit / 1024 / 1024)} MB`);
  const buf = await fs.readFile(file);
  if (!options.detect && !options.encoding) {
    if (buf.includes(0)) throw new Error('Binary file');
    return { text: buf.toString('utf8'), mtime: stat.mtimeMs };
  }
  const id = options.encoding && encoding.known(options.encoding) ? options.encoding : encoding.detect(buf, options.fallback);
  if (encoding.looksBinary(buf, id)) throw new Error('Binary file');
  return { text: encoding.decode(buf, id), mtime: stat.mtimeMs, encoding: id, large: stat.size > MAX_BYTES };
}

// Refuses to overwrite a file that changed on disk since it was read, unless mtime is null.
async function write(root, rel, text, mtime, enc) {
  const file = await resolve(root, rel);
  const stat = await fs.stat(file);
  if (mtime !== null && stat.mtimeMs !== mtime) return { conflict: true };
  // Encoding first, so a character that does not fit stops the save before anything is touched.
  await writeAtomic(file, enc && enc !== 'utf8' ? encoding.encode(text, enc) : text, stat.mode);
  return { mtime: (await fs.stat(file)).mtimeMs };
}

async function mtime(root, rel) {
  try {
    return (await fs.stat(await resolve(root, rel))).mtimeMs;
  } catch {
    return null;
  }
}

const IMAGES = { png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif', webp: 'image/webp', svg: 'image/svg+xml', bmp: 'image/bmp', ico: 'image/x-icon' };
// A picture from inside the folder, as an address a page can show. Nothing else is ever returned.
async function image(root, rel) {
  const type = IMAGES[path.extname(String(rel)).slice(1).toLowerCase()];
  if (!type) throw new Error('Not a picture');
  const file = await resolve(root, rel);
  const stat = await fs.stat(file);
  if (!stat.isFile() || stat.size > 5 * 1024 * 1024) throw new Error('Not a picture, or larger than 5 MB');
  return `data:${type};base64,${(await fs.readFile(file)).toString('base64')}`;
}

module.exports = { EDITOR_BYTES, copy, move, image, resolve, target, entries, create, exportFile, save, rename, status, branch, list, read, write, mtime };
