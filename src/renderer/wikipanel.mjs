// The Wiki view in the side bar: the pages as a tree, a search, labels to narrow by, and where to start a new page.
import { codicon } from './icons.mjs';

const el = (tag, props = {}, ...children) => {
  const node = Object.assign(document.createElement(tag), props);
  node.append(...children.filter((c) => c !== null && c !== undefined && c !== false));
  return node;
};

const byName = (a, b) => a.localeCompare(b, undefined, { numeric: true, sensitivity: 'base' });

/** The pages as folders inside folders: { folders: Map(name -> node), pages: [] }. */
export function treeOf(pages) {
  const root = { name: '', path: '', folders: new Map(), pages: [] };
  for (const page of pages) {
    const parts = page.rel.split('/');
    let node = root;
    for (const part of parts.slice(0, -1)) {
      if (!node.folders.has(part)) node.folders.set(part, { name: part, path: node.path ? `${node.path}/${part}` : part, folders: new Map(), pages: [] });
      node = node.folders.get(part);
    }
    node.pages.push(page);
  }
  const sort = (node) => {
    node.pages.sort((a, b) => (/^(index|readme|home)\.md$/i.test(a.rel.split('/').pop()) ? -1 : /^(index|readme|home)\.md$/i.test(b.rel.split('/').pop()) ? 1 : byName(a.rel.split('/').pop(), b.rel.split('/').pop())));
    node.folders = new Map([...node.folders].sort((a, b) => byName(a[0], b[0])));
    for (const child of node.folders.values()) sort(child);
  };
  sort(root);
  return root;
}
const countIn = (node) => node.pages.length + [...node.folders.values()].reduce((n, f) => n + countIn(f), 0);

/**
 * @param {{ body: HTMLElement, state: ReturnType<typeof import('./wikistate.mjs').createWikiState>, onOpen: (path: string) => void,
 *   onNew: (folder?: string) => void, onFolder: () => string }} deps
 */
export function createWikiPanel({ body, state, onOpen, onNew }) {
  const open = new Set(); // folders the person opened or closed on purpose: path -> shown open
  const closed = new Set();
  let query = '';
  let hits = null;
  let turn = 0;
  const labels = new Set();

  const find = el('input', { type: 'search', placeholder: 'Find a page', spellcheck: false, className: 'wk-find' });
  find.setAttribute('aria-label', 'Find a page in the wiki');
  const chips = el('div', { className: 'wk-chips' });
  const list = el('div', { className: 'wk-list' });
  body.replaceChildren(el('div', { className: 'wk-findbox' }, find), chips, list);

  const item = (page) => {
    const status = page.status;
    const b = el('button', { type: 'button', className: 'wk-item', title: page.rel },
      codicon(page.type === 'decision' ? 'law' : 'file'),
      el('span', { className: 'name', textContent: page.title }),
      status ? el('span', { className: `dot s-${status.replace(/\W+/g, '-')}`, title: status }) : null,
      status ? el('span', { className: 'wk-sr', textContent: ` (${status})` }) : null);
    b.addEventListener('click', () => onOpen(page.path));
    return el('li', {}, b);
  };

  function folderRow(node, depth) {
    const shown = closed.has(node.path) ? false : open.has(node.path) || depth < 1;
    const toggle = el('button', { type: 'button', className: 'wk-folder' }, codicon(shown ? 'chevron-down' : 'chevron-right'), codicon('folder'),
      el('span', { className: 'name', textContent: node.name }), el('span', { className: 'count', textContent: String(countIn(node)) }));
    toggle.setAttribute('aria-expanded', String(shown));
    toggle.addEventListener('click', () => { if (shown) { open.delete(node.path); closed.add(node.path); } else { closed.delete(node.path); open.add(node.path); } draw(); });
    const add = el('button', { type: 'button', className: 'wk-add', title: `New page in ${node.name}` }, codicon('add'));
    add.setAttribute('aria-label', `New page in ${node.name}`);
    add.addEventListener('click', () => onNew(node.path));
    const li = el('li', { className: 'wk-folder-row' }, toggle, add);
    if (!shown) return [li];
    return [li, el('li', { className: 'wk-children' }, branch(node, depth + 1))];
  }

  function branch(node, depth) {
    const ul = el('ul', { className: 'tree wk-tree' });
    for (const f of node.folders.values()) ul.append(...folderRow(f, depth));
    for (const p of node.pages) ul.append(item(p));
    return ul;
  }

  function draw() {
    const { pages, folder } = state.index;
    const wanted = pages.filter((p) => [...labels].every((l) => p.labels.includes(l)));
    // Labels: the commonest, to narrow by.
    const counts = new Map();
    for (const p of pages) for (const l of p.labels) counts.set(l, (counts.get(l) ?? 0) + 1);
    const top = [...counts].sort((a, b) => b[1] - a[1] || byName(a[0], b[0])).slice(0, 14);
    chips.replaceChildren(...top.map(([l, n]) => {
      const b = el('button', { type: 'button', className: 'wk-chip', textContent: `${l} ${n}` });
      b.setAttribute('aria-pressed', String(labels.has(l)));
      b.addEventListener('click', () => { if (labels.has(l)) labels.delete(l); else labels.add(l); draw(); });
      return b;
    }));
    chips.hidden = top.length === 0;

    if (query.trim()) {
      const shown = (hits ?? []).filter((h) => wanted.some((p) => p.path === h.path));
      if (hits === null) { list.replaceChildren(el('p', { className: 'empty', textContent: 'Searching…' })); return; }
      if (!shown.length) { list.replaceChildren(el('p', { className: 'empty', textContent: 'No page matches' })); return; }
      list.replaceChildren(el('ul', { className: 'tree wk-tree', ariaLabel: 'Search results' }, ...shown.map((h) => {
        const b = el('button', { type: 'button', className: 'wk-hit', title: h.rel }, el('span', { className: 'name', textContent: h.title }), h.status ? el('small', { textContent: h.status }) : null, h.snippet ? el('span', { className: 'snippet', textContent: h.snippet }) : null);
        b.addEventListener('click', () => onOpen(h.path));
        return el('li', {}, b);
      })));
      return;
    }
    if (!pages.length) {
      const start = el('button', { type: 'button', className: 'text primary', textContent: 'New page from a template' });
      start.addEventListener('click', () => onNew());
      list.replaceChildren(el('div', { className: 'wk-empty' },
        el('p', { textContent: state.loaded ? 'The wiki is empty.' : 'Looking for pages…' }),
        el('p', { className: 'hint', textContent: `Pages are Markdown files in ${folder}/, so they go through git like the code.` }),
        state.loaded ? start : null));
      return;
    }
    const tree = treeOf(wanted);
    list.replaceChildren(branch(tree, 0));
    if (!wanted.length) list.replaceChildren(el('p', { className: 'empty', textContent: 'No page has those labels' }));
  }

  find.addEventListener('input', () => {
    query = find.value;
    clearTimeout(find.timer);
    if (!query.trim()) { hits = null; draw(); return; }
    hits = null;
    draw();
    find.timer = setTimeout(async () => {
      const mine = ++turn;
      const found = await state.search(query).catch(() => []);
      if (mine === turn) { hits = found; draw(); }
    }, 180);
  });
  find.addEventListener('keydown', (e) => { if (e.key === 'Escape' && find.value) { e.stopPropagation(); find.value = ''; query = ''; hits = null; draw(); } });

  state.onChange(draw);
  draw();
  return { draw, focus: () => find.focus() };
}
