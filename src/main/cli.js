'use strict';
// What the command line asks for, as VS Code's `code` does: a folder or a file to open, `file:line:col`
// or --goto to land on a place, and --diff to compare two files. Pure, so it can be tested without the app.

/**
 * @param {string[]} args the arguments after the program's own (flags may come first)
 * @returns {{ target: string | null, goto: { file: string, line: number, col: number } | null, diff: [string, string] | null }}
 */
function parse(args) {
  let target = null;
  let goto = null;
  /** @type {[string, string] | null} */
  let diff = null;
  const rest = [];
  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    if (a === '-g' || a === '--goto') { goto = place(args[++i]); continue; }
    if (a.startsWith('--goto=')) { goto = place(a.slice(7)); continue; }
    if (a === '-d' || a === '--diff') {
      if (args[i + 1] && args[i + 2] && !args[i + 1].startsWith('-') && !args[i + 2].startsWith('-')) { diff = [args[i + 1], args[i + 2]]; i += 2; }
      continue;
    }
    if (a.startsWith('-')) continue; // other flags belong to Electron or are not supported
    rest.push(a);
  }
  if (rest.length) {
    const asPlace = place(rest[0]);
    // A bare "file:12" is a place; a path that really has a colon in it is tried as a plain path first by the caller.
    if (asPlace && (asPlace.line > 1 || asPlace.col > 1 || /:\d+/.test(rest[0]))) goto ??= asPlace;
    target = rest[0];
  }
  return { target, goto, diff };
}

/** "src/app.js:12:5" as { file, line, col }; a plain path is line 1, column 1. */
function place(text) {
  if (!text) return null;
  const m = /^(.*?)(?::(\d+))?(?::(\d+))?$/.exec(text);
  if (!m || !m[1]) return null;
  return { file: m[1], line: Math.max(1, Number(m[2] ?? 1)), col: Math.max(1, Number(m[3] ?? 1)) };
}

module.exports = { parse, place };
