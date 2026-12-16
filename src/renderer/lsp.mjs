// Errors, completion, hover and go to definition for one editor, from a language server.
import { EditorView, hoverTooltip, keymap } from '@codemirror/view';
import { autocompletion } from '@codemirror/autocomplete';
import { lintGutter, setDiagnostics } from '@codemirror/lint';

const SUPPORTED = /\.(m?js|cjs|jsx|ts|tsx|go)$/;
const TYPES = { 2: 'method', 3: 'function', 4: 'function', 5: 'property', 6: 'variable', 7: 'class', 8: 'interface', 9: 'namespace', 10: 'property', 14: 'keyword', 21: 'constant', 22: 'class' };
const SEVERITY = { 1: 'error', 2: 'warning', 3: 'info', 4: 'info' };

const positionOf = (doc, pos) => {
  const line = doc.lineAt(pos);
  return { line: line.number - 1, character: pos - line.from };
};
const offsetOf = (doc, { line, character }) => {
  const found = doc.line(Math.min(line + 1, doc.lines));
  return Math.min(found.from + character, found.to);
};
const textOf = (contents) => [contents].flat().map((c) => (typeof c === 'string' ? c : c?.value ?? '')).join('\n\n').trim();

export function createLsp({ api, onLocation, report }) {
  async function attach(view, compartment, getPath) {
    let path = getPath();
    if (!SUPPORTED.test(path)) return null;
    let pending = null;
    const flush = () => {
      if (!pending) return Promise.resolve();
      clearTimeout(pending);
      pending = null;
      return api.lspChange(path, view.state.doc.toString());
    };
    const ask = async (method, pos) => {
      await flush();
      return api.lspRequest(path, method, positionOf(view.state.doc, pos));
    };

    async function complete(context) {
      const word = context.matchBefore(/[\w$]*/);
      if (!context.explicit && word.from === word.to && context.state.sliceDoc(context.pos - 1, context.pos) !== '.') return null;
      const result = await ask('textDocument/completion', context.pos);
      const items = result?.items ?? result ?? [];
      if (!items.length || context.aborted) return null;
      return {
        from: word.from,
        validFor: /^[\w$]*$/,
        options: items.slice(0, 500).map((i) => ({
          label: i.label, detail: i.detail, type: TYPES[i.kind] ?? 'text',
          apply: i.textEdit?.newText ?? i.insertText ?? i.label,
          sortText: i.sortText,
        })),
      };
    }

    async function define(pos) {
      const found = await ask('textDocument/definition', pos);
      if (!found) report('No definition found');
      else if (found.outside) report('The definition is outside the opened folder');
      else onLocation(found.path, { line: found.range.start.line + 1, col: found.range.start.character, length: 0 });
    }

    if (!(await api.lspOpen(path, view.state.doc.toString()))) return null;
    view.dispatch({
      effects: compartment.reconfigure([
        lintGutter(),
        autocompletion({ override: [complete] }),
        hoverTooltip(async (_v, pos) => {
          const hover = await ask('textDocument/hover', pos);
          const text = hover && textOf(hover.contents);
          if (!text) return null;
          return { pos, create: () => ({ dom: Object.assign(document.createElement('div'), { className: 'cm-hover', textContent: text }) }) };
        }),
        keymap.of([{ key: 'F12', run: (v) => { define(v.state.selection.main.head); return true; } }]),
        EditorView.domEventHandlers({
          mousedown: (e, v) => {
            if (!e.ctrlKey || e.button !== 0) return false;
            const pos = v.posAtCoords({ x: e.clientX, y: e.clientY });
            if (pos === null) return false;
            define(pos);
            return true;
          },
        }),
        EditorView.updateListener.of((u) => {
          if (!u.docChanged) return;
          clearTimeout(pending);
          pending = setTimeout(flush, 300);
        }),
      ]),
    });

    return {
      get path() { return path; },
      show(diagnostics) {
        const { doc } = view.state;
        view.dispatch(setDiagnostics(view.state, diagnostics.map((d) => {
          const from = offsetOf(doc, d.range.start);
          return { from, to: Math.max(from, offsetOf(doc, d.range.end)), severity: SEVERITY[d.severity] ?? 'error', message: d.message, source: d.source };
        })));
      },
      close() {
        clearTimeout(pending);
        pending = null;
        api.lspClose(path);
      },
    };
  }

  return { attach };
}
