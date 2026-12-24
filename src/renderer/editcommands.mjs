// The editor commands VS Code has in its Edit, Selection and View menus, as palette entries with their
// default keys. They act on the editor being used.
import { addCursorAbove, addCursorBelow, copyLineDown, copyLineUp, deleteLine, moveLineDown, moveLineUp, redo, selectAll, toggleComment, undo } from '@codemirror/commands';
import { openSearchPanel, selectNextOccurrence, selectSelectionMatches } from '@codemirror/search';
import { foldAll, unfoldAll } from '@codemirror/language';
import * as t from './textcommands.mjs';
import { wrapWith } from './emmet.mjs';
import { removeTag } from './linkedtags.mjs';

/**
 * @param {{ view: () => any, card: () => any, status: (text: string) => void, toggle: (key: string) => void,
 *   cycle: (key: string, values: string[]) => void, ask: (title: string, items: any, initial?: string) => Promise<string | null>, api?: any,
 *   chain?: (view: any) => Promise<{ from: number, to: number }[] | null> }} deps
 *   view: the editor being used; toggle and cycle change a setting
 */
export function editorCommands({ view, card, status, toggle, cycle, ask, api, chain }) {
  // Runs fn on the active editor; a function that gives nothing back means there was nothing to do.
  const onView = (fn) => () => {
    const v = view();
    if (!v) return status('Open a file first');
    return fn(v, card());
  };
  const edit = (fn, ...args) => onView((v) => { if (!t.run(v, fn, ...args)) status('Nothing to change'); });
  const fold = (fn) => onView((v) => { if (!fn(v)) status('Nothing to fold here'); });
  const out = [
    // What the Edit menu has: the editor's own commands, for menus and the palette (their keys are the editor's).
    { id: 'editor.undo', title: 'Edit: Undo', run: onView((v) => { v.focus(); undo(v); }) },
    { id: 'editor.redo', title: 'Edit: Redo', run: onView((v) => { v.focus(); redo(v); }) },
    { id: 'editor.cut', title: 'Edit: Cut', run: onView((v) => { v.focus(); document.execCommand('cut'); }) },
    { id: 'editor.copy', title: 'Edit: Copy', run: onView((v) => { v.focus(); document.execCommand('copy'); }) },
    { id: 'editor.paste', title: 'Edit: Paste', run: onView(async (v) => { v.focus(); const text = await api?.readClipboard?.(); if (text) v.dispatch(v.state.replaceSelection(text), { scrollIntoView: true, userEvent: 'input.paste' }); }) },
    { id: 'editor.find', title: 'Edit: Find in this file', run: onView((v) => { v.focus(); openSearchPanel(v); }) },
    { id: 'editor.replace', title: 'Edit: Replace in this file', run: onView((v) => { v.focus(); openSearchPanel(v); }) },
    { id: 'editor.toggleComment', title: 'Edit: Toggle line comment', run: onView((v) => { v.focus(); toggleComment(v); }) },
    { id: 'editor.selectAll', title: 'Selection: Select all', run: onView((v) => { v.focus(); selectAll(v); }) },
    { id: 'editor.selectNext', title: 'Selection: Add the next occurrence', run: onView((v) => { v.focus(); selectNextOccurrence(v); }) },
    { id: 'editor.addCursorAbove', title: 'Selection: Add cursor above', run: onView((v) => { v.focus(); addCursorAbove(v); }) },
    { id: 'editor.addCursorBelow', title: 'Selection: Add cursor below', run: onView((v) => { v.focus(); addCursorBelow(v); }) },
    { id: 'editor.moveLineUp', title: 'Selection: Move line up', run: onView((v) => { v.focus(); moveLineUp(v); }) },
    { id: 'editor.moveLineDown', title: 'Selection: Move line down', run: onView((v) => { v.focus(); moveLineDown(v); }) },
    { id: 'editor.copyLineUp', title: 'Selection: Copy line up', run: onView((v) => { v.focus(); copyLineUp(v); }) },
    { id: 'editor.copyLineDown', title: 'Selection: Copy line down', run: onView((v) => { v.focus(); copyLineDown(v); }) },
    // Selection
    { id: 'editor.expandSelection', title: 'Selection: Expand selection', key: 'Alt+Shift+ArrowRight', run: onView(async (v) => { if (!t.expandSelection(v, (await chain?.(v).catch(() => null)) ?? null)) status('The selection cannot grow'); }) },
    { id: 'editor.shrinkSelection', title: 'Selection: Shrink selection', key: 'Alt+Shift+ArrowLeft', run: onView((v) => { if (!t.shrinkSelection(v)) status('Nothing to shrink back to'); }) },
    { id: 'editor.cursorsAtLineEnds', title: 'Selection: Add cursors to line ends', key: 'Alt+Shift+I', run: edit(t.cursorsAtLineEnds) },
    { id: 'editor.selectOccurrences', title: 'Selection: Select all occurrences of the selection', key: 'Ctrl+F2', run: onView((v) => { if (!selectSelectionMatches(v)) status('Select some text first'); }) },
    // Lines
    { id: 'editor.deleteLine', title: 'Edit: Delete line', key: 'Ctrl+Shift+K', when: 'editor', run: onView((v) => deleteLine(v)) },
    { id: 'editor.insertLineAbove', title: 'Edit: Insert line above', key: 'Ctrl+Shift+Enter', run: edit(t.insertLineAbove) },
    { id: 'editor.joinLines', title: 'Edit: Join lines', run: edit(t.joinLines) },
    { id: 'editor.sortAscending', title: 'Edit: Sort lines ascending', run: edit(t.sortLines) },
    { id: 'editor.sortDescending', title: 'Edit: Sort lines descending', run: edit(t.sortLines, { descending: true }) },
    { id: 'editor.sortInsensitive', title: 'Edit: Sort lines ascending, ignoring case', run: edit(t.sortLines, { caseInsensitive: true }) },
    { id: 'editor.reverseLines', title: 'Edit: Reverse lines', run: edit(t.reverseLines) },
    { id: 'editor.deleteDuplicates', title: 'Edit: Delete duplicate lines', run: edit(t.deleteDuplicateLines) },
    { id: 'editor.trimWhitespace', title: 'Edit: Trim trailing whitespace', run: edit(t.trimTrailingWhitespace) },
    { id: 'editor.transpose', title: 'Edit: Transpose letters', run: edit(t.transposeLetters) },
    // Case
    ...[['upper', 'uppercase'], ['lower', 'lowercase'], ['title', 'title case'], ['snake', 'snake_case'], ['camel', 'camelCase'], ['pascal', 'PascalCase'], ['kebab', 'kebab-case']]
      .map(([kind, name]) => ({ id: `editor.case.${kind}`, title: `Edit: Transform to ${name}`, run: edit(t.transformCase, kind) })),
    // Emmet
    { id: 'emmet.wrap', title: 'Emmet: Wrap with abbreviation', run: onView(async (v, c) => {
      const range = v.state.selection.main;
      if (range.empty) return status('Select the text to wrap first');
      const abbreviation = await ask('Emmet abbreviation, such as div.box or ul>li', null, 'div');
      if (!abbreviation) return undefined;
      const wrapped = wrapWith(abbreviation, v.state.sliceDoc(range.from, range.to), { jsx: /\.(?:jsx|tsx)$/.test(c?.id ?? '') });
      if (!wrapped) return status('That abbreviation has no place to put the text');
      v.dispatch({ changes: { from: range.from, to: range.to, insert: wrapped.text }, selection: { anchor: range.from + (wrapped.cursor ?? wrapped.text.length) }, userEvent: 'input.emmet' });
      return v.focus();
    }) },
    { id: 'emmet.removeTag', title: 'Emmet: Remove tag', run: edit(removeTag) },
    // Folding
    { id: 'editor.foldAll', title: 'Fold: Fold all', run: fold((v) => foldAll(v)) },
    { id: 'editor.unfoldAll', title: 'Fold: Unfold all', run: fold((v) => unfoldAll(v)) },
    { id: 'editor.foldRecursive', title: 'Fold: Fold this region and everything inside it', run: fold((v) => t.foldRecursively(v)) },
    { id: 'editor.unfoldRecursive', title: 'Fold: Unfold this region and everything inside it', run: fold((v) => t.foldRecursively(v, true)) },
    ...[1, 2, 3, 4, 5, 6, 7].map((n) => ({ id: `editor.foldLevel${n}`, title: `Fold: Fold level ${n}`, run: fold((v) => t.foldLevel(v, n)) })),
    // View
    { id: 'view.wordWrap', title: 'View: Toggle word wrap', key: 'Alt+Z', run: () => toggle('editor.wordWrap') },
    { id: 'view.minimap', title: 'View: Toggle minimap', run: () => toggle('editor.minimap') },
    { id: 'view.whitespace', title: 'View: Toggle render whitespace', run: () => cycle('editor.renderWhitespace', ['none', 'all']) },
    { id: 'view.lineNumbers', title: 'View: Cycle line numbers (on, relative, off)', run: () => cycle('editor.lineNumbers', ['on', 'relative', 'off']) },
    { id: 'view.stickyScroll', title: 'View: Toggle sticky scroll', run: () => toggle('editor.stickyScroll') },
    { id: 'view.bracketColors', title: 'View: Toggle bracket pair colorization', run: () => toggle('editor.bracketPairColorization') },
    { id: 'view.indentGuides', title: 'View: Toggle indentation guides', run: () => toggle('editor.guides.indentation') },
  ];
  return out;
}
