// The file tree. Folders load when expanded and only visible rows are in the DOM.

import { codicon, fileIcon } from './icons.mjs';
import { confirmBox } from './ask.mjs';

const ROW = 22;
const GIT = { M: 'Modified', A: 'Added', D: 'Deleted', R: 'Renamed', U: 'Untracked', I: 'Ignored', C: 'Conflict' };

const el = (tag, props = {}) => Object.assign(document.createElement(tag), props);
const parentOf = (p) => p.slice(0, Math.max(p.lastIndexOf('/'), 0));
const message = (err) => err.message.replace(/^.*?Error: /, '');

// Every query letter in order; runs and name starts score higher. Returns matched positions.
export function fuzzy(query, path) {
  const hay = path.toLowerCase();
  const name = hay.lastIndexOf('/') + 1;
  const scan = (from) => {
    const at = [];
    let score = 0;
    let i = from;
    for (const ch of query.toLowerCase()) {
      const found = hay.indexOf(ch, i);
      if (found < 0) return null;
      score += 1 + (found === at.at(-1) + 1 ? 5 : 0) + (found === 0 || '/_-.'.includes(hay[found - 1]) ? 3 : 0);
      at.push(found);
      i = found + 1;
    }
    return { at, score: score - path.length / 100 };
  };
  const inName = scan(name);
  return inName ? { at: inName.at, score: inName.score + 100 } : scan(0);
}

