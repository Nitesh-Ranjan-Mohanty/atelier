'use strict';
// Edits that name a place as a line and a character, the way language servers and the editor do.
// Pure functions, so they can be tested without a server. Characters are UTF-16 units, as in
// JavaScript strings and in the protocol's default.

const PREVIEW = 200;

// Where each line starts. Lines end at \n, \r\n or \r.
function lineStarts(text) {
  const starts = [0];
  for (let i = 0; i < text.length; i++) {
    const c = text.charCodeAt(i);
    if (c !== 10 && c !== 13) continue;
    if (c === 13 && text.charCodeAt(i + 1) === 10) i++;
    starts.push(i + 1);
  }
  return starts;
}

// The offset of a position. Past the last line is the end; past the end of a line is its end.
function offsetAt(text, starts, { line, character }) {
  if (line < 0) return 0;
  if (line >= starts.length) return text.length;
  const start = starts[line];
  let end = line + 1 < starts.length ? starts[line + 1] : text.length;
  if (end > start && text[end - 1] === '\n') end--;
  if (end > start && text[end - 1] === '\r') end--;
  return Math.min(start + Math.max(character, 0), end);
}

const isPosition = (p) => p && Number.isInteger(p.line) && Number.isInteger(p.character) && p.line >= 0 && p.character >= 0;
const isEdit = (e) => e && typeof e.newText === 'string' && e.range && isPosition(e.range.start) && isPosition(e.range.end);

/**
 * Applies edits that all refer to the text as it is now. Edits at the same place keep their order.
 * @param {string} text
 * @param {{ range: { start: { line: number, character: number }, end: { line: number, character: number } }, newText: string }[]} edits
 */
function applyEdits(text, edits) {
  if (!Array.isArray(edits) || !edits.every(isEdit)) throw new Error('Not a valid list of edits');
  const starts = lineStarts(text);
  // New text takes the file's own line endings, so a file is never left with a mixture.
  const eol = /\r\n/.test(text) ? '\r\n' : /\r/.test(text) && !/\n/.test(text) ? '\r' : '\n';
  const spans = edits.map((e) => ({
    from: offsetAt(text, starts, e.range.start),
    to: offsetAt(text, starts, e.range.end),
    insert: e.newText.replace(/\r\n|\r|\n/g, eol),
  })).sort((a, b) => a.from - b.from || a.to - b.to);
  let out = '';
  let at = 0;
  for (const { from, to, insert } of spans) {
    if (to < from) throw new Error('An edit ends before it starts');
    if (from < at) throw new Error('Two edits overlap');
    out += text.slice(at, from) + insert;
    at = to;
  }
  return out + text.slice(at);
}

/** Checks edits coming from the page before they are used for files. */
function checkFiles(files, limit = 2000) {
  if (!Array.isArray(files) || files.length > limit) throw new Error('Not a valid list of files');
  for (const file of files) {
    if (!file || typeof file.path !== 'string' || !file.path || !Array.isArray(file.edits) || file.edits.length > 50000 || !file.edits.every(isEdit)) {
      throw new Error('Not a valid list of edits');
    }
  }
  return files.map(({ path, edits }) => ({ path, edits: edits.map(({ range, newText }) => ({ range: { start: { ...range.start }, end: { ...range.end } }, newText })) }));
}

/**
 * A server's WorkspaceEdit as edits for each file inside the folder.
 * Creating, renaming and deleting files is not supported; `unsupported` says one was asked for.
 * @param {any} edit
 * @param {(uri: string) => string | null} relative the path inside the folder, or null when outside
 */
function fromWorkspaceEdit(edit, relative) {
  const byPath = new Map();
  let outside = 0;
  let unsupported = false;
  const add = (uri, edits) => {
    const rel = typeof uri === 'string' && uri.startsWith('file:') ? relative(uri) : null;
    const list = (edits ?? []).filter(isEdit);
    if (!rel) {
      outside += list.length || 1;
      return;
    }
    byPath.set(rel, [...(byPath.get(rel) ?? []), ...list.map(({ range, newText }) => ({ range, newText }))]);
  };
  if (Array.isArray(edit?.documentChanges)) {
    for (const change of edit.documentChanges) {
      if (change.kind) unsupported = true;
      else add(change.textDocument?.uri, change.edits);
    }
  } else {
    for (const [uri, edits] of Object.entries(edit?.changes ?? {})) add(uri, edits);
  }
  return { files: [...byPath].map(([path, edits]) => ({ path, edits })), outside, unsupported };
}

/**
 * Ranges inside a file's text as search-style matches, for listing in the search view.
 * @param {string} text
 * @param {{ start: { line: number, character: number }, end: { line: number, character: number } }[]} ranges
 */
function matchesAt(text, ranges) {
  const lines = text.split(/\r\n|\n|\r/);
  return ranges.map(({ start, end }) => {
    const line = lines[start.line] ?? '';
    const col = Math.min(start.character, line.length);
    const stop = end.line === start.line ? Math.min(end.character, line.length) : line.length;
    const from = Math.max(0, col - 40);
    return { line: start.line + 1, col, length: Math.max(0, stop - col), preview: line.slice(from, from + PREVIEW), at: col - from };
  });
}

module.exports = { lineStarts, offsetAt, applyEdits, checkFiles, fromWorkspaceEdit, matchesAt };
