'use strict';
// Unified diffs as data, and applying chosen lines of one exactly: positions come from the diff
// itself, so nothing is ever placed by guesswork the way a fuzzy patch can be.

// [{ oldStart, oldLines, newStart, newLines, lines: [{ type: ' ' | '+' | '-', text, eol }] }]
/**
 * @typedef {{ type: string, text: string, eol: boolean }} Line
 * @typedef {{ oldStart: number, oldLines: number, newStart: number, newLines: number, context: string, lines: Line[] }} Hunk
 * @param {string} diff @returns {Hunk[]}
 */
function parseHunks(diff) {
  /** @type {Hunk[]} */
  const hunks = [];
  /** @type {Hunk | null} */
  let current = null;
  let left = 0; // lines of each side still to come in this hunk
  let right = 0;
  for (const line of diff.split('\n')) {
    const head = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@(.*)/.exec(line);
    if (head) {
      current = { oldStart: Number(head[1]), oldLines: Number(head[2] ?? 1), newStart: Number(head[3]), newLines: Number(head[4] ?? 1), context: head[5].trim(), lines: [] };
      left = current.oldLines;
      right = current.newLines;
      hunks.push(current);
    } else if (current && line.startsWith('\\')) {
      current.lines[current.lines.length - 1].eol = false;
    } else if (current && (left > 0 || right > 0) && /^[ +-]/.test(line)) {
      current.lines.push({ type: line[0], text: line.slice(1), eol: true });
      if (line[0] !== '+') left--;
      if (line[0] !== '-') right--;
    }
  }
  return hunks;
}

// The old text with only the chosen lines changed. chosen(hunkIndex, lineIndex) says which.
function applyLines(text, hunks, chosen) {
  const old = text === '' ? [] : text.split(/(?<=\n)/);
  const out = [];
  let at = 0;
  hunks.forEach((hunk, h) => {
    const start = hunk.oldLines === 0 ? hunk.oldStart : hunk.oldStart - 1;
    while (at < start) out.push(old[at++]);
    hunk.lines.forEach((line, i) => {
      const raw = line.text + (line.eol ? '\n' : '');
      if (line.type === '+') {
        if (chosen(h, i)) out.push(raw);
        return;
      }
      if (old[at] !== raw) throw new Error('The file changed since these changes were read. Refresh and try again');
      if (line.type === ' ' || !chosen(h, i)) out.push(old[at]);
      at++;
    });
  });
  while (at < old.length) out.push(old[at++]);
  // Adding after a last line that had no newline needs one.
  return out.map((l, i) => (i < out.length - 1 && !l.endsWith('\n') ? `${l}\n` : l)).join('');
}

module.exports = { parseHunks, applyLines };
