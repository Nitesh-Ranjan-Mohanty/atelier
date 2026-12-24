// The Outline view: the symbols of the file being edited, as a tree. A language server gives them when
// there is one; otherwise the shape of the text does (headings, functions, classes).
import { codicon } from './icons.mjs';
import { fallbackSymbols } from './symbols.mjs';

const el = (tag, props = {}) => Object.assign(document.createElement(tag), props);
const ICONS = {
  Class: 'symbol-class', Method: 'symbol-method', Function: 'symbol-function', Variable: 'symbol-variable', Field: 'symbol-field',
  Property: 'symbol-property', Interface: 'symbol-interface', Struct: 'symbol-structure', Enum: 'symbol-enum', EnumMember: 'symbol-enum-member',
  Constant: 'symbol-constant', Module: 'symbol-namespace', Namespace: 'symbol-namespace', Package: 'symbol-namespace', Constructor: 'symbol-method',
  Heading: 'symbol-string', Key: 'symbol-key', String: 'symbol-string', Number: 'symbol-numeric', Boolean: 'symbol-boolean', Array: 'symbol-array', Object: 'symbol-object',
};

export function createOutline({ list, title, current, onPick }) {
  let timer = null;
  let version = 0;
  let last = null;

  async function load(card) {
    const mine = ++version;
    let symbols = [];
    if (card.language?.outline) symbols = await card.language.outline().catch(() => []);
    if (!symbols.length) symbols = fallbackSymbols(card.id, card.editor.state.doc.toString());
    if (mine !== version) return;
    last = { path: card.id, symbols };
    draw(card);
  }

  function draw(card) {
    title.textContent = card ? card.id.slice(card.id.lastIndexOf('/') + 1) : '';
    if (!card || !last || last.path !== card.id) {
      list.replaceChildren(el('li', { className: 'empty', textContent: card ? 'Reading the file…' : 'Open a file to see its outline.' }));
      return;
    }
    if (!last.symbols.length) { list.replaceChildren(el('li', { className: 'empty', textContent: 'No symbols found in this file.' })); return; }
    list.replaceChildren(...last.symbols.map((s) => {
      const row = el('li');
      row.style.paddingLeft = `${12 + (s.depth ?? 0) * 14}px`;
      row.title = `${s.kind} ${s.name}, line ${s.line}`;
      row.append(codicon(ICONS[s.kind] ?? 'symbol-misc'), el('span', { className: 'name', textContent: s.name }), el('small', { textContent: String(s.line) }));
      row.addEventListener('click', () => onPick(last.path, { line: s.line, col: s.col ?? 0, length: 0 }));
      return row;
    }));
  }

  return {
    /** Read the file now (another file came to the front) or after a pause (the text changed). */
    refresh(immediately = true) {
      clearTimeout(timer);
      const card = current();
      if (!card?.editor) { last = null; version++; draw(null); return; }
      if (last?.path !== card.id) { last = null; draw(card); }
      if (immediately) load(card);
      else timer = setTimeout(() => load(card), 700);
    },
    clear() { clearTimeout(timer); version++; last = null; draw(null); },
  };
}
