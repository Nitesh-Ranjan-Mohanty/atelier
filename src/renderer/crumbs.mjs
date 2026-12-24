// The path of symbols the cursor is inside (class > method), for the breadcrumbs above an editor. The symbols come
// from the language server as a list in order with a depth, and each says where it ends when the server told us;
// without that, a symbol is taken to run until the next one at its depth or shallower.

/**
 * @param {{ name: string, line: number, col?: number, depth?: number, endLine?: number, kind?: string }[]} symbols in order of position
 * @param {number} line the cursor's line (from 1)
 * @returns {typeof symbols} outermost first
 */
export function enclosingSymbols(symbols, line) {
  /** @type {typeof symbols} */
  const stack = [];
  for (const s of symbols) {
    if (s.line > line) break;
    const depth = s.depth ?? 0;
    // A symbol at this depth or shallower ends what was open there.
    stack.length = Math.min(stack.length, depth);
    stack[depth] = s;
  }
  // Those that said where they end must still be open.
  return stack.filter((s) => s && (s.endLine === undefined || s.endLine >= line));
}
