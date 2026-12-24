// Where you have been, for Go Back and Go Forward. A place is a file and a line; moving within a few
// lines of the last place replaces it instead of adding another, as VS Code does.

/**
 * @param {{ limit?: number, near?: number }} [options]
 */
export function createNavHistory({ limit = 100, near = 10 } = {}) {
  /** @type {{ path: string, line: number, col: number }[]} */
  let stack = [];
  let at = -1;

  const same = (a, b) => a.path === b.path && Math.abs(a.line - b.line) <= near;

  return {
    /** Remember a place. Going somewhere new drops what was ahead. */
    record(place) {
      if (!place?.path) return;
      const now = { path: place.path, line: place.line ?? 1, col: place.col ?? 0 };
      if (at >= 0 && same(stack[at], now)) {
        stack[at] = now;
        return;
      }
      stack = stack.slice(0, at + 1);
      stack.push(now);
      if (stack.length > limit) stack.shift();
      at = stack.length - 1;
    },
    canBack: () => at > 0,
    canForward: () => at < stack.length - 1,
    /** The place before this one, or null. `here` is where you are now, kept so Forward can return to it. */
    back(here) {
      if (here) this.record(here);
      if (at <= 0) return null;
      return { ...stack[--at] };
    },
    forward() {
      if (at >= stack.length - 1) return null;
      return { ...stack[++at] };
    },
    current: () => (at >= 0 ? { ...stack[at] } : null),
    /** A file was renamed: its places follow it. */
    rename(from, to) {
      stack = stack.map((p) => (p.path === from ? { ...p, path: to } : p.path.startsWith(`${from}/`) ? { ...p, path: to + p.path.slice(from.length) } : p));
    },
    /** A file or folder is gone: its places go with it. */
    forget(path) {
      const keep = stack.map((p, i) => ({ p, i })).filter(({ p }) => p.path !== path && !p.path.startsWith(`${path}/`));
      const before = stack.slice(0, at + 1).filter((p) => p.path !== path && !p.path.startsWith(`${path}/`)).length;
      stack = keep.map(({ p }) => p);
      at = Math.min(stack.length - 1, Math.max(before - 1, stack.length ? 0 : -1));
    },
    size: () => stack.length,
    clear() { stack = []; at = -1; },
  };
}
