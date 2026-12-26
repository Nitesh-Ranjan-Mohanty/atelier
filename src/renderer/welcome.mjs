// The Welcome card: start something, return to a recent folder, and see the keys that matter most.
import { codicon } from './icons.mjs';

const el = (tag, props = {}) => Object.assign(document.createElement(tag), props);

// What the page offers to learn, as [command id, what it does].
export const TIPS = [
  ['palette', 'Find and run any command'],
  ['file.find', 'Open a file by a few letters of its name'],
  ['file.goToLine', 'Go to a line'],
  ['file.search', 'Search in every file'],
  ['view.terminal', 'Show the terminal'],
  ['view.scm', 'Source control'],
  ['settings', 'Settings'],
  ['shortcuts.open', 'Change keyboard shortcuts'],
];

/**
 * @param {HTMLElement} body
 * @param {{ api: any, commands: any, run: (id: string) => void, openFolder: (path: string) => void, settings: () => any, save: (changes: any) => void }} ctx
 */
export function welcomeTool(body, { api, commands, run, openFolder, settings, save }) {
  const page = el('div', { className: 'welcome' });
  page.append(el('h1', { textContent: 'Atelier' }), el('p', { className: 'lead', textContent: 'A code editor on a canvas: files, terminals and previews side by side.' }));

  const start = el('section');
  start.append(el('h2', { textContent: 'Start' }));
  const action = (icon, text, id) => {
    const b = el('button', { type: 'button', className: 'link' });
    b.append(codicon(icon), text);
    b.addEventListener('click', () => run(id));
    start.append(b);
  };
  action('new-file', 'New file', 'file.new');
  action('type-hierarchy', 'New diagram: mind map, flowchart, sequence…', 'diagram.new');
  action('book', 'Wiki: new page from a template', 'wiki.new');
  action('law', 'Agent Code Factory: tickets and agents', 'view.parlament');
  action('folder-opened', 'Open folder…', 'folder.open');
  action('repo-clone', 'Clone a repository…', 'git.clone');
  action('terminal', 'Open a terminal on the canvas', 'canvas.terminal');
  page.append(start);

  const recent = el('section');
  recent.append(el('h2', { textContent: 'Recent' }));
  const list = el('ul', { className: 'recent' });
  recent.append(list);
  page.append(recent);
  api.recentFolders().then((folders) => {
    if (!folders.length) { list.append(el('li', { className: 'none', textContent: 'No folders opened yet' })); return; }
    list.append(...folders.slice(0, 8).map((folder) => {
      const li = el('li');
      const b = el('button', { type: 'button', className: 'link', title: folder });
      b.append(codicon('folder'), folder.slice(folder.lastIndexOf('/') + 1) || folder, el('small', { textContent: folder }));
      b.addEventListener('click', () => openFolder(folder));
      li.append(b);
      return li;
    }));
  }).catch(() => {});

  const learn = el('section');
  learn.append(el('h2', { textContent: 'Learn' }));
  const keys = el('dl');
  for (const [id, text] of TIPS) {
    if (!commands.has(id)) continue;
    const key = commands.bindings().find((b) => b.id === id)?.key ?? '';
    keys.append(el('dt', { textContent: text }), el('dd', {}));
    if (key) keys.lastElementChild.append(el('kbd', { textContent: key }));
    else {
      const b = el('button', { type: 'button', className: 'link', textContent: 'Open' });
      b.addEventListener('click', () => run(id));
      keys.lastElementChild.append(b);
    }
  }
  learn.append(keys);
  page.append(learn);

  const show = el('label', { className: 'startup' });
  const box = el('input', { type: 'checkbox', checked: settings()['workbench.startupEditor'] !== 'none' });
  box.addEventListener('change', () => save({ 'workbench.startupEditor': box.checked ? 'welcomePage' : 'none' }));
  show.append(box, ' Show this page when no folder is open');
  page.append(show);

  body.append(page);
  return { dispose: () => {}, show: () => {} };
}
