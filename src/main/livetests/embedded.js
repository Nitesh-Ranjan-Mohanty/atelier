'use strict';
// Files a Go build pulls in with //go:embed. They are often build output that git ignores, so the
// normal file list misses them, and without them the package does not compile.
const fs = require('node:fs/promises');
const path = require('node:path');
const { glob } = require('./discover');

const MAX = 5000;

function createEmbedded(root) {
  const known = new Map(); // go file -> { stamp, patterns }

  async function patternsOf(file) {
    const stat = await fs.stat(path.join(root, file)).catch(() => null);
    if (!stat) return [];
    const stamp = `${stat.mtimeMs}:${stat.size}`;
    if (known.get(file)?.stamp !== stamp) {
      const text = await fs.readFile(path.join(root, file), 'utf8').catch(() => '');
      const patterns = [...text.matchAll(/^\/\/go:embed\s+(.+)$/gm)]
        .flatMap((m) => [...m[1].matchAll(/"([^"]*)"|`([^`]*)`|(\S+)/g)].map((p) => p[1] ?? p[2] ?? p[3]));
      known.set(file, { stamp, patterns });
    }
    return known.get(file).patterns;
  }

  const entries = (dir) => fs.readdir(path.join(root, dir), { withFileTypes: true }).catch(() => []);
  // A named directory brings everything below it, except hidden files unless "all:" asks.
  async function below(dir, all, out) {
    for (const e of await entries(dir)) {
      if (out.size >= MAX) return;
      if (!all && /^[._]/.test(e.name)) continue;
      const rel = path.posix.join(dir, e.name);
      if (e.isDirectory()) await below(rel, all, out);
      else if (e.isFile()) out.add(rel);
    }
  }
  async function match(dir, parts, all, out) {
    const [first, ...rest] = parts;
    const wanted = glob(first);
    for (const e of await entries(dir)) {
      if (!wanted.test(e.name)) continue;
      const rel = path.posix.join(dir, e.name);
      if (rest.length) { if (e.isDirectory()) await match(rel, rest, all, out); } else if (e.isDirectory()) await below(rel, all, out); else if (e.isFile()) out.add(rel);
    }
  }

  return async function embedded(files) {
    const out = new Set();
    for (const file of files) {
      if (!file.endsWith('.go')) continue;
      for (const pattern of await patternsOf(file)) {
        const all = pattern.startsWith('all:');
        const parts = pattern.slice(all ? 4 : 0).split('/').filter(Boolean);
        // Go does not allow leaving the package folder, and neither does this.
        if (!parts.length || parts.some((p) => p === '..' || p === '.')) continue;
        await match(path.posix.dirname(file) === '.' ? '' : path.posix.dirname(file), parts, all, out);
      }
    }
    return [...out];
  };
}

module.exports = { createEmbedded };
