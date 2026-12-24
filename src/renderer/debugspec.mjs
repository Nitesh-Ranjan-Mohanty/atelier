// What a breakpoint is, as the page keeps it: a line, and optionally a condition, a message to log instead of
// stopping, a hit count, or being switched off. Pure functions, so the gutter, the list and the tests agree.

export const HITS = /^\s*(>=|<=|==|=|>|<|%)?\s*(\d{1,9})\s*$/;

/** Only what means something is kept, so a plain breakpoint is just its line. */
export function clean(spec) {
  const out = { line: spec.line };
  if (typeof spec.condition === 'string' && spec.condition.trim()) out.condition = spec.condition.trim();
  if (typeof spec.log === 'string' && spec.log.trim()) out.log = spec.log.trim();
  if (typeof spec.hits === 'string' && HITS.test(spec.hits)) out.hits = spec.hits.trim();
  if (spec.disabled === true) out.disabled = true;
  return out;
}

/** '' for an ordinary breakpoint, otherwise what it is: off, log or cond. */
export const kindOf = (spec) => (spec.disabled ? 'off' : spec.log ? 'log' : spec.condition || spec.hits ? 'cond' : '');

/** In words, for a tooltip or a list. */
export function describe(spec) {
  const parts = [];
  if (spec.log) parts.push(`Logs "${spec.log}"`);
  else parts.push('Breakpoint');
  if (spec.condition) parts.push(`when ${spec.condition}`);
  if (spec.hits) parts.push(`on hit ${spec.hits.replace(/^\s*(\d)/, '= $1')}`);
  if (spec.disabled) parts.push('(disabled)');
  return parts.join(' ');
}

/** What was stored, in the form this version keeps: before conditions, a file held plain line numbers. */
export function fromStored(raw) {
  const out = new Map();
  if (!Array.isArray(raw)) return out;
  for (const entry of raw) {
    if (!Array.isArray(entry) || typeof entry[0] !== 'string' || !Array.isArray(entry[1])) continue;
    const seen = new Map();
    for (const item of entry[1]) {
      const spec = typeof item === 'number' ? { line: item } : item;
      if (spec && Number.isInteger(spec.line) && spec.line >= 1) seen.set(spec.line, clean(spec));
    }
    if (seen.size) out.set(entry[0], [...seen.values()].sort((a, b) => a.line - b.line));
  }
  return out;
}

/** Every breakpoint of every file, by file and line, for a list. */
export function listOf(marks) {
  return [...marks].flatMap(([path, specs]) => specs.map((spec) => ({ path, line: spec.line, spec })))
    .sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : a.line - b.line));
}

/** The specs of one file with the one on `line` changed (an object merges in what is given, undefined removes a key) or removed (null). */
export function change(specs, line, patch) {
  const rest = specs.filter((s) => s.line !== line);
  if (patch === null) return rest;
  const base = specs.find((s) => s.line === line) ?? { line };
  const merged = { ...base, ...patch, line };
  for (const k of Object.keys(merged)) if (merged[k] === undefined) delete merged[k];
  return [...rest, clean(merged)].sort((a, b) => a.line - b.line);
}

/** Every one on or off. */
export const setAllDisabled = (specs, disabled) => specs.map((s) => clean({ ...s, disabled }));

const WORD = /[A-Za-z_$][\w$]*(?:\??\.[A-Za-z_$][\w$]*)*/g;

/**
 * The expression to evaluate for the code under the mouse: the name there, with what it is reached through
 * (hovering over `name` in `user.name` gives `user.name`; over `user` gives `user`).
 * @param {string} text one line
 * @param {number} offset a position in it
 * @returns {{ from: number, to: number, text: string } | null}
 */
export function expressionAt(text, offset) {
  for (const m of text.matchAll(WORD)) {
    const start = m.index;
    const end = start + m[0].length;
    if (offset < start || offset > end) continue;
    // The word the mouse is in: the end of the part of the chain it is on.
    let to = end;
    const within = m[0].slice(0, offset - start);
    const rest = m[0].slice(offset - start);
    const stop = /^[\w$]*/.exec(rest)[0];
    if (within === '' && stop === '') return null;
    to = offset + stop.length;
    const expression = text.slice(start, to);
    return expression && !/[.?]$/.test(expression) ? { from: start, to, text: expression } : null;
  }
  return null;
}
