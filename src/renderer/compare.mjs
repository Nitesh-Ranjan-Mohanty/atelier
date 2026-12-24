// Two texts side by side, or as one with the changes marked (VS Code's "inline" view), with a way to step from
// change to change. Used for the diffs of source control and for comparing files, a file with the clipboard, or a
// file with what is saved.
import { EditorView, lineNumbers } from '@codemirror/view';
import { EditorState } from '@codemirror/state';
import { MergeView, getChunks, goToNextChunk, goToPreviousChunk, unifiedMergeView } from '@codemirror/merge';
import { editorTheme } from './theme.mjs';
import { langOf } from './languages.mjs';

/**
 * @param {HTMLElement} parent
 * @param {{ path: string, before: string, after: string, inline?: boolean }} texts
 */
export function createCompare(parent, { path, before, after, inline = false }) {
  let mode = inline;
  /** @type {{ editor: EditorView, destroy: () => void } | null} */
  let current = null;
  const extensions = () => [lineNumbers(), editorTheme(), langOf(path)[1](), EditorState.readOnly.of(true), EditorView.editable.of(false)];

  function build() {
    parent.replaceChildren();
    if (mode) {
      const view = new EditorView({
        doc: after,
        parent,
        extensions: [...extensions(), unifiedMergeView({ original: before, mergeControls: false, gutter: true, highlightChanges: true, syntaxHighlightDeletions: true })],
      });
      current = { editor: view, destroy: () => view.destroy() };
    } else {
      const merge = new MergeView({ a: { doc: before, extensions: extensions() }, b: { doc: after, extensions: extensions() }, parent, collapseUnchanged: { margin: 3, minSize: 6 } });
      current = { editor: merge.b, destroy: () => merge.destroy() };
    }
  }
  build();

  return {
    get inline() { return mode; },
    /** Switches between side by side and inline; returns whether it is inline now. */
    toggle() { mode = !mode; current?.destroy(); build(); return mode; },
    next: () => (current ? goToNextChunk(current.editor) : false),
    previous: () => (current ? goToPreviousChunk(current.editor) : false),
    /** How many changes there are. */
    count: () => (current ? getChunks(current.editor.state)?.chunks.length ?? 0 : 0),
    destroy: () => { current?.destroy(); current = null; },
  };
}
