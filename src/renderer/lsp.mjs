// What a language server gives one editor: errors, completion, hover, go to definition, implementation and
// type, find references, call hierarchy, rename, format, quick fixes, symbols, parameter hints and
// hints inside the code.
import { Decoration, EditorView, WidgetType, hoverTooltip, keymap, showTooltip } from '@codemirror/view';
import { Prec, StateEffect, StateField } from '@codemirror/state';
import { closePeek, lenses, occurrences, peek, peekOf, previewLines, semantic, serverFolding, showFolds, showLenses, showOccurrences, showPeek, showSemantic } from './lspfeatures.mjs';
import { autocompletion } from '@codemirror/autocomplete';
import { indentUnit } from '@codemirror/language';
import { lintGutter, setDiagnostics } from '@codemirror/lint';

const TYPES = { 2: 'method', 3: 'function', 4: 'function', 5: 'property', 6: 'variable', 7: 'class', 8: 'interface', 9: 'namespace', 10: 'property', 14: 'keyword', 21: 'constant', 22: 'class' };
const SEVERITY = { 1: 'error', 2: 'warning', 3: 'info', 4: 'info' };


export const positionOf = (doc, pos) => {
  const line = doc.lineAt(pos);
  return { line: line.number - 1, character: pos - line.from };
};
// Past the last line is the end of the text, past the end of a line is its end.
export const offsetOf = (doc, { line, character }) => {
  if (line >= doc.lines) return doc.length;
  const found = doc.line(Math.max(line, 0) + 1);
  return Math.min(found.from + Math.max(character, 0), found.to);
};
const textOf = (contents) => [contents].flat().map((c) => (typeof c === 'string' ? c : c?.value ?? '')).join('\n\n').trim();
const plural = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`;

/** Edits from a server as changes to one document, all in terms of the text as it is now. */
export const changesFor = (doc, edits) => edits.map(({ range, newText }) => ({
  from: offsetOf(doc, range.start),
  to: offsetOf(doc, range.end),
  insert: newText.replace(/\r\n?/g, '\n'),
}));

const before = (a, b) => a.line < b.line || (a.line === b.line && a.character <= b.character);
const overlaps = (a, b) => before(a.start, b.end) && before(b.start, a.end);

// The parameter hint: the signature with the current parameter in bold.
const setHint = StateEffect.define();
const hintField = StateField.define({
  create: () => null,
  update(hint, tr) {
    for (const e of tr.effects) if (e.is(setHint)) return e.value;
    if (!hint || !(tr.docChanged || tr.selection)) return hint;
    // It belongs to the line it was asked on.
    if (tr.state.doc.lineAt(tr.state.selection.main.head).number !== tr.state.doc.lineAt(tr.changes.mapPos(hint.pos)).number) return null;
    return tr.docChanged ? { ...hint, pos: tr.changes.mapPos(hint.pos) } : hint;
  },
  provide: (field) => showTooltip.compute([field], (state) => state.field(field)),
});

function hintTooltip(pos, sig) {
  return {
    pos,
    above: true,
    strictSide: true,
    create: () => {
      const dom = document.createElement('div');
      dom.className = 'cm-hover cm-hint';
      const [from, to] = sig.active ?? [0, 0];
      dom.append(sig.label.slice(0, from));
      if (to > from) dom.append(Object.assign(document.createElement('b'), { textContent: sig.label.slice(from, to) }));
      dom.append(sig.label.slice(to));
      if (sig.documentation) dom.append(Object.assign(document.createElement('div'), { className: 'doc', textContent: sig.documentation }));
      return { dom };
    },
  };
}

// Hints a server puts inside the code, such as the name of a parameter or an inferred type.
const setInlay = StateEffect.define();
const inlayField = StateField.define({
  create: () => Decoration.none,
  update(value, tr) {
    value = value.map(tr.changes);
    for (const e of tr.effects) if (e.is(setInlay)) value = e.value;
    return value;
  },
  provide: (field) => EditorView.decorations.from(field),
});
class InlayHint extends WidgetType {
  constructor(hint) { super(); this.hint = hint; }
  eq(other) { return other.hint.label === this.hint.label && other.hint.kind === this.hint.kind; }
  toDOM() {
    const span = document.createElement('span');
    span.className = `cm-inlay ${this.hint.kind}`;
    span.textContent = this.hint.label;
    if (this.hint.left) span.style.marginLeft = '4px';
    if (this.hint.right) span.style.marginRight = '4px';
    return span;
  }
}

/**
 * @param {{ api: any, onLocation: (path: string, at: { line: number, col: number, length: number }) => void,
 *   report: (text: string) => void, prompt: (title: string, items?: any[] | null, initial?: string) => Promise<any>,
 *   viewOf: (path: string) => EditorView | null, showPlaces: (label: string, result: any) => void,
 *   settings: () => Record<string, any>, sources: (path: string) => any[] }} deps
 */
export function createLsp({ api, onLocation, report, prompt, viewOf, showPlaces, settings = () => ({}), sources = () => [] }) {
  // What is missing is said once for each kind of file, not on every file opened.
  const told = new Set();
  async function explainMissing(path) {
    try {
      const status = await api.lspStatus(path);
      if (!status || status.available) return;
      const kind = path.includes('.') ? path.slice(path.lastIndexOf('.')) : path.split('/').pop();
      if (told.has(kind)) return;
      told.add(kind);
      report(`No language server for ${kind} files, so no completion or errors. Install one: ${status.install}`);
    } catch {
      // Without an answer there is nothing to say.
    }
  }

  // Edits in files that are open go into their editors, where they can be undone and saved; the
  // rest are written to disk, all or nothing, before anything else is touched.
  async function applyFiles(files) {
    const open = [];
    const closed = [];
    for (const file of files) {
      const view = viewOf(file.path);
      if (view) open.push({ view, edits: file.edits });
      else closed.push(file);
    }
    if (closed.length) await api.applyEdits(closed);
    for (const { view, edits } of open) view.dispatch({ changes: changesFor(view.state.doc, edits) });
  }

  async function attach(view, compartment, getPath) {
    const path = getPath();
    let pending = null;
    let hintTimer = null;
    let late = null; // a second try once the server has indexed the project
    let diagnostics = [];
    const flush = () => {
      if (!pending) return Promise.resolve();
      clearTimeout(pending);
      pending = null;
      return api.lspChange(path, view.state.doc.toString());
    };
    const query = async (method, args) => {
      await flush();
      return api.lspRequest(path, method, args);
    };
    const ask = (method, pos, extra = {}) => query(method, { position: positionOf(view.state.doc, pos), ...extra });
    const head = () => view.state.selection.main.head;
    const wordAtHead = () => {
      const range = view.state.wordAt(head());
      return range ? view.state.sliceDoc(range.from, range.to) : '';
    };
    // An answer that arrives after the text changed refers to text that is gone.
    const stale = (doc) => {
      if (view.state.doc === doc) return false;
      report('The file changed meanwhile; try again');
      return true;
    };
    const fail = (err) => report(err.message.replace(/^.*?Error: /, ''));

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

    async function define(pos, method = 'textDocument/definition', what = 'definition') {
      try {
        const found = await ask(method, pos);
        if (!found) report(`No ${what} found`);
        else if (found.outside) report(`The ${what} is outside the opened folder`);
        else onLocation(found.path, { line: found.range.start.line + 1, col: found.range.start.character, length: 0 });
      } catch (err) {
        fail(err);
      }
    }
    const implementation = () => define(head(), 'textDocument/implementation', 'implementation');
    const typeDefinition = () => define(head(), 'textDocument/typeDefinition', 'type definition');

    // Who calls the name at the cursor, or what it calls, listed like references.
    async function calls(direction) {
      try {
        const found = await ask(`callHierarchy/${direction}`, head());
        if (!found?.count) return report(direction === 'incoming' ? 'Nothing calls this' : 'This calls nothing');
        showPlaces(`${direction === 'incoming' ? 'Callers of' : 'Calls made by'} ${wordAtHead() || 'this'}`, found);
      } catch (err) {
        fail(err);
      }
    }

    // Parameter names and types, written inside the lines they belong to, only for what is on screen.
    async function refreshHints() {
      if (!settings()['editor.inlayHints'] || !view.dom.isConnected) return;
      const doc = view.state.doc;
      const { from, to } = view.viewport;
      try {
        const found = await ask('textDocument/inlayHint', from, { range: { start: positionOf(doc, from), end: positionOf(doc, to) } }).catch(() => null);
        if (!found || view.state.doc !== doc) return;
        const decorations = (found.hints ?? []).map((h) => Decoration.widget({ widget: new InlayHint(h), side: 1 }).range(offsetOf(doc, h.position)));
        view.dispatch({ effects: setInlay.of(Decoration.set(decorations, true)) });
      } catch {
        // Hints are a courtesy.
      }
    }
    const scheduleHints = (delay = 800) => { clearTimeout(hintTimer); hintTimer = setTimeout(refreshHints, delay); };

    // Other uses of the name under the cursor, folding, coloured names and notes above functions: each is asked again
    // a moment after the text or the cursor stops moving.
    const timers = {};
    const later = (name, fn, delay) => { clearTimeout(timers[name]); timers[name] = setTimeout(() => { if (view.dom.isConnected) fn().catch(() => {}); }, delay); };
    const stillThere = (doc) => view.dom.isConnected && view.state.doc === doc;
    async function refreshHighlights() {
      if (settings()['editor.occurrencesHighlight'] === false) return;
      const doc = view.state.doc;
      const found = await ask('textDocument/documentHighlight', head());
      if (found && stillThere(doc)) showOccurrences(view, found.highlights ?? []);
    }
    async function refreshFolds() {
      const doc = view.state.doc;
      const found = await query('textDocument/foldingRange', {});
      if (found && stillThere(doc)) showFolds(view, found.ranges ?? []);
    }
    async function refreshSemantic() {
      if (settings()['editor.semanticHighlighting'] === false) return;
      const doc = view.state.doc;
      const found = await query('textDocument/semanticTokens/full', {});
      if (found?.tokens && stillThere(doc)) showSemantic(view, found);
    }
    async function refreshLenses() {
      if (!settings()['editor.codeLens']) return;
      const doc = view.state.doc;
      const found = await query('textDocument/codeLens', {});
      if (found && stillThere(doc)) showLenses(view, found.lenses ?? [], runLens);
    }
    function runLens(item) {
      view.dispatch({ selection: { anchor: offsetOf(view.state.doc, item.range.start) } });
      if (item.kind === 'references') references();
      else if (item.kind === 'implementations') implementation();
    }

    // A command a server offered (from a quick fix), and the edits it asked for.
    async function runCommand(command) {
      const edit = await query('workspace/executeCommand', command);
      if (edit?.outside) return report('That would change files outside the opened folder; nothing was changed');
      if (edit?.unsupported) return report('That would create, move or delete files, which is not supported; nothing was changed');
      if (edit?.files?.length) await applyFiles(edit.files);
      return undefined;
    }

    // Organize imports, fix all: the server's action of that kind, over the whole file.
    async function runKind(kind, { quiet = false } = {}) {
      try {
        const doc = view.state.doc;
        const whole = { start: { line: 0, character: 0 }, end: positionOf(doc, doc.length) };
        const found = await query('textDocument/codeAction', { range: whole, diagnostics: [], only: [kind] });
        const action = found?.actions?.find((a) => a.kind === kind) ?? found?.actions?.find((a) => a.kind?.startsWith(kind));
        if (!action) { if (!quiet) report(kind === 'source.organizeImports' ? 'Nothing to organize' : kind === 'source.removeUnusedImports' ? 'No unused imports' : 'Nothing to fix'); return false; }
        if (stale(doc)) return false;
        if (action.files?.length) await applyFiles(action.files);
        if (action.command) await runCommand(action.command);
        return true;
      } catch (err) {
        if (!quiet) fail(err);
        return false;
      }
    }

    // The ranges around the cursor, smallest first, as offsets; for Expand selection.
    async function selectionChain() {
      const doc = view.state.doc;
      const found = await ask('textDocument/selectionRange', head()).catch(() => null);
      return (found?.ranges ?? []).map((r) => ({ from: offsetOf(doc, r.start), to: offsetOf(doc, r.end) }));
    }

    // Format what was just pasted.
    async function formatRange(from, to) {
      const doc = view.state.doc;
      const unit = view.state.facet(indentUnit);
      const found = await query('textDocument/rangeFormatting', { range: { start: positionOf(doc, from), end: positionOf(doc, to) }, options: { tabSize: unit.includes('\t') ? 4 : unit.length, insertSpaces: !unit.includes('\t') } });
      if (found?.edits.length && view.state.doc === doc) view.dispatch({ changes: changesFor(doc, found.edits) });
    }

    // A definition, or the places a name is used, shown under the line instead of in another card.
    const lineAt = () => view.state.doc.lineAt(head()).number;
    async function textOfFile(file) {
      const open = viewOf(file);
      if (open) return open.state.doc.toString();
      return (await api.read(file)).text;
    }
    async function peekDefinition() {
      try {
        const found = await ask('textDocument/definition', head());
        if (!found) return report('No definition found');
        if (found.outside) return report('The definition is outside the opened folder');
        const line = found.range.start.line + 1;
        const lines = previewLines(await textOfFile(found.path), line);
        showPeek(view, lineAt(), `${found.path}:${line}`, [{ path: found.path, line, col: found.range.start.character, lines }], (e) => { closePeek(view); onLocation(e.path, { line: e.line, col: e.col ?? 0, length: 0 }); });
        return undefined;
      } catch (err) {
        return fail(err);
      }
    }
    async function peekReferences() {
      try {
        const found = await ask('textDocument/references', head());
        if (!found?.count) return report('No references found');
        const entries = [];
        for (const file of found.files.slice(0, 12)) {
          const text = await textOfFile(file.path).catch(() => null);
          if (text === null) continue;
          for (const m of file.matches.slice(0, 8)) entries.push({ path: file.path, line: m.line, col: m.col, lines: previewLines(text, m.line) });
        }
        if (!entries.length) return report('No references found');
        showPeek(view, lineAt(), `${plural(found.count, 'reference')} to ${wordAtHead() || 'this'}`, entries, (e) => { closePeek(view); onLocation(e.path, { line: e.line, col: e.col ?? 0, length: 0 }); });
        return undefined;
      } catch (err) {
        return fail(err);
      }
    }

    async function references() {
      try {
        const name = wordAtHead();
        const found = await ask('textDocument/references', head());
        if (!found?.count) return report('No references found');
        showPlaces(`References to ${name || 'this'}`, found);
      } catch (err) {
        fail(err);
      }
    }

    async function rename() {
      try {
        const doc = view.state.doc;
        const target = await ask('textDocument/prepareRename', head());
        const word = wordAtHead();
        const current = target?.placeholder
          ?? (target?.range ? doc.sliceString(offsetOf(doc, target.range.start), offsetOf(doc, target.range.end)) : word);
        if (!current) return report('Put the cursor on a name to rename it');
        const name = (await prompt(`Rename ${current} to`, null, current))?.trim();
        if (!name || name === current) return;
        if (/\s/.test(name)) return report('A name cannot contain spaces');
        const edit = await ask('textDocument/rename', head(), { newName: name });
        if (stale(doc)) return;
        if (!edit?.files.length) return report('This cannot be renamed here');
        if (edit.unsupported) return report('This rename would create, move or delete files, which is not supported; nothing was changed');
        if (edit.outside) return report('This rename would change files outside the opened folder; nothing was changed');
        await applyFiles(edit.files);
        report(`Renamed ${current} to ${name} in ${plural(edit.files.length, 'file')}. Save to keep the changes.`);
      } catch (err) {
        fail(err);
      }
    }

    // Returns whether the text was changed.
    async function format({ quiet = false } = {}) {
      try {
        const doc = view.state.doc;
        const unit = view.state.facet(indentUnit);
        const found = await query('textDocument/formatting', {
          options: { tabSize: unit.includes('\t') ? 4 : unit.length, insertSpaces: !unit.includes('\t') },
        });
        if (view.state.doc !== doc) {
          if (!quiet) report('The file changed meanwhile; try again');
          return false;
        }
        if (!found?.edits.length) {
          if (!quiet) report('Nothing to format');
          return false;
        }
        view.dispatch({ changes: changesFor(doc, found.edits) });
        return true;
      } catch (err) {
        if (!quiet) fail(err);
        return false;
      }
    }

    async function actions() {
      try {
        const doc = view.state.doc;
        const { from, to } = view.state.selection.main;
        const range = { start: positionOf(doc, from), end: positionOf(doc, to) };
        const found = await query('textDocument/codeAction', { range, diagnostics: diagnostics.filter((d) => overlaps(d.range, range)) });
        if (!found?.actions.length) return report('No quick fixes here');
        const choice = await prompt('Quick fix', found.actions.map((a) => ({ label: a.title, detail: a.kind, value: a })));
        if (!choice || stale(doc)) return;
        if (choice.files.length) await applyFiles(choice.files);
        if (choice.command) await runCommand(choice.command);
        view.focus();
      } catch (err) {
        fail(err);
      }
    }

    const symbolItems = (symbols) => symbols.map((s) => ({
      label: s.name,
      detail: `${s.kind}${s.container ? ` in ${s.container}` : ''} · ${s.path ?? path}:${s.line}`,
      value: s,
    }));
    const goToSymbol = (s) => s && onLocation(s.path ?? path, { line: s.line, col: s.col, length: 0 });

    // The symbols of the file as a tree (each with its depth), for the Outline view; [] when there are none.
    async function outline() {
      const found = await query('textDocument/documentSymbol', { tree: true });
      return found?.symbols ?? [];
    }

    async function symbols() {
      try {
        const found = await query('textDocument/documentSymbol', {});
        if (!found?.symbols.length) return report('No symbols found');
        goToSymbol(await prompt('Go to symbol in this file', symbolItems(found.symbols)));
      } catch (err) {
        fail(err);
      }
    }

    async function workspaceSymbols() {
      try {
        const text = await prompt('Find a symbol by name');
        if (!text) return;
        const found = await query('workspace/symbol', { query: text });
        if (!found?.symbols.length) return report(`No symbol matches ${text}`);
        goToSymbol(await prompt('Go to symbol', symbolItems(found.symbols)));
      } catch (err) {
        fail(err);
      }
    }

    async function hint() {
      try {
        const pos = head();
        const sig = await ask('textDocument/signatureHelp', pos);
        view.dispatch({ effects: setHint.of(sig ? hintTooltip(pos, sig) : null) });
      } catch {
        // A hint is a courtesy; failing to get one says nothing.
      }
    }
    const hideHint = () => view.state.field(hintField, false) && view.dispatch({ effects: setHint.of(null) });

    if (!(await api.lspOpen(path, view.state.doc.toString()))) {
      explainMissing(path);
      return null;
    }
    view.dispatch({
      effects: compartment.reconfigure([
        lintGutter(),
        hintField,
        occurrences,
        serverFolding,
        semantic,
        lenses,
        peek,
        autocompletion({ override: [complete, ...sources(path)] }),
        settings()['editor.inlayHints'] ? inlayField : [],
        hoverTooltip(async (_v, pos) => {
          const found = await ask('textDocument/hover', pos);
          const text = found && textOf(found.contents);
          if (!text) return null;
          return { pos, create: () => ({ dom: Object.assign(document.createElement('div'), { className: 'cm-hover', textContent: text }) }) };
        }),
        // A peek is closed with Escape and opened for real with Enter, ahead of what those keys otherwise do.
        Prec.highest(keymap.of([
          { key: 'Escape', run: (v) => closePeek(v) },
          { key: 'Enter', run: (v) => { const p = peekOf(v); if (!p) return false; p.onOpen(p.current ?? p.entries[0]); return true; } },
        ])),
        keymap.of([
          { key: 'Alt-F12', run: () => { peekDefinition(); return true; } },
          { key: 'Mod-Alt-o', run: () => { runKind('source.organizeImports'); return true; } },
          { key: 'F12', run: (v) => { define(v.state.selection.main.head); return true; } },
          { key: 'Mod-F12', run: () => { implementation(); return true; } },
          { key: 'Shift-Alt-h', run: () => { calls('incoming'); return true; } },
          { key: 'Shift-F12', run: () => { references(); return true; } },
          { key: 'F2', run: () => { rename(); return true; } },
          { key: 'Shift-Alt-f', run: () => { format(); return true; } },
          { key: 'Mod-.', run: () => { actions(); return true; } },
          { key: 'Mod-Shift-o', run: () => { symbols(); return true; } },
          { key: 'Mod-t', run: () => { workspaceSymbols(); return true; } },
          { key: 'Mod-Shift-Space', run: () => { hint(); return true; } },
          { key: 'Escape', run: () => (view.state.field(hintField, false) ? (hideHint(), true) : false) },
        ]),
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
          if (u.viewportChanged && !u.docChanged) scheduleHints(400);
          if (u.selectionSet && !u.docChanged) later('highlights', refreshHighlights, 250);
          if (!u.docChanged) return;
          clearTimeout(pending);
          pending = setTimeout(flush, 300);
          scheduleHints();
          later('folds', refreshFolds, 900);
          later('semantic', refreshSemantic, 700);
          later('lenses', refreshLenses, 1200);
          later('highlights', refreshHighlights, 400);
          if (settings()['editor.formatOnPaste'] && u.transactions.some((t) => t.isUserEvent('input.paste'))) {
            let range = null;
            u.changes.iterChangedRanges((_a, _b, fromB, toB) => { range = { from: fromB, to: toB }; });
            if (range && range.to > range.from) setTimeout(() => formatRange(range.from, range.to).catch(() => {}), 0);
          }
          // Typing an opening bracket or a comma asks for the parameters; a closing bracket ends it.
          if (!u.transactions.some((t) => t.isUserEvent('input.type'))) return;
          let typed = '';
          u.changes.iterChanges((_a, _b, _c, _d, inserted) => { typed += inserted.toString(); });
          if (typed === '(' || typed === ',') setTimeout(hint, 0);
          else if (typed === ')') setTimeout(hideHint, 0);
        }),
      ]),
    });

    return {
      get path() { return path; },
      show(list) {
        diagnostics = list;
        const { doc } = view.state;
        view.dispatch(setDiagnostics(view.state, list.map((d) => {
          const from = offsetOf(doc, d.range.start);
          return { from, to: Math.max(from, offsetOf(doc, d.range.end)), severity: SEVERITY[d.severity] ?? 'error', message: d.message, source: d.source };
        })));
      },
      format,
      rename,
      references,
      implementation,
      typeDefinition,
      definition: () => define(head()),
      declaration: () => define(head(), 'textDocument/declaration', 'declaration'),
      peekDefinition,
      peekReferences,
      organizeImports: (options) => runKind('source.organizeImports', options),
      fixAll: (options) => runKind('source.fixAll', options),
      removeUnusedImports: (options) => runKind('source.removeUnusedImports', options),
      /** An action of a kind (such as source.organizeImports) over the whole file; returns whether one was done. */
      runKind,
      selectionChain,
      incomingCalls: () => calls('incoming'),
      outgoingCalls: () => calls('outgoing'),
      actions,
      symbols,
      outline,
      workspaceSymbols,
      hint,
      // The server knows about the file now; hints can be asked for.
      ready() {
        scheduleHints(1200);
        late = setTimeout(refreshHints, 4000);
        later('folds', refreshFolds, 1500);
        later('semantic', refreshSemantic, 1800);
        later('lenses', refreshLenses, 2500);
        later('highlights', refreshHighlights, 2000);
      },
      close() {
        clearTimeout(pending);
        clearTimeout(hintTimer);
        clearTimeout(late);
        for (const t of Object.values(timers)) clearTimeout(t);
        pending = null;
        api.lspClose(path);
      },
    };
  }

  return { attach, applyFiles };
}
