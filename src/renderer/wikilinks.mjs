// [[Page title]], [[Page#Heading]] and [[Page|label]] in Markdown. A link to a page that exists goes there (as a relative link, which the preview
// already follows); one to a page that does not is marked, and clicking it offers to make the page.
import wikilib from '../shared/wikilib.js';

const { relativeHref } = wikilib;
const PATTERN = /^\[\[([^\]|#\n]+?)(?:#([^\]|\n]*))?(?:\|([^\]\n]*))?\]\]/;
const anchorOf = (text) => text.toLowerCase().trim().replace(/[^\p{L}\p{N}\s_-]/gu, '').replace(/\s+/g, '-');

/**
 * Teaches markdown-it the [[ ]] links. It reads `env.wiki.resolve(name, fromPath)` (a page with a `path`, or null) and `env.from`, the path
 * of the file being drawn; with no wiki in the env the text is left as it was written.
 * @param {any} md
 */
export function wikilinks(md) {
  md.inline.ruler.before('link', 'wikilink', (state, silent) => {
    if (state.src.charCodeAt(state.pos) !== 0x5b || state.src.charCodeAt(state.pos + 1) !== 0x5b || !state.env?.wiki) return false;
    const m = PATTERN.exec(state.src.slice(state.pos));
    if (!m) return false;
    if (!silent) {
      const target = m[1].trim();
      const anchor = m[2]?.trim() ?? '';
      const label = m[3]?.trim() || (anchor ? `${target} › ${anchor}` : target);
      const found = state.env.wiki.resolve(target, state.env.from ?? '');
      const open = state.push('link_open', 'a', 1);
      open.attrs = found
        ? [['href', `${relativeHref(state.env.from ?? '', found.path)}${anchor ? `#${anchorOf(anchor)}` : ''}`], ['class', 'wikilink'], ['title', found.title]]
        : [['href', '#'], ['class', 'wikilink missing'], ['data-wiki-new', target], ['title', `There is no page called "${target}". Click to make it`]];
      state.push('text', '', 0).content = label;
      state.push('link_close', 'a', -1);
    }
    state.pos += m[0].length;
    return true;
  });
}
