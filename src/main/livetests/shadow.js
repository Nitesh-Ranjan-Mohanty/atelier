'use strict';
// A private copy of the project where tests run, so unsaved edits can be tried and tests
// cannot change the real files by writing beside themselves.
const fs = require('node:fs/promises');
const path = require('node:path');
const { instrument } = require('./parse');

const MAX_FILES = 20000;
const MAX_BYTES = 500 * 1024 * 1024;

function createShadow(root, dir) {
  const copied = new Map(); // rel -> stamp of what is in the copy
  const overlays = new Map(); // rel -> unsaved text

  const write = async (rel, text) => {
    const to = path.join(dir, rel);
    await fs.mkdir(path.dirname(to), { recursive: true });
    await fs.rm(to, { force: true });
    await fs.writeFile(to, await instrument(rel, text), { mode: 0o600 });
  };

  // Installed dependencies are linked, not copied.
  async function link(files) {
    const places = new Set(['']);
    for (const f of files) if (path.posix.basename(f) === 'package.json') places.add(path.posix.dirname(f) === '.' ? '' : path.posix.dirname(f));
    for (const place of places) {
      const from = path.join(root, place, 'node_modules');
      if (!(await fs.stat(from).then((s) => s.isDirectory(), () => false))) continue;
      await fs.mkdir(path.join(dir, place), { recursive: true });
      await fs.symlink(from, path.join(dir, place, 'node_modules'), 'junction').catch((err) => { if (err.code !== 'EEXIST') throw err; });
    }
  }

  return {
    dir,
    overlays,
    async reset() {
      copied.clear();
      await fs.rm(dir, { recursive: true, force: true });
      await fs.mkdir(dir, { recursive: true, mode: 0o700 });
    },
    // Brings the copy up to date and returns what changed since the last call.
    async sync(files) {
      if (files.length > MAX_FILES) throw new Error(`Live tests are limited to ${MAX_FILES} files`);
      const changed = [];
      const seen = new Set();
      let bytes = 0;
      const base = await fs.realpath(root);
      for (const rel of files) {
        if (rel.split('/').includes('node_modules')) continue;
        const from = path.join(base, rel);
        let stat;
        try {
          // A link leading out of the project is left out.
          if (!(await fs.realpath(from)).startsWith(base + path.sep)) continue;
          stat = await fs.stat(from);
        } catch {
          continue;
        }
        if (!stat.isFile()) continue;
        if ((bytes += stat.size) > MAX_BYTES) throw new Error('The project is too large for live tests');
        seen.add(rel);
        const stamp = `${stat.mtimeMs}:${stat.size}`;
        if (copied.get(rel) === stamp) continue;
        const known = copied.has(rel);
        copied.set(rel, stamp);
        if (overlays.has(rel)) continue;
        const to = path.join(dir, rel);
        const text = /\.[cm]?[jt]sx?$/.test(rel) ? await fs.readFile(from, 'utf8') : null;
        if (text?.includes('//?')) await write(rel, text);
        else {
          await fs.mkdir(path.dirname(to), { recursive: true });
          await fs.rm(to, { force: true }); // a read-only file cannot be written over
          await fs.copyFile(from, to, fs.constants.COPYFILE_FICLONE);
        }
        changed.push({ rel, added: !known });
      }
      for (const rel of [...copied.keys()]) {
        if (seen.has(rel)) continue;
        copied.delete(rel);
        overlays.delete(rel);
        await fs.rm(path.join(dir, rel), { force: true });
        changed.push({ rel, removed: true });
      }
      await link(files);
      return changed;
    },
    // text is what the editor holds; null goes back to the file on disk. True if the copy changed.
    async overlay(rel, text) {
      if (!copied.has(rel)) return false;
      const disk = await fs.readFile(path.join(root, rel), 'utf8').catch(() => null);
      const before = overlays.get(rel) ?? disk;
      if (text === null || text === disk) overlays.delete(rel);
      else overlays.set(rel, text);
      const next = overlays.get(rel) ?? disk;
      if (next === before || next === null) return false;
      await write(rel, next);
      return true;
    },
    async textOf(rel) {
      return overlays.get(rel) ?? fs.readFile(path.join(root, rel), 'utf8').catch(() => null);
    },
    async dispose() {
      await fs.rm(dir, { recursive: true, force: true });
    },
  };
}

module.exports = { createShadow };
