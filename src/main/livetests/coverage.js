'use strict';
// Every runner's coverage becomes the same thing: file -> line -> 'c' run, 'u' not run, 'p' partly.
const { points } = require('./parse');

const merge = (a, b) => (a === undefined || a === b ? b : 'p');

// V8 gives nested character ranges; the innermost one says how often a place ran.
async function fromV8(file, text, functions) {
  const ranges = functions.flatMap((f) => f.ranges).sort((a, b) => a.startOffset - b.startOffset || b.endOffset - a.endOffset);
  const counts = new Int32Array(text.length);
  for (const r of ranges) counts.fill(Math.min(r.count, 1), r.startOffset, Math.min(r.endOffset, text.length));
  const lines = {};
  for (const p of await points(file, text)) lines[p.line] = merge(lines[p.line], counts[p.offset] ? 'c' : 'u');
  return lines;
}

// Istanbul (Jest, Vitest): statements with hit counts.
function fromIstanbul(entry) {
  const lines = {};
  for (const [id, at] of Object.entries(entry.statementMap ?? {})) {
    const line = at.start.line;
    lines[line] = merge(lines[line], entry.s[id] ? 'c' : 'u');
  }
  return lines;
}

// go test -coverprofile: "module/pkg/file.go:3.20,5.2 1 1". Returns paths as written there.
function fromGoProfile(profile) {
  const files = {};
  for (const row of profile.split('\n')) {
    const m = /^(.+):(\d+)\.\d+,(\d+)\.(\d+) \d+ (\d+)$/.exec(row);
    if (!m) continue;
    const [, file, first, last, lastColumn, count] = m;
    const lines = (files[file] ??= {});
    // A block's closing brace line carries no code of its own.
    const end = Number(lastColumn) <= 2 && Number(last) > Number(first) ? Number(last) - 1 : Number(last);
    for (let n = Number(first); n <= end; n++) lines[n] = merge(lines[n], Number(count) ? 'c' : 'u');
  }
  return files;
}

module.exports = { fromV8, fromIstanbul, fromGoProfile };
