// Tags that belong together: rename the opening tag and the closing one follows (HTML, XML, Vue, JSX),
// and remove a tag while keeping what is inside it. Works from the syntax tree, so it is exact about
// which closing tag belongs to which opening one.
import { EditorView } from '@codemirror/view';
import { Annotation } from '@codemirror/state';
import { syntaxTree } from '@codemirror/language';

const NAME = /^(?:TagName|JSXIdentifier|JSXMemberExpression|JSXNamespacedName)$/;
const OPEN = /^(?:OpenTag|JSXOpenTag)$/;
const CLOSE = /^(?:CloseTag|JSXCloseTag)$/;
const ELEMENT = /^(?:Element|JSXElement)$/;

const nameOf = (tag) => { for (let c = tag.firstChild; c; c = c.nextSibling) if (NAME.test(c.name)) return c; return null; };

/**
 * The tag around a position: its name, and the other tag of its element.
 * @param {import('@codemirror/state').EditorState} state
 * @param {number} pos
 * @returns {{ element: { from: number, to: number }, open: { from: number, to: number, name: { from: number, to: number } }, close: { from: number, to: number, name: { from: number, to: number } } | null, here: 'open' | 'close' } | null}
 */
export function tagPair(state, pos) {
  for (let node = syntaxTree(state).resolveInner(pos, 0); node; node = node.parent) {
    const here = OPEN.test(node.name) ? 'open' : CLOSE.test(node.name) ? 'close' : null;
    if (!here) continue;
    const element = node.parent;
    if (!element || !ELEMENT.test(element.name)) return null;
    let open = null;
    let close = null;
    for (let c = element.firstChild; c; c = c.nextSibling) {
      if (OPEN.test(c.name) && !open) open = c;
      if (CLOSE.test(c.name)) close = c;
    }
    const openName = open && nameOf(open);
    if (!open || !openName) return null;
    const closeName = close && nameOf(close);
    return {
      element: { from: element.from, to: element.to },
      open: { from: open.from, to: open.to, name: { from: openName.from, to: openName.to } },
      close: close && closeName ? { from: close.from, to: close.to, name: { from: closeName.from, to: closeName.to } } : null,
      here,
    };
  }
  return null;
}

/**
 * What to change in the other tag after an edit to one tag's name. Both states are given: the tag is
 * found in the text before the edit, and its new name is read from the text after it.
 * @param {import('@codemirror/state').EditorState} before
 * @param {import('@codemirror/state').ChangeSet} changes
 * @param {import('@codemirror/state').EditorState} after
 * @returns {{ from: number, to: number, insert: string }[]} in the text after the edit
 */
export function linkedEdits(before, changes, after) {
  const edits = [];
  const done = new Set();
  changes.iterChangedRanges((fromA, toA) => {
    const pair = tagPair(before, fromA);
    if (!pair?.close) return;
    const mine = pair.here === 'open' ? pair.open.name : pair.close.name;
    const other = pair.here === 'open' ? pair.close.name : pair.open.name;
    // The edit must be inside the name (or touch its ends), not elsewhere in the tag.
    if (fromA < mine.from || toA > mine.to) return;
    const key = `${other.from}`;
    if (done.has(key)) return;
    done.add(key);
    const from = changes.mapPos(mine.from, -1);
    const to = changes.mapPos(mine.to, 1);
    const name = after.sliceDoc(from, to);
    if (!name || /[\s<>/=]/.test(name)) return; // not a name any more
    const target = { from: changes.mapPos(other.from, -1), to: changes.mapPos(other.to, 1) };
    if (after.sliceDoc(target.from, target.to) !== name) edits.push({ ...target, insert: name });
  });
  return edits;
}

const Linked = Annotation.define();

/** Renaming a tag renames its partner. */
export const linkedTags = EditorView.updateListener.of((u) => {
  if (!u.docChanged || u.transactions.some((t) => t.annotation(Linked) || !(t.isUserEvent('input') || t.isUserEvent('delete')))) return;
  const edits = linkedEdits(u.startState, u.changes, u.state);
  if (!edits.length) return;
  // Not inside the update that is running; the text must still be what it was.
  queueMicrotask(() => {
    if (u.view.state.doc !== u.state.doc) return;
    u.view.dispatch({ changes: edits, annotations: Linked.of(true), userEvent: 'input.linked' });
  });
});

/**
 * Takes the tag the cursor is in away, keeping its content: both the opening and the closing tag.
 * @returns {import('@codemirror/state').TransactionSpec | null}
 */
export function removeTag(state) {
  const head = state.selection.main.head;
  let pair = tagPair(state, head);
  if (!pair) {
    // In the text of an element: the nearest element around the cursor.
    for (let node = syntaxTree(state).resolveInner(head, 0); node && !pair; node = node.parent) if (ELEMENT.test(node.name)) pair = tagPair(state, node.from + 1);
  }
  if (!pair) return null;
  const changes = [{ from: pair.open.from, to: pair.open.to }];
  if (pair.close) changes.push({ from: pair.close.from, to: pair.close.to });
  return { changes, userEvent: 'delete.tag' };
}
