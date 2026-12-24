'use strict';
// Coverage report formats, as the tools of many languages write them. Each reader turns text into
// { path as written in the report: { line: true if run } }. Reports are data: nothing in them is run,
// and XML is scanned for the few tags needed, never expanded.
const { fromGoProfile } = require('../livetests/coverage');

const unescape = (v) => v.replace(/&(amp|lt|gt|quot|apos);/g, (_m, n) => ({ amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" })[n]);
function attributes(tag) {
  const out = {};
  for (const m of tag.matchAll(/([\w:.-]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/g)) out[m[1]] = unescape(m[2] ?? m[3]);
  return out;
}
const mark = (files, file, line, ran) => {
  const lines = (files[file] ??= {});
  lines[line] = lines[line] || ran;
};

// "mode: set" then "path/file.go:3.14,5.2 1 1".
function go(text) {
  const out = {};
  for (const [file, lines] of Object.entries(fromGoProfile(text))) for (const [n, state] of Object.entries(lines)) mark(out, file, n, state !== 'u');
  return out;
}

// SF:path, DA:line,hits.
function lcov(text) {
  const out = {};
  let file = null;
  for (const row of text.split('\n')) {
    if (row.startsWith('SF:')) file = row.slice(3).trim();
    else if (row.startsWith('DA:') && file) {
      const [line, hits] = row.slice(3).split(',');
      if (/^\d+$/.test(line)) mark(out, file, line, Number(hits) > 0);
    } else if (row.startsWith('end_of_record')) file = null;
  }
  return out;
}

// coverage-final.json (Istanbul: Jest, Vitest, nyc, c8): statements and how often each ran.
function istanbul(text) {
  const out = {};
  for (const [key, entry] of Object.entries(JSON.parse(text))) {
    if (!entry || typeof entry !== 'object' || !entry.statementMap) continue;
    const file = entry.path ?? key;
    for (const [id, at] of Object.entries(entry.statementMap)) mark(out, file, at.start.line, (entry.s?.[id] ?? 0) > 0);
  }
  return out;
}

// Cobertura (coverage.py, many CI tools): <class filename><lines><line number hits/>.
function cobertura(text) {
  const out = {};
  for (const m of text.matchAll(/<class\b([^>]*)>([\s\S]*?)<\/class>/g)) {
    const file = attributes(m[1]).filename;
    if (!file) continue;
    for (const l of m[2].matchAll(/<line\b([^>]*)\/?>/g)) {
      const a = attributes(l[1]);
      if (/^\d+$/.test(a.number ?? '')) mark(out, file, a.number, Number(a.hits) > 0);
    }
  }
  return out;
}

// JaCoCo (Java, Kotlin): <package name><sourcefile name><line nr mi ci/>.
function jacoco(text) {
  const out = {};
  for (const p of text.matchAll(/<package\b([^>]*)>([\s\S]*?)<\/package>/g)) {
    const folder = attributes(p[1]).name ?? '';
    for (const f of p[2].matchAll(/<sourcefile\b([^>]*)>([\s\S]*?)<\/sourcefile>/g)) {
      const name = attributes(f[1]).name;
      if (!name) continue;
      const file = folder ? `${folder}/${name}` : name;
      for (const l of f[2].matchAll(/<line\b([^>]*)\/?>/g)) {
        const a = attributes(l[1]);
        if (/^\d+$/.test(a.nr ?? '')) mark(out, file, a.nr, Number(a.ci) > 0);
      }
    }
  }
  return out;
}

// The format is read from the content, not the name.
function parse(text) {
  const head = text.slice(0, 2000);
  if (/^mode:\s*(set|count|atomic)/m.test(head)) return { format: 'go', files: go(text) };
  if (/^SF:/m.test(head) || /^TN:/m.test(head)) return { format: 'lcov', files: lcov(text) };
  if (head.trimStart().startsWith('{')) return { format: 'istanbul', files: istanbul(text) };
  if (/<coverage\b/.test(head) && /<class\b/.test(text)) return { format: 'cobertura', files: cobertura(text) };
  if (/<report\b/.test(head) && /<sourcefile\b/.test(text)) return { format: 'jacoco', files: jacoco(text) };
  throw new Error('not a coverage report this app can read');
}

module.exports = { parse, go, lcov, istanbul, cobertura, jacoco };
