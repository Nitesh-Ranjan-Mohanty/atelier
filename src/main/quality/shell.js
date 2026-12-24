'use strict';
// Shell scripts, read line by line. Quotes and comments are understood well enough that what is
// inside a string is never mistaken for code, and here-documents are skipped.

const hit = (rule, line, col, endCol, message) => ({ rule, line, col, endCol, message });

// raw: the line without its comment. bare: raw with the inside of quotes blanked, including a
// "$( ... )" inside double quotes, which has quotes of its own. A quote can carry on to the next
// line, so the state goes in and comes out.
function split(line, state) {
  let raw = '';
  let bare = '';
  let { q, sub } = state;
  for (let i = 0; i < line.length; i++) {
    const c = line[i];
    if (q === '"' && sub > 0) {
      raw += c;
      bare += ' ';
      if (c === '(') sub++;
      else if (c === ')') sub--;
      continue;
    }
    if (q) {
      if (c === '\\' && q === '"') { raw += c + (line[i + 1] ?? ''); bare += '  '; i++; continue; }
      if (q === '"' && c === '$' && line[i + 1] === '(') { raw += '$('; bare += '  '; i++; sub = 1; continue; }
      raw += c;
      if (c === q) { q = null; bare += c; } else bare += ' ';
      continue;
    }
    if (c === '\\') { raw += c + (line[i + 1] ?? ''); bare += '  '; i++; continue; }
    if (c === "'" || c === '"') { q = c; raw += c; bare += c; continue; }
    if (c === '#' && (i === 0 || /\s/.test(line[i - 1]))) break;
    raw += c;
    bare += c;
  }
  return { raw, bare, comment: line.slice(raw.length), state: { q, sub } };
}

