// Which open files import which, and a left-to-right layout based on that.

const JS_EXT = ['', '.js', '.jsx', '.ts', '.tsx', '.mjs', '.cjs', '.json', '/index.js', '/index.ts', '/index.tsx'];
const JS_IMPORT = /(?:\bfrom\s*|\bimport\s*\(?\s*|\brequire\s*\(\s*)['"](\.{1,2}(?:\/[^'"]*)?)['"]|@import\s+['"]([^'"]+)['"]/g;

function join(dir, spec) {
  const out = dir ? dir.split('/') : [];
  for (const part of spec.split('/')) {
    if (part === '..') out.pop();
    else if (part && part !== '.') out.push(part);
  }
  return out.join('/');
}

const dirOf = (p) => p.slice(0, Math.max(p.lastIndexOf('/'), 0));

// contents: Map of open file path -> text. Returns [from, to] pairs between open files.
// Go files link to the open files of an imported package, matched by directory suffix.
export function edges(contents) {
  const open = [...contents.keys()];
  const found = new Set();
  for (const [from, text] of contents) {
    if (from.endsWith('.go')) {
      const block = text.match(/^import\s*(\([\s\S]*?\)|(?:\w+\s+)?"[^"]+")/m);
      for (const [, pkg] of (block ? block[1] : '').matchAll(/"([^"]+)"/g)) {
        for (const to of open) {
          const dir = dirOf(to);
          if (to.endsWith('.go') && !to.endsWith('_test.go') && dir && (pkg === dir || pkg.endsWith('/' + dir))) {
            found.add(`${from}\n${to}`);
          }
        }
      }
      continue;
    }
    for (const m of text.matchAll(JS_IMPORT)) {
      const base = join(dirOf(from), m[1] ?? m[2]);
      const to = JS_EXT.map((ext) => base + ext).find((p) => contents.has(p));
      if (to && to !== from) found.add(`${from}\n${to}`);
    }
  }
  return [...found].map((e) => e.split('\n'));
}

// Column per card: importers left of what they import. Cycles are cut at card-count depth.
export function columns(ids, links) {
  const col = new Map(ids.map((id) => [id, 0]));
  for (let pass = 0; pass < ids.length; pass++) {
    let changed = false;
    for (const [from, to] of links) {
      const next = col.get(from) + 1;
      if (next < ids.length && next > col.get(to)) {
        col.set(to, next);
        changed = true;
      }
    }
    if (!changed) break;
  }
  return col;
}
