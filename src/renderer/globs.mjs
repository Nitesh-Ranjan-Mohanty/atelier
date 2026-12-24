// File patterns as the settings write them (files.exclude, search.exclude): "**/*.pyc", "node_modules", "dist/*.map",
// "src/{a,b}/**". A name with no slash matches a file or folder of that name at any depth; a pattern with a slash starts
// at the top of the folder unless it begins with **; a pattern for a folder covers what is inside it.

const translate = (pattern) => {
  let out = '';
  for (let i = 0; i < pattern.length; i++) {
    const c = pattern[i];
    if (c === '*' && pattern[i + 1] === '*') {
      if (pattern[i + 2] === '/') { out += '(?:.*/)?'; i += 2; } else { out += '.*'; i += 1; }
    } else if (c === '*') out += '[^/]*';
    else if (c === '?') out += '[^/]';
    else if (c === '{') {
      const end = pattern.indexOf('}', i);
      if (end < 0) { out += '\\{'; continue; }
      out += `(?:${pattern.slice(i + 1, end).split(',').map((alt) => translate(alt)).join('|')})`;
      i = end;
    } else out += c.replace(/[.+^${}()|[\]\\]/g, '\\$&');
  }
  return out;
};

/** @param {string[] | undefined} patterns @returns {(path: string) => boolean} true for a path that a pattern covers */
export function matcher(patterns) {
  const tests = [];
  for (const raw of patterns ?? []) {
    const p = String(raw).trim().replace(/^\.\//, '').replace(/\/+$/, '');
    if (!p) continue;
    if (!/[/*?{]/.test(p)) tests.push((path) => path.split('/').includes(p));
    else {
      const anywhere = !p.includes('/') ? '(?:.*/)?' : '';
      const re = new RegExp(`^${anywhere}${translate(p)}(?:/.*)?$`);
      tests.push((path) => re.test(path));
    }
  }
  return tests.length ? (path) => tests.some((t) => t(path)) : () => false;
}