const FUNCTION = /^\s*(?:function\s+([A-Za-z_][\w:.-]*)\s*(?:\(\s*\))?|([A-Za-z_][\w:.-]*)\s*\(\s*\))\s*(\{)?\s*$/;
const POSITIONAL = /\$(?:[1-9]|\{[1-9]\})/;
// An echo is an error message when it starts like one: "ERROR: ...", "cannot open", "usage: ...".
const ERRORY = /^\s*(?:echo|printf)\s+(?:-\w+\s+)*["']?(?:error|fatal|fail(?:ed|ure)?|usage|cannot|can't|invalid|unable|missing|unknown|unsupported)\b/i;

function analyzeShell(text) {
  const lines = text.split('\n');
  const issues = [];
  const bash = /^#!.*\b(?:bash|zsh|ksh)\b/.test(lines[0] ?? '');
  const errexit = /^\s*set\s+(?:-[a-z]*e|-o\s+errexit)/m.test(text);
  const codeLines = [];
  const strings = new Map();
  const cases = [];
  /** @type {{ name: string, line: number, depth: number, returns: boolean, positional: boolean, opened: boolean } | null} */
  let fn = null;
  let here = null; // the end marker of a here-document being skipped
  let quote = { q: null, sub: 0 }; // a string that runs on over several lines

  lines.forEach((full, i) => {
    const n = i + 1;
    if (here) {
      codeLines.push(n);
      if ((here.dash ? full.trim() : full) === here.tag) here = null;
      return;
    }
    const { raw, bare, comment, state } = split(full, quote);
    quote = state;
    const todo = /\b(TODO|FIXME|XXX|HACK)\b/.exec(comment);
    if (todo) issues.push(hit('todo', n, full.indexOf('#'), full.length, `${todo[1]}: ${comment.replace(/^#\s*/, '').slice(0, 80)}`));
    if (!raw.trim()) return;
    codeLines.push(n);
    const h = /<<(-?)\s*(['"]?)([A-Za-z_]\w*)\2/.exec(bare.replace(/<<</g, '   '));
    if (h) here = { tag: h[3], dash: h[1] === '-' };

    // Functions: positional parameters used directly, and no explicit return.
    const start = FUNCTION.exec(bare);
    if (start && !fn) fn = { name: start[1] ?? start[2], line: n, depth: 0, returns: false, positional: false, opened: !!start[3] };
    else if (fn) {
      if (/\breturn\b/.test(bare)) fn.returns = true;
      if (!fn.positional && POSITIONAL.test(raw) && !/^\s*(?:local\s+|declare\s+|readonly\s+)?\w+=/.test(raw) && !/^\s*shift\b/.test(raw)) {
        fn.positional = true;
        const c = raw.search(POSITIONAL);
        issues.push(hit('shell-positional', n, c, c + 2, `Name the parameter instead of using ${raw.slice(c, c + 2)} directly: local name="$1".`));
      }
    }
    if (fn) {
      for (const c of bare) { if (c === '{') { fn.depth++; fn.opened = true; } else if (c === '}') fn.depth--; }
      if (fn.opened && fn.depth <= 0) {
        if (!fn.returns) issues.push(hit('shell-return', fn.line, 0, lines[fn.line - 1].length, `The function ${fn.name} has no explicit return, so its status is whatever the last command gave.`));
        fn = null;
      }
    }

    if (/\bcase\b.*\bin\s*$|\bcase\b.+\bin\b/.test(bare) && !/\besac\b/.test(bare)) cases.push({ line: n, def: false });
    if (/(?:^|[\s;|&(])\*\)/.test(bare) && cases.length) cases.at(-1).def = true;
    if (/(?:^|[\s;])esac\b/.test(bare)) {
      const c = cases.pop();
      if (c && !c.def) issues.push(hit('shell-case-default', c.line, 0, lines[c.line - 1].length, 'This case has no default branch (*), so an unexpected value is silently ignored.'));
    }

    if (bash) {
      const m = /(?:^|[\s;&|(!{])(\[)(?!\[)\s/.exec(bare);
      if (m) issues.push(hit('shell-test-bracket', n, m.index + m[0].indexOf('['), m.index + m[0].indexOf('[') + 1, 'Use [[ ]] instead of [ ] in bash: it does not split words or expand globs.'));
    }
    if (ERRORY.test(raw) && !/>\s*&2|1>&2|\/dev\/stderr|\|/.test(raw) && !/>\s*[\w$"'/]/.test(raw.replace(/>&?\s*2\b/g, ''))) {
      issues.push(hit('shell-stderr', n, full.search(/\S/), full.length, 'An error message goes to standard output. Send it to standard error: ... >&2.'));
    }
    const noSingle = raw.replace(/'[^']*'/g, (s) => ' '.repeat(s.length));
    const tick = noSingle.indexOf('`');
    if (tick >= 0) issues.push(hit('shell-backticks', n, tick, tick + 1, 'Use $(...) instead of backticks: it nests and is easier to read.'));
    if (!errexit && /^\s*cd\s+[^|&;]+$/.test(bare) && !/\\\s*$/.test(raw) && !/^\s*(?:\|\||&&)/.test(lines[i + 1] ?? '')) issues.push(hit('shell-cd-unchecked', n, full.search(/\S/), full.length, 'If cd fails the script carries on in the wrong directory. Use cd ... || exit.'));
    const rd = /\bread\b((?:\s+-\w+)*)\s+[\w[]/.exec(bare);
    if (rd && !/-\w*r/.test(rd[1])) issues.push(hit('shell-read-r', n, rd.index, rd.index + 4, 'read without -r treats backslashes as escapes and mangles input.'));
    if (/(?:^|[\s;&|(])eval\s/.test(bare)) issues.push(hit('eval', n, bare.indexOf('eval'), bare.indexOf('eval') + 4, 'eval runs text as code. If any of it comes from outside, that is command injection.'));
    if (/(?:curl|wget)\b[^|;&]*\|\s*(?:sudo\s+)?(?:ba|z)?sh\b/.test(raw)) issues.push(hit('shell-pipe-shell', n, full.search(/\S/), full.length, 'A download is piped straight into a shell. Download, verify a checksum, then run.'));
    if (/\bchmod\s+(?:-R\s+)?(?:0?777|a\+rwx)\b/.test(raw)) issues.push(hit('shell-chmod-777', n, full.search(/\S/), full.length, 'World-writable permissions let any process change these files.'));
    // Dangerous when an empty variable leaves a root-relative path: rm -rf $DIR, "$DIR"/*, $DIR/x.
    if (/\brm\s+-[a-zA-Z]*[rR][a-zA-Z]*\s+(?:-\w+\s+)*(?:\$\{?\w+\}?(?:\/\S*)?|"\$\{?\w+\}?\/[^"]*"\S*|"\$\{?\w+\}?"\/\S*)\s*$/.test(raw) && !/\$\{\w+:\?/.test(raw)) issues.push(hit('shell-rm-rf', n, full.search(/\S/), full.length, 'rm -rf on a variable deletes from the root if the variable is empty. Use "${var:?}".'));

    // Unquoted variables split on spaces and expand globs. Assignments, tests and loops are fine.
    // An assignment is never split, even as a prefix to a command: RUN=$x cmd, or x=$y; cmd.
    const unassigned = bare.replace(/(^|[\s;&|(])(?:export\s+|local\s+|declare\s+(?:-\w+\s+)?|readonly\s+)?[A-Za-z_]\w*(?:\[[^\]]*\])?\+?=\S*/g, (m, lead) => lead + ' '.repeat(m.length - lead.length));
    if (!/\[\[|\(\(|\$\(\(/.test(bare) && !/^\s*(?:for|case|select)\b/.test(bare)) {
      const v = /\$(?:\{[A-Za-z_]\w*[^}]*\}|[A-Za-z_]\w*)/.exec(unassigned);
      if (v) issues.push(hit('shell-unquoted', n, v.index, v.index + v[0].length, `Quote ${v[0]}: unquoted, it splits on spaces and expands wildcards.`));
    }
    for (const m of raw.matchAll(/"([^"$`\\]{10,})"/g)) strings.set(m[1], [...(strings.get(m[1]) ?? []), n]);
  });
  for (const [value, at] of strings) {
    if (at.length >= 5) issues.push(hit('duplicate-string', at[0], lines[at[0] - 1].indexOf(value) - 1, lines[at[0] - 1].indexOf(value) + value.length + 1, `The text "${value.slice(0, 30)}${value.length > 30 ? '…' : ''}" appears ${at.length} times. Use a variable.`));
  }
  return { issues, codeLines };
}

module.exports = { analyzeShell };
