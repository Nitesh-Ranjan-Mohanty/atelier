// The New diagram window: the kinds of diagram on the left, a picture of what each one starts as on the right, and a file name.
// "From an outline" is the quick way in for brainstorming: type an indented list (or A -> B -> C) and see it drawn as you go.
import { codicon } from './icons.mjs';
import { drawDiagram, mount } from './diagram.mjs';
import { KINDS, diagramPath, freePath, outlineToMermaid } from './diagramlib.mjs';

const el = (tag, props = {}, ...children) => {
  const node = Object.assign(document.createElement(tag), props);
  node.append(...children);
  return node;
};

const OUTLINE = { id: 'outline', name: 'From an outline', icon: 'list-tree', stem: 'ideas', hint: 'Type an indented list, or lines like A -> B -> C, and see it drawn' };
const SAMPLE = 'Plan the launch\n  Who is it for?\n    Existing users\n    People who have not heard of us\n  What do we say?\n  Where do we say it?\n';

/**
 * @param {HTMLElement} body
 * @param {{ api: any, settings: () => any, openFile: (path: string, at: any) => Promise<void>, close: () => void, report: (text: string) => void, created?: (path: string) => void }} ctx
 * @param {{ folder?: string, kind?: string }} [args]
 */
export function diagramsTool(body, { api, settings, openFile, close, report, created }, args = {}) {
  const folder = String(args.folder ?? settings()['diagrams.folder'] ?? 'docs/diagrams').replace(/^\/+|\/+$/g, '');
  const kinds = [...KINDS, OUTLINE];
  let kind = kinds.find((k) => k.id === args.kind) ?? kinds[0];
  let names = new Set();
  let touched = false; // the person typed a file name, so choosing another kind leaves it alone
  let turn = 0;

  const page = el('div', { className: 'dgn' });
  const list = el('ul', { className: 'dgn-list' });
  list.setAttribute('aria-label', 'Kinds of diagram');
  const main = el('div', { className: 'dgn-main' });
  const outline = el('textarea', { value: SAMPLE, spellcheck: false, id: 'dgn-outline' });
  const outlineBox = el('div', { className: 'dgn-outline', hidden: true },
    el('label', { htmlFor: 'dgn-outline', textContent: 'Your outline' }), outline,
    el('p', { className: 'dgn-hint', textContent: 'An indented list becomes a mind map: the top line is the middle. Lines with arrows, like Sign up -> Verify -> Log in, become a flowchart (-yes-> puts a word on an arrow).' }));
  const preview = el('div', { className: 'dgn-preview' });
  preview.setAttribute('role', 'region');
  preview.setAttribute('aria-label', 'What the new diagram starts as');
  preview.setAttribute('aria-live', 'polite');
  const file = el('input', { id: 'dgn-file', type: 'text', spellcheck: false });
  const create = el('button', { type: 'button', className: 'text primary', textContent: 'Create and open' });
  const problem = el('p', { className: 'dgn-problem', role: 'alert', hidden: true });
  const form = el('div', { className: 'dgn-form' }, el('label', { htmlFor: 'dgn-file', textContent: 'File' }), file, create, problem);
  main.append(outlineBox, preview, form);
  page.append(list, main);
  body.append(page);

  const buttons = new Map();
  for (const k of kinds) {
    const b = el('button', { type: 'button', className: 'dgn-kind' }, codicon(k.icon), el('span', {}, el('strong', { textContent: k.name }), el('small', { textContent: k.hint })));
    b.setAttribute('aria-pressed', 'false');
    b.addEventListener('click', () => choose(k));
    buttons.set(k.id, b);
    list.append(el('li', {}, b));
  }

  // What the new file will hold: the template, or the outline turned into a diagram. Null when there is nothing yet.
  function source() {
    if (kind !== OUTLINE) return kind.text;
    return outlineToMermaid(outline.value)?.text ?? null;
  }

  const note = (text, isError) => preview.replaceChildren(el('p', { className: `dgn-note${isError ? ' error' : ''}`, textContent: text }));
  async function draw() {
    const mine = ++turn;
    const text = source();
    create.disabled = !text;
    if (!text) { note('Type an outline above to see it drawn.'); return; }
    try {
      const drawn = await drawDiagram(text);
      if (mine !== turn) return;
      const holder = el('template');
      holder.innerHTML = drawn.svg;
      const svg = holder.content.querySelector('svg');
      svg.removeAttribute('width');
      svg.removeAttribute('height');
      svg.setAttribute('role', 'img');
      svg.setAttribute('aria-label', `${kind.name}: what a new diagram starts as`);
      svg.style.maxWidth = `${drawn.size.w}px`;
      svg.style.width = '100%';
      const host = el('div', { className: 'dgn-drawing' });
      mount(host, svg, 'svg { display: block; margin: 0 auto; max-width: 100%; max-height: 100%; height: auto; }');
      preview.replaceChildren(host);
    } catch (err) {
      if (mine === turn) note(`This cannot be drawn: ${String(err.message).split('\n')[0]}`, true);
    }
  }

  function choose(next) {
    kind = next;
    for (const [id, b] of buttons) b.setAttribute('aria-pressed', String(id === kind.id));
    outlineBox.hidden = kind !== OUTLINE;
    if (!touched) file.value = freePath(folder, kind.stem, (p) => names.has(p));
    problem.hidden = true;
    draw();
  }

  async function make() {
    problem.hidden = true;
    const found = diagramPath(file.value, folder);
    const text = source();
    const fail = (words) => { problem.textContent = words; problem.hidden = false; };
    if ('error' in found) return fail(found.error);
    if (!text) return fail('There is nothing to draw yet');
    create.disabled = true;
    try {
      await api.create(found.path, false, text);
    } catch (err) {
      create.disabled = false;
      return fail(/EEXIST|exist/i.test(err.message) ? `${found.path} already exists. Choose another name.` : String(err.message).replace(/^.*?Error: /, ''));
    }
    report(`Created ${found.path}`);
    created?.(found.path);
    close();
    await openFile(found.path, { line: 1, col: 0, length: 0 });
    return undefined;
  }
  create.addEventListener('click', make);
  file.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); make(); } });
  file.addEventListener('input', () => { touched = true; });
  let later = null;
  outline.addEventListener('input', () => { clearTimeout(later); later = setTimeout(draw, 250); });

  // Names already in the folder, so the first suggestion is free.
  api.entries(folder).then((found) => { names = new Set(found.map((e) => e.path)); }, () => {}).finally(() => {
    if (!touched) file.value = freePath(folder, kind.stem, (p) => names.has(p));
  });
  choose(kind);
  buttons.get(kind.id).focus();

  return { dispose: () => { turn++; clearTimeout(later); }, show: () => buttons.get(kind.id).focus() };
}
