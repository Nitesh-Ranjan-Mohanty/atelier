'use strict';
// Finds code that was copied: runs of identical tokens (spacing, comments and line breaks do
// not matter) long enough to be worth a name of their own.

const BASE = 31;

// files: Map rel -> { l: line of each token, h: hash of each token }
function findDuplicates(files, { minTokens = 80, minLines = 6, maxPairs = 2000 } = {}) {
  const k = minTokens;
  let pow = 1;
  for (let i = 1; i < k; i++) pow = Math.imul(pow, BASE);
  const names = [...files.keys()];
  // Every window of k tokens seen so far, kept in typed arrays (one object per window would take
  // gigabytes on a large project): window hash -> newest node, and each node points to the one before.
  const MAX_SEEN = 30;
  let windows = 0;
  for (const f of files.values()) if (f.h.length >= k) windows += f.h.length - k + 1;
  const nodeFile = new Int32Array(windows);
  const nodePos = new Int32Array(windows);
  const nodePrev = new Int32Array(windows); // index + 1 of the node before, 0 for none
  const nodeCount = new Uint8Array(windows); // length of the chain ending here
  let nodes = 0;
  const head = new Map(); // window hash -> index + 1 of the newest node
  const fileIndex = new Map(names.map((n, i) => [n, i]));
  const pairs = [];
  const dupLines = new Map(); // rel -> Set of lines

  const same = (a, i, b, j) => {
    for (let n = 0; n < k; n++) if (a.h[i + n] !== b.h[j + n]) return false;
    return true;
  };
  const mark = (rel, from, to) => {
    const set = dupLines.get(rel) ?? new Set();
    for (let n = from; n <= to; n++) set.add(n);
    dupLines.set(rel, set);
  };
  const finish = (run) => {
    const a = files.get(run.a);
    const b = files.get(run.b);
    const endA = run.i + run.len - 1 + k - 1;
    const endB = run.j + run.len - 1 + k - 1;
    const aLines = [a.l[run.i], a.l[endA]];
    const bLines = [b.l[run.j], b.l[endB]];
    if (aLines[1] - aLines[0] + 1 < minLines || bLines[1] - bLines[0] + 1 < minLines) return;
    mark(run.a, ...aLines);
    mark(run.b, ...bLines);
    if (pairs.length < maxPairs) pairs.push({ tokens: run.len + k - 1, lines: aLines[1] - aLines[0] + 1, a: { file: run.a, start: aLines[0], end: aLines[1] }, b: { file: run.b, start: bLines[0], end: bLines[1] } });
  };

  for (const rel of names) {
    const f = files.get(rel);
    if (f.h.length < k) continue;
    let h = 0;
    for (let i = 0; i < k; i++) h = (Math.imul(h, BASE) + f.h[i]) | 0;
    let open = new Map(); // diagonal -> run in progress
    for (let i = 0; i + k <= f.h.length; i++) {
      if (i) h = (Math.imul(h - Math.imul(f.h[i - 1], pow), BASE) + f.h[i + k - 1]) | 0;
      const next = new Map();
      const top = head.get(h) ?? 0;
      if (top) {
        // Oldest first, as they were added.
        const there = [];
        for (let n = top; n; n = nodePrev[n - 1]) there.push(n - 1);
        for (let t = there.length - 1; t >= 0; t--) {
          const node = there[t];
          const o = { f: names[nodeFile[node]], i: nodePos[node] };
          if (o.f === rel && o.i + k > i) continue; // overlapping itself
          const key = `${o.f}:${o.i - i}`;
          const run = open.get(key);
          if (run) { run.len++; next.set(key, run); continue; }
          if (!same(f, i, files.get(o.f), o.i)) continue; // a hash collision
          next.set(key, { a: rel, i, b: o.f, j: o.i, len: 1 });
        }
      }
      for (const [key, run] of open) if (!next.has(key)) finish(run);
      open = next;
      if (!top || nodeCount[top - 1] < MAX_SEEN) {
        nodeFile[nodes] = fileIndex.get(rel);
        nodePos[nodes] = i;
        nodePrev[nodes] = top;
        nodeCount[nodes] = top ? nodeCount[top - 1] + 1 : 1;
        head.set(h, ++nodes);
      }
    }
    for (const run of open.values()) finish(run);
  }
  return { pairs, dupLines: new Map([...dupLines].map(([rel, set]) => [rel, [...set].sort((x, y) => x - y)])) };
}

module.exports = { findDuplicates };
