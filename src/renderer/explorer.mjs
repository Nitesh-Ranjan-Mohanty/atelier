// The file tree. Folders load when expanded and only visible rows are in the DOM.

import { codicon, fileIcon } from './icons.mjs';
import { confirmBox } from './ask.mjs';
import { canDrop, copyName, nameOf, rangeBetween, sortEntries, topLevel } from './filesops.mjs';
import { matcher } from './globs.mjs';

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

const DRAG = 'application/x-atelier-paths';

export function createExplorer({ list, filter, menu, api, onOpen, onRenamed, onRemoved, onChange, onStatus, isOpen, report, onCompare, onFindIn, onTerminal, onNewDiagram, beforeRename }) {
  let children = new Map(); // folder path -> entries, '' is the root
  let expanded = new Set();
  let status = {};
  let marked = new Set(); // folders that contain changes
  let coverage = new Map(); // file or folder path -> { hit, total }, while live tests run
  let issues = new Map(); // file or folder path -> { count, worst }, while quality runs
  let files = [];
  let rows = [];
  let selected = null;
  let editing = null; // { kind: 'file' | 'dir' | 'rename', parent, path }
  let generation = 0;
  let picked = new Set(); // every row that is chosen; selected is the one the keyboard is on
  let anchor = null; // where a Shift+click or Shift+arrow range starts
  let clip = null; // { mode: 'copy' | 'cut', paths } from Copy and Cut
  let compareWith = null; // the file chosen with "Select for compare"
  let isExcluded = () => false;
  let order = 'default';
  let problems = new Map(); // file or folder path -> { errors, warnings }

  // What the explorer lists of a folder: without what files.exclude covers, in the order the setting says.
  const shape = (entries) => sortEntries(entries.filter((e) => !isExcluded(e.path)), order);
  const chosen = () => topLevel(picked.size ? [...picked] : selected ? [selected] : []);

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
      .filter((path) => !isExcluded(path))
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
          // The language server may want the imports of this file changed first.
          await beforeRename?.(path, dest);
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
    li.classList.toggle('selected', row.path === selected || picked.has(row.path));
    li.draggable = true;
    li.addEventListener('dragstart', (e) => {
      const paths = picked.has(row.path) ? topLevel([...picked]) : [row.path];
      e.dataTransfer.setData(DRAG, JSON.stringify(paths));
      e.dataTransfer.effectAllowed = 'copyMove';
    });
    const bad = problems.get(row.path);
    if (bad) {
      li.classList.add(bad.errors ? 'has-error' : 'has-warning');
      li.append(el('span', { className: `pcount ${bad.errors ? 'error' : 'warning'}`, textContent: String(bad.errors || bad.warnings), title: `${bad.errors} error${bad.errors === 1 ? '' : 's'}, ${bad.warnings} warning${bad.warnings === 1 ? '' : 's'}` }));
    }
    li.classList.toggle('open', isOpen(row.path));
    if (isDir) li.setAttribute('aria-expanded', expanded.has(row.path));
    li.setAttribute('aria-level', row.depth + 1);
    li.setAttribute('aria-selected', row.path === selected);
    if (row.path === selected) list.setAttribute('aria-activedescendant', li.id);
    if (isDir) {
      li.addEventListener('dragover', (e) => { if (e.dataTransfer.types.includes(DRAG)) { e.preventDefault(); e.stopPropagation(); e.dataTransfer.dropEffect = e.ctrlKey ? 'copy' : 'move'; li.classList.add('drop'); } });
      li.addEventListener('dragleave', () => li.classList.remove('drop'));
      li.addEventListener('drop', (e) => { li.classList.remove('drop'); dropOn(e, row.path); });
    }
    if (git) li.classList.add(`git-${git}`);
    li.append(label(row));
    if (row.found) li.append(el('small', { textContent: parentOf(row.path) }));
    const found = issues.get(row.path);
    if (found) li.append(el('span', { className: `qcount ${found.worst}`, textContent: String(found.count), title: `${found.count} quality issue${found.count === 1 ? '' : 's'}` }));
    const run = coverage.get(row.path);
    if (run) {
      const percent = Math.floor((run.hit / run.total) * 100);
      li.append(el('span', { className: `pct ${percent >= 80 ? 'high' : percent >= 50 ? 'medium' : 'low'}`, textContent: `${percent}%`, title: `${run.hit} of ${run.total} lines run by tests` }));
    }
    if (git && git !== 'I') li.append(el('span', { className: 'badge', textContent: git, title: GIT[git] }));
    else if (isDir && marked.has(row.path)) li.append(el('span', { className: 'badge git-M', textContent: '•', title: 'Contains changes' }));
    li.addEventListener('click', (e) => activate(row, e));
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
    picked = new Set([path]);
    anchor = path;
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

  // Files and the folders above them show how many issues are inside, coloured by the worst kind.
  function setQuality(files) {
    const order = ['bug', 'vulnerability', 'hotspot', 'smell'];
    const next = new Map();
    for (const [path, { issues: list }] of Object.entries(files)) {
      if (!list.length) continue;
      const worst = order[Math.min(...list.map((i) => order.indexOf(i.type)))];
      for (let p = path; p; p = parentOf(p)) {
        const sum = next.get(p) ?? { count: 0, worst };
        next.set(p, { count: sum.count + list.length, worst: order.indexOf(worst) < order.indexOf(sum.worst) ? worst : sum.worst });
      }
    }
    if (JSON.stringify([...next]) === JSON.stringify([...issues])) return;
    issues = next;
    draw();
  }

  async function load(dir) {
    const gen = generation;
    const found = await api.entries(dir);
    if (gen === generation) children.set(dir, shape(found));
  }

  async function toggle(path, open = !expanded.has(path)) {
    if (open) {
      expanded.add(path);
      await load(path).catch(fail);
    } else expanded.delete(path);
    build();
    onChange();
  }

  function activate(row, event) {
    // Ctrl+click chooses one more, Shift+click everything from the last one to here; neither opens anything.
    if (event?.ctrlKey || event?.metaKey) {
      if (picked.has(row.path)) picked.delete(row.path); else picked.add(row.path);
      selected = row.path;
      anchor = row.path;
      return draw();
    }
    if (event?.shiftKey && anchor) {
      picked = new Set(rangeBetween(rows, anchor, row.path));
      selected = row.path;
      return draw();
    }
    selected = row.path;
    picked = new Set([row.path]);
    anchor = row.path;
    if (row.dir) return toggle(row.path);
    build();
    return onOpen(row.path);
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
      open.forEach((d, i) => { if (listed[i]) next.set(d, shape(listed[i])); else expanded.delete(d); });
      // The file list can hold tens of thousands of names; compare it without serializing.
      const sameFiles = nextFiles === files || (nextFiles.length === files.length && nextFiles.every((f, i) => f === files[i]));
      const sameTree = JSON.stringify([...next]) === JSON.stringify([...children]) && JSON.stringify(nextStatus) === JSON.stringify(status);
      children = next;
      status = nextStatus;
      files = nextFiles;
      if (sameFiles && sameTree) return;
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

  let opened = false;
  async function open(savedExpanded = []) {
    opened = true;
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

  // One path or several: one question, then each goes to the trash.
  async function remove(row) {
    const paths = row && !picked.has(row.path) ? [row.path] : chosen();
    if (!paths.length) return;
    const unsaved = paths.reduce((n, p) => n + onRemoved(p, true), 0);
    const extra = unsaved ? `\n\n${unsaved} open file(s) have unsaved changes that will be lost.` : '';
    const what = paths.length === 1 ? `${(row ?? rows.find((r) => r.path === paths[0]))?.dir ? 'folder' : 'file'} "${paths[0]}"` : `these ${paths.length} items`;
    if (!(await confirmBox(`Move ${what} to the trash?${extra}`, { ok: 'Move to trash', danger: true }))) return;
    try {
      for (const p of paths) { await api.trash(p); onRemoved(p, false); }
      selected = null;
      picked = new Set();
      await refresh();
    } catch (err) {
      report(`Could not move to trash, nothing more was deleted: ${message(err)}`);
      await refresh().catch(() => {});
    }
  }

  // ---- copy, cut, paste, duplicate and drag ----
  const kindOf = (path) => rows.find((r) => r.path === path)?.dir ?? [...children.values()].some((list) => list.some((e) => e.path === path && e.dir));

  // Puts paths in a folder: copies them with a free name, or moves them (a move that would clash is refused).
  // One at a time, and each looks at the folder as it is then, so two quick pastes do not choose the same name.
  let queue = Promise.resolve();
  const transfer = (paths, folder, mode) => (queue = queue.then(() => transferNow(paths, folder, mode), () => transferNow(paths, folder, mode)));
  async function transferNow(paths, folder, mode) {
    if (folder) { expanded.add(folder); if (!children.has(folder)) await load(folder).catch(fail); }
    const taken = new Set((await api.entries(folder).catch(() => children.get(folder) ?? [])).map((e) => e.name));
    let done = 0;
    try {
      for (const from of paths) {
        const name = nameOf(from);
        const isDir = kindOf(from);
        if (mode === 'cut' && taken.has(name)) throw new Error(`${name} already exists in ${folder || 'the folder'}`);
        const to = (folder ? folder + '/' : '') + (mode === 'cut' ? name : copyName(name, isDir, taken));
        taken.add(nameOf(to));
        if (mode === 'cut') { await api.moveFile(from, to); expanded = new Set([...expanded].map((p) => (p === from || p.startsWith(`${from}/`) ? to + p.slice(from.length) : p))); onRenamed(from, to); } else await api.copyFile(from, to);
        selected = to;
        picked = new Set([to]);
        done++;
      }
    } catch (err) {
      fail(err);
    }
    await refresh();
    build();
    onChange();
    return done;
  }

  function copyChosen(mode) {
    const paths = chosen();
    if (!paths.length) return;
    clip = { mode, paths };
    report(`${mode === 'cut' ? 'Cut' : 'Copied'} ${paths.length === 1 ? paths[0] : `${paths.length} items`}; paste it in a folder`);
  }

  async function paste(row) {
    if (!clip) return report('Nothing was copied or cut here');
    const { mode, paths } = clip;
    // With no row to go by (the chosen file is in a folder that is folded), the chosen path says where.
    const at = row ?? (selected ? { path: selected, dir: !!kindOf(selected) } : null);
    const done = await transfer(paths, folderFor(at), mode);
    if (mode === 'cut' && done === paths.length) clip = null;
  }

  async function duplicate(row) {
    const paths = row && !picked.has(row.path) ? [row.path] : chosen();
    for (const p of paths) await transfer([p], parentOf(p), 'copy');
  }

  async function dropOn(e, folder) {
    if (!e.dataTransfer.types.includes(DRAG)) return;
    e.preventDefault();
    e.stopPropagation();
    let paths;
    try { paths = JSON.parse(e.dataTransfer.getData(DRAG)); } catch { return; }
    const copy = e.ctrlKey || e.altKey;
    const moving = copy ? paths : canDrop(paths, folder);
    if (moving.length) await transfer(moving, folder, copy ? 'copy' : 'cut');
  }

  function showMenu(event, row) {
    const several = picked.size > 1 && row && picked.has(row.path);
    const two = several && picked.size === 2 && [...picked].every((p) => !kindOf(p)) ? [...picked] : null;
    const items = [
      row && !row.dir && !several && ['Open', 'Enter', () => onOpen(row.path)],
      !several && ['New file', '', () => add('file', row)],
      !several && ['New folder', '', () => add('dir', row)],
      onNewDiagram && !several && ['New diagram…', '', () => onNewDiagram(folderFor(row))],
      '-',
      row && !several && ['Reveal in file manager', '', () => api.revealFile(row.path)],
      onTerminal && !several && ['Open in terminal', '', () => onTerminal(folderFor(row))],
      onFindIn && !several && ['Find in folder…', '', () => onFindIn(folderFor(row))],
      '-',
      row && ['Cut', 'Ctrl+X', () => { if (!picked.has(row.path)) select(row.path); copyChosen('cut'); }],
      row && ['Copy', 'Ctrl+C', () => { if (!picked.has(row.path)) select(row.path); copyChosen('copy'); }],
      clip && ['Paste', 'Ctrl+V', () => paste(row)],
      row && ['Duplicate', '', () => duplicate(row)],
      '-',
      row && !several && ['Copy path', '', () => api.copyPath(row.path, true)],
      row && !several && ['Copy relative path', '', () => api.copyPath(row.path, false)],
      '-',
      onCompare && row && !row.dir && !several && ['Select for compare', '', () => { compareWith = row.path; report(`${row.path} is chosen; use "Compare with selected" on another file`); }],
      onCompare && row && !row.dir && !several && compareWith && compareWith !== row.path && ['Compare with selected', '', () => onCompare(compareWith, row.path)],
      onCompare && two && ['Compare the two selected files', '', () => onCompare(two[0], two[1])],
      '-',
      row && !several && ['Rename', 'F2', () => rename(row)],
      row && ['Move to trash', 'Del', () => remove(row)],
    ].filter(Boolean).filter((item, i, all) => item !== '-' || (i > 0 && all[i - 1] !== '-' && i < all.length - 1));
    menu.replaceChildren(...items.map((item) => {
      if (item === '-') return el('li', { className: 'sep', role: 'separator' });
      const [text, key, run] = item;
      const li = el('li', { role: 'menuitem' });
      li.append(text, el('kbd', { textContent: key }));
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
  // Dropping on empty space (or on a file) puts things in the folder at the top.
  list.addEventListener('dragover', (e) => { if (e.dataTransfer.types.includes(DRAG)) { e.preventDefault(); e.dataTransfer.dropEffect = e.ctrlKey ? 'copy' : 'move'; } });
  list.addEventListener('drop', (e) => dropOn(e, ''));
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
    if (!row?.path) return;
    if (e.shiftKey && anchor) {
      // Shift+arrow extends what is chosen from where it began.
      const keep = anchor;
      select(row.path);
      anchor = keep;
      picked = new Set(rangeBetween(rows, keep, row.path));
      draw();
    } else select(row.path);
  }

  list.addEventListener('keydown', (e) => {
    const row = rows.find((r) => r.path === selected);
    if (['ArrowDown', 'ArrowUp', 'Home', 'End', 'PageDown', 'PageUp'].includes(e.key)) move(e);
    else if (!row) return;
    else if (e.key === 'Enter') activate(row);
    else if (e.key === 'F2') rename(row);
    else if (e.key === 'Delete') remove(null);
    else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'c') copyChosen('copy');
    else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'x') copyChosen('cut');
    else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'v') paste(row);
    else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'a') { picked = new Set(rows.filter((r) => r.path).map((r) => r.path)); draw(); }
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
    setQuality,
    // Files and folders with errors or warnings from the language servers: path -> { errors, warnings }.
    setProblems: (files) => {
      const next = new Map();
      for (const [path, { errors, warnings }] of Object.entries(files)) {
        if (!errors && !warnings) continue;
        for (let p = path; p; p = parentOf(p)) {
          const sum = next.get(p) ?? { errors: 0, warnings: 0 };
          next.set(p, { errors: sum.errors + errors, warnings: sum.warnings + warnings });
        }
      }
      if (JSON.stringify([...next]) === JSON.stringify([...problems])) return;
      problems = next;
      draw();
    },
    // files.exclude and the sort order changed: what is listed is made again.
    configure: ({ exclude, sortOrder }) => {
      isExcluded = matcher(exclude);
      order = sortOrder || 'default';
      // Before a folder is open there is nothing to list yet.
      if (!opened) return Promise.resolve();
      children = new Map();
      return refresh();
    },
    add,
    paste: (row) => paste(row ?? rows.find((r) => r.path === selected)),
    copy: copyChosen,
    selectedPaths: chosen,
    collapseAll: () => { expanded.clear(); build(); onChange(); },
    expanded: () => [...expanded],
  };
}