export function createExplorer({ list, filter, menu, api, onOpen, onRenamed, onRemoved, onChange, onStatus, isOpen, report }) {
  let children = new Map(); // folder path -> entries, '' is the root
  let expanded = new Set();
  let status = {};
  let marked = new Set(); // folders that contain changes
  let coverage = new Map(); // file or folder path -> { hit, total }, while live tests run
  let files = [];
  let rows = [];
  let selected = null;
  let editing = null; // { kind: 'file' | 'dir' | 'rename', parent, path }
  let generation = 0;

  const fail = (err) => report(message(err));

  function gitOf(path) {
    if (status[path]) return status[path];
    for (let p = parentOf(path); p; p = parentOf(p)) if (status[p] === 'I' || status[p] === 'U') return status[p];
    return null;
  }

  function treeRows(dir, depth, out) {
    if (editing && editing.kind !== 'rename' && editing.parent === dir) out.push({ input: true, depth, dir: editing.kind === 'dir' });
    for (const e of children.get(dir) ?? []) {
      out.push({ ...e, depth });
      if (e.dir && expanded.has(e.path)) treeRows(e.path, depth + 1, out);
    }
    return out;
  }

  function build() {
    const q = filter.value.trim();
    rows = !q ? treeRows('', 0, []) : files
      .map((path) => ({ path, match: fuzzy(q, path) }))
      .filter((r) => r.match)
      .sort((a, b) => b.match.score - a.match.score)
      .slice(0, 200)
      .map(({ path, match }) => ({ path, name: path.slice(path.lastIndexOf('/') + 1), depth: 0, at: match.at, found: true }));
    draw();
  }

  function label(row) {
    const span = el('span', { className: 'name' });
    if (!row.at) span.textContent = row.name;
    else {
      const start = row.path.length - row.name.length;
      [...row.name].forEach((ch, i) => span.append(row.at.includes(start + i) ? el('mark', { textContent: ch }) : ch));
    }
    return span;
  }

  function input(row) {
    const box = el('input', { value: editing.kind === 'rename' ? row.name : '', spellcheck: false });
    let done = false;
    const finish = async (commit) => {
      if (done) return;
      done = true;
      const { kind, parent, path } = editing;
      const name = box.value.trim();
      editing = null;
      list.focus();
      if (!commit || !name || (kind === 'rename' && name === row.name)) return build();
      const dest = parent ? `${parent}/${name}` : name;
      try {
        if (name === '.' || name === '..' || /[/\\]/.test(name)) throw new Error('A name cannot contain slashes');
        if (kind === 'rename') {
          await api.rename(path, dest);
          expanded = new Set([...expanded].map((p) => (p === path || p.startsWith(`${path}/`) ? dest + p.slice(path.length) : p)));
          onRenamed(path, dest);
        } else {
          await api.create(dest, kind === 'dir');
        }
        selected = dest;
        await refresh();
        if (kind === 'file') onOpen(dest);
        onChange();
      } catch (err) {
        fail(err);
        build();
      }
    };
    box.addEventListener('keydown', (e) => {
      e.stopPropagation();
      if (e.key === 'Enter') finish(true);
      if (e.key === 'Escape') finish(false);
    });
    box.addEventListener('blur', () => box.isConnected && finish(false));
    box.addEventListener('click', (e) => e.stopPropagation());
    queueMicrotask(() => {
      box.focus();
      const dot = box.value.lastIndexOf('.');
      box.setSelectionRange(0, dot > 0 ? dot : box.value.length);
    });
    return box;
  }

  function node(row, index) {
    const li = el('li', { role: 'treeitem' });
    const renaming = editing?.kind === 'rename' && editing.path === row.path;
    const isDir = row.dir;
    for (let i = 0; i < row.depth; i++) li.append(el('span', { className: 'indent' }));
    const chevron = el('span', { className: 'chevron' });
    if (isDir) chevron.append(codicon(expanded.has(row.path) ? 'chevron-down' : 'chevron-right'));
    li.append(chevron);
    // Folders show only the chevron, as in VS Code.
    if (!isDir) li.append(fileIcon(row.name ?? ''));
    if (row.input || renaming) {
      li.append(input(row));
      return li;
    }
    li.dataset.path = row.path;
    li.title = row.path;
    li.id = `row-${index}`;
    const git = gitOf(row.path);
    li.classList.toggle('selected', row.path === selected);
    li.classList.toggle('open', isOpen(row.path));
    if (isDir) li.setAttribute('aria-expanded', expanded.has(row.path));
    li.setAttribute('aria-level', row.depth + 1);
    li.setAttribute('aria-selected', row.path === selected);
    if (row.path === selected) list.setAttribute('aria-activedescendant', li.id);
    if (git) li.classList.add(`git-${git}`);
    li.append(label(row));
    if (row.found) li.append(el('small', { textContent: parentOf(row.path) }));
    const run = coverage.get(row.path);
    if (run) {
      const percent = Math.floor((run.hit / run.total) * 100);
      li.append(el('span', { className: `pct ${percent >= 80 ? 'high' : percent >= 50 ? 'medium' : 'low'}`, textContent: `${percent}%`, title: `${run.hit} of ${run.total} lines run by tests` }));
    }
    if (git && git !== 'I') li.append(el('span', { className: 'badge', textContent: git, title: GIT[git] }));
    else if (isDir && marked.has(row.path)) li.append(el('span', { className: 'badge git-M', textContent: '•', title: 'Contains changes' }));
    li.addEventListener('click', () => activate(row));
    li.addEventListener('contextmenu', (e) => { e.preventDefault(); e.stopPropagation(); select(row.path); showMenu(e, row); });
    return li;
  }

  function draw() {
    // Redrawing would discard what is being typed.
    if (editing && list.querySelector('input')?.isConnected) return;
    const first = Math.max(0, Math.floor(list.scrollTop / ROW) - 10);
    const last = Math.min(rows.length, first + Math.ceil((list.clientHeight || 600) / ROW) + 20);
    const top = el('div');
    const bottom = el('div');
    top.style.height = `${first * ROW}px`;
    bottom.style.height = `${(rows.length - last) * ROW}px`;
    list.replaceChildren(top, ...rows.slice(first, last).map((r, i) => node(r, first + i)), bottom);
  }

  function select(path) {
    selected = path;
    const index = rows.findIndex((r) => r.path === path);
    if (index >= 0) {
      const y = index * ROW;
      if (y < list.scrollTop) list.scrollTop = y;
      else if (y + ROW > list.scrollTop + list.clientHeight) list.scrollTop = y + ROW - list.clientHeight;
    }
    draw();
  }

  // Folders add up what is inside them.
  function setCoverage(files) {
    const next = new Map();
    for (const [path, { hit, total }] of Object.entries(files)) {
      if (!total) continue;
      for (let p = path; p; p = parentOf(p)) {
        const sum = next.get(p) ?? { hit: 0, total: 0 };
        next.set(p, { hit: sum.hit + hit, total: sum.total + total });
      }
    }
    if (JSON.stringify([...next]) === JSON.stringify([...coverage])) return;
    coverage = next;
    draw();
  }

  async function load(dir) {
    const gen = generation;
    const found = await api.entries(dir);
    if (gen === generation) children.set(dir, found);
  }

  async function toggle(path, open = !expanded.has(path)) {
    if (open) {
      expanded.add(path);
      await load(path).catch(fail);
    } else expanded.delete(path);
    build();
    onChange();
  }

  function activate(row) {
    selected = row.path;
    if (row.dir) toggle(row.path);
    else { build(); onOpen(row.path); }
  }

  // Expand down to a file and select it.
  async function reveal(path) {
    if (filter.value || editing) return;
    const parts = path.split('/').slice(0, -1);
    for (let i = 1; i <= parts.length; i++) {
      const dir = parts.slice(0, i).join('/');
      expanded.add(dir);
      if (!children.has(dir)) await load(dir).catch(() => {});
    }
    build();
    select(path);
  }

  let refreshing = null;
  // The full file list is only needed for searching, so it is fetched then.
  function refresh() {
    refreshing ??= (async () => {
      const gen = generation;
      const open = ['', ...expanded];
      const [nextStatus, nextFiles, ...listed] = await Promise.all([
        api.status(), filter.value || document.activeElement === filter ? api.list() : files,
        ...open.map((d) => api.entries(d).catch(() => null)),
      ]);
      if (gen !== generation) return;
      const next = new Map();
      open.forEach((d, i) => { if (listed[i]) next.set(d, listed[i]); else expanded.delete(d); });
      const before = JSON.stringify([[...children], status, files]);
      children = next;
      status = nextStatus;
      files = nextFiles;
      if (before === JSON.stringify([[...children], status, files])) return;
      marked = new Set();
      for (const [path, git] of Object.entries(status)) {
        if (git === 'I') continue;
        for (let p = parentOf(path); p; p = parentOf(p)) marked.add(p);
      }
      build();
      onStatus();
    })().finally(() => { refreshing = null; });
    return refreshing;
  }

  async function open(savedExpanded = []) {
    generation++;
    refreshing = null;
    children = new Map();
    expanded = new Set(savedExpanded);
    status = {};
    marked = new Set();
    files = [];
    selected = null;
    editing = null;
    filter.value = '';
    list.scrollTop = 0;
    await refresh();
    build();
  }

  // ---- operations ----
  const folderFor = (row) => (!row ? '' : row.dir ? row.path : parentOf(row.path));

  async function add(kind, row = rows.find((r) => r.path === selected)) {
    const parent = folderFor(row);
    filter.value = '';
    if (parent) { expanded.add(parent); await load(parent).catch(fail); }
    editing = null;
    build();
    editing = { kind, parent };
    build();
  }

  function rename(row) {
    editing = { kind: 'rename', parent: parentOf(row.path), path: row.path };
    list.replaceChildren();
    build();
  }

  async function remove(row) {
    const unsaved = onRemoved(row.path, true);
    const extra = unsaved ? `\n\n${unsaved} open file(s) have unsaved changes that will be lost.` : '';
    if (!(await confirmBox(`Move ${row.dir ? 'folder' : 'file'} "${row.path}" to the trash?${extra}`, { ok: 'Move to trash', danger: true }))) return;
    try {
      await api.trash(row.path);
      onRemoved(row.path, false);
      selected = null;
      await refresh();
    } catch (err) {
      report(`Could not move to trash, nothing was deleted: ${message(err)}`);
    }
  }

  function showMenu(event, row) {
    const items = [
      row && !row.dir && ['Open', 'Enter', () => onOpen(row.path)],
      ['New file', '', () => add('file', row)],
      ['New folder', '', () => add('dir', row)],
      row && ['Rename', 'F2', () => rename(row)],
      row && ['Move to trash', 'Del', () => remove(row)],
      row && ['Copy path', '', () => api.copyPath(row.path, true)],
      row && ['Copy relative path', '', () => api.copyPath(row.path, false)],
    ].filter(Boolean);
    menu.replaceChildren(...items.map(([text, key, run]) => {
      const li = el('li', { role: 'menuitem' });
      li.append(text, el('kbd', { textContent: key }));
      if (text === 'Rename' || text === 'Copy path') li.classList.add('separated');
      li.addEventListener('click', () => { menu.hidden = true; run(); });
      return li;
    }));
    menu.hidden = false;
    menu.style.left = `${Math.min(event.clientX, innerWidth - menu.offsetWidth - 4)}px`;
    menu.style.top = `${Math.min(event.clientY, innerHeight - menu.offsetHeight - 4)}px`;
  }

  window.addEventListener('pointerdown', (e) => { if (!menu.contains(e.target)) menu.hidden = true; }, true);
  window.addEventListener('keydown', (e) => { if (e.key === 'Escape') menu.hidden = true; });
  window.addEventListener('blur', () => { menu.hidden = true; });
  list.addEventListener('contextmenu', (e) => { e.preventDefault(); showMenu(e, null); });
  list.addEventListener('scroll', draw);
  new ResizeObserver(draw).observe(list);
  filter.addEventListener('focus', async () => {
    await refreshing;
    files = await api.list().catch(() => files);
    if (filter.value) build();
  });
  filter.addEventListener('input', () => { list.scrollTop = 0; build(); selected = rows[0]?.path ?? null; draw(); });
  filter.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') { filter.value = ''; build(); }
    if (e.key === 'Enter') {
      const row = rows.find((r) => r.path === selected) ?? rows[0];
      if (row) activate(row);
    }
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') move(e);
  });

  function move(e) {
    e.preventDefault();
    const index = rows.findIndex((r) => r.path === selected);
    const page = Math.max(1, Math.floor(list.clientHeight / ROW) - 1);
    const to = { ArrowDown: index + 1, ArrowUp: index - 1, Home: 0, End: rows.length - 1, PageDown: index + page, PageUp: index - page }[e.key];
    const row = rows[Math.max(0, Math.min(rows.length - 1, to))];
    if (row?.path) select(row.path);
  }

  list.addEventListener('keydown', (e) => {
    const row = rows.find((r) => r.path === selected);
    if (['ArrowDown', 'ArrowUp', 'Home', 'End', 'PageDown', 'PageUp'].includes(e.key)) move(e);
    else if (!row) return;
    else if (e.key === 'Enter') activate(row);
    else if (e.key === 'F2') rename(row);
    else if (e.key === 'Delete') remove(row);
    else if (e.key === 'ArrowRight' && row.dir) {
      if (!expanded.has(row.path)) toggle(row.path, true);
      else if (children.get(row.path)?.length) select(children.get(row.path)[0].path);
    } else if (e.key === 'ArrowLeft') {
      if (row.dir && expanded.has(row.path)) toggle(row.path, false);
      else if (parentOf(row.path)) select(parentOf(row.path));
    } else return;
    e.preventDefault();
  });

  return {
    open,
    refresh,
    reveal,
    draw,
    gitOf,
    setCoverage,
    add,
    collapseAll: () => { expanded.clear(); build(); onChange(); },
    expanded: () => [...expanded],
  };
}
