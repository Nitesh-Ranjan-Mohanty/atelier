// Web addresses in a file are links: Ctrl+click opens them (in a browser card), as in VS Code. Only http and https
// addresses count, and what ends a sentence after one (a full stop, a closing bracket) is not part of it.
import { Decoration, EditorView, MatchDecorator, ViewPlugin } from '@codemirror/view';

const URL_RE = /https?:\/\/[^\s<>"'`{}|\\^[\]]+/gi;

/** The addresses in a text: [{ from, to, url }] (offsets in the text). */
export function findUrls(text) {
  const out = [];
  for (const m of text.matchAll(URL_RE)) {
    let url = m[0];
    // A bracket that closes one opened inside the address stays; one that does not is the sentence's.
    for (;;) {
      const last = url.at(-1);
      if (/[.,;:!?]/.test(last)) url = url.slice(0, -1);
      else if (last === ')' && (url.match(/\(/g) ?? []).length < (url.match(/\)/g) ?? []).length) url = url.slice(0, -1);
      else break;
    }
    if (url.length > 'https://'.length) out.push({ from: m.index, to: m.index + url.length, url });
  }
  return out;
}

const mark = Decoration.mark({ class: 'cm-url', attributes: { title: 'Ctrl+click to open' } });

/** Underlines the addresses and opens one on Ctrl+click. */
export function urlLinks(onOpen) {
  const matcher = new MatchDecorator({
    regexp: URL_RE,
    decoration: () => mark,
  });
  return [
    ViewPlugin.fromClass(class {
      constructor(view) { this.decorations = matcher.createDeco(view); }

      update(u) { this.decorations = matcher.updateDeco(u, this.decorations); }
    }, { decorations: (v) => v.decorations }),
    EditorView.domEventHandlers({
      mousedown: (e, view) => {
        if (!(e.ctrlKey || e.metaKey) || e.button !== 0) return false;
        const pos = view.posAtCoords({ x: e.clientX, y: e.clientY });
        if (pos === null) return false;
        const line = view.state.doc.lineAt(pos);
        const hit = findUrls(line.text).find((u) => pos >= line.from + u.from && pos <= line.from + u.to);
        if (!hit) return false;
        e.preventDefault();
        onOpen(hit.url);
        return true;
      },
    }),
  ];
}
