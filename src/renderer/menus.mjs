// The menu bar (File, Edit, Selection, View, Go, Run, Terminal, Help): every item is a command from the
// palette, so a menu and its shortcut never disagree. An item whose command is not there is left out.
//
// An item is a command id, "-" for a line, or [id, shortcut shown] for the editor's own keys, which are
// handled by the editor and so are not in the list of shortcuts the app keeps.

export const MENUS = [
  { label: 'File', items: ['file.new', 'diagram.new', 'wiki.new', 'folder.open', 'folder.recent', '-', 'file.save', 'file.saveAll', 'file.autoSave', '-', 'canvas.close', 'editors.closeOthers', 'editors.closeAll', 'editors.reopen', '-',
    'settings', 'shortcuts.open', 'snippets.configure', 'view.theme.pick', '-', 'profile.export', 'profile.import', '-', 'window.close'] },
  { label: 'Edit', items: [['editor.undo', 'Ctrl+Z'], ['editor.redo', 'Ctrl+Y'], '-', ['editor.cut', 'Ctrl+X'], ['editor.copy', 'Ctrl+C'], ['editor.paste', 'Ctrl+V'], '-', ['editor.find', 'Ctrl+F'], ['editor.replace', 'Ctrl+H'], 'file.search', '-',
    ['editor.toggleComment', 'Ctrl+/'], 'emmet.wrap', 'lsp.format', 'lsp.organizeImports', 'lsp.removeUnused', '-', 'editor.joinLines', 'editor.sortAscending', 'editor.deleteDuplicates', 'editor.trimWhitespace', '-', 'snippets.insert'] },
  { label: 'Selection', items: [['editor.selectAll', 'Ctrl+A'], 'editor.expandSelection', 'editor.shrinkSelection', '-', ['editor.copyLineUp', 'Shift+Alt+Up'], ['editor.copyLineDown', 'Shift+Alt+Down'], ['editor.moveLineUp', 'Alt+Up'], ['editor.moveLineDown', 'Alt+Down'], '-',
    ['editor.addCursorAbove', 'Ctrl+Alt+Up'], ['editor.addCursorBelow', 'Ctrl+Alt+Down'], 'editor.cursorsAtLineEnds', ['editor.selectNext', 'Ctrl+D'], 'editor.selectOccurrences'] },
  { label: 'View', items: ['palette', '-', 'view.explorer', 'file.search', 'view.scm', 'view.problems', 'view.outline', 'view.diagrams', 'view.wiki', 'view.parlament', 'view.quality', 'view.tests', 'debug.show', '-', 'view.terminal', 'kube', 'db', '-',
    'view.wordWrap', 'view.minimap', 'view.whitespace', 'view.lineNumbers', 'view.stickyScroll', '-', 'view.sidebar', 'view.zen', 'window.fullscreen', '-', 'view.zoomIn', 'view.zoomOut', 'view.zoomReset', '-', 'canvas.tidy', 'canvas.fit'] },
  { label: 'Go', items: ['nav.back', 'nav.forward', '-', 'file.find', 'file.goToLine', 'lsp.symbols', 'lsp.workspaceSymbols', '-', 'lsp.definition', 'lsp.typeDefinition', 'lsp.implementation', 'lsp.references', '-', 'editor.nextProblem', 'editor.previousProblem', 'editor.nextChange', 'editor.previousChange', '-', 'editors.next'] },
  { label: 'Run', items: ['debug.start', 'debug.runWithout', 'debug.startWith', 'debug.select', 'debug.attach', 'debug.openLaunch', '-', 'debug.stop', 'debug.restart', 'debug.pause', '-', 'debug.over', 'debug.into', 'debug.out', '-', 'debug.breakpoint', 'debug.conditional', 'debug.logpoint', 'debug.hitCount', 'debug.editBreakpoint', 'debug.disableAll', 'debug.enableAll', 'debug.removeAll', 'debug.exceptions', 'debug.watch', '-', 'debug.show', '-', 'tasks.build', 'tasks.test', 'tasks.run', 'tasks.rerun', 'tasks.restart', 'tasks.terminate', 'tasks.configure'] },
  { label: 'Terminal', items: ['terminal.new', 'terminal.split', 'canvas.terminal', 'view.terminal', '-', 'terminal.runSelection', 'terminal.runFile', '-', 'terminal.find', 'terminal.rename', 'terminal.clear', 'terminal.profile', '-', 'tasks.run', 'tasks.build'] },
  { label: 'Help', items: ['welcome.show', 'palette', 'shortcuts.open', 'help.accessibility', '-', 'notifications.show', 'help.logs', 'diagnostics', 'help.devtools', '-', 'help.about'] },
];

