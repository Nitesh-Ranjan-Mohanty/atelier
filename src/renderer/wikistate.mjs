// What the page knows of the wiki: the index of pages, kept fresh, and the questions it is asked all the time (is this file a page,
// which page does [[this]] mean, what are the decisions).
import wikilib from '../shared/wikilib.js';

const { finder, decisionRows } = wikilib;

// What makes one index differ from another, so the views are drawn again only when something changed.
const signature = (i) => `${i.folder}|${i.pages.map((p) => `${p.path}:${p.mtime}:${p.title}:${p.status}:${p.backlinks.length}:${p.links.length}`).join(',')}`;

/** @param {{ api: any, enabled: () => boolean }} deps */
export function createWikiState({ api, enabled }) {
  let index = { folder: 'docs/wiki', pages: [] };
  let find = finder([]);
  let turn = 0;
  let loaded = false;
  const listeners = new Set();
  const tell = () => { for (const fn of listeners) fn(index); };

  /** Reads the index again (the latest of several calls wins). Resolves with it. */
  async function refresh() {
    const mine = ++turn;
    if (!enabled()) { index = { folder: index.folder, pages: [] }; find = finder([]); tell(); return index; }
    try {
      const next = await api.wiki('index');
      if (mine !== turn) return index;
      const changed = !loaded || signature(next) !== signature(index);
      index = next;
      find = finder(next.pages);
      loaded = true;
      if (changed) tell();
    } catch { /* the last index stays */ }
    return index;
  }

  const isPage = (path) => enabled() && path.startsWith(`${index.folder}/`) && /\.md$/i.test(path);

  return {
    get index() { return index; },
    get folder() { return index.folder; },
    get loaded() { return loaded; },
    refresh,
    /** Forget everything: another folder was opened. */
    reset() { turn++; loaded = false; index = { folder: index.folder, pages: [] }; find = finder([]); tell(); },
    onChange(fn) { listeners.add(fn); return () => listeners.delete(fn); },
    isPage,
    pageAt: (path) => index.pages.find((p) => p.path === path) ?? null,
    /** The page [[name]] means from the file `from`, or null. */
    resolve: (name, from = '') => find(name, from),
    search: (query) => api.wiki('search', query),
    decisions: () => decisionRows(index.pages),
    /** What the Markdown preview gets, for a file that may use [[ ]] links. */
    forMarkdown: () => (enabled() ? { resolve: (name, from) => find(name, from) } : null),
  };
}
