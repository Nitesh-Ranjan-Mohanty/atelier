// Find in a terminal's text, and the command that runs a file. Both are pure: the first reads lines through a
// function, so it works on xterm's buffer and on a list of strings alike.

/**
 * The next (or previous) match of a query in the lines, wrapping round once.
 * @param {(row: number) => string | undefined} getLine text of a row
 * @param {number} count how many rows there are
 * @param {string} query
 * @param {{ from: { row: number, col: number }, direction: 1 | -1, matchCase?: boolean, regex?: boolean }} options from is the end of the last match (or the start)
 * @returns {{ row: number, col: number, length: number } | null}
 */
export function findIn(getLine, count, query, { from, direction, matchCase = false, regex = false }) {
  if (!query) return null;
  let re;
  try {
    re = new RegExp(regex ? query : query.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), matchCase ? 'g' : 'gi');
  } catch {
    return null;
  }
  const matchesOn = (row) => {
    const line = getLine(row) ?? '';
    const out = [];
    for (const m of line.matchAll(re)) if (m[0]) out.push({ row, col: m.index, length: m[0].length });
    return out;
  };
  // A match that starts where the last one did is the same one, so the search steps past it.
  for (let step = 0; step <= count; step++) {
    const row = (((from.row + step * direction) % count) + count) % count;
    const found = matchesOn(row);
    if (!found.length) continue;
    if (step === 0) {
      const pick = direction > 0 ? found.find((m) => m.col > from.col) : [...found].reverse().find((m) => m.col < from.col);
      if (pick) return pick;
    } else if (step === count) {
      // Back on the row we began on: anything is allowed now, from the start of it.
      const wrapped = direction > 0 ? found.find((m) => m.col <= from.col) : [...found].reverse().find((m) => m.col >= from.col);
      if (wrapped) return wrapped;
    } else return direction > 0 ? found[0] : found.at(-1);
  }
  return null;
}

/** A name safe to put in a shell command: left alone if plain, otherwise in single quotes. */
export function shellQuote(text) {
  return /^[\w@%+=:,./-]+$/.test(text) ? text : `'${text.replace(/'/g, "'\\''")}'`;
}

const RUNNERS = [
  [/\.(?:m?js|cjs|m?ts|cts)$/i, 'node'], [/\.py$/i, 'python3'], [/\.go$/i, 'go run'], [/\.(?:sh|bash)$/i, 'bash'], [/\.rb$/i, 'ruby'],
  [/\.php$/i, 'php'], [/\.java$/i, 'java'], [/\.lua$/i, 'lua'], [/\.pl$/i, 'perl'], [/\.r$/i, 'Rscript'],
];

/** The command that runs a file, or null when nothing is known for its kind. */
export function runCommandFor(path) {
  const runner = RUNNERS.find(([re]) => re.test(path))?.[1];
  return runner ? `${runner} ${shellQuote(path)}` : null;
}
