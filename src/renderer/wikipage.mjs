// What a wiki page shows around its text in the Markdown preview: where it is, its status and labels, a table of contents, what it
// replaces or was replaced by, and which pages link to it. Changing a status edits the front matter in the editor.
import wikilib from '../shared/wikilib.js';
import { codicon } from './icons.mjs';
import { ago } from './timeline.mjs';

const { parsePage, withMeta, statusesFor, headingsOf, slugify } = wikilib;

const el = (tag, props = {}, ...children) => {
  const node = Object.assign(document.createElement(tag), props);
  node.append(...children.filter((c) => c !== null && c !== undefined && c !== false));
  return node;
};

/** Changes the editor's text to `next` with one edit, around what differs, so the cursor and the undo history stay sensible. */
export function replaceText(view, next) {
  const prev = view.state.doc.toString();
  if (prev === next) return;
  let a = 0;
  while (a < prev.length && a < next.length && prev[a] === next[a]) a++;
  let b = 0;
  while (b < prev.length - a && b < next.length - a && prev[prev.length - 1 - b] === next[next.length - 1 - b]) b++;
  view.dispatch({ changes: { from: a, to: prev.length - b, insert: next.slice(a, next.length - b) } });
}

/**
 * @param {{ state: ReturnType<typeof import('./wikistate.mjs').createWikiState>, ask: (title: string, items: any, initial?: string) => Promise<any>,
 *   notify: (text: string) => void, replaces: (path: string) => void }} deps
 * @returns {(ctx: { view: any, path: string }) => { before: Node[], after: Node[] } | null}
 */
export function createPageChrome({ state, ask, notify, replaces }) {
  return function chrome({ view, path }) {
    if (!state.isPage(path)) return null;
    const text = view.state.doc.toString();
    const { meta, body, problem } = parsePage(text);
    const page = state.pageAt(path);
    const rel = path.slice(state.folder.length + 1);
    const folders = rel.split('/').slice(0, -1);
    const headings = headingsOf(body);

    const crumbs = el('nav', { className: 'wk-crumbs' }, el('span', { textContent: 'Wiki' }), ...folders.flatMap((f) => [codicon('chevron-right'), el('span', { textContent: f })]));
    crumbs.setAttribute('aria-label', 'Where this page is in the wiki');

    const status = meta.status || 'no status';
    const statusButton = el('button', { type: 'button', className: `wk-status s-${slugify(status)}`, title: 'Change the status' }, status, codicon('chevron-down'));
    statusButton.setAttribute('aria-label', `Status: ${status}. Change it`);
    statusButton.addEventListener('click', async () => {
      const pick = await ask('Status of this page', statusesFor(meta.type).map((s) => ({ label: s, detail: s === meta.status ? 'now' : '', value: s })));
      if (!pick || pick === meta.status) return;
      try {
        replaceText(view, withMeta(view.state.doc.toString(), { status: pick }));
        notify(`Status is now ${pick}. Save the page to keep it`);
      } catch (err) { notify(err.message); }
    });
    const facts = el('div', { className: 'wk-facts' }, statusButton,
      ...meta.labels.map((l) => el('span', { className: 'wk-label', textContent: l })),
      meta.date ? el('span', { className: 'wk-fact', textContent: meta.date }) : null,
      page?.mtime ? el('span', { className: 'wk-fact', textContent: `Updated ${ago(page.mtime)}` }) : null);
    if (meta.type === 'decision') {
      const button = el('button', { type: 'button', className: 'wk-link-button' }, codicon('replace-all'), 'Replaces…');
      button.title = 'Choose the earlier decision this one replaces';
      button.addEventListener('click', () => replaces(path));
      facts.append(button);
    }

    const link = (rel2, text) => {
      const a = el('a', { href: '#', textContent: text });
      a.dataset.file = `${state.folder}/${rel2}`;
      a.dataset.anchor = '';
      return a;
    };
    const notes = [];
    if (problem) notes.push(el('p', { className: 'wk-note warn' }, codicon('warning'), ` ${problem}. Fix it in the editor.`));
    if (meta.supersededBy) notes.push(el('p', { className: 'wk-note' }, codicon('arrow-right'), ' This was replaced by ', link(meta.supersededBy, state.index.pages.find((p) => p.rel === meta.supersededBy)?.title ?? meta.supersededBy), '.'));
    if (meta.supersedes) notes.push(el('p', { className: 'wk-note' }, codicon('arrow-left'), ' This replaces ', link(meta.supersedes, state.index.pages.find((p) => p.rel === meta.supersedes)?.title ?? meta.supersedes), '.'));

    const header = el('header', { className: 'wk-header' }, crumbs,
      headings.some((h) => h.level === 1) ? null : el('h1', { className: 'wk-title', textContent: page?.title ?? meta.title ?? rel }),
      facts, ...notes);

    const before = [header];
    const outline = headings.filter((h) => h.level >= 2);
    if (outline.length >= 3) {
      const list = el('ul', {}, ...outline.map((h) => {
        const a = el('a', { href: '#', textContent: h.text });
        a.dataset.anchor = h.id;
        return el('li', { className: `level-${h.level}` }, a);
      }));
      const toc = el('details', { className: 'wk-toc' }, el('summary', { textContent: `On this page (${outline.length})` }), list);
      before.push(toc);
    }

    const after = [];
    if (page?.backlinks.length) {
      const list = el('ul', {}, ...page.backlinks.map((b) => {
        const a = el('a', { href: '#', textContent: b.title });
        a.dataset.file = b.path;
        a.dataset.anchor = '';
        return el('li', {}, a, el('small', { textContent: b.path.slice(state.folder.length + 1) }));
      }));
      after.push(el('footer', { className: 'wk-backlinks' }, el('h2', { textContent: 'Linked from' }), list));
    }
    return { before, after };
  };
}
