// The arithmetic of the explorer's file operations: what a copy is called, in what order files are listed, which
// of several chosen files a move should act on, and whether a drop makes sense. Pure, so it can be tested.

const parentOf = (p) => p.slice(0, Math.max(p.lastIndexOf('/'), 0));
const nameOf = (p) => p.slice(p.lastIndexOf('/') + 1);

/**
 * A name for a copy that is free: "a.txt" gives "a copy.txt", then "a copy 2.txt"; a folder gets " copy" at the end.
 * @param {string} name
 * @param {boolean} isDir
 * @param {Set<string> | string[]} taken the names already in the folder
 */
export function copyName(name, isDir, taken) {
  const used = new Set(taken);
  if (!used.has(name)) return name;
  const dot = !isDir && name.lastIndexOf('.') > 0 ? name.lastIndexOf('.') : name.length;
  // "a copy.txt" copied again is "a copy 2.txt", not "a copy copy.txt".
  const stem = name.slice(0, dot).replace(/ copy(?: \d+)?$/, '');
  const ext = name.slice(dot);
  let n = 1;
  for (;;) {
    const candidate = `${stem} copy${n > 1 ? ` ${n}` : ''}${ext}`;
    if (!used.has(candidate)) return candidate;
    n++;
  }
}

/**
 * Entries in the order the explorer lists them.
 * @param {{ name: string, dir: boolean }[]} entries
 * @param {'default' | 'mixed' | 'filesFirst' | 'type'} order
 */
export function sortEntries(entries, order = 'default') {
  const byName = (a, b) => a.name.localeCompare(b.name, undefined, { numeric: true });
  const extOf = (e) => (e.dir || e.name.lastIndexOf('.') <= 0 ? '' : e.name.slice(e.name.lastIndexOf('.') + 1).toLowerCase());
  const list = [...entries];
  if (order === 'mixed') return list.sort(byName);
  if (order === 'filesFirst') return list.sort((a, b) => Number(a.dir) - Number(b.dir) || byName(a, b));
  if (order === 'type') return list.sort((a, b) => Number(b.dir) - Number(a.dir) || extOf(a).localeCompare(extOf(b)) || byName(a, b));
  return list.sort((a, b) => Number(b.dir) - Number(a.dir) || byName(a, b));
}

/** The paths between two rows in the list (both ends included), for Shift+click. */
export function rangeBetween(rows, from, to) {
  const a = rows.findIndex((r) => r.path === from);
  const b = rows.findIndex((r) => r.path === to);
  if (a < 0 || b < 0) return to ? [to] : [];
  return rows.slice(Math.min(a, b), Math.max(a, b) + 1).filter((r) => r.path).map((r) => r.path);
}

/** The chosen paths without those that are inside another chosen folder, so acting on a folder is not done twice. */
export function topLevel(paths) {
  const unique = [...new Set(paths)];
  // Shorter paths first decide what is inside what; the answer keeps the order it was given in.
  const kept = new Set();
  for (const p of [...unique].sort((a, b) => a.length - b.length)) if (![...kept].some((q) => p.startsWith(`${q}/`))) kept.add(p);
  return unique.filter((p) => kept.has(p));
}

/**
 * Whether dropping these on a folder ('' is the top) does anything: not onto itself, not into its own contents, not
 * back where it already is.
 */
export function canDrop(paths, folder) {
  const moving = topLevel(paths).filter((p) => parentOf(p) !== folder && p !== folder && !folder.startsWith(`${p}/`));
  return moving.length > 0 ? moving : [];
}

export { nameOf, parentOf };