/**
 * The menus with only the items whose commands exist, each as { id, title, key, hint } or '-'.
 * @param {typeof MENUS} menus
 * @param {{ has: (id: string) => boolean, title: (id: string) => string, key: (id: string) => string }} commands
 */
export function menusFor(menus, commands) {
  return menus.map((menu) => {
    const items = [];
    for (const item of menu.items) {
      if (item === '-') { if (items.length && items.at(-1) !== '-') items.push('-'); continue; }
      const [id, hint] = Array.isArray(item) ? item : [item, ''];
      if (!commands.has(id)) continue;
      items.push({ id, title: commands.title(id), key: commands.key(id) || hint });
    }
    while (items.at(-1) === '-') items.pop();
    return { label: menu.label, items };
  }).filter((menu) => menu.items.length);
}

const el = (tag, props = {}) => Object.assign(document.createElement(tag), props);

/**
 * The bar. Click a name to open its menu; with one open, moving over another name opens that one; arrow keys
 * move and Enter runs; Escape closes. The text of a title after "Group: " is shown, as the menu has the group.
 * @param {{ bar: HTMLElement, commands: any, run: (id: string) => void }} deps
 */
export function createMenuBar({ bar, commands, run }) {
  const drop = el('ul', { className: 'menu-drop', hidden: true });
  drop.setAttribute('role', 'menu');
  document.body.append(drop);
  let openIndex = -1;
  let buttons = [];
  let data = [];
  let selected = -1;

  const items = () => [...drop.querySelectorAll('li[data-id]')];
  const pick = (i) => {
    const all = items();
    selected = all.length ? (i + all.length) % all.length : -1;
    all.forEach((li, n) => li.classList.toggle('selected', n === selected));
  };

  function close() {
    drop.hidden = true;
    openIndex = -1;
    selected = -1;
    buttons.forEach((b) => b.setAttribute('aria-expanded', 'false'));
  }

  // The shortcuts shown are as they are when the menu opens, not as they were when the bar was made.
  const compute = () => menusFor(MENUS, {
    has: (id) => commands.has(id),
    title: (id) => commands.all().find((c) => c.id === id)?.title ?? id,
    key: (id) => commands.bindings().find((b) => b.id === id)?.key ?? '',
  });

  function show(index) {
    const fresh = compute();
    if (fresh[index]?.label === data[index]?.label) data = fresh;
    openIndex = index;
    buttons.forEach((b, i) => b.setAttribute('aria-expanded', String(i === index)));
    drop.replaceChildren(...data[index].items.map((item) => {
      if (item === '-') return el('li', { className: 'sep', role: 'separator' });
      const li = el('li', { role: 'menuitem' });
      li.dataset.id = item.id;
      li.append(el('span', { textContent: item.title.replace(/^[^:]{2,20}: /, '') }), el('kbd', { textContent: item.key }));
      li.addEventListener('click', () => { close(); run(item.id); });
      li.addEventListener('mousemove', () => pick(items().indexOf(li)));
      return li;
    }));
    const box = buttons[index].getBoundingClientRect();
    drop.hidden = false;
    drop.style.left = `${box.left}px`;
    drop.style.top = `${box.bottom}px`;
    drop.style.maxHeight = `${innerHeight - box.bottom - 8}px`;
    pick(-1);
  }

  function build() {
    data = compute();
    buttons = data.map((menu, i) => {
      const b = el('button', { type: 'button', textContent: menu.label, className: 'menu-button' });
      b.setAttribute('aria-haspopup', 'menu');
      b.setAttribute('aria-expanded', 'false');
      b.addEventListener('click', () => (openIndex === i ? close() : show(i)));
      b.addEventListener('mouseenter', () => { if (openIndex >= 0 && openIndex !== i) show(i); });
      return b;
    });
    bar.replaceChildren(...buttons);
  }

  window.addEventListener('pointerdown', (e) => { if (openIndex >= 0 && !drop.contains(e.target) && !bar.contains(e.target)) close(); }, true);
  window.addEventListener('blur', close);
  window.addEventListener('keydown', (e) => {
    if (openIndex < 0) {
      // Alt then a letter opens the menu that starts with it, as the menu bar does elsewhere.
      return;
    }
    if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); close(); }
    else if (e.key === 'ArrowDown') { e.preventDefault(); pick(selected + 1); }
    else if (e.key === 'ArrowUp') { e.preventDefault(); pick(selected - 1); }
    else if (e.key === 'ArrowRight') { e.preventDefault(); show((openIndex + 1) % data.length); }
    else if (e.key === 'ArrowLeft') { e.preventDefault(); show((openIndex + data.length - 1) % data.length); }
    else if (e.key === 'Enter' && selected >= 0) { e.preventDefault(); const id = items()[selected].dataset.id; close(); run(id); }
  }, true);

  return { build, close, count: () => data.length };
}
