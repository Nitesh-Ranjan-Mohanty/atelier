// Turns what a task prints into problems: lines are matched against a problem matcher's patterns (one line, or a report
// that spans several), and each match becomes a file, a place, a severity and a message for the Problems view.

const ANSI = /\u001b\[[0-?]*[ -/]*[@-~]|\u001b\][^\u0007\u001b]*(?:\u0007|\u001b\\)|\u001b[@-Z\\-_]/g;
const FIELDS = ['file', 'line', 'column', 'endLine', 'endColumn', 'severity', 'message', 'code', 'location'];

/** Terminal output as plain text, with the colours and cursor movements gone. */
export const plain = (text) => text.replace(ANSI, '');

/** A path inside the folder, written the way the project writes paths, or null for one that is somewhere else. */
export function insideRoot(file, root, rule) {
  let p = file.trim().replaceAll('\\', '/').replace(/^file:\/\//, '');
  const base = root.replaceAll('\\', '/').replace(/\/+$/, '');
  const absolute = p.startsWith('/') || /^[A-Za-z]:\//.test(p);
  if (absolute) {
    if (!(p === base || p.startsWith(`${base}/`)) && !(base.match(/^[A-Za-z]:/) && p.toLowerCase().startsWith(`${base.toLowerCase()}/`))) return null;
    p = p.slice(base.length + 1);
  } else if (rule.base) {
    p = `${rule.base.replaceAll('\\', '/').replace(/^\/+|\/+$/g, '')}/${p}`;
  }
  const out = [];
  for (const part of p.split('/')) {
    if (part === '' || part === '.') continue;
    if (part === '..') { if (!out.length) return null; out.pop(); } else out.push(part);
  }
  return out.length ? out.join('/') : null;
}

const severityOf = (text, fallback) => {
  const t = String(text ?? fallback ?? 'error').toLowerCase();
  return t.includes('warn') ? 2 : t.includes('info') || t.includes('note') || t.includes('hint') ? 3 : 1;
};

/** The place in a "location" group: "12", "12,5" or "12,5,13,2". */
function locationOf(text) {
  const n = String(text).split(/[,:]/).map(Number);
  if (n.some((x) => !Number.isInteger(x) || x < 1)) return {};
  return n.length === 1 ? { line: n[0] } : n.length === 2 ? { line: n[0], column: n[1] } : { line: n[0], column: n[1], endLine: n[2], endColumn: n[3] };
}

/**
 * One matcher applied line by line.
 * @param {{ source: string, severity: string, file: { kind: string, base: string }, patterns: any[] }} spec
 * @param {{ root: string }} where
 */
export function createMatcher(spec, { root }) {
  const regexps = spec.patterns.map((p) => new RegExp(p.regexp));
  const last = spec.patterns.length - 1;
  let state = 0;
  let carried = {};
  let base = {};

  const take = (p, m, into) => {
    for (const f of FIELDS) if (p[f] !== undefined && m[p[f]] !== undefined) into[f] = m[p[f]];
  };

  function problem(row) {
    if (typeof row.file !== 'string' || !row.file.trim() || row.message === undefined) return null;
    const path = insideRoot(row.file, root, spec.file);
    if (!path) return null;
    const place = row.location !== undefined ? locationOf(row.location) : {};
    const int = (v, fallback) => { const n = Number(v); return Number.isInteger(n) && n >= 1 ? n : fallback; };
    const line = place.line ?? int(row.line, 1);
    return {
      path,
      line,
      col: place.column ?? int(row.column, 1),
      endLine: place.endLine ?? int(row.endLine, line),
      endCol: place.endColumn ?? int(row.endColumn, 0),
      severity: severityOf(row.severity, spec.severity),
      message: String(row.message).trim().slice(0, 2000),
      code: row.code === undefined ? '' : String(row.code),
      source: spec.source,
      owner: spec.owner ?? spec.source,
    };
  }

  function step(line) {
    const m = regexps[state].exec(line);
    if (!m) return null;
    const p = spec.patterns[state];
    if (state < last) {
      take(p, m, carried);
      state++;
      return undefined;
    }
    base = { ...carried };
    const row = { ...carried };
    take(p, m, row);
    if (p.loop) carried = base;
    else { state = 0; carried = {}; }
    return problem(row) ?? undefined;
  }

  return {
    /** The problem this line completes, if it does. */
    feed(line) {
      const hit = step(line);
      if (hit !== null) return hit ?? null;
      if (state === 0) return null;
      // The line did not continue the report that was begun: begin again with it.
      state = 0;
      carried = {};
      const again = step(line);
      return again ?? null;
    },
  };
}

/**
 * Lines of output in, problems out, for the matchers of one task. The terminal first echoes the command that was typed
 * into it, and that is not output: reading starts after the line that ends with the end of the command (however the
 * shell broke the echo up), or after a few thousand characters if the shell never echoed it.
 * @param {{ specs: any[], root: string, skip?: string }} options skip: the command line that was typed
 */
export function createRunner({ specs, root, skip = '' }) {
  const matchers = specs.map((s) => createMatcher(s, { root }));
  const seen = new Set();
  // Spaces are left out of the comparison: where a long line wraps, the shell may add one or take one away.
  const tail = skip.slice(-40).replace(/\s+/g, '').slice(-30);
  let echoing = tail.length >= 8;
  let head = '';
  let pending = '';
  const lineOf = (raw) => plain(raw.includes('\r') ? raw.slice(raw.lastIndexOf('\r') + 1) || raw : raw).replace(/\s+$/, '');

  function lines(list) {
    const found = [];
    for (const line of list) {
      if (!line) continue;
      for (const m of matchers) {
        const p = m.feed(line);
        if (!p) continue;
        const key = `${p.path}|${p.line}|${p.col}|${p.message}`;
        if (seen.has(key)) continue;
        seen.add(key);
        found.push(p);
      }
    }
    return found;
  }

  /** Where the echo of the command ends in what has been seen so far: just after the next line break, or -1 if not yet. */
  function echoEnd() {
    const text = plain(head);
    let compact = '';
    const at = [];
    for (let i = 0; i < text.length; i++) {
      if (/\s/.test(text[i])) continue;
      compact += text[i];
      at.push(i);
    }
    const found = compact.lastIndexOf(tail);
    if (found < 0) return head.length > skip.length + 4000 ? 0 : -1; // gave up: read everything
    const after = text.indexOf('\n', at[found + tail.length - 1]);
    return after < 0 ? -1 : after + 1;
  }

  return {
    feed(chunk) {
      if (echoing) {
        head += chunk;
        const end = echoEnd();
        if (end < 0) return [];
        echoing = false;
        // The text is read plain from here on, so the position found in it is mapped back through the colours it had.
        chunk = plain(head).slice(end);
        head = '';
      }
      pending += chunk;
      const parts = pending.split('\n');
      pending = parts.pop() ?? '';
      if (pending.length > 20000) pending = pending.slice(-20000);
      return lines(parts.map((p) => lineOf(p.replace(/\r$/, ''))));
    },
    /** What was printed without a final newline. */
    finish() {
      const rest = pending;
      pending = '';
      return lines(rest ? [lineOf(rest)] : []);
    },
  };
}

/** A problem as the Problems view takes it: the way a language server reports one. */
export const toDiagnostic = (p) => ({
  severity: p.severity,
  message: p.message,
  source: p.source,
  code: p.code || undefined,
  range: { start: { line: p.line - 1, character: p.col - 1 }, end: { line: p.endLine - 1, character: Math.max(p.endCol - 1, p.col) } },
});
