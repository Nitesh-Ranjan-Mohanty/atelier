'use strict';
// The wiki's pages on disk: the Markdown files in the wiki folder, read into an index that the page can show and search.
// Writing a page is an ordinary file write; nothing here changes a file.
const fs = require('node:fs/promises');
const project = require('./project');
const lib = require('../shared/wikilib');

const MAX_PAGES = 3000;
const MAX_BYTES = 512 * 1024;
const DEFAULT_FOLDER = 'docs/wiki';

/** The setting as a folder inside the project: no leading slash, no "..", never .git; the default otherwise. */
function cleanFolder(value, fallback = DEFAULT_FOLDER) {
  const folder = String(value ?? '').trim().replace(/\\/g, '/').replace(/^\.?\/+|\/+$/g, '');
  const parts = folder.split('/');
  if (!folder || parts.some((p) => p === '..' || p === '.' || p === '' || p === '.git' || /[\u0000-\u001f]/.test(p))) return fallback;
  return folder;
}

/**
 * @param {{ root: () => string | null, files: () => Promise<string[]>, folder: () => string, enabled: () => boolean }} deps
 */
function createWiki({ root, files, folder, enabled }) {
  const cache = new Map(); // path -> { mtime, size, text }
  let last = null; // the index, with its text, from the most recent read

  async function read() {
    const base = root();
    if (!base) return { folder: cleanFolder(folder()), pages: [] };
    const dir = cleanFolder(folder());
    const wanted = (await files()).filter((p) => p.startsWith(`${dir}/`) && /\.md$/i.test(p)).slice(0, MAX_PAGES);
    const found = [];
    const seen = new Set();
    await Promise.all(wanted.map(async (rel) => {
      try {
        const file = await project.resolve(base, rel);
        const stat = await fs.stat(file);
        if (!stat.isFile() || stat.size > MAX_BYTES) return;
        let entry = cache.get(rel);
        if (!entry || entry.mtime !== stat.mtimeMs || entry.size !== stat.size) {
          entry = { mtime: stat.mtimeMs, size: stat.size, text: await fs.readFile(file, 'utf8') };
          cache.set(rel, entry);
        }
        seen.add(rel);
        found.push({ path: rel, text: entry.text, mtime: entry.mtime });
      } catch { /* a file that went away, or cannot be read, is not a page */ }
    }));
    for (const key of cache.keys()) if (!seen.has(key)) cache.delete(key);
    last = lib.buildIndex(found, dir);
    return last;
  }

  // What the page gets: everything but the text, which stays here for searching.
  const open = ({ folder: f, pages }) => ({ folder: f, pages: pages.map(({ text, ...page }) => page) });

  /** Pages that hold every word, best first: a word in the title counts most, then labels, headings, and the text. */
  function search(query, limit = 40) {
    const words = String(query).toLowerCase().split(/\s+/).filter(Boolean).slice(0, 8);
    if (!words.length || !last) return [];
    const scored = [];
    for (const p of last.pages) {
      const title = p.title.toLowerCase();
      const labels = p.labels.join(' ').toLowerCase();
      const headings = p.headings.join(' ').toLowerCase();
      let score = 0;
      let all = true;
      for (const w of words) {
        const here = (title.includes(w) ? 10 : 0) + (labels.includes(w) ? 5 : 0) + (headings.includes(w) ? 3 : 0) + (p.text.includes(w) ? 1 : 0) + (p.rel.toLowerCase().includes(w) ? 2 : 0);
        if (!here) { all = false; break; }
        score += here;
      }
      if (!all) continue;
      const at = p.text.indexOf(words[0]);
      const snippet = at < 0 ? '' : `${at > 40 ? '…' : ''}${p.text.slice(Math.max(0, at - 40), at + 100).trim()}…`;
      scored.push({ path: p.path, title: p.title, status: p.status, rel: p.rel, snippet, score });
    }
    return scored.sort((a, b) => b.score - a.score || a.title.localeCompare(b.title)).slice(0, limit);
  }

  return {
    folder: () => cleanFolder(folder()),
    /** The ops the page may ask for: index, search. */
    async run(op, ...args) {
      if (!enabled()) throw new Error('The wiki is turned off');
      if (op === 'index') return open(await read());
      if (op === 'search') { if (!last) await read(); return search(String(args[0] ?? '')); }
      throw new Error('Unknown wiki action');
    },
    read,
  };
}

module.exports = { createWiki, cleanFolder, DEFAULT_FOLDER };
