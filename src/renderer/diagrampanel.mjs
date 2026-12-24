// The Diagrams view in the side bar: the diagrams in the project, and a way to start one.
import { codicon, fileIcon } from './icons.mjs';
import { KINDS, isDiagram } from './diagramlib.mjs';

const el = (tag, props = {}, ...children) => {
  const node = Object.assign(document.createElement(tag), props);
  node.append(...children.filter((c) => c !== null && c !== undefined && c !== false));
  return node;
};
const nameOf = (p) => p.slice(p.lastIndexOf('/') + 1);
const dirOf = (p) => p.slice(0, Math.max(p.lastIndexOf('/'), 0));

/** The diagram files among a project's paths, by folder and then name. */
export function diagramFiles(paths) {
  return paths.filter(isDiagram).sort((a, b) => dirOf(a).localeCompare(dirOf(b)) || nameOf(a).localeCompare(nameOf(b), undefined, { numeric: true }));
}

/**
 * @param {{ body: HTMLElement, list: () => Promise<string[]>, onOpen: (path: string) => void, onNew: (kind?: string) => void }} deps
 */
export function createDiagramsPanel({ body, list, onOpen, onNew }) {
  let turn = 0;
  const item = (icon, name, detail, title, run) => {
    const b = el('button', { type: 'button', className: 'dg-side-item', title }, icon, el('span', { className: 'name', textContent: name }), detail ? el('small', { textContent: detail }) : null);
    b.addEventListener('click', run);
    return el('li', {}, b);
  };

  async function refresh() {
    const mine = ++turn;
    let files = null;
    try { files = diagramFiles(await list()); } catch { /* shown below */ }
    if (mine !== turn) return;

    const mine_ = el('ul', { className: 'tree' });
    mine_.setAttribute('aria-label', 'Diagrams in this project');
    if (files === null) mine_.append(el('li', { className: 'empty', textContent: 'The diagrams could not be listed' }));
    else if (!files.length) mine_.append(el('li', { className: 'empty', textContent: 'None yet. Start one below, or add a .mmd file.' }));
    else for (const path of files) mine_.append(item(fileIcon(path), nameOf(path), dirOf(path), path, () => onOpen(path)));

    const templates = el('ul', { className: 'tree' });
    templates.setAttribute('aria-label', 'Templates');
    for (const kind of KINDS) templates.append(item(codicon(kind.icon), kind.name, '', kind.hint, () => onNew(kind.id)));
    templates.append(item(codicon('list-tree'), 'From an outline', '', 'Type an indented list, or lines like A -> B -> C, and see it drawn', () => onNew('outline')));

    body.replaceChildren(
      el('p', { className: 'dg-side-title' }, 'Your diagrams', files?.length ? el('span', { className: 'count', textContent: String(files.length) }) : null),
      mine_,
      el('p', { className: 'dg-side-title', textContent: 'Start from a template' }),
      templates,
    );
  }

  return { refresh };
}
