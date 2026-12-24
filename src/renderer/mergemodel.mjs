// The three-way merge editor's text handling, apart from the screen: the two sides of a conflicted file as texts of
// their own (to show next to each other), what each choice makes of a conflict, and which conflict is which after
// some of them have been settled.
import { findConflicts } from './conflicts.mjs';

/** A file's lines, ending the way the file did. */
export const toLines = (text) => text.split('\n');
export const fromLines = (lines) => lines.join('\n');

/**
 * The file as it is on each side, with where each conflict lies in them. Lines before and between conflicts are on both sides.
 * @param {string[]} lines
 * @returns {{ current: string[], incoming: string[], conflicts: { current: number, incoming: number, currentLines: number, incomingLines: number, base: string[] | null, currentName: string, incomingName: string }[] }}
 */
export function sides(lines) {
  const current = [];
  const incoming = [];
  const conflicts = [];
  let at = 0;
  for (const c of findConflicts(lines)) {
    for (const line of lines.slice(at, c.start)) { current.push(line); incoming.push(line); }
    const mine = lines.slice(c.start + 1, c.base ?? c.middle);
    const theirs = lines.slice(c.middle + 1, c.end);
    conflicts.push({ current: current.length, incoming: incoming.length, currentLines: mine.length, incomingLines: theirs.length, base: c.base === null ? null : lines.slice(c.base + 1, c.middle), currentName: c.current, incomingName: c.incoming });
    current.push(...mine);
    incoming.push(...theirs);
    at = c.end + 1;
  }
  for (const line of lines.slice(at)) { current.push(line); incoming.push(line); }
  return { current, incoming, conflicts };
}

/** What replaces a conflict, markers included, for a choice: current, incoming, both, bothReverse (incoming first) or base. */
export function replacement(lines, c, choice) {
  const mine = lines.slice(c.start + 1, c.base ?? c.middle);
  const theirs = lines.slice(c.middle + 1, c.end);
  if (choice === 'current') return mine;
  if (choice === 'incoming') return theirs;
  if (choice === 'both') return [...mine, ...theirs];
  if (choice === 'bothReverse') return [...theirs, ...mine];
  if (choice === 'base') return c.base === null ? [] : lines.slice(c.base + 1, c.middle);
  throw new Error('Unknown choice');
}

/** The lines with the n-th conflict settled; null when there is no such conflict. */
export function settle(lines, n, choice) {
  const c = findConflicts(lines)[n];
  if (!c) return null;
  return [...lines.slice(0, c.start), ...replacement(lines, c, choice), ...lines.slice(c.end + 1)];
}

/** Every conflict settled the same way, from the last so the line numbers hold. */
export function settleAll(lines, choice) {
  let out = lines;
  const all = findConflicts(lines);
  for (let i = all.length - 1; i >= 0; i--) {
    const c = findConflicts(out)[i];
    out = [...out.slice(0, c.start), ...replacement(out, c, choice), ...out.slice(c.end + 1)];
  }
  return out;
}

/**
 * Which of the original conflicts each of those still in the text is. Settling one does not change the others, so the
 * remaining ones are the originals in order, with the settled ones missing; they are matched by what they say.
 * @param {string[]} original
 * @param {string[]} now
 * @returns {number[]} for each conflict in `now`, its number among the original ones (-1 when it is not one of them)
 */
export function originals(original, now) {
  const before = findConflicts(original).map((c) => JSON.stringify([original.slice(c.start + 1, c.end), c.current, c.incoming]));
  let from = 0;
  return findConflicts(now).map((c) => {
    const key = JSON.stringify([now.slice(c.start + 1, c.end), c.current, c.incoming]);
    const i = before.indexOf(key, from);
    if (i < 0) return -1;
    from = i + 1;
    return i;
  });
}
