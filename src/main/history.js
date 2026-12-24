'use strict';
// Local history: the contents a file had each time it was saved from the app, kept in the app's data folder
// (never in the project), so an earlier version can be seen and brought back even when git does not have it.
// Each file keeps its latest entries; a file bigger than 1 MB, or a save that changed nothing, adds none.
const fs = require('node:fs/promises');
const path = require('node:path');
const crypto = require('node:crypto');
const { writeAtomic } = require('./store');

const MAX_ENTRIES = 50;
const MAX_BYTES = 1024 * 1024;
const ID = /^\d{10,16}$/;

const hash = (text) => crypto.createHash('sha1').update(text).digest('hex').slice(0, 16);

/** @param {string} dir where the entries are kept */
function createHistory(dir) {
  const folder = (root, rel) => path.join(dir, hash(root), hash(rel));

  async function names(root, rel) {
    return (await fs.readdir(folder(root, rel)).catch(() => [])).filter((n) => n.endsWith('.txt') && ID.test(n.slice(0, -4))).map((n) => n.slice(0, -4)).sort((a, b) => Number(b) - Number(a));
  }

  return {
    /** The entries of a file, newest first: [{ id, time, size }]. */
    async list(root, rel) {
      const out = [];
      for (const id of await names(root, rel)) {
        const stat = await fs.stat(path.join(folder(root, rel), `${id}.txt`)).catch(() => null);
        if (stat) out.push({ id, time: Number(id), size: stat.size });
      }
      return out;
    },
    async read(root, rel, id) {
      if (!ID.test(String(id))) throw new Error('Not a history entry');
      return fs.readFile(path.join(folder(root, rel), `${id}.txt`), 'utf8');
    },
    /** Keeps what a file contains now. Returns the entry's id, or null when nothing was added. */
    async record(root, rel, text, now = Date.now()) {
      if (typeof text !== 'string' || Buffer.byteLength(text) > MAX_BYTES) return null;
      const all = await names(root, rel);
      const dir = folder(root, rel);
      if (all.length) {
        const latest = await fs.readFile(path.join(dir, `${all[0]}.txt`), 'utf8').catch(() => null);
        if (latest === text) return null;
      }
      await fs.mkdir(dir, { recursive: true });
      // Two saves in the same millisecond still get two names.
      const id = String(Math.max(now, all.length ? Number(all[0]) + 1 : 0));
      await writeAtomic(path.join(dir, `${id}.txt`), text, 0o600);
      for (const old of [id, ...all].slice(MAX_ENTRIES)) await fs.rm(path.join(dir, `${old}.txt`), { force: true });
      return id;
    },
    MAX_ENTRIES,
  };
}

module.exports = { createHistory, MAX_ENTRIES };
