// Small dialogs: pick from a list or type a value, and a context menu.
import { fuzzy } from './explorer.mjs';

const el = (tag, props = {}) => Object.assign(document.createElement(tag), props);

// items: [{ label, detail, value }]. With no items it asks for text, which may start filled in.
// Resolves null when dismissed.
export function ask(title, items, initial = '') {
  const dialog = el('dialog', { className: 'ask' });
  dialog.setAttribute('aria-label', title);
  const input = el('input', { placeholder: title, spellcheck: false, value: initial });
  input.setAttribute('aria-label', title);
  const list = el('ul');
  dialog.append(input, list);
  document.body.append(dialog);
  return new Promise((resolve) => {
    let result = null;
    let selected = 0;
    let shown = [];
    const done = (value) => { result = value; dialog.close(); };
    const draw = () => {
      if (!items) return;
      const q = input.value.trim();
      shown = q ? items.filter((i) => fuzzy(q, i.label)) : items;
      selected = Math.min(selected, Math.max(shown.length - 1, 0));
      list.replaceChildren(...shown.map((item, i) => {
        const li = el('li', { className: i === selected ? 'selected' : '' });
        li.append(el('span', { textContent: item.label }), el('small', { textContent: item.detail ?? '' }));
        li.addEventListener('click', () => done(item.value));
        return li;
      }));
      list.querySelector('.selected')?.scrollIntoView({ block: 'nearest' });
    };
    input.addEventListener('input', () => { selected = 0; draw(); });
    input.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') { e.preventDefault(); if (!items) done(input.value.trim() || null); else if (shown[selected]) done(shown[selected].value); }
      if (e.key === 'ArrowDown') { e.preventDefault(); selected++; draw(); }
      if (e.key === 'ArrowUp') { e.preventDefault(); selected = Math.max(0, selected - 1); draw(); }
    });
    dialog.addEventListener('click', (e) => { if (e.target === dialog) done(null); });
    dialog.addEventListener('close', () => { dialog.remove(); resolve(result); });
    draw();
    dialog.showModal();
    input.focus();
    input.select();
  });
}

// items: [label, run] pairs; falsy entries are skipped.
export function popup(menu, event, items) {
  event.preventDefault();
  event.stopPropagation();
  menu.replaceChildren(...items.filter(Boolean).map(([text, run]) => {
    const li = el('li', { textContent: text });
    li.setAttribute('role', 'menuitem');
    li.addEventListener('click', () => { menu.hidden = true; run(); });
    return li;
  }));
  menu.hidden = false;
  menu.style.left = `${Math.min(event.clientX, innerWidth - menu.offsetWidth - 4)}px`;
  menu.style.top = `${Math.min(event.clientY, innerHeight - menu.offsetHeight - 4)}px`;
}

// A yes or no question, in place of the system's pop-up. Resolves true only for the action button.
export function confirmBox(message, { ok = 'OK', cancel = 'Cancel', danger = false } = {}) {
  const dialog = el('dialog', { className: 'confirm' });
  dialog.setAttribute('role', 'alertdialog');
  dialog.setAttribute('aria-label', message);
  const icon = el('i', { className: `codicon codicon-${danger ? 'warning' : 'question'}` });
  const text = el('p', { textContent: message });
  const no = el('button', { textContent: cancel, className: 'no' });
  const yes = el('button', { textContent: ok, className: `yes${danger ? ' danger' : ''}` });
  const actions = el('div', { className: 'actions' });
  actions.append(no, yes);
  dialog.append(icon, text, actions);
  document.body.append(dialog);
  return new Promise((resolve) => {
    let answer = false;
    no.addEventListener('click', () => dialog.close());
    yes.addEventListener('click', () => { answer = true; dialog.close(); });
    dialog.addEventListener('close', () => { dialog.remove(); resolve(answer); });
    dialog.showModal();
    // Enter must not destroy anything by accident.
    (danger ? no : yes).focus();
  });
}

