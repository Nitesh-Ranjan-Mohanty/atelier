// Lanes for the commit graph. commits are newest first, children before parents.
export function lanes(commits) {
  let open = []; // lane -> the commit it is waiting for
  return commits.map(({ hash, parents }) => {
    let col = open.indexOf(hash);
    const tip = col < 0;
    if (tip) {
      col = open.indexOf(null);
      if (col < 0) col = open.length;
    }
    const before = [...open];
    before[col] = hash;
    const after = before.map((h) => (h === hash ? null : h));
    const edges = [];
    const joins = new Map(); // lanes that end here by moving left into this one
    parents.forEach((parent, i) => {
      let to = after.indexOf(parent);
      // Keep the main line straight: a lane further right waiting for the same commit joins it.
      if (i === 0 && to > col) {
        joins.set(to, col);
        after[to] = null;
        after[col] = parent;
        to = col;
      }
      if (to < 0) {
        to = i === 0 ? col : after.indexOf(null);
        if (to < 0) to = after.length;
        after[to] = parent;
      }
      edges.push(to);
    });
    // Lines through this row: into the node, out of it, and passing by.
    const lines = [];
    before.forEach((h, lane) => {
      if (!h) return;
      if (h === hash) { if (!(tip && lane === col)) lines.push({ from: lane, to: col, half: 'top' }); }
      else lines.push({ from: lane, to: joins.get(lane) ?? lane, half: 'full' });
    });
    for (const to of edges) lines.push({ from: col, to, half: 'bottom' });
    while (after.length && !after[after.length - 1]) after.pop();
    open = after;
    return { col, lines, width: Math.max(col, ...lines.map((l) => Math.max(l.from, l.to))) + 1 };
  });
}