// The folder picker. Type a path, or walk the list; resolves the chosen folder or null.
export function pickFolder(api, start) {
  const dialog = el('dialog', { className: 'ask folder' });
  dialog.setAttribute('aria-label', 'Open folder');
  const input = el('input', { spellcheck: false, placeholder: 'Folder path' });
  input.setAttribute('aria-label', 'Folder path');
  const list = el('ul');
  const no = el('button', { textContent: 'Cancel', className: 'no' });
  const yes = el('button', { textContent: 'Open folder', className: 'yes' });
  const actions = el('div', { className: 'actions' });
  actions.append(el('small', { textContent: 'Enter opens a folder below; Ctrl+Enter opens the path shown.' }), no, yes);
  dialog.append(el('h2', { textContent: 'Open folder' }), input, list, actions);
  document.body.append(dialog);

  return new Promise((resolve) => {
    let result = null;
    let entries = [];
    let selected = -1;
    let found = null; // { path, parent, dirs } for the folder being listed
    let request = 0;
    const done = (value) => { result = value; dialog.close(); };

    function draw() {
      list.replaceChildren(...entries.map((entry, i) => {
        const li = el('li', { className: i === selected ? 'selected' : '' });
        li.append(el('i', { className: `codicon codicon-${entry.up ? 'arrow-up' : 'folder'}` }), el('span', { textContent: entry.name }));
        li.addEventListener('click', () => enter(entry.path));
        return li;
      }));
      list.querySelector('.selected')?.scrollIntoView({ block: 'nearest' });
    }

    // What is typed after the last slash filters the folder before it.
    async function update() {
      const mine = ++request;
      const typed = input.value;
      const cut = typed.lastIndexOf('/');
      const next = await api.folders(cut < 0 ? typed : typed.slice(0, cut + 1) || '/');
      if (mine !== request) return;
      found = next;
      const filter = typed.slice(cut + 1).toLowerCase();
      entries = found.dirs
        .filter((d) => d.name.toLowerCase().startsWith(filter) && (filter.startsWith('.') || !d.name.startsWith('.')))
        .slice(0, 500);
      if (!filter && found.parent) entries.unshift({ name: '..', path: found.parent, up: true });
      selected = filter && entries.length ? 0 : -1;
      yes.disabled = !found.exists;
      draw();
    }

    function enter(path) {
      input.value = path.endsWith('/') ? path : `${path}/`;
      input.focus();
      update();
    }
    const openShown = () => found?.exists && done(input.value);

    input.addEventListener('input', update);
    input.addEventListener('keydown', (e) => {
      if (e.key === 'ArrowDown') selected = Math.min(selected + 1, entries.length - 1);
      else if (e.key === 'ArrowUp') selected = Math.max(selected - 1, 0);
      else if (e.key === 'Tab' && entries[Math.max(selected, 0)] && !e.shiftKey) { e.preventDefault(); return enter(entries[Math.max(selected, 0)].path); }
      else if (e.key === 'Enter') {
        e.preventDefault();
        if (!e.ctrlKey && entries[selected]) return enter(entries[selected].path);
        return openShown();
      } else return;
      e.preventDefault();
      draw();
    });
    no.addEventListener('click', () => done(null));
    yes.addEventListener('click', openShown);
    dialog.addEventListener('close', () => { dialog.remove(); resolve(result); });
    dialog.showModal();
    enter(start);
  });
}

// A window of plain information: a heading and short paragraphs, closed with a button or Escape.
export function infoBox(title, paragraphs) {
  const dialog = el('dialog', { className: 'confirm info' });
  dialog.setAttribute('role', 'dialog');
  dialog.setAttribute('aria-label', title);
  const ok = el('button', { textContent: 'OK', className: 'yes' });
  ok.addEventListener('click', () => dialog.close());
  const actions = el('div', { className: 'actions' });
  actions.append(ok);
  dialog.append(el('h2', { textContent: title }), ...paragraphs.map((p) => el('p', { textContent: p })), actions);
  document.body.append(dialog);
  return new Promise((resolve) => {
    dialog.addEventListener('close', () => { dialog.remove(); resolve(); });
    dialog.showModal();
    ok.focus();
  });
}
